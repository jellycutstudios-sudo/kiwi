import { vi, describe, it, expect, beforeEach } from 'vitest';
import { useOrderStore } from './orderStore';
import { useGiftCardStore } from './giftCardStore';
import { useShiftStore, buildShiftSaleIncrement } from './shiftStore';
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
});
