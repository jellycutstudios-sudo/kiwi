import { describe, it, expect, beforeEach } from 'vitest';
import { calculateBillSummary, splitItemModifiersForBill } from '../utils/taxUtils';
import { computeCheckTotals } from '../utils/splitCheckEngine';
import { useOrderStore } from '../stores/orderStore';

describe('Billing Invariants & Audit Fixes', () => {
  beforeEach(() => {
    useOrderStore.getState().clearCart();
  });

  it('does not double-charge tax when an inclusive item is in an exclusive store', () => {
    const items = [
      { id: '1', name: 'Inclusive Water', price: 105, qty: 1, taxRate: 5, taxMode: 'inclusive' },
      { id: '2', name: 'Exclusive Pasta', price: 100, qty: 1 },
    ];
    const restaurant = {
      taxConfig: { type: 'gst', mode: 'exclusive', cgst: 2.5, sgst: 2.5 },
    };

    const bill = calculateBillSummary({ items, restaurant });
    expect(bill.subtotal).toBe(205);
    expect(bill.inclusiveTaxTotal).toBe(5);
    expect(bill.exclusiveTaxTotal).toBe(5);
    expect(bill.taxTotal).toBe(10);
    // Only exclusiveTaxTotal (5) is added on top of 205 -> 210
    expect(bill.rawTotal).toBe(210);
    expect(bill.total).toBe(210);
  });

  it('zeroes serviceCharge, packaging, and total when isComplimentary is true', () => {
    const items = [{ id: '1', name: 'Steak', price: 500, qty: 1 }];
    const restaurant = {
      serviceChargeRate: 10,
      taxConfig: { type: 'gst', mode: 'exclusive', cgst: 2.5, sgst: 2.5 },
      workflowConfig: {
        packagingConfig: { mode: 'flat', amount: 25, applyTo: ['takeaway'] },
      },
    };

    const bill = calculateBillSummary({
      items,
      restaurant,
      orderType: 'takeaway',
      isComplimentary: true,
    });

    expect(bill.discountAmount).toBe(500);
    expect(bill.serviceChargeAmount).toBe(0);
    expect(bill.packagingAmount).toBe(0);
    expect(bill.total).toBe(0);
  });

  it('does not double-count modifierTotal in splitCheckEngine and computes service charge on net subtotal', () => {
    const items = [
      {
        id: '1',
        name: 'Burger',
        price: 250, // already includes +50 modifier
        modifierTotal: 50,
        qty: 2,
      },
    ];
    const restaurant = {
      serviceChargeRate: 10,
      taxConfig: { type: 'vat', mode: 'exclusive', rate: 10 },
    };

    const check = computeCheckTotals(items, {
      restaurant,
      orderDiscount: 100,
      orderDiscountType: 'fixed',
      totalOrderSubtotal: 500,
    });

    expect(check.subtotal).toBe(500);
    expect(check.discountAmount).toBe(100);
    // 10% of net (500 - 100 = 400) = 40
    expect(check.serviceChargeAmount).toBe(40);
    // 10% VAT on 400 = 40
    expect(check.taxTotal).toBe(40);
    // 400 + 40 + 40 = 480
    expect(check.total).toBe(480);
  });

  it('folds custom Portions/Sizes group into displayName even without isVariantAxis', () => {
    const split = splitItemModifiersForBill({
      name: 'Burger',
      qty: 1,
      price: 280,
      selectedModifiers: [
        { modifierGroupName: 'Sizes', name: 'Large', priceAdd: 50 },
        { modifierGroupName: 'Add-ons', name: 'Extra Cheese', priceAdd: 30 },
      ],
    });

    expect(split.displayName).toBe('Burger [Large]');
    expect(split.baseUnitPrice).toBe(250);
    expect(split.addons).toEqual([{ name: 'Add-ons: Extra Cheese', unitPrice: 30, lineAmount: 30 }]);
  });

  it('omits verbose Preparation / Style and Portion / Size prefixes in displayName', () => {
    const split = splitItemModifiersForBill({
      name: 'Garlic chicken',
      qty: 1,
      price: 220,
      selectedModifiers: [
        { modifierGroupName: 'Preparation / Style', name: 'Gravy', priceAdd: 0, isVariantAxis: true },
        { modifierGroupName: 'Portion / Size', name: 'Quarter', priceAdd: 220, isVariantAxis: true },
      ],
    });

    expect(split.displayName).toBe('Garlic chicken [Gravy, Quarter]');
    expect(split.baseUnitPrice).toBe(220);
    expect(split.addons).toEqual([]);
  });

  it('resets billPrinted to false whenever cart items or discounts are modified', () => {
    const store = useOrderStore.getState();
    store.addItem({ id: 'i1', name: 'Fries', price: 100 });
    useOrderStore.setState({ billPrinted: true });
    expect(useOrderStore.getState().billPrinted).toBe(true);

    useOrderStore.getState().updateQty('i1', 2);
    expect(useOrderStore.getState().billPrinted).toBe(false);

    useOrderStore.setState({ billPrinted: true });
    useOrderStore.getState().setDiscount(10, 'percent');
    expect(useOrderStore.getState().billPrinted).toBe(false);
  });
});
