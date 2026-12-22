import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { safeStorage } from '../utils/safeStorage';

const state = vi.hoisted(() => ({ docs: new Map(), validatePinImpl: null }));
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, functions: {} }));
vi.mock('firebase/auth', () => ({
  signInWithEmailAndPassword: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChanged: () => () => {},
  signInWithCustomToken: vi.fn(() => Promise.resolve({ user: { uid: 'pin_my_cafe_staff_alice' } })),
  signInAnonymously: vi.fn(() => Promise.resolve({ user: { uid: 'anon_123' } })),
}));
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (payload) => {
    if (state.validatePinImpl) return state.validatePinImpl(payload);
    throw Object.assign(new Error('Restaurant not found.'), { code: 'functions/not-found' });
  },
}));
vi.mock('firebase/firestore', () => ({
  doc: (_db, ...parts) => ({ path: parts.join('/') }),
  collection: (_db, ...parts) => ({ path: parts.join('/') }),
  where: vi.fn(),
  query: ref => ref,
  getDoc: async ref => {
    return {
      id: ref.path.split('/').at(-1),
      exists: () => state.docs.has(ref.path),
      data: () => state.docs.get(ref.path),
    };
  },
  getDocs: async () => ({ docs: [], empty: true }),
  updateDoc: vi.fn(),
}));
vi.mock('../stores/orderStore', () => ({ useOrderStore: { getState: () => ({ clearCart: vi.fn() }), setState: vi.fn() } }));
vi.mock('../stores/menuStore', () => ({ useMenuStore: { setState: vi.fn() } }));
vi.mock('../stores/staffStore', () => ({ useStaffStore: { setState: vi.fn() } }));
vi.mock('../stores/tableStore', () => ({ useTableStore: { setState: vi.fn() } }));
vi.mock('../stores/shiftStore', () => ({ useShiftStore: { setState: vi.fn() } }));

let useAuthStore;

beforeEach(async () => {
  vi.resetModules();
  state.docs.clear();
  state.validatePinImpl = null;
  ({ useAuthStore } = await import('../stores/authStore'));
  useAuthStore.setState({ user: null, staffDoc: null, restaurant: null, error: null, loading: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Staff PIN Login - Restaurant ID and PIN Enforcement', () => {
  it('rejects login when Restaurant ID is empty', async () => {
    const res = await useAuthStore.getState().loginWithPin('', '1234');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Restaurant ID and PIN are required');
  });

  it('rejects login when Restaurant ID is whitespace only', async () => {
    const res = await useAuthStore.getState().loginWithPin('   ', '1234');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Restaurant ID and PIN are required');
  });

  it('rejects login when PIN is empty', async () => {
    const res = await useAuthStore.getState().loginWithPin('rest1', '');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Restaurant ID and PIN are required');
  });

  it('rejects login when Restaurant ID is unknown and does not exist', async () => {
    const res = await useAuthStore.getState().loginWithPin('nonexistent_rest', '1234');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('not found');
  });

  it('authenticates staff successfully when both valid Restaurant ID and PIN are entered', async () => {
    state.docs.set('restaurants/my_cafe', { name: 'My Cafe', status: 'approved' });
    state.validatePinImpl = async ({ restaurantId, pin }) => {
      if (restaurantId === 'my_cafe' && pin === '9999') {
        return {
          data: {
            token: 'custom_tok_123',
            restaurantId: 'my_cafe',
            staff: { id: 'staff_alice', name: 'Alice', role: 'waiter', active: true },
          },
        };
      }
      throw Object.assign(new Error('Invalid PIN'), { code: 'functions/unauthenticated' });
    };

    const res = await useAuthStore.getState().loginWithPin('my_cafe', '9999');
    expect(res.ok).toBe(true);
    expect(res.role).toBe('waiter');
    expect(useAuthStore.getState().staffDoc.name).toBe('Alice');
    expect(useAuthStore.getState().restaurant.id).toBe('my_cafe');
  });

  it('clears rupos_last_rest_id on signOut so no stale restaurant ID is remembered', async () => {
    safeStorage.setItem('rupos_last_rest_id', 'some_old_id');
    await useAuthStore.getState().signOut();
    expect(safeStorage.getItem('rupos_last_rest_id')).toBeNull();
  });

  it('does not downgrade an active staff PIN session to anonymous auth in ensureAnonymousAuth', async () => {
    const { signInAnonymously } = await import('firebase/auth');
    signInAnonymously.mockClear();
    useAuthStore.setState({
      staffDoc: { id: 'staff_alice', name: 'Alice', role: 'waiter', isPinLogin: true, restaurantId: 'my_cafe' },
      restaurant: { id: 'my_cafe', status: 'approved' },
    });

    await useAuthStore.getState().ensureAnonymousAuth();
    expect(signInAnonymously).not.toHaveBeenCalled();

    useAuthStore.setState({ staffDoc: null, restaurant: null });
    await useAuthStore.getState().ensureAnonymousAuth();
    expect(signInAnonymously).toHaveBeenCalledTimes(1);
  });
});
