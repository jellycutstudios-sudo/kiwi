// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = {
  batchCommitFn: vi.fn(),
  getDocFn: vi.fn(),
};

vi.mock('../firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'test-uid' } },
  functions: {},
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal();
  let seq = 1;
  return {
    ...actual,
    collection: vi.fn(() => ({ __type: 'collection' })),
    doc: vi.fn((...args) => ({ id: args.length >= 2 ? String(args[args.length - 1]) : `gen-order-${seq++}` })),
    getDoc: (...args) => mockState.getDocFn(...args),
    setDoc: vi.fn(() => Promise.resolve()),
    updateDoc: vi.fn(() => Promise.resolve()),
    serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
    increment: vi.fn((n) => ({ __increment: n })),
    writeBatch: vi.fn(() => ({
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      commit: (...args) => mockState.batchCommitFn(...args),
    })),
    onSnapshot: vi.fn(() => () => {}),
    query: vi.fn(() => ({})),
    where: vi.fn(() => ({})),
    limit: vi.fn(() => ({})),
    runTransaction: vi.fn(),
  };
});

import { useOrderStore } from '../stores/orderStore';
import { useTableStore } from '../stores/tableStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { useAuthStore } from '../stores/authStore';

describe('Optimistic Send-to-Kitchen performance & offline safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      user: { uid: 'u1' },
      staffDoc: { id: 'staff-1', name: 'Cashier', role: 'admin' },
      ensureAnonymousAuth: vi.fn(() => Promise.resolve()),
    });
    useOfflineQueueStore.setState({ queue: [], isOnline: true });
    useTableStore.setState({
      tables: [{ id: 't1', name: 'T1', status: 'free', currentOrderId: null }],
    });
    useOrderStore.setState({
      items: [{ id: 'dish-1', name: 'Pasta', price: 300, qty: 1, station: 'Kitchen' }],
      orderType: 'dine-in',
      tableId: 't1',
      tableName: 'T1',
      paymentMethod: 'unpaid',
      editingOrderId: null,
      activeOrders: [],
    });
  });

  it('resolves immediately in optimistic mode without waiting on batch.commit(), updates activeOrders & tableStore, and clears cart', async () => {
    let resolveCommit;
    mockState.batchCommitFn.mockReturnValue(new Promise((res) => { resolveCommit = res; }));

    const result = await useOrderStore.getState().submitOrder(
      { id: 'rest-1', currency: 'INR', taxConfig: { type: 'none', rate: 0 } },
      'staff-1',
      { optimistic: true }
    );

    expect(result.ok).toBe(true);
    expect(result.optimistic).toBe(true);
    expect(useOrderStore.getState().items).toHaveLength(0);
    expect(useOrderStore.getState().activeOrders).toHaveLength(1);
    expect(useOrderStore.getState().activeOrders[0].id).toBe(result.orderId);
    expect(useTableStore.getState().tables[0].status).toBe('occupied');
    expect(useTableStore.getState().tables[0].currentOrderId).toBe(result.orderId);

    resolveCommit?.();
  });

  it('skips redundant remote getDoc when updating an order already cached in activeOrders', async () => {
    mockState.batchCommitFn.mockResolvedValue();
    useOrderStore.setState({
      editingOrderId: 'ord-existing-1',
      activeOrders: [{
        id: 'ord-existing-1',
        status: 'pending',
        createdAt: '2026-11-29T06:00:00.000Z',
        items: [{ id: 'dish-0', name: 'Starter', price: 150, qty: 1 }],
      }],
    });

    const result = await useOrderStore.getState().submitOrder(
      { id: 'rest-1', currency: 'INR', taxConfig: { type: 'none', rate: 0 } },
      'staff-1',
      { optimistic: true }
    );

    expect(result.ok).toBe(true);
    expect(mockState.getDocFn).not.toHaveBeenCalled();
  });

  it('buffers optimistic order to offline queue automatically if background batch.commit() rejects', async () => {
    mockState.batchCommitFn.mockRejectedValue(new Error('network timeout'));

    const result = await useOrderStore.getState().submitOrder(
      { id: 'rest-1', currency: 'INR', taxConfig: { type: 'none', rate: 0 } },
      'staff-1',
      { optimistic: true }
    );

    expect(result.ok).toBe(true);
    // Allow microtask queue to run the background commit rejection fallback
    await new Promise((r) => setTimeout(r, 20));
    expect(useOfflineQueueStore.getState().queue.length).toBe(1);
    expect(useOfflineQueueStore.getState().queue[0].id).toBe(result.orderId);
  });
});
