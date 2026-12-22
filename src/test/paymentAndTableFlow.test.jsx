// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PaymentModal from '../components/pos/PaymentModal';
import TableSelectModal from '../components/pos/TableSelectModal';
import { useOrderStore } from '../stores/orderStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k) => k }),
}));

vi.mock('../stores/authStore', () => ({
  useAuthStore: Object.assign(
    () => ({ restaurant: { id: 'rest-1', currency: 'INR' }, staffDoc: { id: 'staff-1', name: 'Cashier' } }),
    { getState: () => ({ ensureAnonymousAuth: vi.fn().mockResolvedValue(true), staffDoc: { id: 'staff-1', name: 'Cashier' } }) }
  ),
}));

vi.mock('../stores/staffStore', () => ({
  useStaffStore: (sel) => sel({ staff: [] }),
}));

vi.mock('../stores/giftCardStore', () => ({
  useGiftCardStore: Object.assign(
    () => ({ giftCardCode: null, giftCardDeduction: 0, clearGiftCard: vi.fn() }),
    { getState: () => ({ giftCardCode: null, giftCardDeduction: 0, giftCardBalance: 0 }) }
  ),
}));

vi.mock('../stores/tableStore', () => ({
  useTableStore: Object.assign(
    () => ({
      tables: [
        { id: 't1', name: 'G9', capacity: 8, status: 'occupied', floor: 'Ground Floor' },
        { id: 't2', name: 'T1', capacity: 4, status: 'free', floor: 'Ground Floor' },
      ],
      subscribe: () => () => {},
    }),
    { getState: () => ({ setLocalTableStatus: vi.fn() }) }
  ),
}));

