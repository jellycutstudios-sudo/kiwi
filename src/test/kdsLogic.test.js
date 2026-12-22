import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useKdsStore } from '../stores/kdsStore';
import { useOrderStore } from '../stores/orderStore';
import { useSandboxStore } from '../stores/sandboxStore';
import { useMenuStore } from '../stores/menuStore';
import { useAuthStore } from '../stores/authStore';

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

  it('inherits category skipKitchen in addItem, marks counter-only orders served, and excludes them from kitchen status flips', async () => {
    useSandboxStore.getState().clearSandbox('rest_skip_1');
    useSandboxStore.getState().setEnabled(true);
    useMenuStore.setState({
      categories: [
        {
          id: 'cat-drinks',
          name: 'Packaged Drinks',
          skipKitchen: true,
          items: [{ id: 'water-1', name: 'Mineral Water 1L', price: 30, categoryId: 'cat-drinks' }]
        },
        {
          id: 'cat-mains',
          name: 'Mains',
          items: [{ id: 'pasta-1', name: 'Alfredo Pasta', price: 320, categoryId: 'cat-mains' }]
        }
      ]
    });

    const store = useOrderStore.getState();
    store.clearCart();
    store.setOrderType('dine-in');
    store.setPaymentMethod('unpaid');
    store.setTable('t-water', 'T4');
    store.addItem({ id: 'water-1', name: 'Mineral Water 1L', price: 30, qty: 2, categoryId: 'cat-drinks' });

    const cartWater = useOrderStore.getState().items[0];
    expect(cartWater.skipKitchen).toBe(true);

    const rest = { id: 'rest_skip_1' };
    const res1 = await useOrderStore.getState().submitOrder(rest, 'waiter-1');
    expect(res1.ok).toBe(true);

    const savedOrder = useOrderStore.getState().activeOrders.find(o => o.id === res1.orderId);
    expect(savedOrder.status).toBe('served');
    expect(savedOrder.items[0].skipKitchen).toBe(true);
    expect(savedOrder.items[0].status).toBe('served');

    // Reopen served order containing a kitchen item + add counter-only water: order must stay served (not flip back to preparing)
    const servedMixedOrder = {
      ...savedOrder,
      items: [
        { id: 'pasta-1', name: 'Alfredo Pasta', price: 320, qty: 1, status: 'served', sentToKitchen: true },
        ...savedOrder.items,
      ],
    };
    useSandboxStore.getState().upsertOrder('rest_skip_1', servedMixedOrder);
    useOrderStore.setState({ activeOrders: [servedMixedOrder] });
    useOrderStore.getState().loadOrderToCart(servedMixedOrder);
    useOrderStore.getState().setPaymentMethod('unpaid');
    useOrderStore.getState().addItem({ id: 'water-1', name: 'Mineral Water 1L', price: 30, qty: 1, categoryId: 'cat-drinks' });
    const res2 = await useOrderStore.getState().submitOrder(rest, 'waiter-1');
    expect(res2.ok).toBe(true);

    const updatedOrder = useOrderStore.getState().activeOrders.find(o => o.id === res1.orderId);
    expect(updatedOrder.status).toBe('served');
    const waterQty = updatedOrder.items.filter(i => i.id === 'water-1').reduce((s, i) => s + i.qty, 0);
    expect(waterQty).toBe(3);

    // Clear after test
    useMenuStore.setState({ categories: [] });
    useOrderStore.getState().clearCart();
    useSandboxStore.getState().clearSandbox('rest_skip_1');
    useSandboxStore.getState().setEnabled(false);
  });

  it('preserves preparing status, tags isAddon/lastAddonAt, broadcasts Sandbox updates, and reopens qty-bumped ready lines', async () => {
    const { localSyncChannel } = await import('../utils/localSyncChannel');
    const broadcastSpy = vi.spyOn(localSyncChannel, 'broadcast');

    useSandboxStore.getState().clearSandbox('rest_addon_sbx');
    useSandboxStore.getState().setEnabled(true);
    const existing = {
      id: 'sandbox_big_1',
      restaurantId: 'rest_addon_sbx',
      type: 'dine-in',
      tableId: 't-big',
      tableName: 'Big',
      status: 'preparing',
      paid: false,
      paymentMethod: 'unpaid',
      isSandbox: true,
      items: [
        { id: 'margherita', name: 'Margherita', price: 350, qty: 1, station: 'Kitchen', status: 'ready', readyAt: '2026-12-22T00:00:00.000Z', sentToKitchen: true },
        { id: 'fries', name: 'Fries', price: 180, qty: 1, station: 'Fryer', status: 'preparing', sentToKitchen: true },
      ],
      createdAt: new Date().toISOString(),
    };
    useSandboxStore.getState().upsertOrder('rest_addon_sbx', existing);
    useOrderStore.setState({ activeOrders: [existing] });
    useAuthStore.setState({ restaurant: { id: 'rest_addon_sbx', name: 'Test', currency: 'INR' } });

    useOrderStore.getState().loadOrderToCart(existing);
    // Bump qty on already-ready line + append brand new Salad line
    useOrderStore.getState().updateQty('margherita', 2, [], true);
    useOrderStore.getState().addItem({
      id: 'salad-large',
      menuItemId: 'salad',
      name: 'Salad',
      price: 60,
      qty: 1,
      station: 'Cold',
      status: 'pending',
      prepState: 'fired',
    });
    useOrderStore.getState().setPaymentMethod('unpaid');

    const res = await useOrderStore.getState().submitOrder({ id: 'rest_addon_sbx', currency: 'INR' }, 'staff-1');
    expect(res.ok).toBe(true);

    const updated = useOrderStore.getState().activeOrders.find(o => o.id === 'sandbox_big_1');
    expect(updated.status).toBe('preparing');
    expect(updated.lastAddonAt).toBeTruthy();
    expect(updated.items[0]).toMatchObject({ id: 'margherita', qty: 2, status: 'pending', readyAt: null, isAddon: true });
    expect(updated.items[2]).toMatchObject({ id: 'salad-large', qty: 1, status: 'pending', isAddon: true });

    expect(broadcastSpy).toHaveBeenCalledWith(
      'LOCAL_ORDER_UPDATED',
      expect.objectContaining({
        orderId: 'sandbox_big_1',
        restaurantId: 'rest_addon_sbx',
        isSandbox: true,
        order: expect.objectContaining({
          items: expect.arrayContaining([
            expect.objectContaining({ id: 'salad-large' }),
          ]),
        }),
      })
    );

    // Upsert behavior: even if KDS tab doesn't yet have the order in activeOrders, LOCAL_ORDER_UPDATED inserts it
    useOrderStore.setState({ activeOrders: [] });
    localSyncChannel.broadcast('LOCAL_ORDER_UPDATED', {
      orderId: 'sandbox_big_1',
      order: updated,
      partial: updated,
      restaurantId: 'rest_addon_sbx',
      isSandbox: true,
    }, { includeSender: true });
    expect(useOrderStore.getState().activeOrders.some(o => o.id === 'sandbox_big_1')).toBe(true);

    // KDS marking item ready in Sandbox must also broadcast isSandbox:true so POS/Orders tab updates immediately
    broadcastSpy.mockClear();
    await useKdsStore.getState().updateKDSItemStatus('rest_addon_sbx', updated, 2, 'ready');
    expect(broadcastSpy).toHaveBeenCalledWith(
      'LOCAL_ORDER_UPDATED',
      expect.objectContaining({
        orderId: 'sandbox_big_1',
        restaurantId: 'rest_addon_sbx',
        isSandbox: true,
      })
    );

    broadcastSpy.mockRestore();
    useOrderStore.getState().clearCart();
    useSandboxStore.getState().clearSandbox('rest_addon_sbx');
    useSandboxStore.getState().setEnabled(false);
  });
});
