import { create } from 'zustand';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';

const getInitialStaff = (restaurantId = null) => {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(restaurantId ? `dineos_cached_staff_${restaurantId}` : 'dineos_cached_staff');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const useStaffStore = create((set) => {
  let activeUnsub = null;
  let subscribedRestId = null;
  let subCount = 0;
  const initialStaff = getInitialStaff();

  return {
    staff: initialStaff,
    loading: initialStaff.length === 0,
    error: null,

    setStaffList: (list, restaurantId = null) => {
      const seen = new Set();
      const sanitized = Array.isArray(list)
        ? list
            .filter(item => {
              if (!item?.id || seen.has(item.id)) return false;
              seen.add(item.id);
              return true;
            })
            .map(({ pin: _p, salaryRate: _sr, overtimeRate: _or, ...publicProfile }) => publicProfile)
        : [];
      const targetRestId = restaurantId || subscribedRestId;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('dineos_cached_staff', JSON.stringify(sanitized));
          if (targetRestId) {
            localStorage.setItem(`dineos_cached_staff_${targetRestId}`, JSON.stringify(sanitized));
          }
        }
      } catch {}
      set({ staff: sanitized });
    },

    subscribeStaff: (restaurantId) => {
      if (!restaurantId) return () => {};

      // If already subscribed to this restaurant, just increment the reference count
      if (subscribedRestId === restaurantId && activeUnsub) {
        subCount++;
        return () => {
          subCount--;
          if (subCount <= 0 && activeUnsub) {
            activeUnsub();
            activeUnsub = null;
            subscribedRestId = null;
            subCount = 0;
          }
        };
      }

      // Clean up previous subscription if switching restaurants
      if (activeUnsub) {
        activeUnsub();
        activeUnsub = null;
        subCount = 0;
      }

      const cached = getInitialStaff(restaurantId);
      set({ staff: cached, loading: cached.length === 0, error: null });
      subscribedRestId = restaurantId;
      subCount = 1;

      const q = collection(db, 'restaurants', restaurantId, 'staff');
      const unsub = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs.map((d) => {
            const data = d.data();
            // Sanitize sensitive credentials and compensation from the general staff roster
            const { pin: _p, salaryRate: _sr, overtimeRate: _or, ...publicProfile } = data;
            return { id: d.id, ...publicProfile };
          });
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem('dineos_cached_staff', JSON.stringify(list));
              localStorage.setItem(`dineos_cached_staff_${restaurantId}`, JSON.stringify(list));
            }
          } catch {}
          set({ staff: list, loading: false });
        },
        (err) => {
          console.error('[useStaffStore] Subscription error:', err);
          set({ error: err.message, loading: false });
        }
      );

      activeUnsub = () => {
        unsub();
        // Retain staff in memory so offline views and PIN logins are never lost
      };

      return () => {
        subCount--;
        if (subCount <= 0 && activeUnsub) {
          activeUnsub();
          activeUnsub = null;
          subscribedRestId = null;
          subCount = 0;
        }
      };
    },

    unsubscribeStaff: () => {
      if (activeUnsub) {
        activeUnsub();
        activeUnsub = null;
        subscribedRestId = null;
        subCount = 0;
      }
    },
  };
});
