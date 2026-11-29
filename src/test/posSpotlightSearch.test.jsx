// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PosSearchModal from '../components/pos/PosSearchModal';

vi.mock('../utils/soundNotifications', () => ({
  hapticTap: vi.fn(),
}));

const sampleCategories = [
  {
    id: 'cat_starters',
    name: 'Starters & Sides',
    items: [
      { id: 'i1', name: 'Buffalo Wings', price: 350, veg: false, code: '101', available: true },
      { id: 'i2', name: 'Garlic Bread', price: 120, veg: true, code: '102', bestseller: true, available: true },
      { id: 'i3', name: 'Crispy Calamari', price: 260, veg: false, code: '103', available: true },
    ],
  },
];

describe('PosSearchModal — fast spotlight search, most ordered, and dietary filters', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined' && typeof localStorage.clear === 'function') {
      localStorage.clear();
    } else if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
      localStorage.removeItem('kiwi_pos_recent_searches');
    }
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows Most Ordered items sorted by sales count when query is empty', () => {
    render(
      <PosSearchModal
        isOpen
        onClose={vi.fn()}
        categories={sampleCategories}
        itemSalesMap={{ i3: 15, i1: 5 }}
        currency="INR"
        onSelectItem={vi.fn()}
      />
    );

    expect(screen.getByText('Most Ordered')).toBeTruthy();
    const rows = screen.getAllByRole('button', { name: /₹/i });
    expect(rows[0].textContent).toContain('Crispy Calamari');
  });

  it('supports code*qty quick entry (e.g. 101*2) and adds top match on Enter', () => {
    const onSelectItem = vi.fn();
    const onClose = vi.fn();

    render(
      <PosSearchModal
        isOpen
        onClose={onClose}
        categories={sampleCategories}
        currency="INR"
        onSelectItem={onSelectItem}
      />
    );

    const input = screen.getByLabelText('Search dishes by name or code');
    fireEvent.change(input, { target: { value: '101*2' } });

    expect(screen.getByText('Adding 2×')).toBeTruthy();
    expect(screen.getByText('Buffalo Wings')).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onSelectItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'i1', name: 'Buffalo Wings', qty: 2 }),
      false
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('triggers dietary filter updates from inside the search popup', () => {
    const onChangeDietaryFilter = vi.fn();

    render(
      <PosSearchModal
        isOpen
        onClose={vi.fn()}
        categories={sampleCategories}
        dietaryFilter="all"
        onChangeDietaryFilter={onChangeDietaryFilter}
        currency="INR"
        onSelectItem={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Veg' }));
    expect(onChangeDietaryFilter).toHaveBeenCalledWith('veg');
  });
});
