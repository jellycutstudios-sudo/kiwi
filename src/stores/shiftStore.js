import { create } from 'zustand';
import {
  collection, addDoc, updateDoc, doc, getDocs, serverTimestamp, onSnapshot, query, where, limit, increment, arrayUnion
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuthStore } from './authStore';
import { useSandboxStore } from './sandboxStore';
import { getOrderTimestampMs, isAfterTransactionReset } from '../utils/timezoneUtils';

const getInitialShift = () => {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('dineos_active_shift');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const saveShiftLocally = (shift) => {
  try {
    if (typeof localStorage !== 'undefined') {
      if (shift) {
        localStorage.setItem('dineos_active_shift', JSON.stringify(shift));
      } else {
        localStorage.removeItem('dineos_active_shift');
      }
    }
  } catch {}
};

export const getLastKeptFloat = (restaurantId) => {
  if (typeof localStorage === 'undefined' || !restaurantId) return 0;
  try {
    const val = parseFloat(localStorage.getItem(`dineos_last_kept_float_${restaurantId}`));
    return !isNaN(val) && val >= 0 ? val : 0;
  } catch {
    return 0;
  }
};

const saveLastKeptFloat = (restaurantId, amount) => {
  if (typeof localStorage === 'undefined' || !restaurantId) return;
  try {
    const num = Math.max(0, parseFloat(amount) || 0);
    localStorage.setItem(`dineos_last_kept_float_${restaurantId}`, String(num));
  } catch {}
};

let _openingShiftPromise = null;

const ONLINE_AGGREGATOR_METHODS = new Set([
  'zomato', 'swiggy', 'ubereats', 'talabat', 'snoonu', 'rafeeq', 'jahez', 'deliveroo', 'aggregator', 'online'
]);

export const isOnlineAggregatorMethod = (method) =>
  ONLINE_AGGREGATOR_METHODS.has(String(method || '').toLowerCase());

/**
 * Classify a sale's payment amounts into Cash, Card, UPI, and Online Aggregator buckets.
 * Aggregators never increment physical cash drawer expectedCash.
 */
function classifySaleBuckets(saleData) {
  const { total = 0, method = 'cash', splitPayments = [] } = saleData || {};
  const numTotal = Math.round((Number(total) || 0) * 100) / 100;
  if (numTotal <= 0 || method === 'unpaid' || method === 'khata' || method === 'complimentary') return null;

  let cashAmt = 0;
  let cashCount = 0;
  let cardAmt = 0;
  let cardCount = 0;
  let upiAmt = 0;
  let upiCount = 0;
  let onlineAmt = 0;
  let onlineCount = 0;

  const addLeg = (m, amt) => {
    const normalized = String(m || 'cash').toLowerCase();
    if (normalized === 'cash') {
      cashAmt += amt;
      cashCount += 1;
    } else if (normalized === 'card' || normalized === 'terminal') {
      cardAmt += amt;
      cardCount += 1;
    } else if (normalized === 'upi') {
      upiAmt += amt;
      upiCount += 1;
    } else if (isOnlineAggregatorMethod(normalized)) {
      onlineAmt += amt;
      onlineCount += 1;
    }
  };

  if (method === 'split' && Array.isArray(splitPayments)) {
    splitPayments.forEach(p => {
      const amt = Math.round((Number(p.amount) || 0) * 100) / 100;
      if (amt > 0) addLeg(p.method ?? 'cash', amt);
    });
  } else {
    addLeg(method, numTotal);
  }

  if (cashCount === 0 && cardCount === 0 && upiCount === 0 && onlineCount === 0) return null;

  const roundedCash = Math.round(cashAmt * 100) / 100;
  const roundedCard = Math.round(cardAmt * 100) / 100;
  const roundedUpi = Math.round(upiAmt * 100) / 100;
  const roundedOnline = Math.round(onlineAmt * 100) / 100;
  const effectiveTotal = method === 'split'
    ? Math.round((roundedCash + roundedCard + roundedUpi + roundedOnline) * 100) / 100
    : numTotal;

  if (effectiveTotal <= 0) return null;
  return {
    cashAmt: roundedCash,
    cashCount,
    cardAmt: roundedCard,
    cardCount,
    upiAmt: roundedUpi,
    upiCount,
    onlineAmt: roundedOnline,
    onlineCount,
    effectiveTotal,
  };
}

/**
 * Reconciles shift sales totals directly from settled/paid orders and partial settledChecks.
 * Prevents drift when orders are settled on other terminals/routes or during brief offline windows.
 */
export function reconcileShiftFromOrders(shift, orders = [], options = {}) {
  if (!shift) return null;
  const { shiftMode = 'global' } = options;
  const openedMs = getOrderTimestampMs(shift.openedAt) || 0;
  const closedMs = shift.status === 'closed' ? (getOrderTimestampMs(shift.closedAt) || 0) : 0;

  let cashSalesAmount = 0;
  let cashSalesCount = 0;
  let cardSalesAmount = 0;
  let cardSalesCount = 0;
  let upiSalesAmount = 0;
  let upiSalesCount = 0;
  let onlineSalesAmount = 0;
  let onlineSalesCount = 0;
  let totalSalesAmount = 0;
  let promoDiscountTotal = 0;
  let manualDiscountTotal = 0;
  let pointsDiscountTotal = 0;
  let compTotal = 0;
  let compCount = 0;
  let discountedOrderCount = 0;

  const accumulateLeg = (legTotal, legMethod, legSplits = []) => {
    const buckets = classifySaleBuckets({
      total: legTotal,
      method: legMethod,
      splitPayments: legSplits,
    });
    if (!buckets) return;
    cashSalesAmount += buckets.cashAmt;
    cashSalesCount += buckets.cashCount;
    cardSalesAmount += buckets.cardAmt;
    cardSalesCount += buckets.cardCount;
    upiSalesAmount += buckets.upiAmt;
    upiSalesCount += buckets.upiCount;
    onlineSalesAmount += buckets.onlineAmt;
    onlineSalesCount += buckets.onlineCount;
    // Include online aggregators in totalSalesAmount so shift Z-Reports match Dashboard/Reports revenue
    // (expectedCash remains strictly cash-only; onlineSalesAmount stays broken out separately).
    totalSalesAmount += buckets.cashAmt + buckets.cardAmt + buckets.upiAmt + buckets.onlineAmt;
  };

  const orderBelongsToShift = (order, tsMs) => {
    if (order.shiftId && shift.id) {
      return order.shiftId === shift.id;
    }
    if (shiftMode === 'staff' && shift.openedById) {
      const orderStaffId = order.settledById || order.staffId || order.cashierId || null;
      if (orderStaffId && orderStaffId !== shift.openedById) return false;
      if (!orderStaffId) return false;
    }
    if (openedMs > 0 && tsMs > 0 && tsMs < openedMs) return false;
    if (closedMs > 0 && tsMs > 0 && tsMs > closedMs) return false;
    return true;
  };

  (orders || []).forEach((o) => {
    if (!o) return;
    if (o.status === 'cancelled' || o.status === 'void' || o.status === 'merged') return;
    const rawTotal = Number(o.total) || 0;
    const refundAmt = Number(o.refundAmount) || 0;
    const rawDiscount = Number(o.discountAmount) || 0;
    const promoDiscount = Number(o.appliedOffer?.discountAmount ?? o.promoDiscount) || 0;
    const effectiveDiscount = Math.max(rawDiscount, promoDiscount);
    const pointsDiscount = Number(o.pointsDiscount) || 0;
    const isComp = o.isComplimentary === true || o.paymentMethod === 'complimentary' || (rawTotal === 0 && effectiveDiscount > 0);
    const settlementTs = getOrderTimestampMs(o.paidAt) || getOrderTimestampMs(o) || 0;

    if (isComp) {
      if (orderBelongsToShift(o, settlementTs)) {
        const compAmt = Math.max(effectiveDiscount, Number(o.subtotal) || 0);
        compCount += 1;
        compTotal += compAmt;
        pointsDiscountTotal += pointsDiscount;
        if (compAmt + pointsDiscount > 0) discountedOrderCount += 1;
      }
      return;
    }

    const isPaidFlag = o.paid === true || (o.paid !== false && Boolean(o.paymentMethod) && o.paymentMethod !== 'unpaid' && o.paymentMethod !== 'khata');
    const isSettled = !isComp && (o.status === 'billed' || o.status === 'completed' || isPaidFlag);

    const checks = Array.isArray(o.settledChecks) ? o.settledChecks : [];
    let checksSum = 0;
    checks.forEach((chk) => {
      const chkTotal = Number(chk?.total) || 0;
      if (chkTotal <= 0) return;
      checksSum += chkTotal;
      const chkTs = getOrderTimestampMs(chk.paidAt) || getOrderTimestampMs(o.paidAt) || getOrderTimestampMs(o) || 0;
      const chkOrderProxy = { ...o, shiftId: chk.shiftId || o.shiftId, settledById: chk.staffId || o.settledById };
      if (!orderBelongsToShift(chkOrderProxy, chkTs)) return;
      accumulateLeg(chkTotal, chk.paymentMethod || 'cash', chk.splitPayments || []);
    });

    if (!isSettled) return;

    const isFullyRefunded = o.status === 'refunded' || (rawTotal > 0 && refundAmt >= rawTotal);
    const netTotal = o.status === 'refunded' && refundAmt === 0
      ? 0
      : Math.max(0, Math.round((rawTotal - refundAmt) * 100) / 100);
    const remainingTotal = checks.length > 0
      ? Math.max(0, Math.round((netTotal - checksSum) * 100) / 100)
      : netTotal;
    if (remainingTotal <= 0 && !(!isFullyRefunded && effectiveDiscount + pointsDiscount > 0)) return;

    if (!orderBelongsToShift(o, settlementTs)) return;

    if (!isFullyRefunded && (netTotal > 0 || effectiveDiscount + pointsDiscount > 0)) {
      const manualDiscount = Math.max(0, effectiveDiscount - promoDiscount);
      if (promoDiscount > 0) promoDiscountTotal += promoDiscount;
      if (manualDiscount > 0) manualDiscountTotal += manualDiscount;
      if (pointsDiscount > 0) pointsDiscountTotal += pointsDiscount;
      if (effectiveDiscount + pointsDiscount > 0) discountedOrderCount += 1;
    }

    if (remainingTotal <= 0) return;

    // For split orders with a partial refund, proportionally reduce legs so sum matches netTotal
    if (o.paymentMethod === 'split' && Array.isArray(o.splitPayments) && refundAmt > 0 && rawTotal > 0) {
      const ratio = Math.max(0, netTotal / rawTotal);
      const adjustedSplits = o.splitPayments.map((sp) => ({
        ...sp,
        amount: Math.round((Number(sp?.amount) || 0) * ratio * 100) / 100,
      }));
      accumulateLeg(remainingTotal, 'split', adjustedSplits);
    } else {
      accumulateLeg(remainingTotal, o.paymentMethod || 'cash', o.splitPayments || []);
    }
  });

  const dropsAmt = (shift.cashDrops || []).reduce((sum, d) => sum + (Number(d.amount) || 0), 0);
  const paidOutsAmt = (shift.paidOuts || []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const cashInsAmt = (shift.cashIns || []).reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

  const roundedCash = Math.round(cashSalesAmount * 100) / 100;
  const roundedCard = Math.round(cardSalesAmount * 100) / 100;
  const roundedUpi = Math.round(upiSalesAmount * 100) / 100;
  const roundedOnline = Math.round(onlineSalesAmount * 100) / 100;
  const roundedTotal = Math.round(totalSalesAmount * 100) / 100;
  const roundedPromoDisc = Math.round(promoDiscountTotal * 100) / 100;
  const roundedManualDisc = Math.round(manualDiscountTotal * 100) / 100;
  const roundedPointsDisc = Math.round(pointsDiscountTotal * 100) / 100;
  const roundedCompTotal = Math.round(compTotal * 100) / 100;
  const roundedDiscountTotal = Math.round((roundedPromoDisc + roundedManualDisc + roundedPointsDisc + roundedCompTotal) * 100) / 100;
  const expectedCash = Math.round(((Number(shift.startCash) || 0) + roundedCash + cashInsAmt - dropsAmt - paidOutsAmt) * 100) / 100;

  return {
    cashSalesAmount: roundedCash,
    cashSalesCount,
    cardSalesAmount: roundedCard,
    cardSalesCount,
    upiSalesAmount: roundedUpi,
    upiSalesCount,
    onlineSalesAmount: roundedOnline,
    onlineSalesCount,
    totalSalesAmount: roundedTotal,
    totalOrdersCount: cashSalesCount + cardSalesCount + upiSalesCount,
    expectedCash,
    discountTotal: roundedDiscountTotal,
    promoDiscountTotal: roundedPromoDisc,
    manualDiscountTotal: roundedManualDisc,
    pointsDiscountTotal: roundedPointsDisc,
    compTotal: roundedCompTotal,
    compCount,
    discountedOrderCount,
  };
}

/**
 * Build Firestore increment payload for a sale (+1) or void/refund (-1) on a shift doc.
 */
export function buildShiftSaleIncrement(saleData, multiplier = 1) {
  const sign = multiplier < 0 ? -1 : 1;
  const buckets = classifySaleBuckets(saleData);
  if (!buckets) return null;

  const shiftUpdate = {
    totalSalesAmount: increment(sign * buckets.effectiveTotal),
  };
  if (buckets.cashCount > 0) {
    shiftUpdate.cashSalesCount = increment(sign * buckets.cashCount);
    shiftUpdate.cashSalesAmount = increment(sign * buckets.cashAmt);
    shiftUpdate.expectedCash = increment(sign * buckets.cashAmt);
  }
  if (buckets.cardCount > 0) {
    shiftUpdate.cardSalesCount = increment(sign * buckets.cardCount);
    shiftUpdate.cardSalesAmount = increment(sign * buckets.cardAmt);
  }
  if (buckets.upiCount > 0) {
    shiftUpdate.upiSalesCount = increment(sign * buckets.upiCount);
    shiftUpdate.upiSalesAmount = increment(sign * buckets.upiAmt);
  }
  if (buckets.onlineCount > 0) {
    shiftUpdate.onlineSalesCount = increment(sign * buckets.onlineCount);
    shiftUpdate.onlineSalesAmount = increment(sign * buckets.onlineAmt);
  }
  return shiftUpdate;
}

export const useShiftStore = create((set, get) => ({
  activeShift: getInitialShift(),
  showTillModal: false,
  setShowTillModal: (showTillModal) => set({ showTillModal }),

  subscribeActiveShift: (restaurantId, shiftMode, staffId, onReady) => {
    const cur = get().activeShift;
    if (cur && restaurantId && cur.restaurantId && cur.restaurantId !== restaurantId) {
      set({ activeShift: null });
      saveShiftLocally(null);
    }

    const rest = useAuthStore.getState().restaurant;
    if (useSandboxStore.getState().enabled || rest?.localStorageOnly || rest?.privateSalesMode) {
      if (typeof onReady === 'function') onReady();
      return () => {};
    }

    let constraints = [where('status', '==', 'open')];
    if (shiftMode === 'staff' && staffId) {
      constraints.push(where('openedById', '==', staffId));
    }
    const q = query(
      collection(db, 'restaurants', restaurantId, 'shifts'),
      ...constraints,
      limit(10)
    );
    return onSnapshot(q, snap => {
      const latestRest = useAuthStore.getState().restaurant;
      const validShifts = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(s => isAfterTransactionReset(s, latestRest))
        .sort((a, b) => (getOrderTimestampMs(b.openedAt) || 0) - (getOrderTimestampMs(a.openedAt) || 0));
      if (validShifts.length > 0) {
        const shiftDoc = { ...validShifts[0], restaurantId: validShifts[0].restaurantId || restaurantId };
        set({ activeShift: shiftDoc });
        saveShiftLocally(shiftDoc);
      } else {
        set({ activeShift: null });
        saveShiftLocally(null);
      }
      if (typeof onReady === 'function') onReady();
    }, err => {
      console.warn("[ShiftStore] Subscription error (retaining local shift):", err?.message);
      if (typeof onReady === 'function') onReady();
    });
  },

  checkActiveShift: async (restaurantId, shiftMode, staffId) => {
    const rest = useAuthStore.getState().restaurant;
    if (useSandboxStore.getState().enabled || rest?.localStorageOnly || rest?.privateSalesMode || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const cur = get().activeShift;
      if (cur && cur.restaurantId && cur.restaurantId !== restaurantId) return null;
      return cur;
    }
    try {
      let constraints = [where('status', '==', 'open')];
      if (shiftMode === 'staff' && staffId) {
        constraints.push(where('openedById', '==', staffId));
      }
      const q = query(
        collection(db, 'restaurants', restaurantId, 'shifts'),
        ...constraints,
        limit(10)
      );
      const snap = await getDocs(q);
      const latestRest = useAuthStore.getState().restaurant;
      const validShifts = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(s => isAfterTransactionReset(s, latestRest))
        .sort((a, b) => (getOrderTimestampMs(b.openedAt) || 0) - (getOrderTimestampMs(a.openedAt) || 0));
      if (validShifts.length > 0) {
        const docData = { ...validShifts[0], restaurantId: validShifts[0].restaurantId || restaurantId };
        set({ activeShift: docData });
        saveShiftLocally(docData);
        return docData;
      }
      set({ activeShift: null });
      saveShiftLocally(null);
      return null;
    } catch (e) {
      console.warn("[ShiftStore] checkActiveShift error, falling back to local:", e?.message);
      const cur = get().activeShift;
      if (cur && cur.restaurantId && cur.restaurantId !== restaurantId) return null;
      return cur;
    }
  },

  openShift: async (restaurantId, staffId, staffName, startCash) => {
    if (_openingShiftPromise) {
      return _openingShiftPromise;
    }
    _openingShiftPromise = (async () => {
      if (useSandboxStore.getState().enabled) {
        return { ok: false, error: 'Cannot open a live cash shift while Sandbox Mode is active.' };
      }
      const rest = useAuthStore.getState().restaurant;
      const isOnline = !rest?.localStorageOnly && !rest?.privateSalesMode && typeof navigator !== 'undefined' && navigator.onLine;

      // Prevent duplicate open shifts across tabs/devices or double-taps
      if (isOnline && restaurantId) {
        try {
          await useAuthStore.getState().ensureAnonymousAuth();
          const effectiveShiftMode = rest?.shiftMode ?? rest?.settings?.shiftMode ?? 'global';
          const constraints = [where('status', '==', 'open')];
          if (effectiveShiftMode === 'staff' && staffId) {
            constraints.push(where('openedById', '==', staffId));
          }
          const existingSnap = await getDocs(query(
            collection(db, 'restaurants', restaurantId, 'shifts'),
            ...constraints,
            limit(10)
          ));
          const latestRest = useAuthStore.getState().restaurant;
          const validExisting = existingSnap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(s => isAfterTransactionReset(s, latestRest))
            .sort((a, b) => (getOrderTimestampMs(b.openedAt) || 0) - (getOrderTimestampMs(a.openedAt) || 0));
          if (validExisting.length > 0) {
            const existingShift = validExisting[0];
            set({ activeShift: existingShift });
            saveShiftLocally(existingShift);
            return { ok: true, shift: existingShift, reused: true };
          }
        } catch (checkErr) {
          console.warn('[useShiftStore] existing open shift check failed:', checkErr?.message);
        }
      }

      const payload = {
        restaurantId,
        status: 'open',
        openedAt: new Date().toISOString(),
        openedBy: staffName,
        openedById: staffId,
        startCash: parseFloat(startCash) || 0,
        expectedCash: parseFloat(startCash) || 0,
        cashSalesAmount: 0,
        cashSalesCount: 0,
        cardSalesAmount: 0,
        cardSalesCount: 0,
        upiSalesAmount: 0,
        upiSalesCount: 0,
        totalSalesAmount: 0,
        cashDrops: [],
        paidOuts: [],
        cashIns: []
      };
      const localId = `shift_${Date.now()}`;
      const docData = { id: localId, ...payload };
      set({ activeShift: docData });
      saveShiftLocally(docData);

      try {
        if (isOnline) {
          await useAuthStore.getState().ensureAnonymousAuth();
          const ref = await addDoc(collection(db, 'restaurants', restaurantId, 'shifts'), {
            ...payload,
            openedAt: serverTimestamp()
          });
          const cloudData = { ...docData, id: ref.id };
          set({ activeShift: cloudData });
          saveShiftLocally(cloudData);
          return { ok: true, shift: cloudData };
        }
      } catch (e) {
        console.warn('[useShiftStore] openShift cloud sync error:', e?.message);
        if (e?.code === 'permission-denied' || e?.code === 'failed-precondition' || e?.code === 'invalid-argument') {
          set({ activeShift: null });
          saveShiftLocally(null);
          return { ok: false, error: e?.message || 'Permission denied while opening cash till' };
        }
      }
      return { ok: true, shift: docData };
    })();

    try {
      return await _openingShiftPromise;
    } finally {
      _openingShiftPromise = null;
    }
  },

  recordCashTransaction: async (restaurantId, shiftId, amount, type, reason) => {
    if (useSandboxStore.getState().enabled) {
      return { ok: false, error: 'Cannot record cash transactions while Sandbox Mode is active.' };
    }
    const numAmt = parseFloat(amount) || 0;
    if (numAmt <= 0) return { ok: false, error: 'Amount must be greater than 0' };

    const txObj = {
      amount: numAmt,
      reason: reason || '',
      timestamp: new Date().toISOString()
    };

    const currentShift = get().activeShift;
    if (!currentShift) return { ok: false, error: 'No active shift found' };

    const isCashIn = type === 'cash_in';
    const delta = isCashIn ? numAmt : -numAmt;
    const newExpected = Math.round(((currentShift.expectedCash ?? currentShift.startCash ?? 0) + delta) * 100) / 100;
    const listKey = isCashIn ? 'cashIns' : (type === 'drop' ? 'cashDrops' : 'paidOuts');
    const updatedShift = {
      ...currentShift,
      expectedCash: newExpected,
      [listKey]: [...(currentShift[listKey] ?? []), txObj]
    };
    set({ activeShift: updatedShift });
    saveShiftLocally(updatedShift);

    try {
      const rest = useAuthStore.getState().restaurant;
      if (!rest?.localStorageOnly && !rest?.privateSalesMode && typeof navigator !== 'undefined' && navigator.onLine) {
        await useAuthStore.getState().ensureAnonymousAuth();
        const docRef = doc(db, 'restaurants', restaurantId, 'shifts', shiftId);
        const updates = { expectedCash: increment(delta) };
        if (isCashIn) {
          updates.cashIns = arrayUnion(txObj);
        } else if (type === 'drop') {
          updates.cashDrops = arrayUnion(txObj);
        } else if (type === 'paidout') {
          updates.paidOuts = arrayUnion(txObj);
        }
        await updateDoc(docRef, updates);
      }
    } catch (e) {
      console.warn('[useShiftStore] recordCashTransaction cloud sync deferred:', e?.message);
    }

    return { ok: true };
  },

  applyRefundToActiveShift: (saleData) => {
    if (useSandboxStore.getState().enabled) return;
    const currentShift = get().activeShift;
    if (!currentShift) return;
    const currentRestId = useAuthStore.getState().restaurant?.id;
    if (currentRestId && currentShift.restaurantId && currentShift.restaurantId !== currentRestId) return;

    const buckets = classifySaleBuckets(saleData);
    if (!buckets) return;

    const currentExpected = currentShift.expectedCash ?? currentShift.startCash ?? 0;
    const updatedShift = {
      ...currentShift,
      totalSalesAmount: Math.max(0, Math.round(((Number(currentShift.totalSalesAmount) || 0) - buckets.effectiveTotal) * 100) / 100),
      cashSalesCount: Math.max(0, (Number(currentShift.cashSalesCount) || 0) - buckets.cashCount),
      cashSalesAmount: Math.max(0, Math.round(((Number(currentShift.cashSalesAmount) || 0) - buckets.cashAmt) * 100) / 100),
      expectedCash: Math.round((currentExpected - buckets.cashAmt) * 100) / 100,
      cardSalesCount: Math.max(0, (Number(currentShift.cardSalesCount) || 0) - buckets.cardCount),
      cardSalesAmount: Math.max(0, Math.round(((Number(currentShift.cardSalesAmount) || 0) - buckets.cardAmt) * 100) / 100),
      upiSalesCount: Math.max(0, (Number(currentShift.upiSalesCount) || 0) - buckets.upiCount),
      upiSalesAmount: Math.max(0, Math.round(((Number(currentShift.upiSalesAmount) || 0) - buckets.upiAmt) * 100) / 100),
      onlineSalesCount: Math.max(0, (Number(currentShift.onlineSalesCount) || 0) - buckets.onlineCount),
      onlineSalesAmount: Math.max(0, Math.round(((Number(currentShift.onlineSalesAmount) || 0) - buckets.onlineAmt) * 100) / 100),
    };
    set({ activeShift: updatedShift });
    saveShiftLocally(updatedShift);
  },

  applySaleToActiveShift: (saleData) => {
    if (useSandboxStore.getState().enabled) return;
    const currentShift = get().activeShift;
    if (!currentShift) return;
    const currentRestId = useAuthStore.getState().restaurant?.id;
    if (currentRestId && currentShift.restaurantId && currentShift.restaurantId !== currentRestId) return;

    const buckets = classifySaleBuckets(saleData);
    if (!buckets) return;

    const currentExpected = currentShift.expectedCash ?? currentShift.startCash ?? 0;
    const updatedShift = {
      ...currentShift,
      totalSalesAmount: Math.round(((Number(currentShift.totalSalesAmount) || 0) + buckets.effectiveTotal) * 100) / 100,
      cashSalesCount: (Number(currentShift.cashSalesCount) || 0) + buckets.cashCount,
      cashSalesAmount: Math.round(((Number(currentShift.cashSalesAmount) || 0) + buckets.cashAmt) * 100) / 100,
      expectedCash: Math.round((currentExpected + buckets.cashAmt) * 100) / 100,
      cardSalesCount: (Number(currentShift.cardSalesCount) || 0) + buckets.cardCount,
      cardSalesAmount: Math.round(((Number(currentShift.cardSalesAmount) || 0) + buckets.cardAmt) * 100) / 100,
      upiSalesCount: (Number(currentShift.upiSalesCount) || 0) + buckets.upiCount,
      upiSalesAmount: Math.round(((Number(currentShift.upiSalesAmount) || 0) + buckets.upiAmt) * 100) / 100,
      onlineSalesCount: (Number(currentShift.onlineSalesCount) || 0) + buckets.onlineCount,
      onlineSalesAmount: Math.round(((Number(currentShift.onlineSalesAmount) || 0) + buckets.onlineAmt) * 100) / 100,
    };

    set({ activeShift: updatedShift });
    saveShiftLocally(updatedShift);
  },

  closeShift: async (restaurantId, shiftId, countedCash, staffId, staffName, keptFloat = 0, reconciledStats = null) => {
    if (useSandboxStore.getState().enabled) {
      return { ok: false, error: 'Cannot close a live cash shift while Sandbox Mode is active.' };
    }
    const currentShift = get().activeShift;
    const baseData = currentShift || {};
    const data = reconciledStats ? { ...baseData, ...reconciledStats } : baseData;
    const numCounted = parseFloat(countedCash) || 0;
    const numKept = Math.max(0, Math.min(numCounted, parseFloat(keptFloat) || 0));
    const removedForDeposit = Math.max(0, Math.round((numCounted - numKept) * 100) / 100);
    const dropsAmt = (data.cashDrops || []).reduce((sum, d) => sum + (d.amount || 0), 0);
    const paidOutsAmt = (data.paidOuts || []).reduce((sum, p) => sum + (p.amount || 0), 0);
    const cashInsAmt = (data.cashIns || []).reduce((sum, c) => sum + (c.amount || 0), 0);
    const derivedExpected = Math.round(((Number(data.startCash) || 0) + (Number(data.cashSalesAmount) || 0) + cashInsAmt - dropsAmt - paidOutsAmt) * 100) / 100;
    const expected = isNaN(derivedExpected) ? (data.expectedCash ?? data.startCash ?? 0) : derivedExpected;
    const variance = numCounted - expected;
    const closedAtDate = new Date();

    const updates = {
      status: 'closed',
      closedAt: closedAtDate.toISOString(),
      closedBy: staffName,
      closedById: staffId,
      ...(reconciledStats ? {
        cashSalesAmount: reconciledStats.cashSalesAmount,
        cashSalesCount: reconciledStats.cashSalesCount,
        cardSalesAmount: reconciledStats.cardSalesAmount,
        cardSalesCount: reconciledStats.cardSalesCount,
        upiSalesAmount: reconciledStats.upiSalesAmount,
        upiSalesCount: reconciledStats.upiSalesCount,
        onlineSalesAmount: reconciledStats.onlineSalesAmount ?? 0,
        onlineSalesCount: reconciledStats.onlineSalesCount ?? 0,
        totalSalesAmount: reconciledStats.totalSalesAmount,
        discountTotal: reconciledStats.discountTotal ?? 0,
        promoDiscountTotal: reconciledStats.promoDiscountTotal ?? 0,
        manualDiscountTotal: reconciledStats.manualDiscountTotal ?? 0,
        pointsDiscountTotal: reconciledStats.pointsDiscountTotal ?? 0,
        compTotal: reconciledStats.compTotal ?? 0,
        compCount: reconciledStats.compCount ?? 0,
        discountedOrderCount: reconciledStats.discountedOrderCount ?? 0,
      } : {}),
      expectedCash: expected,
      actualCash: numCounted,
      keptFloat: numKept,
      removedForDeposit,
      variance: Math.round(variance * 100) / 100
    };

    set({ activeShift: null });
    saveShiftLocally(null);
    saveLastKeptFloat(restaurantId, numKept);

    const zReport = {
      id: shiftId,
      ...data,
      ...updates,
      closedAt: closedAtDate,
    };

    try {
      const rest = useAuthStore.getState().restaurant;
      const isLocalOnlyShift = typeof shiftId === 'string' && shiftId.startsWith('shift_');
      if (!isLocalOnlyShift && !rest?.localStorageOnly && !rest?.privateSalesMode && typeof navigator !== 'undefined' && navigator.onLine) {
        await useAuthStore.getState().ensureAnonymousAuth();
        const docRef = doc(db, 'restaurants', restaurantId, 'shifts', shiftId);
        await updateDoc(docRef, {
          ...updates,
          closedAt: serverTimestamp()
        });
      }
    } catch (e) {
      console.warn('[useShiftStore] closeShift cloud sync error:', e?.message);
      if (e?.code === 'permission-denied' || e?.code === 'failed-precondition') {
        set({ activeShift: currentShift || null });
        saveShiftLocally(currentShift || null);
        return { ok: false, error: e?.message || 'Permission denied while closing shift' };
      }
    }

    return {
      ok: true,
      zReport
    };
  },
}));
