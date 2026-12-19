import { describe, it, expect, beforeEach } from 'vitest';
import { useOrderStore } from '../stores/orderStore';

describe('Cart duplicate line-item isolation via _lineId', () => {
  beforeEach(() => {
    useOrderStore.getState().clearCart();
  });

  function loadDuplicateRottiOrder() {
    useOrderStore.getState().loadOrderToCart({
      id: 'ord_t17',
      type: 'dine-in',
      tableId: 't17',
      tableName: 'Table 17',
      items: [
        { id: 'tikka', name: 'TIKKA', price: 690, qty: 1, selectedModifiers: [{ modifierGroupName: 'PASTE', name: 'Full' }] },
        { id: 'rotti', name: 'ROTTI', price: 16, qty: 5, selectedModifiers: [] },
        { id: 'rotti', name: 'ROTTI', price: 16, qty: 5, selectedModifiers: [] },
      ],
    });
    return useOrderStore.getState().items;
  }

  it('assigns distinct _lineId values to duplicate sent rows in loadOrderToCart', () => {
    const items = loadDuplicateRottiOrder();
    expect(items).toHaveLength(3);
    expect(items[1]._lineId).toBeTruthy();
    expect(items[2]._lineId).toBeTruthy();
    expect(items[1]._lineId).not.toBe(items[2]._lineId);
  });

  it('updates qty on ONLY the targeted duplicate row when _lineId is passed', () => {
    const [, rotti1, rotti2] = loadDuplicateRottiOrder();

    useOrderStore.getState().updateQty(rotti2.id, 6, rotti2.selectedModifiers, true, rotti2._lineId);

    const updated = useOrderStore.getState().items;
    expect(updated[1].qty).toBe(5);
    expect(updated[2].qty).toBe(6);
  });

  it('removes ONLY the targeted duplicate row when _lineId is passed', () => {
    const [, rotti1, rotti2] = loadDuplicateRottiOrder();

    useOrderStore.getState().removeItem(rotti1.id, rotti1.selectedModifiers, true, rotti1._lineId);

    const updated = useOrderStore.getState().items;
    expect(updated.filter(i => i.id === 'rotti')).toHaveLength(1);
    expect(updated[1]._lineId).toBe(rotti2._lineId);
  });

  it('updates seat, details, and hold on ONLY the targeted duplicate row', () => {
    const [, rotti1, rotti2] = loadDuplicateRottiOrder();

    useOrderStore.getState().setItemSeat(rotti1.id, 2, rotti1.selectedModifiers, rotti1._lineId);
    useOrderStore.getState().setItemDetails(rotti2.id, { itemNote: 'Crispy' }, rotti2.selectedModifiers, true, rotti2._lineId);
    useOrderStore.getState().toggleItemHold(rotti2.id, rotti2._lineId);

    const updated = useOrderStore.getState().items;
    expect(updated[1].seatNumber).toBe(2);
    expect(updated[2].seatNumber).toBeNull();
    expect(updated[1].itemNote).toBe('');
    expect(updated[2].itemNote).toBe('Crispy');
    expect(updated[1].prepState).toBe('fired');
    expect(updated[2].prepState).toBe('hold');
  });

  it('replaces ONLY the targeted duplicate row in replaceCartItem', () => {
    const [, rotti1, rotti2] = loadDuplicateRottiOrder();

    useOrderStore.getState().replaceCartItem(rotti2, { ...rotti2, qty: 8, itemNote: 'Butter' });

    const updated = useOrderStore.getState().items;
    expect(updated[1]._lineId).toBe(rotti1._lineId);
    expect(updated[1].qty).toBe(5);
    expect(updated[2]._lineId).toBe(rotti2._lineId);
    expect(updated[2].qty).toBe(8);
    expect(updated[2].itemNote).toBe('Butter');
  });

  it('assigns a fresh _lineId to the split row in splitItemQty', () => {
    const [, rotti1] = loadDuplicateRottiOrder();

    useOrderStore.getState().splitItemQty(rotti1.id, 2, 3, rotti1.selectedModifiers, rotti1._lineId);

    const updated = useOrderStore.getState().items;
    const rottiRows = updated.filter(i => i.id === 'rotti');
    expect(rottiRows).toHaveLength(3);
    const ids = new Set(rottiRows.map(r => r._lineId));
    expect(ids.size).toBe(3);
  });
});
