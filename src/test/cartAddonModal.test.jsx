// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CartAddonModal, { hasPresetTag, togglePresetTag } from '../components/pos/CartAddonModal';

describe('CartAddonModal touch ergonomics & note/discount flows', () => {
  it('toggles comma-separated kitchen note tags cleanly without duplicates', () => {
    expect(togglePresetTag('', 'Less Spicy')).toBe('Less Spicy');
    expect(togglePresetTag('Less Spicy', 'No Onion')).toBe('Less Spicy, No Onion');
    expect(hasPresetTag('Less Spicy, No Onion', 'no onion')).toBe(true);
    expect(togglePresetTag('Less Spicy, No Onion', 'Less Spicy')).toBe('No Onion');
  });

  it('renders Kitchen Special Note modal with touch chips and clear/save controls', () => {
    const setNote = vi.fn();
    const onClose = vi.fn();

    render(
      <CartAddonModal
        mode="note"
        note="Less Spicy"
        setNote={setNote}
        onClose={onClose}
      />
    );

    expect(screen.getByText('Kitchen Special Note')).toBeTruthy();
    const lessSpicyBtn = screen.getByRole('button', { name: /Less Spicy/i });
    expect(lessSpicyBtn.className).toContain('active');

    fireEvent.click(screen.getByRole('button', { name: /No Garlic/i }));
    expect(setNote).toHaveBeenCalledWith('Less Spicy, No Garlic');

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(setNote).toHaveBeenCalledWith('');

    fireEvent.click(screen.getByRole('button', { name: 'Save Note' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('renders Order Discount modal with %, currency, presets, and NC Comp', () => {
    const setDiscount = vi.fn();
    const setComplimentary = vi.fn();
    const onClose = vi.fn();

    render(
      <CartAddonModal
        mode="discount"
        discount={10}
        discountType="percent"
        setDiscount={setDiscount}
        isComplimentary={false}
        setComplimentary={setComplimentary}
        currency="₹"
        onClose={onClose}
      />
    );

    expect(screen.getByText('Order Discount')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '15%' }));
    expect(setDiscount).toHaveBeenCalledWith(15, 'percent');

    fireEvent.click(screen.getByRole('button', { name: '₹' }));
    expect(setDiscount).toHaveBeenCalledWith(10, 'fixed');

    fireEvent.click(screen.getByRole('button', { name: /Mark 100% Complimentary/i }));
    expect(setComplimentary).toHaveBeenCalledWith(true, 'Management Comp');
    expect(onClose).toHaveBeenCalled();
  });
});
