// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockState = vi.hoisted(() => ({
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
  getDoc: async (ref) => ({ id: ref.path.split('/').at(-1), exists: () => false, data: () => ({}), ref }),
  getDocs: async () => ({ docs: [], empty: true }),
  setDoc: vi.fn(async (ref, data) => { mockState.writes.push({ op: 'setDoc', path: ref.path, data }); }),
  updateDoc: vi.fn(async (ref, data) => { mockState.writes.push({ op: 'updateDoc', path: ref.path, data }); }),
  deleteDoc: vi.fn(),
  addDoc: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  runTransaction: vi.fn(),
  writeBatch: () => ({
    set: (ref, data) => { mockState.batchSet.push({ path: ref.path, data }); },
    update: (ref, data) => { mockState.batchUpdate.push({ path: ref.path, data }); },
    commit: async () => {},
  }),
}));

import { useAuthStore } from '../stores/authStore';
import { useOrderStore } from '../stores/orderStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { useShiftStore } from '../stores/shiftStore';
import { useKdsStore } from '../stores/kdsStore';
import { useSandboxStore } from '../stores/sandboxStore';

describe('P1 Orders & KDS Regression Fixes', () => {
  beforeEach(() => {
    const store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
      clear: () => { store.clear(); },
    });
    mockState.writes.length = 0;
    mockState.batchSet.length = 0;
    mockState.batchUpdate.length = 0;

    useSandboxStore.setState({ enabled: false, ordersByRestaurant: {}, tablesByRestaurant: {}, tokenSeqByRestaurant: {} });
    useAuthStore.setState({
      user: { uid: 'u1' },
      staffDoc: { id: 's1', name: 'Cashier', role: 'cashier' },
      restaurant: { id: 'rest_p1', name: 'Test Bistro', status: 'approved' },
    });
    useOrderStore.setState({
      items: [],
      activeOrders: [],
      settledOrderOverrides: {},
      tipAmount: 0,
      redeemingPoints: false,
      customer: null,
      terminalTx: null,
      activeSeat: null,
    });
    useShiftStore.setState({
      activeShift: {
        id: 'shift_p1',
        restaurantId: 'rest_p1',
        status: 'open',
        startCash: 1000,
        expectedCash: 1000,
        cashSalesAmount: 0,
        cashSalesCount: 0,
        totalSalesAmount: 0,
      },
    });
    useOfflineQueueStore.setState({ queue: [], isSyncing: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loadOrderToCart clears previous customer tip, loyalty, terminalTx, activeSeat and preserves skipKitchen', () => {
    useOrderStore.setState({
      tipAmount: 150,
      redeemingPoints: true,
      customer: { name: 'Old Guest', phone: '9999999999', points: 500 },
      terminalTx: { rrn: 'OLD_RRN' },
      activeSeat: 3,
    });

    useOrderStore.getState().loadOrderToCart({
      id: 'ord_new_1',
      type: 'dine-in',
      tableId: 't1',
      tableName: 'T1',
      items: [
        { id: 'coke', name: 'Cola', price: 60, qty: 1, skipKitchen: true },
        { id: 'pasta', name: 'Pasta', price: 240, qty: 1, skipKitchen: false },
      ],
    });

    const state = useOrderStore.getState();
    expect(state.tipAmount).toBe(0);
    expect(state.redeemingPoints).toBe(false);
    expect(state.customer).toBeNull();
    expect(state.terminalTx).toBeNull();
    expect(state.activeSeat).toBeNull();
    expect(state.items[0].skipKitchen).toBe(true);
    expect(state.items[1].skipKitchen).toBe(false);
  });

  it('offlineQueueStore.enqueueOrder skips local shift increment when skipLocalShiftUpdate is true', () => {
    useOfflineQueueStore.getState().enqueueOrder(
      {
        id: 'ord_retry_1',
        total: 400,
        paymentMethod: 'cash',
        paid: true,
        skipLocalShiftUpdate: true,
        items: [],
      },
      { id: 'rest_p1', modes: ['pos'] }
    );

    expect(useShiftStore.getState().activeShift.totalSalesAmount).toBe(0);
    expect(useShiftStore.getState().activeShift.expectedCash).toBe(1000);
  });

  it('kdsStore excludes skipKitchen items from station status updates and allReady computation', async () => {
    const order = {
      id: 'ord_mixed_1',
      status: 'pending',
      items: [
        { id: 'water', name: 'Water Bottle', station: 'Kitchen', status: 'pending', skipKitchen: true },
        { id: 'burger', name: 'Burger', station: 'Grill', status: 'pending', skipKitchen: false },
      ],
    };
    useOrderStore.setState({ activeOrders: [order] });

    const res = await useKdsStore.getState().updateKDSStationStatus('rest_p1', order, 'All', 'ready');
    expect(res.overallStatus).toBe('ready');
    expect(res.updates.items[0].status).toBe('pending'); // skipKitchen item untouched
    expect(res.updates.items[1].status).toBe('ready');
  });

  it('submitOrder editing an offline_ order never writes orphaned shift, inventory, customer, or table mutations to Firestore', async () => {
    useOfflineQueueStore.setState({
      queue: [
        {
          id: 'offline_12345',
          restaurantId: 'rest_p1',
          type: 'dine-in',
          tableId: 't1',
          tableName: 'T1',
          status: 'pending',
          paymentMethod: 'unpaid',
          paid: false,
          total: 200,
          items: [{ id: 'burger', name: 'Burger', price: 200, qty: 1, recipe: [{ ingredientId: 'bun', qty: 1 }] }],
        },
      ],
    });
    useOrderStore.setState({
      editingOrderId: 'offline_12345',
      orderType: 'dine-in',
      tableId: 't1',
      tableName: 'T1',
      paymentMethod: 'cash',
      customerPhone: '9876543210',
      items: [{ id: 'burger', name: 'Burger', price: 200, qty: 2, recipe: [{ ingredientId: 'bun', qty: 1 }] }],
    });

    await useOrderStore.getState().submitOrder(
      { id: 'rest_p1', name: 'Test Bistro', currency: 'INR' },
      's1'
    );

    expect(mockState.batchSet).toHaveLength(0);
    expect(mockState.batchUpdate).toHaveLength(0);
  });
});
