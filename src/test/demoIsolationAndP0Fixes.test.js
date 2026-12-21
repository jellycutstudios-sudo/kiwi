// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  docs: new Map(),
  writes: [],
  batchSet: [],
  batchUpdate: [],
}));

vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, functions: null }));
vi.mock('firebase/auth', () => ({
  signInWithEmailAndPassword: vi.fn(),
  signOut: vi.fn(() => Promise.resolve()),
  onAuthStateChanged: () => () => {},
  signInWithCustomToken: vi.fn(),
  signInAnonymously: vi.fn(() => Promise.resolve({ user: { uid: 'anon_test' } })),
}));
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));
vi.mock('firebase/firestore', () => ({
  doc: (_db, ...parts) => ({ path: parts.join('/'), id: parts.at(-1) }),
  collection: (_db, ...parts) => ({ path: parts.join('/') }),
  where: vi.fn(),
  query: ref => ref,
  orderBy: vi.fn(),
  limit: vi.fn(),
  serverTimestamp: () => ({ __ts: true }),
  increment: (n) => ({ __inc: n }),
  arrayUnion: (v) => ({ __union: v }),
  Timestamp: {
    fromDate: (d) => ({ __date: d.toISOString() }),
    fromMillis: (ms) => ({ __ms: ms }),
  },
  getDoc: async (ref) => ({
    id: ref.path.split('/').at(-1),
    exists: () => mockState.docs.has(ref.path),
    data: () => mockState.docs.get(ref.path),
    ref,
  }),
  getDocs: async () => ({ docs: [], empty: true }),
  setDoc: vi.fn(async (ref, data) => { mockState.writes.push({ op: 'setDoc', path: ref.path, data }); }),
  updateDoc: vi.fn(async (ref, data) => { mockState.writes.push({ op: 'updateDoc', path: ref.path, data }); }),
  deleteDoc: vi.fn(async (ref) => { mockState.writes.push({ op: 'deleteDoc', path: ref.path }); }),
  addDoc: vi.fn(async (ref, data) => { mockState.writes.push({ op: 'addDoc', path: ref.path, data }); return { id: 'new_doc_1' }; }),
  onSnapshot: vi.fn(() => () => {}),
  runTransaction: vi.fn(async (_db, fn) => fn({
    get: async (ref) => ({ exists: () => mockState.docs.has(ref.path), data: () => mockState.docs.get(ref.path) }),
    set: (ref, data) => { mockState.writes.push({ op: 'txSet', path: ref.path, data }); },
  })),
  writeBatch: () => ({
    set: (ref, data) => { mockState.batchSet.push({ path: ref.path, data }); },
    update: (ref, data) => { mockState.batchUpdate.push({ path: ref.path, data }); },
    commit: async () => {},
  }),
}));

import { useAuthStore } from '../stores/authStore';
import { useSandboxStore } from '../stores/sandboxStore';
import { useOrderStore } from '../stores/orderStore';
import { useShiftStore } from '../stores/shiftStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { useTokenStore } from '../stores/tokenStore';
import { useKdsStore } from '../stores/kdsStore';
import { useMenuStore } from '../stores/menuStore';
import { localSyncChannel } from '../utils/localSyncChannel';

