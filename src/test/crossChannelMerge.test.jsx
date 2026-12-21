// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useOrderStore } from '../stores/orderStore';
import { useSandboxStore } from '../stores/sandboxStore';
import { useAuthStore } from '../stores/authStore';
import { compileEscPosReceipt, groupReceiptItems } from '../utils/print';
import ActiveOrdersModal from '../components/pos/ActiveOrdersModal';

describe('Cross-Channel Order Merging (Dine-In + Takeaway + Delivery)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useOrderStore.getState().clearCart();
    useOrderStore.setState({ activeOrders: [] });
    useSandboxStore.setState({ enabled: false, ordersByRestaurant: {}, tablesByRestaurant: {} });
    useAuthStore.setState({
      restaurant: { id: 'rest-m1', name: 'Spice Garden', currency: 'INR' },
      staffDoc: { id: 'staff-1', name: 'Cashier', role: 'cashier' }
    });
  });

  it('merges a Takeaway order into a Dine-In table order in Sandbox and recalculates single bill', async () => {
    useSandboxStore.setState({
      enabled: true,
      ordersByRestaurant: {
        'rest-m1': [
          {
            id: 'sandbox_dine_1',
            type: 'dine-in',
            tableId: 'tbl-4',
            tableName: '4',
            status: 'pending',
            paid: false,
            paymentMethod: 'unpaid',
            billPrinted: true,
            discount: 50,
            discountType: 'fixed',
            items: [{ id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 2, isTakeaway: false }],
            subtotal: 600,
            total: 550
          },
          {
            id: 'sandbox_tk_2',
            type: 'takeaway',
            token: 14,
            status: 'ready',
            paid: false,
            paymentMethod: 'unpaid',
            discount: 20,
            discountType: 'fixed',
            items: [
              { id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 1 },
              { id: 'gulab', name: 'Gulab Jamun', price: 80, qty: 2 }
            ],
            subtotal: 460,
            total: 440
          }
        ]
      },
      tablesByRestaurant: {}
    });

    useOrderStore.setState({
      activeOrders: useSandboxStore.getState().getOrders('rest-m1')
    });

    const res = await useOrderStore.getState().mergeOrders('rest-m1', 'sandbox_dine_1', 'sandbox_tk_2');
    expect(res.ok).toBe(true);

    const updatedOrders = useSandboxStore.getState().getOrders('rest-m1');
    const primary = updatedOrders.find(o => o.id === 'sandbox_dine_1');
    const secondary = updatedOrders.find(o => o.id === 'sandbox_tk_2');

    expect(secondary.status).toBe('merged');
    expect(secondary.mergedIntoOrderId).toBe('sandbox_dine_1');

    // Separate dine-in Biryani (qty 2) and packed Takeaway Biryani (qty 1) + Gulab Jamun (qty 2)
    expect(primary.items).toHaveLength(3);
    const parcelBiryani = primary.items.find(i => i.id === 'biryani' && i.isTakeaway);
    expect(parcelBiryani).toMatchObject({ qty: 1, isTakeaway: true, mergedFromLabel: 'Takeaway' });
    expect(primary.subtotal).toBe(1060);
    expect(primary.discount).toBe(70);
    expect(primary.total).toBe(990);
    expect(primary.billPrinted).toBe(false);
    expect(primary.mergedFromOrderIds).toEqual(['sandbox_tk_2']);
  });

  it('rejects merging paid/settled orders safely', async () => {
    useSandboxStore.setState({
      enabled: true,
      ordersByRestaurant: {
        'rest-m1': [
          { id: 'sandbox_1', type: 'dine-in', status: 'pending', paid: false, paymentMethod: 'unpaid', items: [{ id: 'a', name: 'Tea', price: 20, qty: 1 }], total: 20 },
          { id: 'sandbox_2', type: 'takeaway', status: 'billed', paid: true, paymentMethod: 'cash', items: [{ id: 'b', name: 'Bun', price: 30, qty: 1 }], total: 30 }
        ]
      },
      tablesByRestaurant: {}
    });

    const res = await useOrderStore.getState().mergeOrders('rest-m1', 'sandbox_1', 'sandbox_2');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/open unpaid/i);
  });

  it('keeps dine-in and merged Takeaway items separate and labels parcel items on single ESC/POS receipt', () => {
    const items = [
      { id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 2, isTakeaway: false },
      { id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 1, isTakeaway: true, mergedFromLabel: 'Takeaway' }
    ];
    const grouped = groupReceiptItems(items);
    expect(grouped).toHaveLength(2);

    const bytes = compileEscPosReceipt({
      restaurant: { name: 'Spice Garden', currency: 'INR' },
      order: { id: 'sandbox_dine_1', type: 'dine-in', tableName: '4', total: 900, paymentMethod: 'cash' },
      items,
      staffName: 'Cashier',
      printerConfig: { paperSize: '80mm' }
    });
    const text = String.fromCharCode(...bytes);
    expect(text).toContain('DINE-IN | TABLE 4');
    expect(text).toContain('[Takeaway]');
  });

  it('lets cashier merge Takeaway into Table 4 directly inside ActiveOrdersModal with smart primary default', async () => {
    const orders = [
      {
        id: 'sandbox_t4',
        type: 'dine-in',
        tableId: 't4',
        tableName: '4',
        status: 'pending',
        paid: false,
        paymentMethod: 'unpaid',
        items: [{ id: 'i1', name: 'Butter Naan', price: 50, qty: 2 }],
        subtotal: 100,
        total: 100,
        createdAt: new Date().toISOString()
      },
      {
        id: 'sandbox_tk1',
        type: 'takeaway',
        token: 7,
        status: 'ready',
        paid: false,
        paymentMethod: 'unpaid',
        items: [{ id: 'i2', name: 'Dal Fry', price: 180, qty: 1 }],
        subtotal: 180,
        total: 180,
        createdAt: new Date().toISOString()
      }
    ];
    useSandboxStore.setState({ enabled: true, ordersByRestaurant: { 'rest-m1': orders }, tablesByRestaurant: {} });
    useOrderStore.setState({ activeOrders: orders });

    render(
      <ActiveOrdersModal
        isOpen={true}
        onClose={() => {}}
        restaurant={{ id: 'rest-m1', name: 'Spice Garden', currency: 'INR' }}
        currency="INR"
        staffName="Cashier"
      />
    );

    const mergeBtn = await screen.findByTitle(/Merge another Takeaway, Delivery, or Table order/i);
    fireEvent.click(mergeBtn);

    expect(screen.getByText('Merge Into One Bill')).toBeTruthy();
    const confirmBtn = screen.getByText('Merge & Combine Bill');
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      const updated = useSandboxStore.getState().getOrders('rest-m1');
      const primary = updated.find(o => o.id === 'sandbox_t4');
      const secondary = updated.find(o => o.id === 'sandbox_tk1');
      expect(primary.items).toHaveLength(2);
      expect(primary.total).toBe(280);
      expect(secondary.status).toBe('merged');
    });
  });

  it('re-opens a ready primary order to preparing and notifies KDS when merging a pending Takeaway order', async () => {
    useSandboxStore.setState({
      enabled: true,
      ordersByRestaurant: {
        'rest-m1': [
          {
            id: 'sandbox_ready_t2',
            type: 'dine-in',
            tableId: 'tbl-2',
            tableName: '2',
            status: 'ready',
            paid: false,
            paymentMethod: 'unpaid',
            items: [
              { id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 1, status: 'ready', isTakeaway: false }
            ],
            subtotal: 300,
            total: 300
          },
          {
            id: 'sandbox_pending_tk',
            type: 'takeaway',
            token: 22,
            status: 'pending',
            paid: false,
            paymentMethod: 'unpaid',
            items: [
              { id: 'paneer', name: 'Paneer Tikka', price: 240, qty: 1, status: 'pending' }
            ],
            subtotal: 240,
            total: 240
          }
        ]
      },
      tablesByRestaurant: {}
    });

    useOrderStore.setState({ activeOrders: useSandboxStore.getState().getOrders('rest-m1') });

    const res = await useOrderStore.getState().mergeOrders('rest-m1', 'sandbox_ready_t2', 'sandbox_pending_tk');
    expect(res.ok).toBe(true);

    const updated = useSandboxStore.getState().getOrders('rest-m1');
    const primary = updated.find(o => o.id === 'sandbox_ready_t2');
    const secondary = updated.find(o => o.id === 'sandbox_pending_tk');

    expect(secondary.status).toBe('merged');
    expect(primary.status).toBe('preparing');
    expect(primary.lastAddonAt).toBeTruthy();

    const newItem = primary.items.find(i => i.id === 'paneer');
    expect(newItem).toMatchObject({
      status: 'pending',
      isTakeaway: true,
      isAddon: true,
      mergedFromLabel: 'Takeaway'
    });
  });

  it('does not collapse a pending item into an already-ready item with the same id during merge', async () => {
    useSandboxStore.setState({
      enabled: true,
      ordersByRestaurant: {
        'rest-m1': [
          {
            id: 'sandbox_p_table',
            type: 'dine-in',
            tableId: 'tbl-5',
            tableName: '5',
            status: 'ready',
            paid: false,
            paymentMethod: 'unpaid',
            items: [
              { id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 1, status: 'ready', isTakeaway: false }
            ],
            subtotal: 300,
            total: 300
          },
          {
            id: 'sandbox_s_table',
            type: 'dine-in',
            tableId: 'tbl-6',
            tableName: '6',
            status: 'pending',
            paid: false,
            paymentMethod: 'unpaid',
            items: [
              { id: 'biryani', name: 'Chicken Biryani', price: 300, qty: 2, status: 'pending', isTakeaway: false }
            ],
            subtotal: 600,
            total: 600
          }
        ]
      },
      tablesByRestaurant: {}
    });

    useOrderStore.setState({ activeOrders: useSandboxStore.getState().getOrders('rest-m1') });

    const res = await useOrderStore.getState().mergeOrders('rest-m1', 'sandbox_p_table', 'sandbox_s_table');
    expect(res.ok).toBe(true);

    const primary = useSandboxStore.getState().getOrders('rest-m1').find(o => o.id === 'sandbox_p_table');
    expect(primary.status).toBe('preparing');
    expect(primary.items).toHaveLength(2);
    expect(primary.items.find(i => i.status === 'ready')?.qty).toBe(1);
    expect(primary.items.find(i => i.status === 'pending')).toMatchObject({ qty: 2, isAddon: true });
  });
});
