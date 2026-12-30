import { vi, describe, it, expect, beforeEach } from 'vitest';
import { useOrderStore } from './orderStore';
import { useGiftCardStore } from './giftCardStore';
import { useShiftStore, buildShiftSaleIncrement, reconcileShiftFromOrders } from './shiftStore';
import { useMenuStore } from './menuStore';

// Mock Firestore operations
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  serverTimestamp: vi.fn(),
  onSnapshot: vi.fn(() => vi.fn()),
  query: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  writeBatch: vi.fn(),
  increment: vi.fn((n) => ({ __inc: n })),
}));

vi.mock('../firebase', () => ({
  db: {},
}));

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('./tableStore', () => ({
  useTableStore: {
    getState: () => ({
      setTableStatus: vi.fn(),
      freeTable: vi.fn(),
    }),
  },
}));

vi.mock('./authStore', () => ({
  useAuthStore: {
    getState: () => ({
      ensureAnonymousAuth: vi.fn(),
    }),
  },
}));

describe('orderStore', () => {
  beforeEach(() => {
    // Reset store to initial state before each test
    useOrderStore.getState().clearCart();
  });

  it('should initialize with an empty cart and correct defaults', () => {
    const state = useOrderStore.getState();
    expect(state.items).toEqual([]);
    expect(state.discount).toBe(0);
    expect(state.orderType).toBe('dine-in');
    expect(useGiftCardStore.getState().giftCardCode).toBeNull();
  });

  it('should add items to the cart and increment quantities if added again', () => {
    const store = useOrderStore.getState();
    
    // Add first item
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 });
    expect(useOrderStore.getState().items).toHaveLength(1);
    expect(useOrderStore.getState().items[0]).toMatchObject({
      id: 'item-1',
      qty: 1,
      name: 'Burger',
      price: 100
    });

    // Add same item again
    useOrderStore.getState().addItem({ id: 'item-1', name: 'Burger', price: 100 });
    expect(useOrderStore.getState().items).toHaveLength(1);
    expect(useOrderStore.getState().items[0].qty).toBe(2);

    // Add different item
    useOrderStore.getState().addItem({ id: 'item-2', name: 'Fries', price: 50 });
    expect(useOrderStore.getState().items).toHaveLength(2);
  });

  it('should remove items from the cart', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 });
    store.addItem({ id: 'item-2', name: 'Fries', price: 50 });
    
    useOrderStore.getState().removeItem('item-1');
    expect(useOrderStore.getState().items).toHaveLength(1);
    expect(useOrderStore.getState().items[0].id).toBe('item-2');
  });

  it('should update quantities correctly', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 });
    
    useOrderStore.getState().updateQty('item-1', 5);
    expect(useOrderStore.getState().items[0].qty).toBe(5);

    // Should remove item if quantity <= 0
    useOrderStore.getState().updateQty('item-1', 0);
    expect(useOrderStore.getState().items).toHaveLength(0);
  });

  it('should compute subtotal correctly', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 });
    useOrderStore.getState().updateQty('item-1', 2);
    useOrderStore.getState().addItem({ id: 'item-2', name: 'Fries', price: 50 });

    expect(useOrderStore.getState().getSubtotal()).toBe(250);
  });

  it('should calculate discounts correctly (fixed and percent)', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 });
    store.updateQty('item-1', 2); // Subtotal = 200

    // Fixed Discount
    store.setDiscount(30, 'fixed');
    expect(useOrderStore.getState().getDiscountAmount()).toBe(30);

    // Percentage Discount
    store.setDiscount(10, 'percent');
    expect(useOrderStore.getState().getDiscountAmount()).toBe(20);
  });

  it('should compute loyalty points discount caps based on taxable subtotal', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 150 });
    store.setDiscount(50, 'fixed'); // Taxable subtotal before points = 100

    // Mock customer with 1500 points ($150 value)
    store.setCustomerProfile({ phone: '123', name: 'John', points: 1500 });
    store.setRedeemingPoints(true);

    // Points discount is capped at taxable subtotal before points (100) even though points value is 150
    expect(useOrderStore.getState().getPointsDiscountAmount()).toBe(100);

    // Mock customer with 500 points ($50 value)
    store.setCustomerProfile({ phone: '123', name: 'John', points: 500 });
    expect(useOrderStore.getState().getPointsDiscountAmount()).toBe(50);
  });

  it('should compute service charges based on post-discount subtotal', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 200 });
    store.setDiscount(20, 'fixed'); // Subtotal = 180

    const scAmount = store.getServiceChargeAmount({ serviceChargeRate: 10 });
    expect(scAmount).toBe(18);
  });

  it('should compute tax info including service charge if serviceChargeTaxable is true', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 }); // Subtotal = 100
    
    const restaurantNonTaxableSC = {
      serviceChargeRate: 10,
      serviceChargeTaxable: 'no',
      taxConfig: { type: 'flat', rate: 18 }
    };
    
    // Taxable is 100. Tax = 18% of 100 = 18
    const taxInfo1 = store.getTaxInfo(restaurantNonTaxableSC);
    expect(taxInfo1.taxTotal).toBe(18);

    const restaurantTaxableSC = {
      serviceChargeRate: 10,
      serviceChargeTaxable: 'yes',
      taxConfig: { type: 'flat', rate: 18 }
    };

    // Taxable is 100 + 10 (service charge) = 110. Tax = 18% of 110 = 19.8
    const taxInfo2 = store.getTaxInfo(restaurantTaxableSC);
    expect(taxInfo2.taxTotal).toBe(19.8);
  });

  it('should compute final order total correctly incorporating all parameters', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 });
    store.setDiscount(10, 'fixed'); // Taxable = 90
    
    const restaurant = {
      serviceChargeRate: 10, // SC = 9
      serviceChargeTaxable: 'no',
      taxConfig: { type: 'flat', rate: 5 } // Tax = 5% of 90 = 4.5
    };

    // Total = 90 + 9 + 4.5 = 103.5
    expect(store.getTotal(restaurant)).toBe(103.5);

    // Test with tip added
    store.setTip(15.25);
    // Total = 103.5 + 15.25 = 118.75
    expect(store.getTotal(restaurant)).toBe(118.75);
  });

  it('should apply gift card deduction up to the limit of totalBeforeGiftCard', () => {
    const store = useOrderStore.getState();
    const gcStore = useGiftCardStore.getState();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100 }); // Subtotal = 100

    const restaurant = {
      taxConfig: { type: 'flat', rate: 10 } // Total = 110
    };

    // Case 1: Gift card balance (50) is less than total (110)
    gcStore.applyGiftCard('GC-1', 50, restaurant);
    expect(useGiftCardStore.getState().giftCardCode).toBe('GC-1');
    expect(useGiftCardStore.getState().giftCardDeduction).toBe(50);
    expect(store.getTotal(restaurant)).toBe(60);

    // Case 2: Gift card balance (200) is more than total (110)
    gcStore.applyGiftCard('GC-2', 200, restaurant);
    expect(useGiftCardStore.getState().giftCardDeduction).toBe(110);
    expect(store.getTotal(restaurant)).toBe(0);
  });

  it('should update table status to free when order is paid at checkout', async () => {
    const batchMock = {
      set: vi.fn(),
      update: vi.fn(),
      commit: vi.fn().mockResolvedValue(true),
    };
    const { writeBatch, doc } = await import('firebase/firestore');
    vi.mocked(writeBatch).mockReturnValue(batchMock);
    vi.mocked(doc).mockReturnValue({ id: 'order-123' });

    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Pizza', price: 200 });
    store.setOrderType('dine-in');
    store.setTable('table-5', 'T5');
    store.setPaymentMethod('cash');

    const res = await store.submitOrder({ id: 'rest-1', currency: 'INR' });
    expect(res.ok).toBe(true);
    expect(batchMock.set).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'free', currentOrderId: null }),
      { merge: true }
    );
  });

  it('should update table status to occupied when order is unpaid (kitchen dispatch)', async () => {
    const batchMock = {
      set: vi.fn(),
      update: vi.fn(),
      commit: vi.fn().mockResolvedValue(true),
    };
    const { writeBatch, doc } = await import('firebase/firestore');
    vi.mocked(writeBatch).mockReturnValue(batchMock);
    vi.mocked(doc).mockReturnValue({ id: 'order-456' });

    const store = useOrderStore.getState();
    store.addItem({ id: 'item-1', name: 'Pizza', price: 200 });
    store.setOrderType('dine-in');
    store.setTable('table-5', 'T5');
    store.setPaymentMethod('unpaid');

    const res = await store.submitOrder({ id: 'rest-1', currency: 'INR' });
    expect(res.ok).toBe(true);
    expect(batchMock.set).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'occupied', currentOrderId: 'order-456' }),
      { merge: true }
    );
  });

  it('should create separate cart items when adding same item with different modifiers', () => {
    const store = useOrderStore.getState();
    store.clearCart();
    store.addItem({ id: 'item-1', name: 'Burger', price: 100, selectedModifiers: [{ id: 'm1', name: 'Extra Cheese' }] });
    store.addItem({ id: 'item-1', name: 'Burger', price: 100, selectedModifiers: [{ id: 'm2', name: 'No Onions' }] });
    
    expect(useOrderStore.getState().items).toHaveLength(2);
    expect(useOrderStore.getState().items[0].qty).toBe(1);
    expect(useOrderStore.getState().items[1].qty).toBe(1);

    // Adding with same modifier should increment quantity of matching line
    store.addItem({ id: 'item-1', name: 'Burger', price: 100, selectedModifiers: [{ id: 'm1', name: 'Extra Cheese' }] });
    expect(useOrderStore.getState().items).toHaveLength(2);
    expect(useOrderStore.getState().items[0].qty).toBe(2);
  });

  it('should update active shift float and breakdown with applySaleToActiveShift', () => {
    useShiftStore.setState({
      activeShift: {
        id: 'shift-1',
        startCash: 100,
        expectedCash: 100,
        cashSalesCount: 0,
        cashSalesAmount: 0,
        cardSalesCount: 0,
        cardSalesAmount: 0,
        upiSalesCount: 0,
        upiSalesAmount: 0,
        totalSalesAmount: 0
      }
    });

    // 1. Cash sale of 50
    useShiftStore.getState().applySaleToActiveShift({
      total: 50,
      method: 'cash'
    });

    let shift = useShiftStore.getState().activeShift;
    expect(shift.cashSalesAmount).toBe(50);
    expect(shift.cashSalesCount).toBe(1);
    expect(shift.expectedCash).toBe(150);
    expect(shift.totalSalesAmount).toBe(50);

    // 2. Card sale of 75
    useShiftStore.getState().applySaleToActiveShift({
      total: 75,
      method: 'card'
    });

    shift = useShiftStore.getState().activeShift;
    expect(shift.cardSalesAmount).toBe(75);
    expect(shift.cardSalesCount).toBe(1);
    expect(shift.expectedCash).toBe(150); // Unchanged cash float
    expect(shift.totalSalesAmount).toBe(125);

    // 3. Split sale: 30 cash + 20 UPI
    useShiftStore.getState().applySaleToActiveShift({
      total: 50,
      method: 'split',
      splitPayments: [
        { method: 'cash', amount: 30 },
        { method: 'upi', amount: 20 }
      ]
    });

    shift = useShiftStore.getState().activeShift;
    expect(shift.cashSalesAmount).toBe(80);
    expect(shift.cashSalesCount).toBe(2);
    expect(shift.expectedCash).toBe(180);
    expect(shift.upiSalesAmount).toBe(20);
    expect(shift.upiSalesCount).toBe(1);
    expect(shift.totalSalesAmount).toBe(175);
  });

  it('should calculate multi-tier inherited tax in orderStore (Item & Category overrides)', () => {
    useMenuStore.getState().setCategories([
      { id: 'cat-exempt', name: 'Fresh Bakery', taxRate: 0, items: [] }
    ]);
    const store = useOrderStore.getState();
    store.clearCart();
    // Item 1: inherits store VAT 20% -> 20% of 50 = 10
    store.addItem({ id: 'item-1', name: 'Steak', price: 50 });
    // Item 2: belongs to 0% Category -> 0% of 20 = 0
    store.addItem({ id: 'item-2', name: 'Baguette', price: 20, categoryId: 'cat-exempt' });
    // Item 3: has item-level 50% override -> 50% of 10 = 5
    store.addItem({ id: 'item-3', name: 'Special Item', price: 10, taxRate: 50 });

    const restaurant = {
      taxConfig: { type: 'vat', rate: 20, mode: 'exclusive' }
    };

    const taxInfo = store.getTaxInfo(restaurant);
    expect(taxInfo.taxTotal).toBe(15);
    expect(store.getTotal(restaurant)).toBe(95);
  });

  it('persists isTakeaway (Pack) via setItemDetails on cart items', () => {
    const store = useOrderStore.getState();
    store.clearCart();
    store.addItem({ id: 'item-pack-1', name: 'Butter Naan', price: 60 });
    store.setItemDetails('item-pack-1', { isTakeaway: true, itemNote: 'Pack separately' }, []);

    const updated = useOrderStore.getState().items.find(i => i.id === 'item-pack-1');
    expect(updated.isTakeaway).toBe(true);
    expect(updated.itemNote).toBe('Pack separately');

    store.setItemDetails('item-pack-1', { isTakeaway: false }, []);
    expect(useOrderStore.getState().items.find(i => i.id === 'item-pack-1').isTakeaway).toBe(false);
  });

  it('decrements cash, card, upi, and split sales accurately on applyRefundToActiveShift', () => {
    useShiftStore.setState({
      activeShift: {
        id: 'shift-refund-1',
        startCash: 1000,
        expectedCash: 1200,
        cashSalesCount: 2,
        cashSalesAmount: 200,
        cardSalesCount: 1,
        cardSalesAmount: 300,
        upiSalesCount: 1,
        upiSalesAmount: 150,
        totalSalesAmount: 650,
      }
    });

    useShiftStore.getState().applyRefundToActiveShift({ total: 100, method: 'cash' });
    let s = useShiftStore.getState().activeShift;
    expect(s.expectedCash).toBe(1100);
    expect(s.cashSalesAmount).toBe(100);
    expect(s.cashSalesCount).toBe(1);
    expect(s.totalSalesAmount).toBe(550);

    useShiftStore.getState().applyRefundToActiveShift({ total: 300, method: 'card' });
    s = useShiftStore.getState().activeShift;
    expect(s.expectedCash).toBe(1100);
    expect(s.cardSalesAmount).toBe(0);
    expect(s.cardSalesCount).toBe(0);
    expect(s.totalSalesAmount).toBe(250);

    useShiftStore.getState().applyRefundToActiveShift({
      total: 150,
      method: 'split',
      splitPayments: [
        { method: 'cash', amount: 50 },
        { method: 'upi', amount: 100 },
      ]
    });
    s = useShiftStore.getState().activeShift;
    expect(s.expectedCash).toBe(1050);
    expect(s.cashSalesAmount).toBe(50);
    expect(s.upiSalesAmount).toBe(50);
    expect(s.totalSalesAmount).toBe(100);
  });

  it('persists derived expectedCash, keptFloat, removedForDeposit, and variance in closeShift', async () => {
    useShiftStore.setState({
      activeShift: {
        id: 'shift-close-1',
        startCash: 1000,
        expectedCash: 9999, // intentionally stale to verify closeShift heals it
        cashSalesAmount: 500,
        cashIns: [{ amount: 200 }],
        cashDrops: [{ amount: 300 }],
        paidOuts: [{ amount: 50 }],
      }
    });

    const res = await useShiftStore.getState().closeShift('rest-1', 'shift-close-1', 1400, 'st-1', 'Cashier', 1000);
    expect(res.ok).toBe(true);
    // 1000 + 500 + 200 - 300 - 50 = 1350
    expect(res.zReport.expectedCash).toBe(1350);
    expect(res.zReport.actualCash).toBe(1400);
    expect(res.zReport.variance).toBe(50);
    expect(res.zReport.keptFloat).toBe(1000);
    expect(res.zReport.removedForDeposit).toBe(400);
  });

  it('builds positive and negative Firestore shift increments safely with buildShiftSaleIncrement', () => {
    const pos = buildShiftSaleIncrement({
      total: 250,
      method: 'split',
      splitPayments: [
        { method: 'cash', amount: '100' },
        { method: 'upi', amount: '150' }
      ]
    });
    expect(pos.totalSalesAmount).toEqual({ __inc: 250 });
    expect(pos.cashSalesAmount).toEqual({ __inc: 100 });
    expect(pos.expectedCash).toEqual({ __inc: 100 });
    expect(pos.upiSalesAmount).toEqual({ __inc: 150 });

    const neg = buildShiftSaleIncrement({ total: 200, method: 'card' }, -1);
    expect(neg.totalSalesAmount).toEqual({ __inc: -200 });
    expect(neg.cardSalesAmount).toEqual({ __inc: -200 });
    expect(neg.expectedCash).toBeUndefined();
  });

  it('reconciles missed orders from real settled orders since shift openedAt while excluding merged, voided, and other-shift orders', () => {
    const openedAtMs = new Date('2026-12-17T01:17:00+05:30').getTime();
    const shift = {
      id: 'shift-main',
      startCash: 500,
      openedAt: openedAtMs,
      cashSalesAmount: 3484, // stale stored counter
      cashSalesCount: 6,
      cashIns: [{ amount: 100 }],
      cashDrops: [{ amount: 200 }],
      paidOuts: [{ amount: 50 }],
    };

    const orders = [
      // Before drawer opened -> excluded
      { id: 'o-before', status: 'billed', paid: true, paymentMethod: 'cash', total: 999, createdAt: openedAtMs - 60000 },
      // Merged secondary -> excluded
      { id: 'o-merged', status: 'merged', paid: false, paymentMethod: 'unpaid', total: 500, createdAt: openedAtMs + 60000 },
      // Voided -> excluded
      { id: 'o-void', status: 'void', paid: true, paymentMethod: 'cash', total: 300, createdAt: openedAtMs + 120000 },
      // Explicitly tagged to another shift -> excluded
      { id: 'o-other-shift', shiftId: 'shift-old', status: 'billed', paid: true, paymentMethod: 'cash', total: 400, createdAt: openedAtMs + 180000 },
      // Settled after drawer opened (missing shiftId, e.g. settled from /tables or /orders) -> included!
      { id: 'o-cash-1', status: 'billed', paid: true, paymentMethod: 'cash', total: 50000, paidAt: openedAtMs + 3600000 },
      // Partial refund reduces net card total
      { id: 'o-card-1', status: 'billed', paid: true, paymentMethod: 'card', total: 1000, refundAmount: 200, paidAt: openedAtMs + 4000000 },
      // Split payment Cash + UPI
      {
        id: 'o-split-1',
        status: 'billed',
        paid: true,
        paymentMethod: 'split',
        total: 1500,
        splitPayments: [
          { method: 'cash', amount: 500 },
          { method: 'upi', amount: 1000 },
        ],
        paidAt: openedAtMs + 4500000,
      },
      // Aggregator order (Zomato) should not inflate physical Cash in Drawer
      { id: 'o-zomato-1', status: 'completed', paid: true, paymentMethod: 'zomato', total: 800, paidAt: openedAtMs + 5000000 },
      // Partially settled dine-in check before full bill payment
      {
        id: 'o-partial',
        status: 'preparing',
        paid: false,
        paymentMethod: 'unpaid',
        total: 900,
        settledChecks: [{ total: 300, paymentMethod: 'upi', paidAt: openedAtMs + 5200000 }],
        createdAt: openedAtMs + 5100000,
      },
    ];

    const reconciled = reconcileShiftFromOrders(shift, orders, { shiftMode: 'global' });
    expect(reconciled.cashSalesAmount).toBe(50500); // 50000 + 500
    expect(reconciled.cashSalesCount).toBe(2);
    expect(reconciled.cardSalesAmount).toBe(800); // 1000 - 200 refund
    expect(reconciled.cardSalesCount).toBe(1);
    expect(reconciled.upiSalesAmount).toBe(1300); // 1000 + 300 settledCheck
    expect(reconciled.upiSalesCount).toBe(2);
    expect(reconciled.onlineSalesAmount).toBe(800);
    expect(reconciled.onlineSalesCount).toBe(1);
    expect(reconciled.totalSalesAmount).toBe(53400); // 50500 + 800 + 1300 + 800 online
    // expectedCash = startCash(500) + cash(50500) + cashIns(100) - drops(200) - paidOuts(50) = 50850
    expect(reconciled.expectedCash).toBe(50850);
  });

  it('persists reconciled stats in closeShift Z-report when supplied', async () => {
    useShiftStore.setState({
      activeShift: {
        id: 'shift-close-rec',
        startCash: 500,
        cashSalesAmount: 100, // stale
        cashSalesCount: 1,
        totalSalesAmount: 100,
        cashDrops: [],
        paidOuts: [],
        cashIns: [],
      }
    });

    const reconciled = {
      cashSalesAmount: 12000,
      cashSalesCount: 20,
      cardSalesAmount: 3000,
      cardSalesCount: 5,
      upiSalesAmount: 5000,
      upiSalesCount: 10,
      onlineSalesAmount: 0,
      onlineSalesCount: 0,
      totalSalesAmount: 20000,
      expectedCash: 12500,
      discountTotal: 450,
      promoDiscountTotal: 150,
      manualDiscountTotal: 100,
      pointsDiscountTotal: 50,
      compTotal: 150,
      compCount: 1,
      discountedOrderCount: 3,
    };

    const res = await useShiftStore.getState().closeShift('rest-1', 'shift-close-rec', 12500, 'st-1', 'Cashier', 500, reconciled);
    expect(res.ok).toBe(true);
    expect(res.zReport.cashSalesAmount).toBe(12000);
    expect(res.zReport.totalSalesAmount).toBe(20000);
    expect(res.zReport.expectedCash).toBe(12500);
    expect(res.zReport.variance).toBe(0);
    expect(res.zReport.discountTotal).toBe(450);
    expect(res.zReport.promoDiscountTotal).toBe(150);
    expect(res.zReport.manualDiscountTotal).toBe(100);
    expect(res.zReport.pointsDiscountTotal).toBe(50);
    expect(res.zReport.compTotal).toBe(150);
    expect(res.zReport.compCount).toBe(1);
    expect(res.zReport.discountedOrderCount).toBe(3);
  });

  it('reconciles shift discount breakdown (promo, manual, loyalty, comp) without inflating cash expected', () => {
    const openedAtMs = new Date('2026-12-30T09:00:00+05:30').getTime();
    const shift = {
      id: 'shift-disc',
      startCash: 1000,
      openedAt: openedAtMs,
      cashDrops: [],
      paidOuts: [],
      cashIns: [],
    };
    const orders = [
      // Settled with promo + manual + points
      {
        id: 'd1',
        shiftId: 'shift-disc',
        status: 'billed',
        paid: true,
        paymentMethod: 'cash',
        subtotal: 1000,
        discount: 10,
        discountType: 'percent',
        discountAmount: 150, // 100 promo + 50 manual
        appliedOffer: { name: 'HAPPY100', discountAmount: 100 },
        pointsDiscount: 40,
        total: 810,
        paidAt: openedAtMs + 60000,
      },
      // Complimentary order — counts toward compTotal/discountTotal, NOT expectedCash/totalSalesAmount
      {
        id: 'd2',
        shiftId: 'shift-disc',
        status: 'billed',
        paid: true,
        paymentMethod: 'complimentary',
        isComplimentary: true,
        subtotal: 250,
        total: 0,
        paidAt: openedAtMs + 120000,
      },
      // Legacy percent-only order without discountAmount — must NOT treat percent 10 as currency
      {
        id: 'd3',
        shiftId: 'shift-disc',
        status: 'billed',
        paid: true,
        paymentMethod: 'upi',
        discount: 10,
        discountType: 'percent',
        total: 200,
        paidAt: openedAtMs + 180000,
      },
      // Voided order with discount — excluded
      {
        id: 'd4',
        shiftId: 'shift-disc',
        status: 'void',
        discountAmount: 99,
        total: 0,
        paidAt: openedAtMs + 240000,
      },
      // Other shift order — excluded
      {
        id: 'd5',
        shiftId: 'shift-other',
        status: 'billed',
        paid: true,
        paymentMethod: 'card',
        discountAmount: 500,
        total: 500,
        paidAt: openedAtMs + 300000,
      },
      // Fully refunded via refundAmount === total (status still 'billed') — discount excluded
      {
        id: 'd6',
        shiftId: 'shift-disc',
        status: 'billed',
        paid: true,
        paymentMethod: 'cash',
        discountAmount: 120,
        total: 400,
        refundAmount: 400,
        paidAt: openedAtMs + 360000,
      },
    ];

    const reconciled = reconcileShiftFromOrders(shift, orders, { shiftMode: 'global' });
    expect(reconciled.promoDiscountTotal).toBe(100);
    expect(reconciled.manualDiscountTotal).toBe(50);
    expect(reconciled.pointsDiscountTotal).toBe(40);
    expect(reconciled.compTotal).toBe(250);
    expect(reconciled.compCount).toBe(1);
    expect(reconciled.discountTotal).toBe(440);
    expect(reconciled.discountedOrderCount).toBe(2);
    expect(reconciled.cashSalesAmount).toBe(810);
    expect(reconciled.upiSalesAmount).toBe(200);
    expect(reconciled.totalSalesAmount).toBe(1010);
    expect(reconciled.expectedCash).toBe(1810);
  });

  it('clears stale activeShift from a previous restaurantId when subscribeActiveShift runs', () => {
    useShiftStore.setState({
      activeShift: { id: 'shift-a', restaurantId: 'rest-A', startCash: 500, status: 'open' },
    });

    const unsub = useShiftStore.getState().subscribeActiveShift('rest-B', 'global', 'staff-1');
    if (typeof unsub === 'function') unsub();

    expect(useShiftStore.getState().activeShift).toBeNull();
  });
});
