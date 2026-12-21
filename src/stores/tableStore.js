// Table Store — floor plan, table status management
import { create } from 'zustand';
import {
  collection, onSnapshot, doc, updateDoc, deleteDoc, setDoc
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuthStore } from './authStore';
import { useSandboxStore } from './sandboxStore';

const applySandboxTableOverrides = (restaurantId, tablesList) => {
  const sandboxState = useSandboxStore.getState();
  if (!sandboxState.enabled) return tablesList;
  const overrides = sandboxState.getTableOverrides(restaurantId);
  return tablesList.map(t => {
    const ov = overrides[t.id];
    if (ov) return { ...t, ...ov };
    return { ...t, status: 'free', currentOrderId: null, activeOrderId: null };
  });
};

const getInitialTables = (restaurantId = null) => {
  if (typeof localStorage === 'undefined') return [];
  try {
    const key = restaurantId ? `dineos_cached_tables_${restaurantId}` : 'dineos_cached_tables';
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const useTableStore = create((set, get) => {
  let activeUnsub = null;
  let subscribedRestId = null;
  let subCount = 0;

  return {
    tables: getInitialTables(),
    selectedTable: null,

    subscribe: (restaurantId) => {
      if (!restaurantId) return () => {};

      // Load cached tables for this specific restaurant immediately
      const cached = applySandboxTableOverrides(restaurantId, getInitialTables(restaurantId));
      if (subscribedRestId !== restaurantId) {
        set({ tables: cached });
      }

      // Check if already subscribed to this restaurant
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

      // Clean up previous subscription if any
      if (activeUnsub) {
        activeUnsub();
        activeUnsub = null;
        subCount = 0;
      }

      subscribedRestId = restaurantId;
      subCount = 1;

      const unsub = onSnapshot(
        collection(db, 'restaurants', restaurantId, 'tables'),
        (snap) => {
          const cloudTables = snap.docs.map(d => ({ id: d.id, ...d.data() }));

          set(state => {
            // Keep any locally created table that hasn't synced to cloud yet
            const cloudTableIds = new Set(cloudTables.map(t => t.id));
            const pendingLocal = state.tables.filter(t => !cloudTableIds.has(t.id) && t._isLocalPending);
            const merged = [...cloudTables, ...pendingLocal];

            try {
              if (typeof localStorage !== 'undefined' && restaurantId) {
                localStorage.setItem(`dineos_cached_tables_${restaurantId}`, JSON.stringify(merged));
              }
            } catch (e) {
              console.debug('[useTableStore] LocalStorage cache write skipped:', e);
            }

            const nextSelected = state.selectedTable
              ? (merged.find(t => t.id === state.selectedTable.id) || state.selectedTable)
              : null;
            return { tables: applySandboxTableOverrides(restaurantId, merged), selectedTable: nextSelected };
          });
        },
        (error) => {
          console.warn('[useTableStore] onSnapshot subscription notice:', error?.message);
        }
      );

      activeUnsub = () => {
        unsub();
        // Retain tables in memory so offline view never goes blank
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

    selectTable: (table) => set({ selectedTable: table }),
    clearSelection: () => set({ selectedTable: null }),

    addTable: async (restaurantId, tableData) => {
      // Generate authoritative Firestore doc ID upfront to eliminate race conditions & duplicate keys
      let tableId = tableData.id;
      if (!tableId && restaurantId) {
        try {
          const colRef = collection(db, 'restaurants', restaurantId, 'tables');
          tableId = doc(colRef).id;
        } catch {
          tableId = `tbl_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        }
      } else if (!tableId) {
        tableId = `tbl_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      }

      const newTable = {
        id: tableId,
        name: tableData.name,
        capacity: Number(tableData.capacity) || 4,
        shape: tableData.shape ?? 'rect',
        status: tableData.status ?? 'free',
        x: tableData.x ?? 100,
        y: tableData.y ?? 100,
        w: tableData.w ?? (tableData.shape === 'rect' && (Number(tableData.capacity) || 4) > 4 ? 120 : 90),
        h: tableData.h ?? (tableData.shape === 'rect' && (Number(tableData.capacity) || 4) > 4 ? 80 : 90),
        currentOrderId: null,
        activeOrderId: null,
        floor: tableData.floor ?? 'Ground Floor',
        section: tableData.section || tableData.floor || 'Ground Floor',
        _isLocalPending: true,
      };

      set(s => {
        const filtered = s.tables.filter(t => t.id !== newTable.id);
        const updated = [...filtered, newTable];
        const isSandbox = useSandboxStore.getState().enabled;
        if (!isSandbox) {
          try {
            if (typeof localStorage !== 'undefined' && restaurantId) {
              localStorage.setItem(`dineos_cached_tables_${restaurantId}`, JSON.stringify(updated));
            }
          } catch {}
        }
        return { tables: updated };
      });

      // Always commit to Firestore unless in Sandbox or Local-Only mode
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (useSandboxStore.getState().enabled || isLocalOnly) return newTable;

      if (restaurantId && db) {
        (async () => {
          try {
            await useAuthStore.getState().ensureAnonymousAuth?.().catch?.(() => {});
            const docRef = doc(db, 'restaurants', restaurantId, 'tables', newTable.id);
            const { _isLocalPending: _, ...firestorePayload } = newTable;
            await setDoc(docRef, firestorePayload);
            // Clear _isLocalPending locally & in cache so a future deletion on another device never resurrects this table
            set(s => {
              const cleaned = s.tables.map(t => t.id === newTable.id ? { ...t, _isLocalPending: false } : t);
              try {
                if (typeof localStorage !== 'undefined' && restaurantId) {
                  localStorage.setItem(`dineos_cached_tables_${restaurantId}`, JSON.stringify(cleaned));
                }
              } catch {}
              return { tables: cleaned };
            });
          } catch (e) {
            console.warn('[useTableStore] addTable cloud sync queued in local cache:', e?.message);
          }
        })();
      }

      return newTable;
    },

    updateTable: async (restaurantId, tableId, data) => {
      const isSandbox = useSandboxStore.getState().enabled;
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      set(s => {
        const updated = s.tables.map(t => t.id === tableId ? { ...t, ...data } : t);
        if (!isSandbox) {
          try {
            if (typeof localStorage !== 'undefined' && restaurantId) {
              localStorage.setItem(`dineos_cached_tables_${restaurantId}`, JSON.stringify(updated));
            }
          } catch {}
        }
        return {
          tables: updated,
          ...(s.selectedTable?.id === tableId ? { selectedTable: { ...s.selectedTable, ...data } } : {})
        };
      });

      if (isSandbox || isLocalOnly) return;

      if (restaurantId && db) {
        (async () => {
          try {
            await useAuthStore.getState().ensureAnonymousAuth?.().catch?.(() => {});
            await updateDoc(doc(db, 'restaurants', restaurantId, 'tables', tableId), data);
          } catch (e) {
            console.warn('[useTableStore] updateTable cloud sync deferred:', e?.message);
          }
        })();
      }
    },

    deleteTable: async (restaurantId, tableId) => {
      const isSandbox = useSandboxStore.getState().enabled;
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      set(s => {
        const updated = s.tables.filter(t => t.id !== tableId);
        if (!isSandbox) {
          try {
            if (typeof localStorage !== 'undefined' && restaurantId) {
              localStorage.setItem(`dineos_cached_tables_${restaurantId}`, JSON.stringify(updated));
            }
          } catch {}
        }
        return {
          tables: updated,
          ...(s.selectedTable?.id === tableId ? { selectedTable: null } : {})
        };
      });

      if (isSandbox || isLocalOnly) return;

      if (restaurantId && db) {
        (async () => {
          try {
            await useAuthStore.getState().ensureAnonymousAuth?.().catch?.(() => {});
            await deleteDoc(doc(db, 'restaurants', restaurantId, 'tables', tableId));
          } catch (e) {
            console.warn('[useTableStore] deleteTable cloud sync deferred:', e?.message);
          }
        })();
      }
    },

    refreshSandboxView: (restaurantId) => {
      if (!restaurantId) return;
      const baseTables = getInitialTables(restaurantId);
      if (baseTables.length > 0) {
        set({ tables: applySandboxTableOverrides(restaurantId, baseTables) });
      } else {
        set(s => ({ tables: applySandboxTableOverrides(restaurantId, s.tables) }));
      }
    },

    setLocalTableStatus: (restaurantId, tableId, status, orderId = null) => {
      const payload = {
        status,
        currentOrderId: orderId,
        activeOrderId: orderId,
      };
      const isSandbox = useSandboxStore.getState().enabled;
      if (isSandbox) {
        useSandboxStore.getState().setTableOverride(restaurantId, tableId, payload);
      }
      set(s => {
        const updated = s.tables.map(t => t.id === tableId ? { ...t, ...payload } : t);
        if (!isSandbox) {
          try {
            if (typeof localStorage !== 'undefined' && restaurantId) {
              localStorage.setItem(`dineos_cached_tables_${restaurantId}`, JSON.stringify(updated));
            }
          } catch {}
        }
        return { tables: updated };
      });
    },

    setTableStatus: async (restaurantId, tableId, status, orderId = null) => {
      const isSandboxOrder = String(orderId || '').startsWith('sandbox_');
      const isSandbox = useSandboxStore.getState().enabled || isSandboxOrder;
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      const payload = {
        status,
        currentOrderId: orderId,
        activeOrderId: orderId,
      };

      if (isSandboxOrder && !useSandboxStore.getState().enabled) {
        useSandboxStore.getState().setTableOverride(restaurantId, tableId, payload);
        return;
      }

      get().setLocalTableStatus(restaurantId, tableId, status, orderId);

      if (isSandbox || isLocalOnly) return;

      if (restaurantId && db) {
        (async () => {
          try {
            await useAuthStore.getState().ensureAnonymousAuth?.().catch?.(() => {});
            await updateDoc(doc(db, 'restaurants', restaurantId, 'tables', tableId), payload);
          } catch (e) {
            console.warn('[useTableStore] setTableStatus cloud sync deferred:', e?.message);
          }
        })();
      }
    },

    freeTable: async (restaurantId, tableId, orderId = null) => {
      if (String(orderId || '').startsWith('sandbox_')) {
        useSandboxStore.getState().setTableOverride(restaurantId, tableId, {
          status: 'free',
          currentOrderId: null,
          activeOrderId: null,
        });
        return;
      }
      // Ownership guard: if orderId was specified and the table is now occupied by a different order, leave it occupied
      if (orderId) {
        const table = (get().tables || []).find(t => t.id === tableId);
        const currentTableOrderId = table?.currentOrderId || table?.activeOrderId || null;
        if (currentTableOrderId && currentTableOrderId !== orderId) {
          return;
        }
      }
      await get().setTableStatus(restaurantId, tableId, 'free', null);
    },

    updateTableStatus: async (restaurantId, tableId, status, orderId = null) => {
      await get().setTableStatus(restaurantId, tableId, status, orderId);
    },
  };
});
