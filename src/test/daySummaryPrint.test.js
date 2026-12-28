// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { computeDaySummaryStats, printDaySummaryReport, printReceiptBrowser } from '../utils/print';

describe('End-of-Day Sales Summary Print', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('aggregates payment methods, order channels, taxes, discounts, and excludes voids from net sales', () => {
    const orders = [
      { id: '1', status: 'completed', type: 'dine-in', paymentMethod: 'cash', subtotal: 500, taxTotal: 25, discountAmount: 50, total: 475 },
      { id: '2', status: 'completed', type: 'takeaway', paymentMethod: 'upi', subtotal: 300, taxTotal: 15, total: 315 },
      {
        id: '3',
        status: 'completed',
        type: 'delivery',
        subtotal: 400,
        taxTotal: 20,
        tipAmount: 30,
        total: 450,
        splitPayments: [
          { method: 'cash', amount: 200 },
          { method: 'card', amount: 250 },
        ],
      },
      { id: '4', status: 'cancelled', type: 'dine-in', paymentMethod: 'cash', total: 200 },
      { id: '5', status: 'preparing', type: 'dine-in', paymentStatus: 'unpaid', total: 150 },
    ];

    const stats = computeDaySummaryStats(orders);

    expect(stats.orderCount).toBe(3);
    expect(stats.grossSales).toBe(1200);
    expect(stats.discountTotal).toBe(50);
    expect(stats.taxTotal).toBe(60);
    expect(stats.tipTotal).toBe(30);
    expect(stats.netSales).toBe(1240);
    expect(stats.voidCount).toBe(1);
    expect(stats.voidAmount).toBe(200);
    expect(stats.payments.cash).toEqual({ count: 2, amount: 675 });
    expect(stats.payments.card).toEqual({ count: 1, amount: 250 });
    expect(stats.payments.upi).toEqual({ count: 1, amount: 315 });
    expect(stats.types.dineIn).toEqual({ count: 1, amount: 475 });
    expect(stats.types.takeaway).toEqual({ count: 1, amount: 315 });
    expect(stats.types.delivery).toEqual({ count: 1, amount: 450 });
  });

  it('breaks down promo, manual, loyalty points, and complimentary discounts accurately', () => {
    const orders = [
      {
        id: 'p1',
        status: 'completed',
        type: 'dine-in',
        paymentMethod: 'card',
        subtotal: 1000,
        discountAmount: 150, // 100 promo + 50 manual
        appliedOffer: { name: 'HAPPY100', discountAmount: 100 },
        pointsDiscount: 40,
        taxTotal: 40.5,
        total: 850.5,
      },
      {
        id: 'c1',
        status: 'completed',
        type: 'takeaway',
        paymentMethod: 'cash',
        subtotal: 250,
        discountAmount: 250,
        isComplimentary: true,
        taxTotal: 0,
        total: 0,
      },
    ];

    const stats = computeDaySummaryStats(orders);

    expect(stats.orderCount).toBe(2);
    expect(stats.grossSales).toBe(1250);
    expect(stats.promoDiscountTotal).toBe(100);
    expect(stats.manualDiscountTotal).toBe(50);
    expect(stats.pointsDiscountTotal).toBe(40);
    expect(stats.compCount).toBe(1);
    expect(stats.compTotal).toBe(250);
    expect(stats.discountTotal).toBe(440);
    expect(stats.discountedOrderCount).toBe(2);
  });

  it('writes formatted thermal summary receipt to print window', () => {
    const mockWin = {
      document: { write: vi.fn(), close: vi.fn() },
      focus: vi.fn(),
      print: vi.fn(),
      close: vi.fn(),
    };
    vi.spyOn(window, 'open').mockReturnValue(mockWin);

    const res = printDaySummaryReport({
      restaurant: { name: 'Kiwi Cafe', currency: 'INR' },
      orders: [{ id: '1', status: 'completed', type: 'takeaway', paymentMethod: 'upi', total: 855 }],
      dateLabel: 'Today',
      staffName: 'Salman',
    });

    expect(res.ok).toBe(true);
    expect(mockWin.document.write).toHaveBeenCalledTimes(1);
    const html = mockWin.document.write.mock.calls[0][0];
    expect(html).toContain('KIWI CAFE');
    expect(html).toContain('END-OF-DAY SALES SUMMARY');
    expect(html).toContain('TOTAL ORDERS');
    expect(html).toContain('UPI (1)');
  });

  it('falls back to hidden iframe printing when window.open is blocked', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);

    const appendSpy = vi.spyOn(document.body, 'appendChild');
    printReceiptBrowser({
      restaurant: { name: 'Kiwi Cafe', currency: 'INR' },
      order: { id: 'ORD-1001', total: 250, subtotal: 250, type: 'takeaway' },
      items: [{ name: 'Burger', qty: 1, price: 250 }],
      taxInfo: { lines: [], totalTax: 0 },
      staffName: 'Salman',
    });

    expect(appendSpy).toHaveBeenCalled();
    const iframe = appendSpy.mock.calls.find(c => c[0]?.tagName === 'IFRAME')?.[0];
    expect(iframe).toBeTruthy();
    iframe.remove();
    vi.useRealTimers();
  });
});
