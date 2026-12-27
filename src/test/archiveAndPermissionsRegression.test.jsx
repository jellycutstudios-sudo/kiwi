// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import fs from 'node:fs';
import path from 'node:path';

const firestoreState = vi.hoisted(() => ({
  existingDocs: new Map(),
  batchUpdates: [],
  batchCommitCalls: 0,
}));

vi.mock('../firebase', () => ({
  db: {},
  auth: { currentUser: { uid: 'admin-1' } },
  functions: null,
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db, ...parts) => ({ path: parts.join('/') }),
  doc: (_db, ...parts) => {
    const docPath = parts.join('/');
    return {
      path: docPath,
      id: parts[parts.length - 1],
    };
  },
  query: (ref) => ref,
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  serverTimestamp: () => 'SERVER_TS',
  onSnapshot: (_q, cb) => {
    cb({ docs: [] });
    return () => {};
  },
  getDocs: async () => ({ docs: [] }),
  getDoc: async (ref) => ({
    id: ref.id,
    ref,
    exists: () => firestoreState.existingDocs.has(ref.path),
    data: () => firestoreState.existingDocs.get(ref.path),
  }),
  writeBatch: () => ({
    update: (ref, data) => {
      if (!firestoreState.existingDocs.has(ref.path)) {
        throw new Error(`No document to update: ${ref.path}`);
      }
      firestoreState.batchUpdates.push({ path: ref.path, data });
    },
    commit: async () => {
      firestoreState.batchCommitCalls += 1;
    },
  }),
}));

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  BarChart: () => <div />,
  Bar: () => <div />,
  Cell: () => <div />,
  Tooltip: () => <div />,
  AreaChart: () => <div />,
  Area: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
}));

vi.mock('../components/analytics/AiBusinessAdvisorModal', () => ({
  default: () => null,
}));

