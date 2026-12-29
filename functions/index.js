const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { notifyPlatformOrderStatus } = require('./webhooks/deliveryCallbacks');
admin.initializeApp();

function writePublicOrderTracking(trackingRef, order) {
  const safeItems = (Array.isArray(order.items) ? order.items : []).map((item) => ({
    name: String(item?.name || 'Item').slice(0, 120),
    qty: Number.isFinite(Number(item?.qty)) ? Number(item.qty) : 1,
    price: Number.isFinite(Number(item?.price)) ? Number(item.price) : 0,
    modifierTotal: Number.isFinite(Number(item?.modifierTotal)) ? Number(item.modifierTotal) : 0,
    selectedModifiers: (Array.isArray(item?.selectedModifiers) ? item.selectedModifiers : [])
      .map((modifier) => ({ name: String(modifier?.name || '').slice(0, 80) }))
      .filter((modifier) => modifier.name)
      .slice(0, 30),
  }));

  const safeNum = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const subtotal = safeNum(order.subtotal, 0);

  return trackingRef.set({
    status: String(order.status || 'pending'),
    orderType: String(order.orderType || order.type || 'dine-in'),
    tableName: order.tableName ? String(order.tableName).slice(0, 80) : null,
    subtotal,
    discountAmount: safeNum(order.discountAmount ?? order.promoDiscount, 0),
    deliveryFee: safeNum(order.deliveryFee, 0),
    taxTotal: safeNum(order.taxTotal ?? order.taxAmount, 0),
    total: safeNum(order.total, subtotal),
    paid: Boolean(order.paid),
    items: safeItems,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

// Keep a minimal public projection for customer tracking. The full order document
// can contain phone numbers, addresses, notes, and other staff-only information.
exports.syncPublicOrderTracking = onDocumentWritten('restaurants/{restaurantId}/orders/{orderId}', async (event) => {
  const { restaurantId, orderId } = event.params;
  const db = admin.firestore();
  const trackingRef = db.doc(`restaurants/${restaurantId}/order_tracking/${orderId}`);
  const after = event.data?.after;

  if (!after?.exists) {
    await trackingRef.delete().catch(() => {});
    return null;
  }

  const order = after.data();

  // Optimization: Do not duplicate internal Dine-In POS orders that have no external customer tracking
  const isCustomerFacing = order.type === 'online' ||
    order.source === 'online' ||
    order.orderType === 'delivery' ||
    order.orderType === 'takeaway' ||
    Boolean(order.customerPhone) ||
    Boolean(order.enableTracking) ||
    Boolean(order.publicTracking) ||
    Boolean(order.qrOrder);

  if (!isCustomerFacing) {
    return null;
  }

  await writePublicOrderTracking(trackingRef, order);
  return null;
});

// Populate the same safe projection on demand for pre-existing order links.
exports.ensurePublicOrderTracking = onCall(async (request) => {
  const restaurantId = String(request.data?.restaurantId || '');
  const orderId = String(request.data?.orderId || '');
  const safeId = /^[A-Za-z0-9_-]{1,150}$/;
  if (!safeId.test(restaurantId) || !safeId.test(orderId)) {
    throw new HttpsError('invalid-argument', 'Invalid order reference.');
  }

  const db = admin.firestore();
  const orderSnap = await db.doc(`restaurants/${restaurantId}/orders/${orderId}`).get();
  if (!orderSnap.exists) throw new HttpsError('not-found', 'Order not found.');
  await writePublicOrderTracking(
    db.doc(`restaurants/${restaurantId}/order_tracking/${orderId}`),
    orderSnap.data()
  );
  return { ok: true };
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: verify Firebase ID token from Authorization header
// ─────────────────────────────────────────────────────────────────────────────
async function verifyAuthToken(req, res) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).send('Unauthorized: Missing Bearer token');
    return null;
  }
  const idToken = authHeader.split('Bearer ')[1];
  try {
    const decoded = await admin.auth().verifyIdToken(idToken);
    return decoded;
  } catch (e) {
    console.error('Token verification failed:', e.message);
    res.status(401).send('Unauthorized: Invalid token');
    return null;
  }
}

async function assertRestaurantAuth(request, restaurantId, allowedRoles = null) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication required.');
  }
  const uid = request.auth.uid;
  const token = request.auth.token || {};
  if (token.role === 'super_admin') return;

  const db = admin.firestore();
  let role = token.role || null;
  let memberRestId = token.restaurantId || null;

  // Prefer authoritative /users/{uid} record over potentially stale custom claims
  const userDoc = await db.collection('users').doc(uid).get();
  if (userDoc.exists) {
    const userData = userDoc.data() || {};
    if (userData.role === 'super_admin') return;
    if (userData.active === false || userData.status === 'suspended') {
      throw new HttpsError('permission-denied', 'Account is inactive or suspended.');
    }
    if (userData.role) role = userData.role;
    if (userData.restaurantId) memberRestId = userData.restaurantId;
  }

  // For custom-token PIN staff, verify staff/{staffId} still exists and is active
  if (token.staffId) {
    const staffSnap = await db.collection('restaurants').doc(restaurantId).collection('staff').doc(String(token.staffId)).get();
    if (!staffSnap.exists || staffSnap.data()?.active === false) {
      throw new HttpsError('permission-denied', 'Staff account is inactive.');
    }
    if (staffSnap.data()?.role) role = staffSnap.data().role;
  }

  if (memberRestId !== restaurantId) {
    const restSnap = await db.collection('restaurants').doc(restaurantId).get();
    if (!restSnap.exists || restSnap.data()?.ownerUid !== uid) {
      throw new HttpsError('permission-denied', 'Not authorized for this restaurant.');
    }
    role = 'owner';
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
    const normalizedAllowed = allowedRoles.includes('admin') && !allowedRoles.includes('owner')
      ? [...allowedRoles, 'owner']
      : allowedRoles;
    if (!normalizedAllowed.includes(role)) {
      throw new HttpsError('permission-denied', 'Insufficient role permissions.');
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FCM: Notify staff when a new online order arrives
// ─────────────────────────────────────────────────────────────────────────────
exports.sendNewOrderNotification = onDocumentCreated('restaurants/{restaurantId}/orders/{orderId}', async (event) => {
    const snapshot = event.data;
    if (!snapshot) return null;
    const order = snapshot.data();

    // Only send notification for incoming online orders
    if (order.type !== 'online') {
      return null;
    }

    const { restaurantId } = event.params;

    try {
      const staffRef = admin.firestore().collection('restaurants').doc(restaurantId).collection('staff');
      const staffSnap = await staffRef.where('active', '==', true).get();

      const tokens = [];
      staffSnap.forEach(doc => {
        const staffData = doc.data();
        if (staffData.fcmTokens && Array.isArray(staffData.fcmTokens)) {
          tokens.push(...staffData.fcmTokens);
        }
      });

      if (tokens.length === 0) {
        console.log('No registered FCM tokens found for staff at restaurant:', restaurantId);
        return null;
      }

      const uniqueTokens = [...new Set(tokens)];

      const response = await admin.messaging().sendEachForMulticast({
        tokens: uniqueTokens,
        notification: {
          title: 'New Online Order!',
          body: `Order for ${order.customerName || 'Customer'} - Total: ${order.total} ${order.currency}`,
        },
        data: {
          orderId: snapshot.id,
          click_action: `/online-orders`
        }
      });

      console.log(`FCM: ${response.successCount} succeeded, ${response.failureCount} failed.`);

      // Clean up invalid/stale tokens
      if (response.failureCount > 0) {
        const tokensToRemove = [];
        response.responses.forEach((resp, idx) => {
          if (!resp.success) {
            const errCode = resp.error.code;
            if (
              errCode === 'messaging/invalid-registration-token' ||
              errCode === 'messaging/registration-token-not-registered'
            ) {
              tokensToRemove.push(uniqueTokens[idx]);
            }
          }
        });

        if (tokensToRemove.length > 0) {
          console.log(`Cleaning up ${tokensToRemove.length} stale tokens.`);
          const batch = admin.firestore().batch();
          staffSnap.forEach(doc => {
            const staffData = doc.data();
            if (staffData.fcmTokens) {
              const updatedTokens = staffData.fcmTokens.filter(t => !tokensToRemove.includes(t));
              if (updatedTokens.length !== staffData.fcmTokens.length) {
                batch.update(doc.ref, { fcmTokens: updatedTokens });
              }
            }
          });
          await batch.commit();
        }
      }
      return null;
    } catch (error) {
      console.error('Error sending order FCM notification:', error);
      return null;
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// Two-Way Status Handshake: Automatically notify aggregator when status changes in POS/KDS
// ─────────────────────────────────────────────────────────────────────────────
exports.syncOrderStatusToAggregator = onDocumentUpdated('restaurants/{restaurantId}/orders/{orderId}', async (event) => {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (!before || !after) return null;

  // Only dispatch for external delivery orders
  if (after.type !== 'online' || !after.source || after.source === 'native') {
    return null;
  }

  // Check if status changed
  if (before.status === after.status) {
    return null;
  }

  const { restaurantId } = event.params;
  const platform = after.source;
  const externalOrderId = after.externalOrderId || after.id;

  try {
    const db = admin.firestore();
    const config = await getPlatformDeliveryConfig(db, restaurantId, platform);

    const callbackRes = await notifyPlatformOrderStatus({
      platform,
      config,
      externalOrderId,
      status: after.status,
      prepTimeMinutes: after.prepDuration ? Math.round(after.prepDuration / 60) : 20,
      reason: after.cancelReason || ''
    });

    console.log(`[2-WAY SYNC] Dispatched ${platform} status ${after.status} for order ${externalOrderId}:`, callbackRes.success);
    return callbackRes;
  } catch (err) {
    console.error(`[2-WAY SYNC ERROR] Failed to dispatch ${platform} status for order ${externalOrderId}:`, err);
    return null;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Webhook: Receive incoming orders from delivery platforms (Uber Eats, Zomato…)
// ─────────────────────────────────────────────────────────────────────────────

// Simple in-memory rate limiting stub (For production, use Cloud Armor or Redis)
const rateLimitCache = new Map();
const RATE_LIMIT_WINDOW_MS = 60000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 30;

exports.handleDeliveryWebhook = onRequest(async (req, res) => {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  
  // Basic Rate Limiting
  const clientLimit = rateLimitCache.get(ip) || { count: 0, startTime: now };
  if (now - clientLimit.startTime > RATE_LIMIT_WINDOW_MS) {
    clientLimit.count = 1;
    clientLimit.startTime = now;
  } else {
    clientLimit.count++;
  }
  rateLimitCache.set(ip, clientLimit);

  if (clientLimit.count > MAX_REQUESTS_PER_WINDOW) {
    console.warn(`Rate limit exceeded for IP: ${ip}`);
    return res.status(429).send('Too Many Requests');
  }

  const { platform, restaurantId } = req.query;

  if (!platform || !restaurantId) {
    console.error('Webhook missing platform or restaurantId');
    return res.status(400).send('Bad Request: Missing platform or restaurantId');
  }

  try {
    const db = admin.firestore();
    const restDoc = await db.collection('restaurants').doc(restaurantId).get();

    if (!restDoc.exists) {
      console.error(`Restaurant ${restaurantId} not found`);
      return res.status(404).send('Restaurant Not Found');
    }

    const restData = restDoc.data() || {};
    const platformConfig = await getPlatformDeliveryConfig(db, restaurantId, platform);

    if (!platformConfig.enabled) {
      console.error(`Integration for platform ${platform} is disabled`);
      return res.status(400).send('Integration Disabled');
    }

    // Load Adapter
    let adapter;
    try {
      adapter = require(`./webhooks/${platform}Adapter`);
    } catch (e) {
      console.error(`Adapter not found for platform: ${platform}`, e);
      return res.status(400).send('Unsupported Platform');
    }

    // Validate Signature/Auth — NEVER bypass in production
    let isValid = false;
    let timestamp = req.headers['x-uber-webhook-timestamp'] || Date.now(); // Platform specific timestamp logic
    
    // Replay Attack Protection (check if timestamp is within 5 minutes)
    const MAX_AGE_MS = 5 * 60 * 1000;
    if (Math.abs(Date.now() - timestamp) > MAX_AGE_MS) {
        console.warn(`Webhook request is too old (possible replay attack) for platform: ${platform}`);
        return res.status(401).send('Unauthorized: Request Expired');
    }

    if (platform === 'ubereats') {
      const signature = req.headers['x-uber-signature'];
      const rawBody = req.rawBody || JSON.stringify(req.body);
      isValid = adapter.verifySignature(rawBody, signature, platformConfig.clientSecret);
    } else {
      isValid = adapter.verifySignature(req.headers, platformConfig.apiKey);
    }

    if (!isValid) {
      console.warn(`Unauthorized webhook signature for platform: ${platform}`);
      return res.status(401).send('Unauthorized: Invalid Signature');
    }

    // Check if platform is paused
    const settingsDoc = await db.collection('restaurants').doc(restaurantId)
      .collection('deliverySettings').doc(platform).get();

    if (settingsDoc.exists) {
      const settingsData = settingsDoc.data();
      if (settingsData.paused) {
        let isPaused = true;
        if (settingsData.pauseUntil) {
          const pauseUntilDate = settingsData.pauseUntil.toDate
            ? settingsData.pauseUntil.toDate()
            : new Date(settingsData.pauseUntil);
          if (pauseUntilDate <= new Date()) {
            isPaused = false;
          }
        }
        if (isPaused) {
          console.warn(`Webhook for ${platform} rejected — channel paused. Reason: ${settingsData.pauseReason || 'None'}`);
          return res.status(503).send(`Service Temporarily Unavailable: Channel ${platform} is paused.`);
        }
      }
    }

    // Normalize order
    const normalizedOrder = adapter.normalize(req.body);

    // Apply restaurant-configured commission rate if present (overrides adapter default)
    const configuredCommission = restData.deliverySettings?.commissions?.[platform];
    if (typeof configuredCommission === 'number' && !isNaN(configuredCommission)) {
      normalizedOrder.platformCommission = configuredCommission;
    }

    // Set auto-accept state
    const autoAccept = restData.deliverySettings?.autoAccept ?? false;
    if (autoAccept) {
      normalizedOrder.status = 'accepted';
      normalizedOrder.requiresAcceptance = false;
    } else {
      normalizedOrder.status = 'pending';
      normalizedOrder.requiresAcceptance = true;
    }

    // Idempotency / Deduplication check: Avoid duplicate order ingestion on network retries
    const orderRef = db.collection('restaurants').doc(restaurantId).collection('orders');
    if (normalizedOrder.externalOrderId) {
      const existingSnap = await orderRef
        .where('externalOrderId', '==', normalizedOrder.externalOrderId)
        .limit(1)
        .get();

      if (!existingSnap.empty) {
        const existingDoc = existingSnap.docs[0];
        console.log(`[IDEMPOTENT] Duplicate webhook delivery skipped for ${platform} order ${normalizedOrder.externalOrderId} (existing doc ${existingDoc.id})`);
        if (platform === 'ubereats') {
          return res.status(200).json({ status: 'ok', order_id: normalizedOrder.externalOrderId, duplicate: true });
        }
        return res.status(200).send('Order Already Processed');
      }
    }

    const savedDoc = await orderRef.add(normalizedOrder);

    // Two-way auto-accept handshake: notify the aggregator immediately when autoAccept is enabled
    if (autoAccept && normalizedOrder.externalOrderId) {
      try {
        await notifyPlatformOrderStatus({
          platform,
          config: platformConfig,
          externalOrderId: normalizedOrder.externalOrderId,
          status: 'accepted',
          prepTimeMinutes: Number(restData.deliverySettings?.defaultPrepMinutes) || 20
        });
      } catch (cbErr) {
        console.warn(`[AUTO-ACCEPT] Callback failed for ${platform} order ${normalizedOrder.externalOrderId}:`, cbErr?.message);
      }
    }

    console.log(`Processed ${platform} order ${normalizedOrder.externalOrderId} -> docId ${savedDoc.id}`);

    if (platform === 'ubereats') {
      return res.status(200).json({ status: 'ok', order_id: normalizedOrder.externalOrderId });
    }
    return res.status(200).send('Order Processed');
  } catch (error) {
    console.error(`Error processing delivery webhook for platform ${platform}:`, error);
    return res.status(500).send('Internal Server Error');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// HTTP: Menu sync + order accept/reject — SECURED with Firebase Auth token
// ─────────────────────────────────────────────────────────────────────────────
exports.syncDeliveryMenu = onRequest(async (req, res) => {
  // Require valid Firebase Auth Bearer token
  const decodedToken = await verifyAuthToken(req, res);
  if (!decodedToken) return;

  const { restaurantId, platform, action, orderId } = req.query;
  if (!restaurantId) {
    return res.status(400).send('Missing restaurantId');
  }

  // Handle order accept/reject actions from the POS frontend
  if (action) {
    if (!platform || !orderId) {
      return res.status(400).send('Missing platform or orderId for order action');
    }
    try {
      console.log(`[ORDER ACTION] ${action} for ${platform} order ${orderId} at ${restaurantId} by uid=${decodedToken.uid}`);
      const config = await getPlatformDeliveryConfig(admin.firestore(), restaurantId, platform);
      
      const callbackRes = await notifyPlatformOrderStatus({
        platform,
        config,
        externalOrderId: orderId,
        status: action === 'accept' ? 'accepted' : 'cancelled',
        prepTimeMinutes: req.query.prepTime || 20,
        reason: req.query.reason || ''
      });

      return res.status(200).json({
        success: true,
        action,
        platform,
        orderId,
        callback: callbackRes
      });
    } catch (err) {
      console.error(`Error notifying ${platform} of order ${action}:`, err);
      return res.status(500).send(err.message);
    }
  }

  // Manual menu sync
  try {
    const { syncAllEnabledPlatforms } = require('./menu/syncMenu');
    const result = await syncAllEnabledPlatforms(restaurantId, platform || null);
    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).send(err.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Delivery Platform Configuration Helper (Secure Subcollection First)
// ─────────────────────────────────────────────────────────────────────────────
async function getPlatformDeliveryConfig(db, restaurantId, platform) {
  try {
    const secureDoc = await db.collection('restaurants').doc(restaurantId).collection('deliverySettings').doc(platform).get();
    if (secureDoc.exists) {
      return secureDoc.data();
    }
  } catch (err) {
    console.warn(`[getPlatformDeliveryConfig] Could not read deliverySettings for ${platform}:`, err.message);
  }
  const restDoc = await db.collection('restaurants').doc(restaurantId).get();
  return restDoc.exists ? (restDoc.data().deliveryIntegrations?.[platform] || {}) : {};
}

// ─────────────────────────────────────────────────────────────────────────────
// Auth: Validate Staff PIN with Persistent Brute-Force Rate Limiting
// ─────────────────────────────────────────────────────────────────────────────
const pinAttemptCache = new Map();
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes lockout window

exports.validatePin = onCall(async (request) => {
  const { restaurantId, pin, purpose = 'login' } = request.data || {};
  const cleanPurpose = purpose === 'manager_override' ? 'manager_override' : 'login';
  
  if (!restaurantId || !pin) {
    throw new HttpsError('invalid-argument', 'Missing restaurantId or pin');
  }

  const rawReq = request.rawRequest;
  const clientIp = rawReq?.ip || rawReq?.headers?.['x-forwarded-for'] || 'client';
  const cleanRestId = String(restaurantId).trim();
  const rateLimitKey = `${clientIp}_${cleanRestId}_${cleanPurpose}`;
  const now = Date.now();

  const sanitizeStaffPayload = (id, data = {}) => ({
    id,
    name: data.name || 'Staff',
    role: data.role || 'cashier',
    active: data.active !== false,
    ...(data.email ? { email: data.email } : {}),
    ...(data.phone ? { phone: data.phone } : {}),
    ...(data.avatar ? { avatar: data.avatar } : {}),
    ...(data.department ? { department: data.department } : {}),
    ...(data.station ? { station: data.station } : {}),
    ...(data.title ? { title: data.title } : {}),
    ...(Array.isArray(data.permissions) ? { permissions: data.permissions } : {}),
  });

  try {
    const db = admin.firestore();
    let actualRestId = cleanRestId;

    // Resolve Restaurant ID: exact doc ID, customId, slug (case-insensitive), phone, or name
    const lowerRestId = cleanRestId.toLowerCase();
    let restDoc = await db.collection('restaurants').doc(actualRestId).get();
    if (!restDoc.exists) {
      const restQuery = await db.collection('restaurants').where('customId', 'in', [cleanRestId, lowerRestId]).get();
      if (!restQuery.empty) {
        restDoc = restQuery.docs[0];
        actualRestId = restDoc.id;
      }
    }
    if (!restDoc.exists) {
      const slugQuery = await db.collection('restaurants').where('slug', 'in', [cleanRestId, lowerRestId]).get();
      if (!slugQuery.empty) {
        restDoc = slugQuery.docs[0];
        actualRestId = restDoc.id;
      }
    }
    if (!restDoc.exists) {
      const digits = cleanRestId.replace(/\D/g, '');
      if (digits.length >= 6) {
        const phoneCandidates = [digits];
        if (digits.length > 10) phoneCandidates.push(digits.slice(-10));
        if (digits.length === 10) phoneCandidates.push(`+91${digits}`, `91${digits}`);
        const phoneQuery = await db.collection('restaurants').where('phone', 'in', phoneCandidates).get();
        if (!phoneQuery.empty) {
          restDoc = phoneQuery.docs[0];
          actualRestId = restDoc.id;
        }
      }
    }
    if (!restDoc.exists) {
      const nameQuery = await db.collection('restaurants').where('name', '==', cleanRestId).get();
      if (!nameQuery.empty) {
        restDoc = nameQuery.docs[0];
        actualRestId = restDoc.id;
      } else {
        const cleanNorm = lowerRestId.replace(/[^a-z0-9]/g, '');
        if (cleanNorm) {
          const allRests = await db.collection('restaurants').get();
          for (const d of allRests.docs) {
            const dData = d.data() || {};
            const dName = String(dData.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const dSlug = String(dData.slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const dCustom = String(dData.customId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            if (dName === cleanNorm || dSlug === cleanNorm || dCustom === cleanNorm) {
              restDoc = d;
              actualRestId = d.id;
              break;
            }
          }
        }
      }
    }
    if (!restDoc.exists) {
      throw new HttpsError('not-found', `Restaurant "${cleanRestId}" not found.`);
    }
    const restStatus = restDoc.data().status;
    if (restStatus === 'suspended') {
      throw new HttpsError('permission-denied', 'Restaurant account has been suspended');
    }
    if (restStatus && restStatus !== 'approved' && restStatus !== 'active') {
      throw new HttpsError('permission-denied', 'Restaurant is pending approval or suspended');
    }

    // Rate limiter reference: persistent in Firestore to survive cold starts and serverless instances
    // Separate bucket for manager_override so low-privilege waiter logins cannot reset override attempts
    const sanitizedIp = String(clientIp).replace(/[^a-zA-Z0-9_-]/g, '_');
    const attemptDocId = cleanPurpose === 'manager_override' ? `${sanitizedIp}__override` : sanitizedIp;
    const attemptDocRef = db.collection('restaurants').doc(actualRestId).collection('_pin_attempts').doc(attemptDocId);

    let attempts = pinAttemptCache.get(rateLimitKey);
    if (!attempts) {
      try {
        const attemptSnap = await attemptDocRef.get();
        if (attemptSnap.exists) {
          attempts = attemptSnap.data();
          pinAttemptCache.set(rateLimitKey, attempts);
        }
      } catch (e) {
        console.warn('[validatePin] Could not read persistent pin attempts:', e.message);
      }
    }
    if (!attempts) {
      attempts = { count: 0, firstAttempt: now, lockedUntil: 0 };
    }

    // Check lockout status
    if (attempts.lockedUntil > now) {
      const minutesLeft = Math.ceil((attempts.lockedUntil - now) / 60000);
      throw new HttpsError(
        'resource-exhausted',
        `Too many failed PIN attempts. Terminal temporarily locked. Please try again in ${minutesLeft} minute${minutesLeft > 1 ? 's' : ''}.`
      );
    }

    // Lookup staff by PIN (checks secure staff_auth first, then staff_credentials, then legacy staff)
    // Always re-verify authoritative staff/{staffId} doc so stale staff_auth cannot grant access
    const cleanPin = String(pin).trim();
    let staffDocId = null;
    let staffData = null;

    const authSnap = await db.collection('restaurants').doc(actualRestId).collection('staff_auth').doc(cleanPin).get();
    if (authSnap.exists) {
      const d = authSnap.data() || {};
      if (d.active !== false) {
        const candidateId = d.staffId || authSnap.id;
        const sSnap = await db.collection('restaurants').doc(actualRestId).collection('staff').doc(candidateId).get();
        if (sSnap.exists && sSnap.data()?.active !== false) {
          staffDocId = candidateId;
          staffData = sanitizeStaffPayload(staffDocId, sSnap.data());
        }
      }
      // Do NOT fall through to staff_credentials/legacy when staff_auth explicitly exists as inactive/stale
    } else {
      const credQuery = await db.collection('restaurants').doc(actualRestId).collection('staff_credentials')
        .where('pin', '==', cleanPin)
        .get();
      if (!credQuery.empty) {
        const candidateId = credQuery.docs[0].id;
        const sSnap = await db.collection('restaurants').doc(actualRestId).collection('staff').doc(candidateId).get();
        if (sSnap.exists && sSnap.data()?.active !== false) {
          staffDocId = candidateId;
          staffData = sanitizeStaffPayload(staffDocId, sSnap.data());
        }
      } else {
        const legacyQuery = await db.collection('restaurants').doc(actualRestId).collection('staff')
          .where('pin', '==', cleanPin)
          .where('active', '==', true)
          .get();
        if (!legacyQuery.empty) {
          staffDocId = legacyQuery.docs[0].id;
          staffData = sanitizeStaffPayload(staffDocId, legacyQuery.docs[0].data());
        }
      }
    }

    if (!staffData) {
      // Record failed attempt
      attempts.count += 1;
      if (now - attempts.firstAttempt > PIN_LOCKOUT_MS) {
        attempts.count = 1;
        attempts.firstAttempt = now;
      }
      if (attempts.count >= PIN_MAX_ATTEMPTS) {
        attempts.lockedUntil = now + PIN_LOCKOUT_MS;
      }
      pinAttemptCache.set(rateLimitKey, attempts);
      await attemptDocRef.set({
        ...attempts,
        lastAttempt: now
      }).catch(err => console.warn('[validatePin] Could not persist pin attempt:', err.message));

      const remaining = Math.max(0, PIN_MAX_ATTEMPTS - attempts.count);
      const alertMsg = attempts.lockedUntil > now
        ? 'Too many failed PIN attempts. Terminal locked for 15 minutes.'
        : `Invalid PIN. ${remaining} attempt${remaining !== 1 ? 's' : ''} remaining before lockout.`;
      
      throw new HttpsError('unauthenticated', alertMsg);
    }

    // PIN is valid: clear failed attempts
    pinAttemptCache.delete(rateLimitKey);
    attemptDocRef.delete().catch(() => {});

    // Create a custom token with scoped restaurant and role claims
    // Prefix UID by restaurantId so identical staff doc IDs across restaurants never collide in Firebase Auth
    const uid = `pin_${actualRestId}_${staffDocId}`;
    const additionalClaims = {
      role: staffData.role,
      restaurantId: actualRestId,
      staffId: staffDocId,
      isPinLogin: true
    };
    
    const customToken = await admin.auth().createCustomToken(uid, additionalClaims);

    return { 
      token: customToken, 
      staff: staffData,
      restaurantId: actualRestId
    };

  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }
    console.error('Error in validatePin:', error);
    throw new HttpsError('internal', 'Internal server error during PIN validation');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Auth Claims Sync: Keep role & restaurantId custom claims synced with /users
// ─────────────────────────────────────────────────────────────────────────────
exports.syncUserCustomClaims = onDocumentWritten('users/{userId}', async (event) => {
  const { userId } = event.params;
  const after = event.data?.after;
  try {
    if (!after?.exists) {
      await admin.auth().setCustomUserClaims(userId, null);
      await admin.auth().revokeRefreshTokens(userId).catch(() => {});
      return null;
    }
    const data = after.data() || {};
    const prevData = event.data?.before?.data() || {};
    const claims = {};
    if (data.role) claims.role = String(data.role);
    if (data.restaurantId) claims.restaurantId = String(data.restaurantId);
    await admin.auth().setCustomUserClaims(userId, Object.keys(claims).length ? claims : null);
    if (data.active === false || data.status === 'suspended' || (prevData.role && prevData.role !== data.role)) {
      await admin.auth().revokeRefreshTokens(userId).catch(() => {});
    }
    return null;
  } catch (err) {
    console.warn(`[syncUserCustomClaims] Failed for ${userId}:`, err?.message);
    return null;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Email Notification: Notify Admin when someone registers / requests free trial
// ─────────────────────────────────────────────────────────────────────────────
const nodemailer = require('nodemailer');

exports.sendNewTrialRequestNotification = onDocumentCreated('restaurants/{restaurantId}', async (event) => {
  const snapshot = event.data;
  if (!snapshot) return null;
  const restData = snapshot.data();
  const { restaurantId } = event.params;

  try {
    const db = admin.firestore();
    let ownerName = 'N/A';
    let ownerEmail = 'N/A';

    if (restData.ownerUid) {
      const userSnap = await db.collection('users').doc(restData.ownerUid).get();
      if (userSnap.exists) {
        const userData = userSnap.data();
        ownerName = userData.name || ownerName;
        ownerEmail = userData.email || ownerEmail;
      }
    }

    const adminEmail = process.env.ADMIN_NOTIFY_EMAIL || 'smanpk@gmail.com';
    const gmailUser = process.env.GMAIL_USER || adminEmail;
    const gmailPass = process.env.GMAIL_APP_PASS || process.env.GMAIL_PASS;

    if (!gmailPass) {
      console.warn(
        '⚠️ GMAIL_APP_PASS is not set in environment variables. Email notification skipped for new trial request:',
        { restaurantId, restaurantName: restData.name, ownerEmail }
      );
      return null;
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: gmailUser,
        pass: gmailPass.replace(/\s+/g, ''),
      },
    });

    const restName = restData.name || 'Untitled Restaurant';
    const phone = restData.phone || 'Not provided';
    const address = restData.address || 'Not provided';
    const currency = restData.currency || 'USD';
    const status = restData.status || 'pending';
    const createdAt = new Date().toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC';

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding: 28px 24px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.02em;">🎉 New Free Trial Request!</h1>
          <p style="color: #94a3b8; margin: 6px 0 0 0; font-size: 14px;">A new restaurant owner just signed up for DineOS</p>
        </div>
        
        <div style="padding: 24px;">
          <div style="background: #f8fafc; border-radius: 8px; border: 1px solid #e2e8f0; padding: 18px; margin-bottom: 20px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600; width: 130px;">Restaurant Name</td>
                <td style="padding: 6px 0; color: #0f172a; font-size: 15px; font-weight: 700;">${restName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Owner Name</td>
                <td style="padding: 6px 0; color: #0f172a; font-size: 14px; font-weight: 600;">${ownerName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Email Address</td>
                <td style="padding: 6px 0;"><a href="mailto:${ownerEmail}" style="color: #2563eb; text-decoration: none; font-size: 14px; font-weight: 600;">${ownerEmail}</a></td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Phone Number</td>
                <td style="padding: 6px 0;"><a href="tel:${phone}" style="color: #0f172a; text-decoration: none; font-size: 14px;">${phone}</a></td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Location / Address</td>
                <td style="padding: 6px 0; color: #0f172a; font-size: 14px;">${address}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Currency</td>
                <td style="padding: 6px 0; color: #0f172a; font-size: 14px; font-weight: 600;">${currency}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Status</td>
                <td style="padding: 6px 0;"><span style="background: #fef3c7; color: #b45309; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 700; text-transform: uppercase;">${status}</span></td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Restaurant ID</td>
                <td style="padding: 6px 0; color: #64748b; font-size: 12px; font-family: monospace;">${restaurantId}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px; font-weight: 600;">Submitted At</td>
                <td style="padding: 6px 0; color: #64748b; font-size: 13px;">${createdAt}</td>
              </tr>
            </table>
          </div>

          <div style="text-align: center; margin-top: 24px;">
            <a href="mailto:${ownerEmail}?subject=Welcome%20to%20DineOS%20-%20Free%20Trial%20Access" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; font-size: 14px;">
              ✉️ Reply to ${ownerName}
            </a>
          </div>
        </div>

        <div style="background-color: #f1f5f9; padding: 14px 24px; text-align: center; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b;">
          DineOS Automated Notification System · Sent to ${adminEmail}
        </div>
      </div>
    `;

    const mailOptions = {
      from: `"DineOS Alerts" <${gmailUser}>`,
      to: adminEmail,
      subject: `🚨 New Free Trial Request: ${restName} (${ownerName})`,
      text: `New Free Trial Request!\n\nRestaurant: ${restName}\nOwner: ${ownerName}\nEmail: ${ownerEmail}\nPhone: ${phone}\nAddress: ${address}\nCurrency: ${currency}\nRestaurant ID: ${restaurantId}\nSubmitted At: ${createdAt}`,
      html: htmlContent,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`✅ Trial request email sent successfully to ${adminEmail}:`, info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('❌ Error sending trial request email notification:', error);
    return null;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Email Notification: Daily Sales Report (Gmail App Password SMTP)
// ─────────────────────────────────────────────────────────────────────────────
exports.sendDailySalesReportEmail = onCall(async (request) => {
  const { restaurantId } = request.data || {};
  if (!restaurantId) {
    throw new HttpsError('invalid-argument', 'restaurantId is required');
  }
  await assertRestaurantAuth(request, restaurantId, ['admin', 'manager', 'owner']);

  const db = admin.firestore();
  const restDoc = await db.collection('restaurants').doc(restaurantId).get();
  if (!restDoc.exists) {
    throw new HttpsError('not-found', 'Restaurant not found');
  }

  const restData = restDoc.data();
  const recipientEmail = restData.adminNotificationEmail || restData.email;
  if (!recipientEmail) {
    throw new HttpsError('failed-precondition', 'No recipient email configured in settings');
  }

  const senderEmail = restData.reportSenderEmail || process.env.GMAIL_USER || 'smanpk@gmail.com';
  let appPassword = null;
  try {
    const secretSnap = await db.collection('restaurants').doc(restaurantId).collection('secrets').doc('credentials').get();
    if (secretSnap.exists) {
      appPassword = secretSnap.data().reportGmailAppPassword;
    }
  } catch (secErr) {
    console.warn('Could not read secure credentials subcollection:', secErr?.message);
  }
  appPassword = appPassword || process.env.GMAIL_APP_PASS || process.env.GMAIL_PASS;

  if (!appPassword) {
    throw new HttpsError('failed-precondition', 'No Gmail App Password configured in restaurant settings or environment');
  }

  // Calculate today's sales (include completed, billed, and voided orders)
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const ordersSnap = await db.collection('restaurants').doc(restaurantId).collection('orders')
    .where('createdAt', '>=', todayStart)
    .get();

  let orderCount = 0;
  let grossSales = 0;
  let discountTotal = 0;
  let promoDiscountTotal = 0;
  let manualDiscountTotal = 0;
  let pointsDiscountTotal = 0;
  let compCount = 0;
  let compTotal = 0;
  let discountedOrderCount = 0;
  let taxTotal = 0;
  let tipTotal = 0;
  let totalRevenue = 0;
  let voidCount = 0;
  let voidAmount = 0;
  const payments = {
    cash: { count: 0, amount: 0 },
    card: { count: 0, amount: 0 },
    upi: { count: 0, amount: 0 },
    other: { count: 0, amount: 0 },
  };
  const types = {
    dineIn: { count: 0, amount: 0 },
    takeaway: { count: 0, amount: 0 },
    delivery: { count: 0, amount: 0 },
  };
  const itemCountMap = {};

  ordersSnap.forEach(d => {
    const o = d.data();
    const status = String(o.status || '').toLowerCase();
    const val = Number(o.total) || 0;

    if (status === 'cancelled' || status === 'voided' || status === 'void') {
      voidCount += 1;
      voidAmount += val;
      return;
    }

    if (status !== 'billed' && status !== 'completed') return;

    const isUnpaid = o.paymentStatus === 'unpaid' || String(o.paymentMethod || '').toLowerCase() === 'unpaid';
    if (isUnpaid && o.paid !== true && !o.isComplimentary) return;

    orderCount += 1;
    const tax = Number(o.taxAmount ?? o.taxTotal) || 0;
    const rawDiscount = Number(o.discountAmount ?? o.discount) || 0;
    const promoDiscount = Number(o.appliedOffer?.discountAmount ?? o.promoDiscount) || 0;
    const pointsDiscount = Number(o.pointsDiscount) || 0;
    const isComp = Boolean(o.isComplimentary);
    const tip = Number(o.tipAmount) || 0;
    const subtotal = Number(o.subtotal) || Math.max(0, val - tax - tip + rawDiscount + pointsDiscount);

    let discount = 0;
    if (isComp) {
      const compAmt = Math.max(rawDiscount, subtotal);
      compCount += 1;
      compTotal += compAmt;
      pointsDiscountTotal += pointsDiscount;
      discount = compAmt + pointsDiscount;
    } else {
      const manualDiscount = Math.max(0, rawDiscount - promoDiscount);
      promoDiscountTotal += promoDiscount;
      manualDiscountTotal += manualDiscount;
      pointsDiscountTotal += pointsDiscount;
      discount = rawDiscount + pointsDiscount;
    }
    if (discount > 0) discountedOrderCount += 1;

    grossSales += subtotal;
    discountTotal += discount;
    taxTotal += tax;
    tipTotal += tip;
    totalRevenue += val;

    const oType = String(o.type || 'dine-in').toLowerCase();
    if (oType === 'takeaway' || oType === 'pickup' || oType === 'counter') {
      types.takeaway.count += 1;
      types.takeaway.amount += val;
    } else if (oType === 'delivery') {
      types.delivery.count += 1;
      types.delivery.amount += val;
    } else {
      types.dineIn.count += 1;
      types.dineIn.amount += val;
    }

    const bucketFor = (rawMethod) => {
      const m = String(rawMethod || 'cash').toLowerCase();
      if (m === 'cash') return 'cash';
      if (m === 'card' || m === 'terminal') return 'card';
      if (m === 'upi') return 'upi';
      return 'other';
    };

    if (Array.isArray(o.splitPayments) && o.splitPayments.length > 0) {
      o.splitPayments.forEach(sp => {
        const bucket = bucketFor(sp?.method || 'other');
        payments[bucket].count += 1;
        payments[bucket].amount += Number(sp?.amount) || 0;
      });
    } else {
      const bucket = bucketFor(o.paymentMethod);
      payments[bucket].count += 1;
      payments[bucket].amount += val;
    }

    (o.items || []).forEach(item => {
      itemCountMap[item.name] = (itemCountMap[item.name] || 0) + (item.qty || 1);
    });
  });

  const netSalesPreTax = Math.max(0, grossSales - discountTotal);
  const topItems = Object.entries(itemCountMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: senderEmail,
      pass: appPassword.replace(/\s+/g, ''),
    },
  });

  const currency = restData.currency || 'INR';
  const restName = restData.name || 'Restaurant';
  const fmt = (n) => `${currency} ${(Number(n) || 0).toFixed(2)}`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
      <div style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding: 20px; border-radius: 8px; color: #ffffff; text-align: center; margin-bottom: 20px;">
        <h2 style="margin: 0; font-size: 20px;">📊 Daily Sales Report</h2>
        <p style="margin: 4px 0 0 0; color: #94a3b8; font-size: 13px;">${restName} · ${new Date().toLocaleDateString()}</p>
      </div>

      <div style="background: #f8fafc; padding: 18px; border-radius: 8px; border: 1px solid #e2e8f0; margin-bottom: 20px;">
        <span style="font-size: 12px; color: #64748b; text-transform: uppercase; font-weight: 700;">Total Collected</span>
        <div style="font-size: 28px; font-weight: 800; color: #16a34a; margin: 4px 0;">${fmt(totalRevenue)}</div>
        <div style="font-size: 13px; color: #475569;">Total Orders Settled: <strong>${orderCount}</strong></div>
      </div>

      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 14px;">
        <tr style="border-bottom: 2px solid #e2e8f0; text-align: left;">
          <th style="padding: 8px 0; color: #64748b;">Sales Summary</th>
          <th style="padding: 8px 0; text-align: right; color: #64748b;">Amount</th>
        </tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Gross Sales</td><td style="text-align: right; font-weight: 600;">${fmt(grossSales)}</td></tr>
        ${discountTotal > 0 ? `
          <tr style="border-bottom: 1px solid #f1f5f9; color: #dc2626;"><td style="padding: 8px 0;">Discounts (${discountedOrderCount})</td><td style="text-align: right; font-weight: 600;">-${fmt(discountTotal)}</td></tr>
          ${promoDiscountTotal > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9; color: #64748b; font-size: 13px;"><td style="padding: 6px 0 6px 14px;">Promo / Offers</td><td style="text-align: right;">-${fmt(promoDiscountTotal)}</td></tr>` : ''}
          ${manualDiscountTotal > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9; color: #64748b; font-size: 13px;"><td style="padding: 6px 0 6px 14px;">Manual Discount</td><td style="text-align: right;">-${fmt(manualDiscountTotal)}</td></tr>` : ''}
          ${pointsDiscountTotal > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9; color: #64748b; font-size: 13px;"><td style="padding: 6px 0 6px 14px;">Loyalty Points</td><td style="text-align: right;">-${fmt(pointsDiscountTotal)}</td></tr>` : ''}
          ${compTotal > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9; color: #64748b; font-size: 13px;"><td style="padding: 6px 0 6px 14px;">Comps (${compCount})</td><td style="text-align: right;">-${fmt(compTotal)}</td></tr>` : ''}
          <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Net Sales (Pre-Tax)</td><td style="text-align: right; font-weight: 600;">${fmt(netSalesPreTax)}</td></tr>
        ` : ''}
        ${taxTotal > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Tax Collected</td><td style="text-align: right; font-weight: 600;">${fmt(taxTotal)}</td></tr>` : ''}
        ${tipTotal > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Tips</td><td style="text-align: right; font-weight: 600;">${fmt(tipTotal)}</td></tr>` : ''}
        ${voidCount > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9; color: #b45309;"><td style="padding: 8px 0;">Voided / Cancelled (${voidCount})</td><td style="text-align: right; font-weight: 600;">${fmt(voidAmount)}</td></tr>` : ''}
      </table>

      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 14px;">
        <tr style="border-bottom: 2px solid #e2e8f0; text-align: left;">
          <th style="padding: 8px 0; color: #64748b;">Payment Method</th>
          <th style="padding: 8px 0; text-align: right; color: #64748b;">Amount</th>
        </tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">💵 Cash (${payments.cash.count})</td><td style="text-align: right; font-weight: 600;">${fmt(payments.cash.amount)}</td></tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">💳 Card / Terminal (${payments.card.count})</td><td style="text-align: right; font-weight: 600;">${fmt(payments.card.amount)}</td></tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">📱 UPI / Digital (${payments.upi.count})</td><td style="text-align: right; font-weight: 600;">${fmt(payments.upi.amount)}</td></tr>
        ${payments.other.count > 0 ? `<tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Other (${payments.other.count})</td><td style="text-align: right; font-weight: 600;">${fmt(payments.other.amount)}</td></tr>` : ''}
      </table>

      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 14px;">
        <tr style="border-bottom: 2px solid #e2e8f0; text-align: left;">
          <th style="padding: 8px 0; color: #64748b;">Order Channels</th>
          <th style="padding: 8px 0; text-align: right; color: #64748b;">Amount</th>
        </tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Dine-In (${types.dineIn.count})</td><td style="text-align: right; font-weight: 600;">${fmt(types.dineIn.amount)}</td></tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Takeaway (${types.takeaway.count})</td><td style="text-align: right; font-weight: 600;">${fmt(types.takeaway.amount)}</td></tr>
        <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 0;">Delivery (${types.delivery.count})</td><td style="text-align: right; font-weight: 600;">${fmt(types.delivery.amount)}</td></tr>
      </table>

      ${topItems.length > 0 ? `
        <h4 style="margin: 0 0 8px 0; font-size: 14px; color: #1e293b;">Top 5 Selling Items</h4>
        <ul style="padding-left: 20px; margin: 0 0 20px 0; font-size: 13px; color: #475569;">
          ${topItems.map(([name, qty]) => `<li style="padding: 2px 0;"><strong>${name}</strong>: ×${qty} ordered</li>`).join('')}
        </ul>
      ` : ''}

      <div style="border-top: 1px solid #e2e8f0; padding-top: 12px; font-size: 11px; color: #94a3b8; text-align: center;">
        Automated Daily Report dispatched from Kiwi/RUPOS POS System
      </div>
    </div>
  `;

  await transporter.sendMail({
    from: `"${restName} Daily Reports" <${senderEmail}>`,
    to: recipientEmail,
    subject: `📈 Daily Sales Report for ${restName} (${new Date().toLocaleDateString()})`,
    html,
  });

  return { success: true, ordersCount: orderCount, totalRevenue, grossSales, discountTotal, taxTotal, tipTotal, voidCount };
});

// ─────────────────────────────────────────────────────────────────────────────
// Stripe Terminal: Generate Connection Token for WisePOS E / S700 Smart Readers
// ─────────────────────────────────────────────────────────────────────────────
exports.createTerminalConnectionToken = onCall(async (request) => {
  const { restaurantId } = request.data || {};
  if (!restaurantId) {
    throw new HttpsError('invalid-argument', 'restaurantId is required');
  }
  await assertRestaurantAuth(request, restaurantId);

  try {
    let stripeSecretKey = null;
    const secretSnap = await admin.firestore().collection('restaurants').doc(restaurantId).collection('secrets').doc('credentials').get();
    if (secretSnap.exists) {
      stripeSecretKey = secretSnap.data()?.stripeSecretKey || null;
    }
    stripeSecretKey = stripeSecretKey || process.env.STRIPE_SECRET_KEY;

    if (!stripeSecretKey) {
      return {
        secret: `simulated_connection_token_${Date.now()}`,
        isSimulated: true
      };
    }

    const stripe = require('stripe')(stripeSecretKey);
    const connectionToken = await stripe.terminal.connectionTokens.create();
    return {
      secret: connectionToken.secret,
      isSimulated: false
    };
  } catch (err) {
    console.error('[createTerminalConnectionToken] Error:', err.message);
    throw new HttpsError('internal', err.message);
  }
});
