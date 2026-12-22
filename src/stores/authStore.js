import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import {
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  signInWithCustomToken,
  signInAnonymously,
} from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { doc, getDoc, updateDoc, collection, query, where, getDocs } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { auth, db, functions } from '../firebase';
import { useOrderStore } from './orderStore';
import { canSwitchBranch } from '../utils/branchBilling';
import { useMenuStore } from './menuStore';
import { useStaffStore } from './staffStore';
import { useTableStore } from './tableStore';
import { useShiftStore } from './shiftStore';
import { useSandboxStore } from './sandboxStore';
import { useTokenStore } from './tokenStore';

let isLoggingIn = false;
let authLoadSequence = 0;

const getInitialPersistedAuth = () => {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem('restaurant-os-auth');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed.state || {};
  } catch {
    return {};
  }
};

const safeStorage = {
  getItem: (key) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
    } catch {}
    return null;
  },
  setItem: (key, value) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
      }
    } catch {}
  },
  removeItem: (key) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {}
  }
};
const cachedAuth = getInitialPersistedAuth();

export const useAuthStore = create(
  persist(
    (set, get) => ({
      user: cachedAuth.user ?? null,           // Firebase Auth user
      staffDoc: cachedAuth.staffDoc ?? null,   // Firestore staff document
      restaurant: cachedAuth.restaurant ?? null, // Current restaurant doc
      loading: !cachedAuth.staffDoc && !cachedAuth.user,
      error: null,

      // Identifier (Mobile Number or Email) / Password login (admin)
      loginWithEmail: async (identifier, password) => {
        isLoggingIn = true;
        set({ loading: true, error: null });

        try {
          const raw = String(identifier || '').trim();
          if (!raw) {
            set({ loading: false, error: 'Please enter your mobile number or email' });
            return { ok: false, error: 'Please enter your mobile number or email' };
          }

          let targetEmail = '';

          if (!raw.includes('@')) {
            // It's a mobile number
            const digits = raw.replace(/\D/g, '');
            if (digits.length < 6) {
              set({ loading: false, error: 'Please enter a valid mobile number or email' });
              return { ok: false, error: 'Please enter a valid mobile number or email' };
            }

            // 1. Look up phone in 'restaurants' (which allows public read in firestore.rules)
            if (db) {
              try {
                const candidates = [digits];
                if (digits.length > 10) candidates.push(digits.slice(-10));
                if (digits.length === 10) candidates.push(`+91${digits}`, `91${digits}`);

                const qRest = query(collection(db, 'restaurants'), where('phone', 'in', candidates));
                const snapRest = await getDocs(qRest);
                if (!snapRest.empty) {
                  for (const docSnap of snapRest.docs) {
                    const rData = docSnap.data();
                    if (rData.email) {
                      targetEmail = rData.email.trim().toLowerCase();
                      break;
                    }
                  }
                }

                // Fallback: check 'restaurants' by mobile candidates
              } catch (lookupErr) {
                console.warn('Firestore phone lookup error:', lookupErr);
              }
            }

            // Fallback to standard synthetic phone email if no custom email found
            if (!targetEmail) {
              const phoneKey = digits.length >= 10 ? digits.slice(-10) : digits;
              targetEmail = `${phoneKey}@phone.dineos.com`;
            }
          } else {
            // It's an email — strip any accidental spaces, newlines, or tabs & lowercase
            targetEmail = raw.replace(/\s+/g, '').toLowerCase();
          }

          const cred = await signInWithEmailAndPassword(auth, targetEmail, password);
          // Ensure ID token is fully resolved to prevent Firestore auth propagation race
          try {
            await cred.user.getIdToken();
          } catch {}
          return await get().loadUserData(cred.user);
        } catch (e) {
          const isInvalidCred = e.code === 'auth/invalid-credential' 
            || e.code === 'auth/user-not-found' 
            || e.code === 'auth/wrong-password' 
            || e.code === 'auth/invalid-email';
          const msg = isInvalidCred
            ? 'Invalid mobile number, email, or password'
            : (e.code === 'permission-denied' ? 'Permission denied. Please try again.' : e.message);
          set({ loading: false, error: msg });
          return { ok: false, error: msg };
        } finally {
          isLoggingIn = false;
        }
      },

      // PIN login for staff (authenticates securely via Cloud Functions or direct single-key verification)
      loginWithPin: async (restaurantId, pin) => {
        isLoggingIn = true;
        set({ loading: true, error: null });

        try {
          const cleanRestId = String(restaurantId || '').trim();
          const cleanPin = String(pin || '').trim();

          if (!cleanRestId || !cleanPin) {
            set({ loading: false, error: 'Restaurant ID and PIN are required' });
            return { ok: false, error: 'Restaurant ID and PIN are required' };
          }

          // 1. Client-side brute force rate-limiting / lockout protection
          const attemptsKey = `dineos_pin_attempts_${cleanRestId}`;
          let attemptRecord = null;
          try {
            attemptRecord = JSON.parse(safeStorage.getItem(attemptsKey) || 'null');
          } catch {}
          const now = Date.now();
          if (attemptRecord && attemptRecord.lockedUntil && attemptRecord.lockedUntil > now) {
            const minLeft = Math.ceil((attemptRecord.lockedUntil - now) / 60000);
            const msg = `Too many failed PIN attempts. Terminal locked for ${minLeft} minute${minLeft > 1 ? 's' : ''}.`;
            set({ loading: false, error: msg });
            return { ok: false, error: msg };
          }

          const recordFailedAttempt = () => {
            const count = (attemptRecord?.count || 0) + 1;
            const lockedUntil = count >= 5 ? now + 15 * 60 * 1000 : 0;
            try {
              safeStorage.setItem(attemptsKey, JSON.stringify({ count, lockedUntil, lastAttempt: now }));
            } catch {}
            const remaining = Math.max(0, 5 - count);
            return count >= 5
              ? 'Too many failed PIN attempts. Terminal locked for 15 minutes.'
              : `Invalid PIN. ${remaining} attempt${remaining !== 1 ? 's' : ''} remaining before lockout.`;
          };

          const clearFailedAttempts = () => {
            try {
              safeStorage.removeItem(attemptsKey);
            } catch {}
          };

          // 2. Primary: Cloud Function (if deployed and available)
          if (functions) {
            try {
              const validatePinFn = httpsCallable(functions, 'validatePin');
              const res = await validatePinFn({ restaurantId: cleanRestId, pin: cleanPin });
              const { token, staff, restaurantId: actualRestId } = res.data;

              const staffData = { id: staff.id, ...staff, isPinLogin: true, restaurantId: actualRestId };

              // Load restaurant document before signing in with custom token
              let restData = null;
              if (db && actualRestId) {
                const restDoc = await getDoc(doc(db, 'restaurants', actualRestId));
                if (restDoc.exists()) {
                  restData = { id: actualRestId, ...restDoc.data() };
                }
              }

              set({
                staffDoc: staffData,
                restaurant: restData,
              });

              // Sign in with the cryptographically scoped Custom Token
              let firebaseUser = null;
              if (auth && token) {
                const cred = await signInWithCustomToken(auth, token);
                firebaseUser = cred.user;
              }

              clearFailedAttempts();
              set({
                user: firebaseUser || { uid: staffData.id, isPinLogin: true },
                staffDoc: staffData,
                restaurant: restData,
                loading: false,
              });

              return { ok: true, role: staffData.role };
            } catch (fnErr) {
              const code = String(fnErr?.code || '');
              if (code === 'resource-exhausted' || code.endsWith('/resource-exhausted')) {
                const msg = fnErr.message || 'Terminal locked due to too many failed attempts';
                set({ loading: false, error: msg });
                return { ok: false, error: msg };
              }
              if (code === 'not-found' || code.endsWith('/not-found') || code === 'permission-denied' || code.endsWith('/permission-denied')) {
                const msg = fnErr.message || 'Unable to sign in with this Restaurant ID.';
                set({ loading: false, error: msg });
                return { ok: false, error: msg };
              }
              if (code === 'unauthenticated' || code.endsWith('/unauthenticated')) {
                const msg = recordFailedAttempt();
                set({ loading: false, error: msg });
                return { ok: false, error: msg };
              }
              console.warn('validatePin function unreachable or not deployed, falling back to direct verification:', fnErr.message);
            }
          }

          // 3. Do NOT fall back to direct client staff_auth getDoc (blocked by Firestore rules).
          // Fail cleanly when online and validatePin is unreachable.
          const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
          if (isOnline) {
            const errMsg = 'Unable to verify PIN with server right now. Please check your connection and try again.';
            set({ loading: false, error: errMsg });
            return { ok: false, error: errMsg };
          }

          // 4. Offline / local fallback (uses cached staff roster scoped strictly to this restaurant)
          try {
            const cachedStaff = JSON.parse(safeStorage.getItem(`dineos_cached_staff_${cleanRestId}`) || '[]');
            const cleanPin = String(pin || '').trim();
            const matched = cachedStaff.find(s =>
              String(s.pin || '').trim() === cleanPin &&
              s.active !== false &&
              (!s.restaurantId || s.restaurantId === cleanRestId)
            );
            if (matched) {
              let actualRestId = matched.restaurantId || cleanRestId;
              let restData = get().restaurant || getInitialPersistedAuth().restaurant;

              // Ensure restaurant data is loaded so status === 'approved' is recognized
              if (!restData || !restData.id || restData.id !== actualRestId) {
                if (db) {
                  try {
                    let rSnap = await getDoc(doc(db, 'restaurants', actualRestId));
                    if (!rSnap.exists()) {
                      const lowerRestId = cleanRestId.toLowerCase();
                      const qCustom = query(collection(db, 'restaurants'), where('customId', 'in', [cleanRestId, lowerRestId]));
                      const sCustom = await getDocs(qCustom);
                      if (!sCustom.empty) {
                        rSnap = sCustom.docs[0];
                        actualRestId = rSnap.id;
                      } else {
                        const qSlug = query(collection(db, 'restaurants'), where('slug', 'in', [cleanRestId, lowerRestId]));
                        const sSlug = await getDocs(qSlug);
                        if (!sSlug.empty) {
                          rSnap = sSlug.docs[0];
                          actualRestId = rSnap.id;
                        }
                      }
                    }
                    if (rSnap && rSnap.exists()) {
                      restData = { id: rSnap.id, ...rSnap.data() };
                    }
                  } catch (rErr) {
                    console.warn('[loginWithPin] Could not fetch restaurant online:', rErr);
                  }
                }
              }

              // Fallback to active approved restaurant object so routing never redirects to pending approval
              if (!restData || !restData.id) {
                restData = { id: actualRestId, status: 'approved', name: cleanRestId };
              }

              const staffData = { id: matched.id, ...matched, isPinLogin: true, restaurantId: restData.id };
              clearFailedAttempts();
              set({
                user: { uid: staffData.id, isPinLogin: true },
                staffDoc: staffData,
                restaurant: restData,
                loading: false,
                error: null
              });
              return { ok: true, role: staffData.role, isOffline: true };
            }
          } catch (offlineErr) {
            console.warn('[loginWithPin] Offline cache check error:', offlineErr);
          }

          const failMsg = recordFailedAttempt();
          set({ loading: false, error: failMsg });
          return { ok: false, error: failMsg };
        } finally {
          isLoggingIn = false;
        }
      },

      loadUserData: async (firebaseUser) => {
        const sequence = ++authLoadSequence;
        if (get().user?.uid !== firebaseUser.uid) set({ user: null, staffDoc: null, restaurant: null, loading: true });
        try {
          const userDocRef = doc(db, 'users', firebaseUser.uid);
          let userSnap;
          try {
            userSnap = await getDoc(userDocRef);
          } catch (userDocErr) {
            if (userDocErr?.code === 'permission-denied') {
              console.warn('[loadUserData] Initial read permission-denied, refreshing token and retrying...');
              try {
                if (firebaseUser.getIdToken) {
                  await firebaseUser.getIdToken(true);
                }
              } catch {}
              await new Promise(r => setTimeout(r, 250));
              userSnap = await getDoc(userDocRef);
            } else {
              throw userDocErr;
            }
          }

          if (userSnap.exists()) {
            const userData = { id: userSnap.id, ...userSnap.data() };
            let restData = null;
            if (userData.restaurantId && userData.role !== 'super_admin') {
              const restDocRef = doc(db, 'restaurants', userData.restaurantId);
              let restDoc = null;
              try {
                restDoc = await getDoc(restDocRef);
              } catch (restErr) {
                if (restErr?.code === 'permission-denied') {
                  await new Promise(r => setTimeout(r, 200));
                  restDoc = await getDoc(restDocRef).catch(() => null);
                }
              }
              if (restDoc?.exists()) {
                restData = { id: userData.restaurantId, ...restDoc.data() };
                if (restData.status === 'suspended' && userData.role !== 'admin' && userData.role !== 'super_admin') {
                  set({ loading: false, error: 'Restaurant account has been suspended. Please contact support.' });
                  await get().signOut();
                  return { ok: false, error: 'Restaurant account has been suspended. Please contact support.' };
                }

                // Auto-sync email to restaurant doc if missing, enabling mobile number login
                const effectiveEmail = userData.email || firebaseUser.email;
                if (userData.role === 'admin' && effectiveEmail && !restData.email) {
                  try {
                    const cleanEmail = effectiveEmail.trim().toLowerCase();
                    await updateDoc(restDocRef, { email: cleanEmail });
                    restData.email = cleanEmail;
                  } catch (syncErr) {
                    console.warn('Could not auto-sync email to restaurant doc:', syncErr);
                  }
                }
              }
            }
            if (userData.role === 'admin') {
              try {
                const owned = await getDocs(query(collection(db, 'restaurants'), where('ownerUid', '==', firebaseUser.uid)));
                const branches = owned.docs.map(branch => ({ ...branch.data(), id: branch.id }));
                const previousId = get().restaurant?.id;
                // A suspended primary branch must not lock the owner out of other paid branches.
                restData = branches.find(branch => branch.id === previousId && branch.status === 'approved')
                  || branches.find(branch => branch.id === restData?.id && branch.status === 'approved')
                  || branches.find(branch => branch.status === 'approved')
                  || restData || branches[0] || null;
              } catch (ownedErr) {
                console.warn('[loadUserData] querying owned branches error:', ownedErr);
                // Non-fatal: if querying all branches fails, fallback to primary restData
                if (!restData) throw ownedErr;
              }
            }
            // For super_admin, restData intentionally stays null so they enter the global Platform Console
            if (sequence !== authLoadSequence) return { ok: false, error: 'Session changed. Sign in again.' };
            set({
              user: firebaseUser,
              staffDoc: userData,
              restaurant: restData,
              loading: false,
              error: null,
            });
            return { ok: true };
          } else {
            if (sequence !== authLoadSequence) return { ok: false, error: 'Session changed. Sign in again.' };
            const error = 'Your account profile is unavailable. Contact the platform administrator.';
            set({ user: null, staffDoc: null, restaurant: null, loading: false, error });
            return { ok: false, error };
          }
        } catch (e) {
          console.error("loadUserData error:", e);
          const userFriendlyError = e?.code === 'permission-denied'
            ? 'Account profile access denied. Please try again or contact support.'
            : (e.message || 'Failed to load user profile');
          if (sequence === authLoadSequence) set({ user: null, staffDoc: null, restaurant: null, loading: false, error: userFriendlyError });
          return { ok: false, error: userFriendlyError };
        }
      },

      signOut: async () => {
        ++authLoadSequence; // Ignore late profile responses after logout.
        // Clear state synchronously
        set({ user: null, staffDoc: null, restaurant: null, loading: false });
        try {
          safeStorage.removeItem('restaurant-os-auth');
          safeStorage.removeItem('rupos_last_rest_id');
        } catch {}
        
        try {
          useSandboxStore?.getState?.()?.setEnabled?.(false);
        } catch {}

        try {
          useOrderStore.getState().clearCart();
          useOrderStore.getState().clearAllHeldOrders?.();
          useOrderStore.setState?.({
            activeOrders: [],
            onlineOrders: [],
            unreadOnlineCount: 0,
            settledOrderOverrides: {},
            notifiedReadyOrders: [],
            lastSoundedAlertTimestamps: {},
          });
          safeStorage.removeItem('dineos_settled_orders_cache');
          safeStorage.removeItem('dineos_held_orders');
          safeStorage.removeItem('dineos_active_cart');
        } catch (e) {
          console.error('Failed to clear order cart on sign out', e);
        }

        try {
          useMenuStore?.setState?.({ categories: [], search: '' });
          useStaffStore?.setState?.({ staff: [] });
          useTableStore?.setState?.({ tables: [], selectedTable: null });
          useTokenStore?.setState?.({ currentServing: null, latestIssued: null, queue: [], lastCalledAt: null });
          useShiftStore.setState({ activeShift: null });
          safeStorage.removeItem('dineos_active_shift');
        } catch {}

        if (auth) {
          await firebaseSignOut(auth);
        }
      },

      initAuthListener: () => {
        if (!auth) {
          set({ loading: false });
          return () => {};
        }
        return onAuthStateChanged(auth, async (user) => {
          if (isLoggingIn) return; // Prevent race condition with active loginWithPin or loginWithEmail

          const currentStaff = get().staffDoc;
          const currentRest = get().restaurant;
          const isStaffSession = Boolean(currentStaff?.isPinLogin && currentRest && currentStaff.role !== 'super_admin');

          if (user) {
            // Case 1: Staff session already active (waiter, cashier, kitchen, etc.)
            if (isStaffSession) {
              if (user.isAnonymous) {
                console.warn('[authStore] Staff PIN session has an anonymous Auth token; signing out so staff can re-authenticate.');
                toast.error('Staff session expired — please sign in again with your PIN', { id: 'auth-perm-err', duration: 6000 });
                await get().signOut();
                set({ error: 'Your staff session expired. Please sign in again with your PIN.' });
                return;
              }
              set({ user, loading: false });
              // Validate restaurant and active staff profile without signing out on transient network errors
              const restId = currentRest?.id || currentStaff?.restaurantId;
              if (restId && db) {
                try {
                  const rSnap = await getDoc(doc(db, 'restaurants', restId));
                  if (rSnap.exists()) {
                    const rData = rSnap.data();
                    if (rData.status === 'suspended') {
                      await get().signOut();
                      return;
                    }
                    set({ restaurant: { id: restId, ...rData } });
                  }
                  if (currentStaff?.id && !currentRest?.localStorageOnly) {
                    const sSnap = await getDoc(doc(db, 'restaurants', restId, 'staff', currentStaff.id));
                    if (!sSnap.exists() || sSnap.data()?.active === false) {
                      await get().signOut();
                      set({ error: 'Your staff account has been deactivated. Contact your manager.' });
                      return;
                    }
                    const sData = sSnap.data() || {};
                    if (sData.role && sData.role !== currentStaff.role) {
                      set({ staffDoc: { ...currentStaff, role: sData.role, name: sData.name || currentStaff.name } });
                    }
                  }
                } catch (restErr) {
                  if (restErr?.code === 'permission-denied') {
                    console.error('[authStore] Staff session denied by Firestore rules — forcing re-login:', restErr);
                    toast.error('Session lacks permission for this branch — please sign in again with your PIN', { id: 'auth-perm-err', duration: 6000 });
                    await get().signOut();
                    set({ error: 'Your staff session no longer has permission for this branch. Please sign in again with your PIN.' });
                    return;
                  }
                  console.warn('Could not verify restaurant/staff status online (offline mode):', restErr);
                }
              }
              return;
            }

            const sameUser = get().user?.uid === user.uid;
            if (!sameUser) set({ user: null, staffDoc: null, restaurant: null, loading: true });

            // Check if user authenticated via custom token with isPinLogin claim
            try {
              const tokenResult = await user.getIdTokenResult();
              if (tokenResult.claims && tokenResult.claims.isPinLogin) {
                // A PIN identity cannot inherit cached platform privileges.
                set({ user: null, staffDoc: null, restaurant: null, loading: false, error: 'Sign in again with your branch PIN.' });
                return;
              }
            } catch {}

            // Case 2: Anonymous user without staff profile — check if orphaned
            if (user.isAnonymous) {
              // Clean up orphaned anonymous session
              try {
                await firebaseSignOut(auth);
              } catch (err) {
                console.error(err);
              }
              set({ user: null, staffDoc: null, restaurant: null, loading: false });
              return;
            }

            // Case 3: Registered admin email/password user
            await get().loadUserData(user);

          } else {
            // No Firebase Auth user on initial tick
            if (isStaffSession) {
              // Retain active staff session without creating redundant anonymous auth users
              set({ loading: false });
            } else {
              // Not a staff session — clear state and show login screen
              ++authLoadSequence;
              set({ user: null, staffDoc: null, restaurant: null, loading: false });
            }
          }
        });
      },

      clearError: () => set({ error: null }),

      switchRestaurant: async (newRestaurant) => {
        const state = get();
        if (!newRestaurant?.id) {
          if (state.staffDoc?.role !== 'super_admin') return { ok: false, error: 'Select a branch.' };
        }
        let target = newRestaurant;
        if (newRestaurant?.id) {
          try {
            const snapshot = await getDoc(doc(db, 'restaurants', newRestaurant.id));
            if (!snapshot.exists()) {
              if (state.staffDoc?.role !== 'super_admin') return { ok: false, error: 'Branch no longer exists.' };
            } else {
              target = { ...snapshot.data(), id: snapshot.id };
            }
          } catch {
            if (state.staffDoc?.role !== 'super_admin') return { ok: false, error: 'Unable to verify this branch. Try again.' };
          }
        }
        if (!canSwitchBranch(state.user, state.staffDoc, target)) {
          return { ok: false, error: 'You can only switch to your own approved branches.' };
        }
        if (target?.id === state.restaurant?.id) {
          set({ restaurant: target });
          return { ok: true };
        }
        try {
          useSandboxStore?.getState?.()?.setEnabled?.(false);
        } catch {}
        try {
          useOrderStore.getState().clearCart?.();
          useOrderStore.getState().clearAllHeldOrders?.();
          useOrderStore.setState?.({
            activeOrders: [],
            onlineOrders: [],
            unreadOnlineCount: 0,
            settledOrderOverrides: {},
            notifiedReadyOrders: [],
            lastSoundedAlertTimestamps: {},
          });
          safeStorage.removeItem('dineos_settled_orders_cache');
          safeStorage.removeItem('dineos_held_orders');
          safeStorage.removeItem('dineos_active_cart');
        } catch {}
        useMenuStore.setState({ categories: [], loading: true, search: '' });
        useStaffStore.setState({ staff: [], loading: true });
        useTableStore.setState({ tables: [], selectedTable: null });
        useTokenStore?.setState?.({ currentServing: null, latestIssued: null, queue: [], lastCalledAt: null });
        useShiftStore.setState({ activeShift: null });
        safeStorage.removeItem('dineos_active_shift');
        set({ restaurant: target });
        return { ok: true };
      },

      updateRestaurantState: (updates) => {
        set(state => ({
          restaurant: state.restaurant ? { ...state.restaurant, ...updates } : updates
        }));
      },

      // Ensures a valid Firebase Auth session exists for public/unauthenticated Firestore writes.
      // Never downgrade an active staff PIN session into a claim-less anonymous Auth user.
      ensureAnonymousAuth: async () => {
        if (!auth) return;
        if (auth.currentUser) return;
        if (get().staffDoc?.isPinLogin) return;
        try {
          const cred = await signInAnonymously(auth);
          set({ user: cred.user });
        } catch (e) {
          console.warn('ensureAnonymousAuth deferred:', e?.message);
        }
      },

      // Helpers
      get role() { return get().staffDoc?.role ?? null; },
      get isAdmin() { return ['admin', 'super_admin'].includes(get().staffDoc?.role); },
      get isSuperAdmin() { return get().staffDoc?.role === 'super_admin'; },
      get isApproved() {
        if (get().isSuperAdmin) return true;
        const status = get().restaurant?.status;
        return status === 'approved' || status === 'active' || (!status && status !== 'pending' && status !== 'suspended');
      },
    }),
    {
      name: 'restaurant-os-auth',
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => {
        // Persist only the minimum needed to restore session on refresh
        const isSuper = s.staffDoc?.role === 'super_admin';
        return { 
          user: s.user ? { uid: s.user.uid, isPinLogin: Boolean(s.user.isPinLogin || s.staffDoc?.isPinLogin) } : null,
          staffDoc: s.staffDoc, 
          // Never persist a restaurant lock for super_admin
          restaurant: isSuper ? null : s.restaurant 
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.loading = false;
        }
      }
    }
  )
);