describe('Dashboard prior-shift archive & permission regressions', () => {
  beforeEach(() => {
    firestoreState.existingDocs.clear();
    firestoreState.batchUpdates = [];
    firestoreState.batchCommitCalls = 0;
  });

  it('archives offline_ prior-shift tabs locally and skips missing cloud docs without crashing', async () => {
    const { useAuthStore } = await import('../stores/authStore');
    const { useOrderStore } = await import('../stores/orderStore');
    const { useOfflineQueueStore } = await import('../stores/offlineQueueStore');
    const { useTableStore } = await import('../stores/tableStore');
    const { default: Dashboard } = await import('../routes/Dashboard');

    const yesterdayIso = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();

    firestoreState.existingDocs.set('restaurants/rest1/orders/cloud-old-1', {
      id: 'cloud-old-1',
      status: 'pending',
      tableId: 'tbl-1',
    });
    firestoreState.existingDocs.set('restaurants/rest1/tables/tbl-1', {
      id: 'tbl-1',
      name: 'T1',
      status: 'occupied',
    });

    useAuthStore.setState({
      user: { uid: 'admin-1' },
      staffDoc: { id: 'admin-1', role: 'admin', name: 'Owner' },
      restaurant: { id: 'rest1', name: 'Kiwi Cafe', currency: 'INR', status: 'approved' },
    });

    useTableStore.setState({
      tables: [
        { id: 'tbl-1', name: 'T1', status: 'occupied', currentOrderId: 'cloud-old-1' },
        { id: 'tbl-2', name: 'T2', status: 'occupied', currentOrderId: 'offline_1795857710539_j1lqg' },
      ],
    });

    useOfflineQueueStore.setState({
      queue: [
        {
          id: 'offline_1795857710539_j1lqg',
          isOffline: true,
          status: 'pending',
          paymentMethod: 'unpaid',
          tableId: 'tbl-2',
          total: 250,
          createdAt: yesterdayIso,
        },
        {
          id: 'offline_1795857710999_paid1',
          isOffline: true,
          status: 'pending',
          paymentMethod: 'cash',
          paid: true,
          total: 400,
          createdAt: yesterdayIso,
        },
      ],
    });

    useOrderStore.setState({
      activeOrders: [
        {
          id: 'offline_1795857710539_j1lqg',
          isOffline: true,
          status: 'pending',
          paymentMethod: 'unpaid',
          tableId: 'tbl-2',
          total: 250,
          createdAt: yesterdayIso,
        },
        {
          id: 'offline_1795857710999_paid1',
          isOffline: true,
          status: 'pending',
          paymentMethod: 'cash',
          paid: true,
          total: 400,
          createdAt: yesterdayIso,
        },
        {
          id: 'cloud-old-1',
          status: 'pending',
          paymentMethod: 'unpaid',
          tableId: 'tbl-1',
          total: 500,
          createdAt: yesterdayIso,
        },
        {
          id: 'cloud-deleted-ghost',
          status: 'pending',
          paymentMethod: 'unpaid',
          tableId: 'tbl-deleted',
          total: 100,
          createdAt: yesterdayIso,
        },
      ],
    });

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>
    );

    const archiveBtn = await screen.findByRole('button', { name: /Archive (Prior Shift )?Tabs/i });
    fireEvent.click(archiveBtn);

    await waitFor(() => {
      expect(firestoreState.batchCommitCalls).toBe(1);
    });

    // Cloud write only touches the existing Firestore order + existing table
    const updatedPaths = firestoreState.batchUpdates.map((u) => u.path);
    expect(updatedPaths).toContain('restaurants/rest1/orders/cloud-old-1');
    expect(updatedPaths).toContain('restaurants/rest1/tables/tbl-1');
    expect(updatedPaths).not.toContain('restaurants/rest1/orders/offline_1795857710539_j1lqg');
    expect(updatedPaths).not.toContain('restaurants/rest1/orders/cloud-deleted-ghost');
    expect(updatedPaths).not.toContain('restaurants/rest1/tables/tbl-deleted');

    // Paid offline order stays in Outbox marked completed for revenue sync; unpaid draft is dequeued
    const nextQueue = useOfflineQueueStore.getState().queue;
    expect(nextQueue.find((o) => o.id === 'offline_1795857710539_j1lqg')).toBeUndefined();
    const paidOffline = nextQueue.find((o) => o.id === 'offline_1795857710999_paid1');
    expect(paidOffline?.status).toBe('completed');
    expect(paidOffline?.autoArchived).toBe(true);

    // Offline orders & missing ghost orders are removed from activeOrders
    const remainingIds = useOrderStore.getState().activeOrders.map((o) => o.id);
    expect(remainingIds).not.toContain('offline_1795857710539_j1lqg');
    expect(remainingIds).not.toContain('cloud-deleted-ghost');
  });

  it('sanitizes plaintext PINs when updating staffStore via setStaffList', async () => {
    const { useStaffStore } = await import('../stores/staffStore');
    useStaffStore.getState().setStaffList([
      { id: 's1', name: 'Sam', role: 'cashier', pin: '4321', salaryRate: 25000, overtimeRate: '1.5' },
    ]);

    const stored = useStaffStore.getState().staff;
    expect(stored).toHaveLength(1);
    expect(stored[0].pin).toBeUndefined();
    expect(stored[0].salaryRate).toBeUndefined();
    expect(stored[0].overtimeRate).toBeUndefined();
  });

  it('enforces hardened Firestore, Storage, and App authentication rules', () => {
    const firestoreRules = fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf-8');
    const storageRules = fs.readFileSync(path.resolve(__dirname, '../../storage.rules'), 'utf-8');
    const appJsx = fs.readFileSync(path.resolve(__dirname, '../App.jsx'), 'utf-8');

    // Anonymous sessions cannot pass manager/admin or role-scoped checks
    const managerBlock = firestoreRules.match(/function isStaffManagerOrAdmin[\s\S]*?^\s{4}\}/m)?.[0] || '';
    const roleBlock = firestoreRules.match(/function hasRestaurantRole[\s\S]*?^\s{4}\}/m)?.[0] || '';
    expect(managerBlock).not.toContain("sign_in_provider == 'anonymous'");
    expect(roleBlock).not.toContain("sign_in_provider == 'anonymous'");

    // Managers can manage menu, deliverySettings, and read void_logs
    expect(firestoreRules).toMatch(/match \/menu\/\{catId\}[\s\S]*?isStaffManagerOrAdmin\(restaurantId\)/);
    expect(firestoreRules).toMatch(/match \/deliverySettings\/\{platform\}[\s\S]*?isStaffManagerOrAdmin\(restaurantId\)/);
    expect(firestoreRules).toMatch(/match \/void_logs\/\{logId\}[\s\S]*?allow read: if isStaffManagerOrAdmin\(restaurantId\)/);

    // Storage rules support Firestore user/owner lookup alongside custom claims
    expect(storageRules).toContain('firestore.exists(/databases/(default)/documents/users/$(request.auth.uid))');
    expect(storageRules).toContain('ownerUid == request.auth.uid');

    // Anonymous Firebase auth users without staffDoc are never treated as authenticated
    expect(appJsx).toContain('!user.isAnonymous');
  });

  it('uses a 4:00 AM business-day cutoff so late-night checks (11:30 PM -> 1:20 AM) stay in the same shift', async () => {
    const { getBusinessDayStartMs } = await import('../utils/timezoneUtils');
    const now120am = new Date(2026, 11, 2, 1, 20, 0); // Dec 2, 1:20 AM
    const cutoffMs = getBusinessDayStartMs(4, now120am);

    const lateNight1130pm = new Date(2026, 11, 1, 23, 30, 0).getTime(); // Dec 1, 11:30 PM
    const stalePrevAfternoon = new Date(2026, 10, 30, 16, 0, 0).getTime(); // Nov 30, 4:00 PM

    expect(lateNight1130pm).toBeGreaterThanOrEqual(cutoffMs);
    expect(stalePrevAfternoon).toBeLessThan(cutoffMs);
  });
});
