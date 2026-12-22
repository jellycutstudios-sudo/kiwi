// Sandbox Store — Local-only testing/practice space isolated from live Firestore sales
import { create } from 'zustand';

const ENABLED_KEY = 'dineos_sandbox_enabled';
const ORDERS_KEY = 'dineos_sandbox_orders_v1';
const TABLES_KEY = 'dineos_sandbox_tables_v1';
const TOKENS_KEY = 'dineos_sandbox_tokens_v1';

const readJson = (key, fallback) => {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const writeJson = (key, value) => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
};

const ACTIVE_STATUSES = ['pending', 'preparing', 'ready'];

export const useSandboxStore = create((set, get) => ({
  enabled: (() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(ENABLED_KEY) === 'true';
    } catch {
      return false;
    }
  })(),
  ordersByRestaurant: readJson(ORDERS_KEY, {}),
  tablesByRestaurant: readJson(TABLES_KEY, {}),
  tokenSeqByRestaurant: readJson(TOKENS_KEY, {}),

  setEnabled: (nextEnabled) => {
    const enabled = Boolean(nextEnabled);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ENABLED_KEY, enabled ? 'true' : 'false');
      }
    } catch {}
    set({ enabled });
    return enabled;
  },

  getOrders: (restaurantId) => {
    if (!restaurantId) return [];
    return get().ordersByRestaurant[restaurantId] || [];
  },

  getActiveOrders: (restaurantId) => {
    return get()
      .getOrders(restaurantId)
      .filter(o => ACTIVE_STATUSES.includes(o.status || 'pending'));
  },

  upsertOrder: (restaurantId, orderObj) => {
    if (!restaurantId || !orderObj?.id) return;
    set(state => {
      const existing = state.ordersByRestaurant[restaurantId] || [];
      const idx = existing.findIndex(o => o.id === orderObj.id);
      const nextList = idx >= 0
        ? existing.map(o => (o.id === orderObj.id ? { ...o, ...orderObj } : o))
        : [orderObj, ...existing];
      const ordersByRestaurant = { ...state.ordersByRestaurant, [restaurantId]: nextList };
      writeJson(ORDERS_KEY, ordersByRestaurant);
      return { ordersByRestaurant };
    });
  },

  updateOrder: (restaurantId, orderId, patch) => {
    if (!restaurantId || !orderId) return;
    set(state => {
      const existing = state.ordersByRestaurant[restaurantId] || [];
      if (!existing.some(o => o.id === orderId)) return state;
      const nextList = existing.map(o => (o.id === orderId ? { ...o, ...patch } : o));
      const ordersByRestaurant = { ...state.ordersByRestaurant, [restaurantId]: nextList };
      writeJson(ORDERS_KEY, ordersByRestaurant);
      return { ordersByRestaurant };
    });
  },

  setTableOverride: (restaurantId, tableId, payload) => {
    if (!restaurantId || !tableId) return;
    set(state => {
      const restTables = state.tablesByRestaurant[restaurantId] || {};
      const nextRestTables = { ...restTables, [tableId]: payload };
      const tablesByRestaurant = { ...state.tablesByRestaurant, [restaurantId]: nextRestTables };
      writeJson(TABLES_KEY, tablesByRestaurant);
      return { tablesByRestaurant };
    });
  },

  getTableOverrides: (restaurantId) => {
    if (!restaurantId) return {};
    return get().tablesByRestaurant[restaurantId] || {};
  },

  nextToken: (restaurantId) => {
    if (!restaurantId) return 1;
    const current = Number(get().tokenSeqByRestaurant[restaurantId]) || 0;
    const next = current + 1;
    set(state => {
      const tokenSeqByRestaurant = { ...state.tokenSeqByRestaurant, [restaurantId]: next };
      writeJson(TOKENS_KEY, tokenSeqByRestaurant);
      return { tokenSeqByRestaurant };
    });
    return next;
  },

  clearSandbox: (restaurantId) => {
    if (!restaurantId) return;
    set(state => {
      const ordersByRestaurant = { ...state.ordersByRestaurant, [restaurantId]: [] };
      const tablesByRestaurant = { ...state.tablesByRestaurant, [restaurantId]: {} };
      const tokenSeqByRestaurant = { ...state.tokenSeqByRestaurant, [restaurantId]: 0 };
      writeJson(ORDERS_KEY, ordersByRestaurant);
      writeJson(TABLES_KEY, tablesByRestaurant);
      writeJson(TOKENS_KEY, tokenSeqByRestaurant);
      return { ordersByRestaurant, tablesByRestaurant, tokenSeqByRestaurant };
    });
  },
}));

// Cross-tab storage listener: keep Sandbox orders/tables/tokens hydrated across open tabs
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key) return;
    if (event.key === ORDERS_KEY) {
      useSandboxStore.setState({ ordersByRestaurant: readJson(ORDERS_KEY, {}) });
    } else if (event.key === TABLES_KEY) {
      useSandboxStore.setState({ tablesByRestaurant: readJson(TABLES_KEY, {}) });
    } else if (event.key === TOKENS_KEY) {
      useSandboxStore.setState({ tokenSeqByRestaurant: readJson(TOKENS_KEY, {}) });
    } else if (event.key === ENABLED_KEY) {
      useSandboxStore.setState({ enabled: event.newValue === 'true' });
    }
  });
}
