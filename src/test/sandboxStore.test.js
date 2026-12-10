import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../stores/sandboxStore';

describe('Local Sandbox Store', () => {
  beforeEach(() => {
    useSandboxStore.setState({
      enabled: false,
      ordersByRestaurant: {},
      tablesByRestaurant: {},
      tokenSeqByRestaurant: {},
    });
  });

  it('keeps sandbox orders and table overrides after exiting until explicitly cleared', () => {
    const restId = 'rest-sandbox-test';
    const store = useSandboxStore.getState();

    store.setEnabled(true);
    expect(useSandboxStore.getState().enabled).toBe(true);

    store.upsertOrder(restId, { id: 'sandbox_1', status: 'pending', total: 250, isSandbox: true });
    store.setTableOverride(restId, 't-1', { status: 'occupied', currentOrderId: 'sandbox_1', activeOrderId: 'sandbox_1' });
    expect(store.nextToken(restId)).toBe(1);
    expect(store.nextToken(restId)).toBe(2);

    // Exiting Sandbox keeps local orders & table states intact
    store.setEnabled(false);
    expect(useSandboxStore.getState().enabled).toBe(false);
    expect(useSandboxStore.getState().getOrders(restId)).toHaveLength(1);
    expect(useSandboxStore.getState().getTableOverrides(restId)['t-1']?.status).toBe('occupied');

    // Only clearSandbox removes them
    store.clearSandbox(restId);
    expect(useSandboxStore.getState().getOrders(restId)).toHaveLength(0);
    expect(useSandboxStore.getState().getTableOverrides(restId)).toEqual({});
    expect(useSandboxStore.getState().nextToken(restId)).toBe(1);
  });
});