describe('PaymentModal & TableSelectModal Production Flows', () => {
  beforeEach(() => {
    cleanup();
    if (typeof localStorage !== 'undefined' && typeof localStorage.clear === 'function') {
      localStorage.clear();
    }
    useOrderStore.setState({
      items: [{ id: 'i1', name: 'Burger', price: 500, qty: 1 }],
      orderType: 'dine-in',
      paymentMethod: 'cash',
      billPrinted: false,
      activeOrders: [],
    });
  });

  it('defaults Print to checked and Kitchen to unchecked and passes flags on confirm', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <PaymentModal
        total={500}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
        isExistingOrder={false}
        kitchenEnabled={true}
      />
    );

    const completeBtn = screen.getByRole('button', { name: /Complete Payment/i });
    fireEvent.click(completeBtn);
    expect(onConfirm).toHaveBeenCalledWith({ shouldPrintReceipt: true, sendToKitchen: false });
  });

  it('toggles Print OFF and Kitchen ON when tapped and opens Touch Cash Numpad on input tap', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <PaymentModal
        total={500}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
        isExistingOrder={false}
        kitchenEnabled={true}
      />
    );

    // Open Touch Cash Numpad
    const cashInput = document.getElementById('cash-tendered-input');
    expect(cashInput).toBeTruthy();
    fireEvent.click(cashInput);

    // Numpad overlay appears; type 600 and confirm Done
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(cashInput.value).toBe('600');

    // Toggle Print OFF & Kitchen ON
    fireEvent.click(screen.getByTitle('Print customer receipt'));
    fireEvent.click(screen.getByTitle(/Skip kitchen/i));

    fireEvent.click(screen.getByRole('button', { name: /Complete Payment/i }));
    expect(onConfirm).toHaveBeenCalledWith({ shouldPrintReceipt: false, sendToKitchen: true });
  });

  it('renders TableSelectModal in single compact view without Visual toggle and shows Seated', () => {
    render(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: { id: 'ord-1', total: 1640, status: 'pending' } }}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByText('Visual')).toBeNull();
    expect(screen.getByText('Seated')).toBeTruthy();
  });

  it('defaults non-dine-in Split to Mixed Payments and splits 50% Cash + UPI in two taps', () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    useOrderStore.setState({
      orderType: 'takeaway',
      paymentMethod: 'split',
      splitPayments: [],
    });

    render(
      <PaymentModal
        total={1315}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
        isExistingOrder={false}
        kitchenEnabled={true}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '50%' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Cash' }));
    fireEvent.click(screen.getByRole('button', { name: '+ UPI' }));
    fireEvent.click(screen.getByRole('button', { name: /Complete Payment/i }));

    expect(useOrderStore.getState().splitPayments).toEqual([
      { method: 'cash', amount: 657.5 },
      { method: 'upi', amount: 657.5 },
    ]);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('pre-fills remaining after partial cash chip and completes with + UPI', () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    useOrderStore.setState({
      orderType: 'takeaway',
      paymentMethod: 'split',
      splitPayments: [],
    });

    render(
      <PaymentModal
        total={1315}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
        isExistingOrder={false}
        kitchenEnabled={true}
      />
    );

    // Tap ₹500 quick chip and + Cash
    fireEvent.click(screen.getByRole('button', { name: '₹500' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Cash' }));

    // Amount should pre-fill with remaining 815.00
    const amountInput = screen.getByPlaceholderText('Amount');
    expect(amountInput.value).toBe('815.00');

    // Tap + UPI and Complete Payment
    fireEvent.click(screen.getByRole('button', { name: '+ UPI' }));
    fireEvent.click(screen.getByRole('button', { name: /Complete Payment/i }));

    expect(useOrderStore.getState().splitPayments).toEqual([
      { method: 'cash', amount: 500 },
      { method: 'upi', amount: 815 },
    ]);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('defaults Print to unchecked when billPrinted is already true', () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    useOrderStore.setState({
      billPrinted: true,
      paymentMethod: 'upi',
    });

    render(
      <PaymentModal
        total={2955}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
        isExistingOrder={true}
        kitchenEnabled={true}
      />
    );

    expect(screen.getByText('Print (Already Printed)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Complete Payment/i }));
    expect(onConfirm).toHaveBeenCalledWith({ shouldPrintReceipt: false, sendToKitchen: true });
  });

  it('requires confirmation before adding new items to a busy table', () => {
    const onSelect = vi.fn();
    const activeOrder = {
      id: 'ord-1',
      total: 1640,
      status: 'pending',
      items: [{ id: 'i1', qty: 2 }, { id: 'i2', qty: 1 }],
    };

    render(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: activeOrder }}
        pendingItemCount={2}
        pendingTotal={380}
        confirmActionLabel="Add & Send KOT"
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('3 items')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Assigning 2 new items');

    fireEvent.click(screen.getByText('G9'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('Table G9 is already busy')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pick Another Table' }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();

    fireEvent.click(screen.getByText('G9'));
    fireEvent.click(screen.getByRole('button', { name: 'Add & Send KOT' }));
    expect(onSelect).toHaveBeenCalledWith('t1', 'G9', activeOrder, expect.objectContaining({ id: 't1', name: 'G9' }));
  });

  it('allows 1-tap selection for free tables even with pending items and for busy tables with empty cart', () => {
    const onSelect = vi.fn();
    const activeOrder = { id: 'ord-1', total: 1640, status: 'pending', items: [{ id: 'i1', qty: 1 }] };

    const { rerender } = render(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: activeOrder }}
        pendingItemCount={2}
        pendingTotal={380}
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('T1'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('t2', 'T1', undefined, expect.objectContaining({ id: 't2', name: 'T1' }));

    onSelect.mockClear();
    rerender(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: activeOrder }}
        pendingItemCount={0}
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('G9'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('t1', 'G9', activeOrder, expect.objectContaining({ id: 't1', name: 'G9' }));
  });

  it('filters to occupied tables when clicking the Busy pill', () => {
    render(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: { id: 'ord-1', total: 1640, status: 'pending' } }}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Busy (1)' }));
    expect(screen.getByText('G9')).toBeTruthy();
    expect(screen.queryByText('T1')).toBeNull();
  });

  it('uses the latest live activeOrder when confirming busy-table merge', () => {
    const onSelect = vi.fn();
    const initialOrder = {
      id: 'ord-1',
      total: 1000,
      status: 'preparing',
      items: [{ id: 'i1', qty: 1, status: 'pending' }],
    };
    const updatedOrder = {
      id: 'ord-1',
      total: 1350,
      status: 'preparing',
      items: [
        { id: 'i1', qty: 1, status: 'ready' },
        { id: 'i2', qty: 1, status: 'pending' },
      ],
    };

    const { rerender } = render(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: initialOrder }}
        pendingItemCount={1}
        pendingTotal={60}
        confirmActionLabel="Add & Send KOT"
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('G9'));
    expect(screen.getByText('Table G9 is already busy')).toBeTruthy();

    rerender(
      <TableSelectModal
        restaurantId="rest-1"
        currency="INR"
        tableOrders={{ t1: updatedOrder }}
        pendingItemCount={1}
        pendingTotal={60}
        confirmActionLabel="Add & Send KOT"
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add & Send KOT' }));
    expect(onSelect).toHaveBeenCalledWith('t1', 'G9', updatedOrder, expect.objectContaining({ id: 't1', name: 'G9' }));
  });
});
