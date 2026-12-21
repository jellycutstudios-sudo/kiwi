import { create } from 'zustand';
import { collection, onSnapshot, doc, writeBatch, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuthStore } from './authStore';
import { useSandboxStore } from './sandboxStore';

export function sortCategories(cats) {
  if (!Array.isArray(cats)) return [];
  return [...cats].sort((a, b) => {
    const orderA = typeof a?.order === 'number' ? a.order : 999;
    const orderB = typeof b?.order === 'number' ? b.order : 999;
    if (orderA !== orderB) return orderA - orderB;
    return (a?.name || '').localeCompare(b?.name || '');
  });
}

const getInitialCategories = (restaurantId = null) => {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(restaurantId ? `dineos_cached_menu_${restaurantId}` : 'dineos_cached_menu');
    return raw ? sortCategories(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
};

export function checkHasMenuImages(categories) {
  if (!Array.isArray(categories) || categories.length === 0) return false;
  return categories.some((cat) =>
    Array.isArray(cat?.items) &&
    cat.items.some((item) => {
      const img = item?.imageUrl || item?.image;
      return typeof img === 'string' && img.trim().length > 0;
    })
  );
}

const getInitialDensity = (cats) => {
  if (typeof localStorage === 'undefined') return 'visual';
  const saved = localStorage.getItem('kiwi_pos_density');
  const isManual = localStorage.getItem('kiwi_pos_density_manual') === 'true';

  // If user explicitly chose a manual setting, honor it
  if (isManual && (saved === 'dense' || saved === 'visual')) {
    return saved;
  }

  // Automatic decide: 0 images -> Fast Keys ('dense'); >= 1 image -> Cards ('visual')
  if (Array.isArray(cats) && cats.length > 0) {
    return checkHasMenuImages(cats) ? 'visual' : 'dense';
  }

  return saved || 'visual';
};

export const useMenuStore = create((set, get) => {
  let activeUnsub = null;
  let subscribedRestId = null;
  let subCount = 0;
  const initialCats = getInitialCategories();
  const initialDensity = getInitialDensity(initialCats);

  return {
    categories: initialCats,
    loading: initialCats.length === 0,
    error: null,
    search: '',
    setSearch: (valOrFn) => set((state) => ({
      search: typeof valOrFn === 'function' ? String(valOrFn(state.search) || '') : String(valOrFn || '')
    })),

    searchModalOpen: false,
    setSearchModalOpen: (searchModalOpen) => set({ searchModalOpen }),

    catFirstOverview: true,
    setCatFirstOverview: (catFirstOverview) => set({ catFirstOverview }),

    dietaryFilter: (typeof localStorage !== 'undefined' ? localStorage.getItem('kiwi_pos_dietary') : null) || 'all',
    setDietaryFilter: (valOrFn) => {
      set((state) => {
        const next = typeof valOrFn === 'function' ? valOrFn(state.dietaryFilter) : valOrFn;
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('kiwi_pos_dietary', next);
          }
        } catch {}
        const shouldOpenItems = next !== 'all' && state.catFirstOverview;
        return { 
          dietaryFilter: next,
          ...(shouldOpenItems ? { catFirstOverview: false } : {})
        };
      });
    },

    menuDensity: initialDensity,
    manualDensityOverride: typeof localStorage !== 'undefined' && localStorage.getItem('kiwi_pos_density_manual') === 'true',
    storeDefaultLayout: 'auto',
    hasImages: checkHasMenuImages(initialCats),

    setStoreDefaultLayout: (layout) => {
      const normalized = (layout === 'visual' || layout === 'dense') ? layout : 'auto';
      let lsManual = false;
      try {
        lsManual = typeof localStorage !== 'undefined' && localStorage.getItem('kiwi_pos_density_manual') === 'true';
      } catch { /* ignore */ }
      const isManual = Boolean(get().manualDensityOverride || lsManual);
      const next = { storeDefaultLayout: normalized };
      if (!isManual) {
        const cats = get().categories;
        const hasImages = get().hasImages ?? checkHasMenuImages(cats);
        next.menuDensity = normalized === 'auto'
          ? (hasImages ? 'visual' : (cats.length > 0 ? 'dense' : get().menuDensity))
          : normalized;
      }
      set(next);
    },

    setMenuDensity: (menuDensity, isManual = false) => {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('kiwi_pos_density', menuDensity);
          if (isManual) {
            localStorage.setItem('kiwi_pos_density_manual', 'true');
          }
        }
      } catch {}
      set((state) => ({
        menuDensity,
        manualDensityOverride: isManual ? true : state.manualDensityOverride,
      }));
    },

    setCategories: (cats) => {
      const sortedCats = sortCategories(cats);
      const hasImages = checkHasMenuImages(sortedCats);
      let lsManual = false;
      try {
        lsManual = typeof localStorage !== 'undefined' && localStorage.getItem('kiwi_pos_density_manual') === 'true';
      } catch { /* ignore */ }
      const isManual = Boolean(get().manualDensityOverride || lsManual);
      const storeDefault = get().storeDefaultLayout;

      let nextDensity = get().menuDensity;

      // Respect manual per-device override even when menu images are added/removed
      if (!isManual) {
        if (storeDefault === 'visual' || storeDefault === 'dense') {
          nextDensity = storeDefault;
        } else if (hasImages) {
          nextDensity = 'visual'; // Switch to Cards view
        } else if (sortedCats.length > 0) {
          nextDensity = 'dense';  // Switch to Fast Keys view
        }
      }

      set({
        categories: sortedCats,
        loading: false,
        hasImages,
        menuDensity: nextDensity,
      });
    },

    reorderCategories: async (newCategories, restaurantId) => {
      if (!Array.isArray(newCategories)) return;
      const reindexed = newCategories.map((c, idx) => ({ ...c, order: idx }));
      get().setCategories(reindexed);
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('dineos_cached_menu', JSON.stringify(reindexed));
          if (restaurantId) {
            localStorage.setItem(`dineos_cached_menu_${restaurantId}`, JSON.stringify(reindexed));
          }
        }
      } catch (e) {
        console.debug('[useMenuStore] LocalStorage cache write skipped:', e);
      }

      if (restaurantId && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const batch = writeBatch(db);
          reindexed.forEach(cat => {
            if (cat.id) {
              const docRef = doc(db, 'restaurants', restaurantId, 'menu', cat.id);
              batch.update(docRef, { order: cat.order });
            }
          });
          await batch.commit();
        } catch (e) {
          console.warn('[useMenuStore] Batch reorder cloud sync deferred:', e?.message);
        }
      }
    },

    reorderItems: async (categoryId, newItems, restaurantId) => {
      if (!categoryId || !Array.isArray(newItems)) return;
      const currentCats = get().categories;
      const updatedCats = currentCats.map(c => c.id === categoryId ? { ...c, items: newItems } : c);
      get().setCategories(updatedCats);
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('dineos_cached_menu', JSON.stringify(updatedCats));
          if (restaurantId) {
            localStorage.setItem(`dineos_cached_menu_${restaurantId}`, JSON.stringify(updatedCats));
          }
        }
      } catch (e) {
        console.debug('[useMenuStore] LocalStorage item cache write skipped:', e);
      }

      if (restaurantId && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const docRef = doc(db, 'restaurants', restaurantId, 'menu', categoryId);
          await updateDoc(docRef, { items: newItems });
        } catch (e) {
          console.warn('[useMenuStore] Item reorder cloud sync deferred:', e?.message);
        }
      }
    },

    toggleItemAvailability: async (itemId, restaurantId, nextAvailable) => {
      if (!itemId) return { ok: false };
      const currentCats = get().categories || [];
      let targetCatId = null;
      let resolvedAvailable = typeof nextAvailable === 'boolean' ? nextAvailable : false;
      let targetItemName = '';

      const previousCats = currentCats;
      const resolveItemIndex = (items) => {
        const exactIdx = items.findIndex(i => i.id === itemId);
        if (exactIdx !== -1) return exactIdx;
        // Fallback for customized POS cart items whose id appends modifier suffixes (e.g. "boneless-opt1-opt2")
        const candidates = items
          .map((i, idx) => ({ id: i.id, idx }))
          .filter(entry => entry.id && String(itemId).startsWith(`${entry.id}-`))
          .sort((a, b) => String(b.id).length - String(a.id).length);
        return candidates.length > 0 ? candidates[0].idx : -1;
      };

      const updatedCats = currentCats.map(cat => {
        const items = cat.items || [];
        const idx = resolveItemIndex(items);
        if (idx === -1) return cat;
        targetCatId = cat.id;
        const currItem = items[idx];
        const matchedItemId = currItem.id;
        resolvedAvailable = typeof nextAvailable === 'boolean' ? nextAvailable : (currItem.available === false);
        targetItemName = currItem.name || '';
        const nextItems = items.map(i => (i.id === matchedItemId ? { ...i, available: resolvedAvailable } : i));
        return { ...cat, items: nextItems };
      });

      if (!targetCatId) return { ok: false, error: 'Menu item not found' };
      get().setCategories(updatedCats);

      if (useSandboxStore.getState().enabled) {
        return { ok: true, available: resolvedAvailable, name: targetItemName, isSandbox: true };
      }

      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (!isLocalOnly && restaurantId && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const targetCat = updatedCats.find(c => c.id === targetCatId);
          const docRef = doc(db, 'restaurants', restaurantId, 'menu', targetCatId);
          await updateDoc(docRef, { items: targetCat?.items || [] });
        } catch (e) {
          console.warn('[useMenuStore] Item 86 cloud sync failed:', e?.message);
          get().setCategories(previousCats);
          return { ok: false, error: e?.message || 'Permission denied' };
        }
      }

      try {
        if (typeof localStorage !== 'undefined' && restaurantId) {
          localStorage.setItem(`dineos_cached_menu_${restaurantId}`, JSON.stringify(updatedCats));
        }
      } catch (e) {
        console.debug('[useMenuStore] LocalStorage availability cache write skipped:', e);
      }

      return { ok: true, available: resolvedAvailable, name: targetItemName };
    },

    isFocusMode: typeof localStorage !== 'undefined' ? localStorage.getItem('kiwi_pos_focus') === 'true' : false,
    setIsFocusMode: (action) => {
      set((state) => {
        const nextVal = typeof action === 'function' ? action(state.isFocusMode) : action;
        try {
          if (typeof localStorage !== 'undefined') localStorage.setItem('kiwi_pos_focus', String(nextVal));
        } catch {}
        return { isFocusMode: nextVal };
      });
    },

    subscribeMenu: (restaurantId) => {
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

      // If we have cached categories, keep them visible so there is zero flicker
      const cached = getInitialCategories(restaurantId);
      set({ categories: cached, loading: cached.length === 0, error: null });
      subscribedRestId = restaurantId;
      subCount = 1;

      const q = collection(db, 'restaurants', restaurantId, 'menu');
      const unsub = onSnapshot(
        q,
        (snap) => {
          const cats = sortCategories(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem('dineos_cached_menu', JSON.stringify(cats));
              localStorage.setItem(`dineos_cached_menu_${restaurantId}`, JSON.stringify(cats));
            }
          } catch (e) {
            console.debug('[useMenuStore] LocalStorage cache write skipped:', e);
          }
          get().setCategories(cats);
        },
        (err) => {
          console.error('[useMenuStore] Subscription error:', err);
          set({ error: err.message, loading: false });
        }
      );

      activeUnsub = () => {
        unsub();
        // Do not clear categories on unsub so offline/tab switching retains the menu instantly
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

    unsubscribeMenu: () => {
      if (activeUnsub) {
        activeUnsub();
        activeUnsub = null;
        subscribedRestId = null;
        subCount = 0;
      }
    },
  };
});
