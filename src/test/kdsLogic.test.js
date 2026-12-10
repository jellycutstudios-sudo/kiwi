import { describe, it, expect, beforeEach } from 'vitest';
import { useKdsStore } from '../stores/kdsStore';
import { useOrderStore } from '../stores/orderStore';
import { useSandboxStore } from '../stores/sandboxStore';

describe('KDS Store Logic', () => {
  beforeEach(() => {
    useOrderStore.setState({ activeOrders: [], settledOrderOverrides: {} });
  });

  it('keeps pre-paid orders at ready (not billed) when all active items are bumped in KDS', async () => {
    const paidTakeaway = {
      id: 'offline_kds_paid_1',
      type: 'takeaway',
      status: 'preparing',
      paid: true,
      paymentMethod: 'upi',
      items: [
        { id: 'i1', name: 'Margherita Pizza', qty: 1, station: 'Kitchen', status: 'preparing' },
      ],
      createdAt: new Date().toISOString(),
    };
    useOrderStore.setState({ activeOrders: [paidTakeaway] });

    await useKdsStore.getState().updateKDSItemStatus('rest_1', paidTakeaway, 0, 'ready');

    const updated = useOrderStore.getState().activeOrders.find(o => o.id === 'offline_kds_paid_1');
    expect(updated.status).toBe('ready');
    expect(updated.items[0].status).toBe('ready');
    expect(updated.prepCompletedAt).toBeDefined();
  });

  it('marks order ready even when a held course item is still pending', async () => {
    const heldOrder = {
      id: 'offline_kds_hold_1',
      type: 'dine-in',
      tableId: 't1',
      tableName: 'T1',
      status: 'preparing',
      paid: false,
      paymentMethod: 'unpaid',
      items: [
        { id: 'i1', name: 'Tomato Soup', qty: 1, station: 'Kitchen', status: 'preparing' },
        { id: 'i2', name: 'Tiramisu', qty: 1, station: 'Kitchen', status: 'pending', prepState: 'hold' },
      ],
      createdAt: new Date().toISOString(),
    };
    useOrderStore.setState({ activeOrders: [heldOrder] });

    await useKdsStore.getState().updateKDSStationStatus('rest_1', heldOrder, 'All', 'ready');

    const updated = useOrderStore.getState().activeOrders.find(o => o.id === 'offline_kds_hold_1');
    expect(updated.status).toBe('ready');
    expect(updated.items[0].status).toBe('ready');
    expect(updated.items[1].status).toBe('pending');
  });

  it('does not overwrite cancelled, void, or served items during updateKDSStationStatus', async () => {
    const mixedOrder = {
      id: 'offline_kds_mixed_1',
      type: 'dine-in',
      status: 'pending',
      paid: false,
      paymentMethod: 'unpaid',
      items: [
        { id: 'i1', name: 'Burger', qty: 1, station: 'Grill', status: 'pending' },
        { id: 'i2', name: 'Fries', qty: 1, station: 'Grill', status: 'cancelled' },
        { id: 'i3', name: 'Coke', qty: 1, station: 'Bar', status: 'served' },
      ],
      createdAt: new Date().toISOString(),
    };
    useOrderStore.setState({ activeOrders: [mixedOrder] });

    await useKdsStore.getState().updateKDSStationStatus('rest_1', mixedOrder, 'All', 'ready');

    const updated = useOrderStore.getState().activeOrders.find(o => o.id === 'offline_kds_mixed_1');
    expect(updated.status).toBe('ready');
    expect(updated.items[0].status).toBe('ready');
    expect(updated.items[1].status).toBe('cancelled');
    expect(updated.items[2].status).toBe('served');
  });

  it('clears isAddon flag when an add-on item is bumped to ready', async () => {
    const addonOrder = {
      id: 'offline_kds_addon_1',
      type: 'dine-in',
      status: 'preparing',
      paid: false,
      paymentMethod: 'unpaid',
      items: [
        { id: 'i1', name: 'Wings', qty: 1, station: 'Kitchen', status: 'ready' },
        { id: 'i2', name: 'Pizza', qty: 1, station: 'Kitchen', status: 'pending', isAddon: true },
      ],
      createdAt: new Date().toISOString(),
    };
    useOrderStore.setState({ activeOrders: [addonOrder] });

    await useKdsStore.getState().updateKDSItemStatus('rest_1', addonOrder, 1, 'ready');

    const updated = useOrderStore.getState().activeOrders.find(o => o.id === 'offline_kds_addon_1');
    expect(updated.status).toBe('ready');
    expect(updated.items[1].status).toBe('ready');
    expect(updated.items[1].isAddon).toBe(false);
  });

  it('keeps newly added items separate from already-sent items on a running order so KDS shows + NEW only for new qty', () => {
    useOrderStore.getState().loadOrderToCart({
      id: 'running_ord_1',
      type: 'dine-in',
      tableId: 't-big',
      tableName: 'Table Big',
      items: [
        { id: 'garlic-bread', name: 'Garlic Bread', price: 120, qty: 3, status: 'ready' },
      ],
    });

    useOrderStore.getState().addItem({ id: 'garlic-bread', name: 'Garlic Bread', price: 120, qty: 1 });
    useOrderStore.getState().addItem({ id: 'garlic-bread', name: 'Garlic Bread', price: 120, qty: 1 });

    const cartItems = useOrderStore.getState().items;
    expect(cartItems).toHaveLength(2);
    expect(cartItems[0]).toMatchObject({ id: 'garlic-bread', qty: 3, sentToKitchen: true });
    expect(cartItems[1]).toMatchObject({ id: 'garlic-bread', qty: 2, sentToKitchen: false, isAddon: true });
  });

  it('sets readyAt and propagates assignedWaiterId/assignedWaiterName into FOOD_READY_ALERT', async () => {
    const waiterOrder = {
      id: 'offline_waiter_1',
      type: 'dine-in',
      tableId: 't5',
      tableName: 'T5',
      assignedWaiterId: 'w_shaz',
      assignedWaiterName: 'Shaz',
      status: 'preparing',
      items: [{ id: 'i1', name: 'Paneer Tikka', qty: 1, station: 'Grill', status: 'preparing' }],
      createdAt: new Date(Date.now() - 600000).toISOString(),
    };
    useOrderStore.setState({ activeOrders: [waiterOrder] });

    const res = await useKdsStore.getState().updateKDSStationStatus('rest_1', waiterOrder, 'Grill', 'ready');
    expect(res.overallStatus).toBe('ready');

    const updated = useOrderStore.getState().activeOrders.find(o => o.id === 'offline_waiter_1');
    expect(updated.readyAt).toBeDefined();
    expect(updated.lastFoodReadyAlert).toMatchObject({
      waiterId: 'w_shaz',
      waiterName: 'Shaz',
      tableName: 'T5',
    });
  });

  it('persists KDS Ready bumps and markOrderOrItemsServed in Sandbox Mode without live Firestore writes', async () => {
    useSandboxStore.getState().clearSandbox('rest_sbx');
    useSandboxStore.getState().setEnabled(true);
    const sbxOrder = {
      id: 'sandbox_kds_1',
      type: 'dine-in',
      tableId: 't2',
      tableName: 'T2',
      status: 'preparing',
      items: [{ id: 'i1', name: 'Pasta', qty: 1, station: 'Kitchen', status: 'preparing' }],
    };
    useSandboxStore.getState().upsertOrder('rest_sbx', sbxOrder);
    useOrderStore.setState({ activeOrders: [sbxOrder] });

    await useKdsStore.getState().updateKDSStationStatus('rest_sbx', sbxOrder, 'Kitchen', 'ready');
    const savedReady = useSandboxStore.getState().getActiveOrders('rest_sbx').find(o => o.id === sbxOrder.id);
    expect(savedReady.status).toBe('ready');
    expect(savedReady.readyAt).toBeDefined();

    await useOrderStore.getState().markOrderOrItemsServed('rest_sbx', sbxOrder.id);
    const savedServed = useSandboxStore.getState().getOrders('rest_sbx').find(o => o.id === sbxOrder.id);
    expect(savedServed.status).toBe('served');

    useSandboxStore.getState().clearSandbox('rest_sbx');
    useSandboxStore.getState().setEnabled(false);
  });
});