describe('P0 Demo→Live Isolation & Financial Correctness', () => {
  beforeEach(() => {
    const store = new Map();
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
      clear: () => { store.clear(); },
    };
    vi.stubGlobal('localStorage', mockStorage);
    mockState.docs.clear();
    mockState.writes.length = 0;
    mockState.batchSet.length = 0;
    mockState.batchUpdate.length = 0;

    useSandboxStore.setState({
      enabled: false,
      ordersByRestaurant: {},
      tablesByRestaurant: {},
      tokenSeqByRestaurant: {},
    });
    useAuthStore.setState({
      user: { uid: 'u1' },
      staffDoc: { id: 'staff_1', name: 'Cashier', role: 'cashier' },
      restaurant: { id: 'live_rest', name: 'Live Cafe', status: 'approved' },
      error: null,
      loading: false,
    });
    useOrderStore.setState({
      activeOrders: [],
      onlineOrders: [],
      settledOrderOverrides: {},
      heldOrders: [],
    });
    useShiftStore.setState({ activeShift: null });
    useOfflineQueueStore.setState({ queue: [], isSyncing: false });
    useTokenStore.setState({ currentServing: null, latestIssued: null, queue: [], lastCalledAt: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects demo/kiwi PIN aliases instead of mapping them to live rest1', async () => {
    mockState.docs.set('restaurants/rest1', { name: 'Real Live Rest', status: 'approved' });
    const resDemo = await useAuthStore.getState().loginWithPin('demo', '1234');
    expect(resDemo.ok).toBe(false);
    expect(useAuthStore.getState().restaurant?.id).not.toBe('rest1');

    const resKiwi = await useAuthStore.getState().loginWithPin('kiwi', '1234');
    expect(resKiwi.ok).toBe(false);
    expect(useAuthStore.getState().restaurant?.id).not.toBe('rest1');
  });

  it('resets sandbox enabled, heldOrders, overrides, and token display state on signOut', async () => {
    useSandboxStore.getState().setEnabled(true);
    useOrderStore.setState({
      heldOrders: [{ id: 'hold_1', items: [] }],
      settledOrderOverrides: { ord_1: { paid: true } },
      activeOrders: [{ id: 'ord_1', status: 'pending' }],
    });
    useTokenStore.setState({ currentServing: 12, latestIssued: 15, queue: [13, 14] });

    await useAuthStore.getState().signOut();

    expect(useSandboxStore.getState().enabled).toBe(false);
    expect(useOrderStore.getState().heldOrders).toEqual([]);
    expect(useOrderStore.getState().settledOrderOverrides).toEqual({});
    expect(useOrderStore.getState().activeOrders).toEqual([]);
    expect(useTokenStore.getState().currentServing).toBeNull();
  });

  it('offlineQueueStore.processQueue never uploads another restaurant or sandbox orders, and skips inventory re-depletion on settlement retries', async () => {
    mockState.docs.set('restaurants/live_rest/inventory/ing_1', { qty: 100 });
    useOfflineQueueStore.setState({
      queue: [
        { id: 'offline_demo_1', restaurantId: 'demo_rest', total: 500, paymentMethod: 'cash', paid: true, items: [], createdAt: new Date().toISOString() },
        { id: 'sandbox_123', restaurantId: 'live_rest', isSandbox: true, total: 200, paymentMethod: 'cash', paid: true, items: [], createdAt: new Date().toISOString() },
        {
          id: 'live_settle_retry',
          restaurantId: 'live_rest',
          syncedFromSettlement: true,
          total: 300,
          paymentMethod: 'cash',
          paid: true,
          items: [{ id: 'm1', qty: 2, recipe: [{ ingredientId: 'ing_1', qty: 5 }] }],
          createdAt: new Date().toISOString(),
        },
      ],
    });

    const result = await useOfflineQueueStore.getState().processQueue('live_rest');
    expect(result.syncedCount).toBe(1);
    expect(mockState.batchSet.map(b => b.path)).toEqual(['restaurants/live_rest/orders/live_settle_retry']);
    // No inventory re-depletion on settlement retry
    expect(mockState.batchUpdate.filter(b => b.path.includes('/inventory/'))).toHaveLength(0);
    // demo_rest order stays quarantined in queue; sandbox order dropped
    const remaining = useOfflineQueueStore.getState().queue;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('offline_demo_1');
  });

  it('settleOrder increments active shift sales for unpaid orders (regression test for wasAlreadyPaid bug)', async () => {
    useShiftStore.setState({
      activeShift: {
        id: 'shift_live_1',
        restaurantId: 'live_rest',
        status: 'open',
        startCash: 1000,
        expectedCash: 1000,
        cashSalesAmount: 0,
        cashSalesCount: 0,
        totalSalesAmount: 0,
      },
    });
    useOrderStore.setState({
      activeOrders: [
        {
          id: 'ord_unpaid_1',
          restaurantId: 'live_rest',
          type: 'dine-in',
          status: 'served',
          paid: false,
          paymentMethod: 'unpaid',
          total: 450,
          items: [{ id: 'i1', name: 'Pasta', price: 450, qty: 1 }],
        },
      ],
    });

    await useOrderStore.getState().settleOrder('live_rest', 'ord_unpaid_1', 'cash', 450);

    const shift = useShiftStore.getState().activeShift;
    expect(shift.cashSalesAmount).toBe(450);
    expect(shift.totalSalesAmount).toBe(450);
    expect(shift.expectedCash).toBe(1450);
    expect(shift.cashSalesCount).toBe(1);
  });

  it('blocks sandbox broadcasts, overrides, shift mutations, token writes, and menu 86 writes', async () => {
    const broadcastSpy = vi.spyOn(localSyncChannel, 'broadcast');
    useSandboxStore.getState().setEnabled(true);
    useShiftStore.setState({
      activeShift: { id: 'shift_1', restaurantId: 'live_rest', status: 'open', startCash: 500, expectedCash: 500, totalSalesAmount: 0 },
    });
    useSandboxStore.getState().upsertOrder('live_rest', {
      id: 'sandbox_ord_1',
      type: 'takeaway',
      status: 'pending',
      paid: false,
      paymentMethod: 'unpaid',
      total: 300,
      items: [{ id: 'i1', name: 'Tea', qty: 1, status: 'pending' }],
    });
    useOrderStore.setState({
      activeOrders: useSandboxStore.getState().getActiveOrders('live_rest'),
    });
    useMenuStore.setState({
      categories: [{ id: 'cat_1', name: 'Drinks', items: [{ id: 'tea', name: 'Tea', available: true }] }],
    });

    await useOrderStore.getState().settleOrder('live_rest', 'sandbox_ord_1', 'cash', 300);
    await useTokenStore.getState().callSpecificToken('live_rest', 77);
    await useKdsStore.getState().ringWaiterForOrder('live_rest', { id: 'sandbox_ord_1', items: [] });
    useShiftStore.getState().applySaleToActiveShift({ total: 300, method: 'cash' });
    await useMenuStore.getState().toggleItemAvailability('tea', 'live_rest', false);

    expect(useOrderStore.getState().settledOrderOverrides).toEqual({});
    expect(useShiftStore.getState().activeShift.totalSalesAmount).toBe(0);
    expect(broadcastSpy).not.toHaveBeenCalled();
    expect(mockState.writes).toHaveLength(0);
  });
});
