// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { useOrderStore } from '../stores/orderStore';
import { useSandboxStore } from '../stores/sandboxStore';
import { useShiftStore, buildShiftSaleIncrement, isOnlineAggregatorMethod } from '../stores/shiftStore';
import { resolveOrderTypeLabel } from '../utils/print';

describe('Delivery Quick-Tag (Zomato / Swiggy) Cashier Workflow', () => {
  beforeEach(() => {
    useOrderStore.getState().clearCart();
    useSandboxStore.setState({ enabled: false, ordersByRest: {}, tablesByRest: {} });
    useShiftStore.setState({ activeShift: null });
  });

  it('tracks deliveryChannel and optional externalOrderId in orderStore and resets outside delivery', () => {
    const store = useOrderStore.getState();
    expect(store.deliveryChannel).toBe('own');
    expect(store.externalOrderId).toBe('');

    store.setOrderType('delivery');
    store.setDeliveryChannel('zomato');
    store.setExternalOrderId('4821');

    expect(useOrderStore.getState().deliveryChannel).toBe('zomato');
    expect(useOrderStore.getState().externalOrderId).toBe('4821');

    // Switching away from delivery clears aggregator channel & ref cleanly
    store.setOrderType('takeaway');
    expect(useOrderStore.getState().deliveryChannel).toBe('own');
    expect(useOrderStore.getState().externalOrderId).toBe('');

    // Loading an existing online order restores source and externalOrderId
    store.loadOrderToCart({
      id: 'ord-z-1',
      type: 'online',
      source: 'swiggy',
      externalOrderId: '9104',
      items: []
    });
    expect(useOrderStore.getState().orderType).toBe('delivery');
    expect(useOrderStore.getState().deliveryChannel).toBe('swiggy');
    expect(useOrderStore.getState().externalOrderId).toBe('9104');
  });

  it('saves Zomato/Swiggy POS quick-tag orders as type: online with source, externalOrderId, and commission', async () => {
    useSandboxStore.setState({ enabled: true, ordersByRest: {}, tablesByRest: {} });

    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Paneer Tikka', price: 250 });
    store.setOrderType('delivery');
    store.setDeliveryChannel('zomato');
    store.setExternalOrderId(' 4821 ');
    store.setPaymentMethod('zomato');

    const res = await store.submitOrder({
      id: 'rest-in-1',
      currency: 'INR',
      deliverySettings: { commissions: { zomato: 21 } }
    }, 'cashier-1', { optimistic: true, billPrinted: false });

    expect(res.ok).toBe(true);
    const savedOrders = useSandboxStore.getState().getOrders('rest-in-1');
    expect(savedOrders).toHaveLength(1);
    expect(savedOrders[0]).toMatchObject({
      type: 'online',
      orderType: 'delivery',
      source: 'zomato',
      externalOrderId: '4821',
      platformCommission: 21,
      paymentMethod: 'zomato',
      paid: true
    });
  });

  it('keeps optional externalOrderId null when omitted on quick-tag order', async () => {
    useSandboxStore.setState({ enabled: true, ordersByRest: {}, tablesByRest: {} });

    const store = useOrderStore.getState();
    store.addItem({ id: 'item-2', name: 'Masala Dosa', price: 140 });
    store.setOrderType('delivery');
    store.setDeliveryChannel('swiggy');
    store.setPaymentMethod('swiggy');

    const res = await store.submitOrder({ id: 'rest-in-2', currency: 'INR' }, 'cashier-1', { optimistic: true });
    expect(res.ok).toBe(true);
    const savedOrders = useSandboxStore.getState().getOrders('rest-in-2');
    expect(savedOrders[0]).toMatchObject({
      type: 'online',
      source: 'swiggy',
      externalOrderId: null,
      paymentMethod: 'swiggy',
      paid: true
    });
  });

  it('counts Zomato/Swiggy in onlineSales without polluting physical cash drawer expectedCash', () => {
    expect(isOnlineAggregatorMethod('zomato')).toBe(true);
    expect(isOnlineAggregatorMethod('swiggy')).toBe(true);
    expect(isOnlineAggregatorMethod('cash')).toBe(false);

    const inc = buildShiftSaleIncrement({ total: 480, method: 'zomato' });
    expect(inc).not.toBeNull();
    expect(inc.expectedCash).toBeUndefined();
    expect(inc.cashSalesAmount).toBeUndefined();
    expect(inc.cardSalesAmount).toBeUndefined();
    expect(inc.upiSalesAmount).toBeUndefined();
    expect(inc.onlineSalesCount).toBeDefined();
    expect(inc.onlineSalesAmount).toBeDefined();

    useShiftStore.setState({
      activeShift: {
        id: 'shift-1',
        startCash: 1000,
        expectedCash: 1000,
        totalSalesAmount: 0,
        onlineSalesCount: 0,
        onlineSalesAmount: 0
      }
    });
    useShiftStore.getState().applySaleToActiveShift({ total: 480, method: 'swiggy' });
    const updatedShift = useShiftStore.getState().activeShift;
    expect(updatedShift.expectedCash).toBe(1000);
    expect(updatedShift.totalSalesAmount).toBe(480);
    expect(updatedShift.onlineSalesCount).toBe(1);
    expect(updatedShift.onlineSalesAmount).toBe(480);
  });

  it('formats KOT and receipt channel labels with aggregator name and external order ref', () => {
    const order = { type: 'online', source: 'zomato', externalOrderId: '4821' };
    expect(resolveOrderTypeLabel(order, null, { variant: 'escpos' })).toBe('ZOMATO #4821');
    expect(resolveOrderTypeLabel(order, null, { variant: 'receipt' })).toBe('ZOMATO #4821');
    expect(resolveOrderTypeLabel(order, null, { variant: 'a4' })).toBe('Online (ZOMATO #4821)');
    expect(resolveOrderTypeLabel({ type: 'online', source: 'swiggy' }, null, { variant: 'escpos' })).toBe('SWIGGY');
  });

  it('wires DeliveryHub pos_manual mode, Settings redirect, and fixes handleDeliveryWebhook restData bug', () => {
    const functionsJs = fs.readFileSync(path.resolve(__dirname, '../../functions/index.js'), 'utf-8');
    const deliveryHubJsx = fs.readFileSync(path.resolve(__dirname, '../routes/admin/DeliveryHub.jsx'), 'utf-8');
    const settingsJsx = fs.readFileSync(path.resolve(__dirname, '../routes/admin/Settings.jsx'), 'utf-8');
    const posJsx = fs.readFileSync(path.resolve(__dirname, '../routes/POS.jsx'), 'utf-8');

    expect(functionsJs).toContain('const restData = restDoc.data() || {};');
    expect(deliveryHubJsx).toContain("key: 'pos_manual'");
    expect(deliveryHubJsx).toContain('Coming Soon');
    expect(settingsJsx).toContain('Open Delivery Hub');
    expect(settingsJsx).not.toContain('zomato_api_key_');
    expect(posJsx).toContain('cart-delivery-source-bar');
    expect(posJsx).toContain('cart-external-order-id-input');
  });
});
