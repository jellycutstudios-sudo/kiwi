// Token Store — manages token issuance and TV display
import { create } from 'zustand';
import {
  doc, onSnapshot, runTransaction, serverTimestamp, setDoc, increment
} from 'firebase/firestore';
import { db } from '../firebase';
import { getTodayKey } from '../utils/timezoneUtils';
import { useAuthStore } from './authStore';
import { useOfflineQueueStore } from './offlineQueueStore';
import { useSandboxStore } from './sandboxStore';
import { localSyncChannel } from '../utils/localSyncChannel';

const todayKey = () => {
  const restaurant = useAuthStore.getState().restaurant;
  return getTodayKey(restaurant);
};

export const useTokenStore = create((set, get) => ({
  currentServing: null,
  latestIssued:   null,
  queue:          [],
  loading:        false,

  // Issue the next token (returns token number quickly online & offline without stalling)
  issueToken: async (restaurantId) => {
    if (useSandboxStore.getState().enabled) {
      const next = useSandboxStore.getState().nextToken(restaurantId);
      set({ latestIssued: next });
      return next;
    }
    const tKey = todayKey();
    const tokenRef = doc(db, 'restaurants', restaurantId, 'tokens', tKey);
    const localKey = `dineos_token_seq_${restaurantId}_${tKey}`;

    const issueLocallyAndQueue = () => {
      const stored = typeof localStorage !== 'undefined'
        ? parseInt(localStorage.getItem(localKey) || '0', 10) || 0
        : 0;
      const inMem = Number(get().latestIssued) || 0;
      const next = Math.max(stored, inMem) + 1;
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(localKey, next.toString());
      }
      set({ latestIssued: next });
      setDoc(tokenRef, { latest: increment(1) }, { merge: true }).catch(() => {});
      return next;
    };

    const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false)
      || useOfflineQueueStore.getState?.()?.isOnline === false;

    // Fast-path for offline mode: generate sequence immediately without waiting on network
    if (isOffline) {
      try {
        return issueLocallyAndQueue();
      } catch (err) {
        console.warn('Offline token fallback error:', err);
      }
    }

    let timeoutId = null;
    let timedOut = false;
    try {
      const TOKEN_TX_TIMEOUT_MS = 450;
      const txPromise = runTransaction(db, async (tx) => {
        const snap = await tx.get(tokenRef);
        const latest = snap.exists() ? (snap.data().latest ?? 0) : 0;
        const next = latest + 1;
        tx.set(tokenRef, {
          latest: next,
          current: snap.exists() ? (snap.data().current ?? 0) : 0,
        }, { merge: true });
        return next;
      }).catch((err) => {
        if (timedOut) return null;
        throw err;
      });
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error('Token transaction timeout'));
        }, TOKEN_TX_TIMEOUT_MS);
      });
      const newToken = await Promise.race([txPromise, timeoutPromise]);
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(localKey, newToken.toString());
      }
      set({ latestIssued: newToken });
      return newToken;
    } catch (e) {
      console.warn('Token transaction deferred/timed out (falling back to local sequence):', e?.message);
      try {
        return issueLocallyAndQueue();
      } catch (fallbackErr) {
        console.error('Fatal token fallback error:', fallbackErr);
        return 1;
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  },


  // Call a specific token number directly (cashier/KDS action)
  callSpecificToken: async (restaurantId, tokenNumber) => {
    const cleanNum = Number(tokenNumber) || tokenNumber;
    const callTime = Date.now();
    const isSandbox = useSandboxStore.getState().enabled;
    set(s => ({
      currentServing: cleanNum,
      lastCalledAt: callTime,
      queue: (s.queue || []).filter(t => t !== cleanNum)
    }));

    // Sandbox Mode: never broadcast or write test tokens to live TV displays / Firestore
    if (isSandbox) return;

    try {
      localSyncChannel.broadcast('TOKEN_CALLED', {
        tokenNumber: cleanNum,
        callTime,
        restaurantId,
        isSandbox: false
      });
    } catch {}

    try {
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (!isLocalOnly && typeof navigator !== 'undefined' && navigator.onLine) {
        const tokenRef = doc(db, 'restaurants', restaurantId, 'tokens', todayKey());
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(tokenRef);
          tx.set(tokenRef, {
            current: Number(cleanNum) || cleanNum,
            latest: snap.exists() ? (snap.data().latest ?? (Number(cleanNum) || 0)) : (Number(cleanNum) || 0),
            lastCalledAt: serverTimestamp()
          }, { merge: true });
        });
      }
    } catch (err) {
      console.warn('callSpecificToken cloud transaction deferred:', err);
    }
  },

  // Subscribe to real-time token state (for TV display and cashier)
  subscribe: (restaurantId) => {
    let currentUnsub = null;
    let timeoutId = null;

    const setupSubscription = () => {
      if (currentUnsub) currentUnsub();
      
      const tokenRef = doc(db, 'restaurants', restaurantId, 'tokens', todayKey());
      currentUnsub = onSnapshot(tokenRef, (snap) => {
        if (useSandboxStore.getState().enabled) return;
        if (snap.exists()) {
          const { current = 0, latest = 0, lastCalledAt = null } = snap.data();
          const callTime = lastCalledAt?.toDate ? lastCalledAt.toDate().getTime() : Date.now();
          const queue = Array.from(
            { length: Math.max(0, latest - current) },
            (_, i) => current + i + 1
          ).slice(0, 10);
          set({ currentServing: current, latestIssued: latest, queue, lastCalledAt: callTime });
        } else {
          set({ currentServing: 0, latestIssued: 0, queue: [], lastCalledAt: null });
        }
      });

      // Calculate time until midnight to reset subscription
      const now = new Date();
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const msUntilMidnight = tomorrow - now;
      
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        setupSubscription(); // Re-subscribe when the day changes
      }, msUntilMidnight + 1000); // Add 1 second buffer
    };

    setupSubscription();

    return () => {
      if (currentUnsub) currentUnsub();
      if (timeoutId) clearTimeout(timeoutId);
    };
  },
}));

// Cross-Tab BroadcastChannel listener: ensures multi-screen Token TV Displays update in real time
localSyncChannel.subscribe((msg) => {
  const { type, payload } = msg || {};
  if (type === 'TOKEN_CALLED' && payload) {
    if (Boolean(payload.isSandbox) !== Boolean(useSandboxStore.getState().enabled)) return;
    const currentRestId = useAuthStore.getState().restaurant?.id;
    if (payload.restaurantId && currentRestId && payload.restaurantId !== currentRestId) return;
    useTokenStore.setState(s => ({
      currentServing: payload.tokenNumber,
      lastCalledAt: payload.callTime || Date.now(),
      queue: (s.queue || []).filter(t => t !== payload.tokenNumber)
    }));
  }
});
