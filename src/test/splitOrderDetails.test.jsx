// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ActiveOrdersModal from '../components/pos/ActiveOrdersModal';
import { useOrderStore } from '../stores/orderStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { getOrderSplitBreakdown } from '../utils/paymentBreakdown';

vi.mock('../utils/print', () => ({
  printReceipt: vi.fn(),
  printReceiptBrowser: vi.fn(),
  printReceiptSingle: vi.fn(),
}));

describe('Split payment breakdown on order details', () => {
  const mockRestaurant = { id: 'rest_split', name: 'Test Kitchen' };

  beforeEach(() => {
    vi.clearAllMocks();
    useOrderStore.setState({
      activeOrders: [],
      settledOrderOverrides: {},
      editingOrderId: null,
    });
    useOfflineQueueStore.setState({ queue: [] });
  });

  it('formats distinct mixed split legs and equal multi-share splits cleanly', () => {
    const mixed = getOrderSplitBreakdown({
      paymentMethod: 'split',
      splitPayments: [
        { method: 'cash', amount: 500 },
        { method: 'upi', amount: 495 },
      ],
    }, '₹');

    expect(mixed).not.toBeNull();
    expect(mixed.hasDuplicateMethods).toBe(false);
    expect(mixed.inlineSummary).toBe('Cash ₹500 + UPI ₹495');
    expect(mixed.legs.map(l => l.displayLabel)).toEqual(['Cash', 'UPI']);

    const equalWithDupMethod = getOrderSplitBreakdown({
      paymentMethod: 'split',
      splitPayments: [
        { method: 'cash', amount: 332 },
        { method: 'cash', amount: 332 },
        { method: 'upi', amount: 331 },
      ],
    }, '₹');

    expect(equalWithDupMethod).not.toBeNull();
    expect(equalWithDupMethod.hasDuplicateMethods).toBe(true);
    expect(equalWithDupMethod.inlineSummary).toBe('Cash ₹664 + UPI ₹331');
    expect(equalWithDupMethod.legs.map(l => l.displayLabel)).toEqual([
      'Share 1 · Cash',
      'Share 2 · Cash',
      'Share 3 · UPI',
    ]);
  });

  it('displays split legs in both Paid list row and Paid Order Details inspector', () => {
    const nowIso = new Date().toISOString();
    useOfflineQueueStore.setState({
      queue: [
        {
          id: 'ord_split_1',
          restaurantId: 'rest_split',
          tableName: 'T31',
          type: 'dine-in',
          status: 'billed',
          paid: true,
          paymentMethod: 'split',
          splitPayments: [
            { method: 'cash', amount: 500 },
            { method: 'upi', amount: 495 },
          ],
          subtotal: 995,
          total: 995,
          items: [{ name: 'Vegan Beyond Burger', qty: 1, price: 380 }],
          createdAt: nowIso,
          updatedAt: nowIso,
          paidAt: nowIso,
        },
      ],
    });

    render(
      <ActiveOrdersModal
        isOpen={true}
        onClose={vi.fn()}
        restaurant={mockRestaurant}
        currency="₹"
        staffName="Salman"
      />
    );

    const paidTab = screen.getByRole('button', { name: /Paid/i });
    fireEvent.click(paidTab);

    expect(screen.getByText('Cash ₹500 + UPI ₹495')).toBeInTheDocument();
    const breakdown = screen.getByTestId('split-payment-breakdown');
    expect(breakdown).toHaveTextContent('Split Breakdown');
    expect(breakdown).toHaveTextContent('2 payments');
    expect(breakdown).toHaveTextContent('Cash');
    expect(breakdown).toHaveTextContent('₹500.00');
    expect(breakdown).toHaveTextContent('UPI');
    expect(breakdown).toHaveTextContent('₹495.00');
  });
});
