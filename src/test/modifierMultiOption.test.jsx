// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ModifierModal from '../components/pos/ModifierModal';

vi.mock('../utils/soundNotifications', () => ({
  hapticTap: vi.fn(),
}));

const saladItem = {
  id: 'item_salad',
  name: 'Salad',
  price: 0,
  isVeg: true,
  modifierGroups: [
    {
      id: 'grp_size',
      name: 'Size',
      required: true,
      minSelect: 1,
      maxSelect: 1,
      options: [
        { id: 'opt_small', name: 'Small', priceAdd: 30 },
        { id: 'opt_large', name: 'Large', priceAdd: 60 },
      ],
    },
  ],
};

describe('ModifierModal — Single-group multi-size selection (e.g. Small & Large)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('starts with no size pre-selected and disables confirm until a size is tapped', () => {
    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={saladItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    const confirmBtn = screen.getByRole('button', { name: /Select Size/i });
    expect(confirmBtn.disabled).toBe(true);
  });

  it('allows ordering both Small and Large with independent quantities in a single modal trip', () => {
    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={saladItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    // Tap Small -> activates Small at qty 1
    fireEvent.click(screen.getByRole('button', { name: /Small/i }));
    expect(screen.getByRole('button', { name: /Add · ₹30/i })).toBeTruthy();

    // Increment Small to 2
    fireEvent.click(screen.getByRole('button', { name: /Increase Small quantity/i }));
    expect(screen.getByRole('button', { name: /Add · ₹60/i })).toBeTruthy();

    // Tap Large -> activates Large at qty 1 WITHOUT deselecting Small
    fireEvent.click(screen.getByRole('button', { name: /Large/i }));

    // Increment Large to 3
    const incLarge = screen.getByRole('button', { name: /Increase Large quantity/i });
    fireEvent.click(incLarge);
    fireEvent.click(incLarge);

    // Total: 2 Small (₹60) + 3 Large (₹180) = 5 items @ ₹240.00
    const confirmBtn = screen.getByRole('button', { name: /Add · ₹240/i });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [bulkItems] = onConfirm.mock.calls[0];
    expect(Array.isArray(bulkItems)).toBe(true);
    expect(bulkItems).toHaveLength(2);

    expect(bulkItems[0]).toMatchObject({
      flatPrice: 30,
      qty: 2,
    });
    expect(bulkItems[0].selectedModifiers[0].name).toBe('Small');

    expect(bulkItems[1]).toMatchObject({
      flatPrice: 60,
      qty: 3,
    });
    expect(bulkItems[1].selectedModifiers[0].name).toBe('Large');
  });

  it('opens touch keypad for custom bulk quantity per size (e.g. 20 Small + 10 Large)', () => {
    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={saladItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    // Select both sizes
    fireEvent.click(screen.getByRole('button', { name: /Small/i }));
    fireEvent.click(screen.getByRole('button', { name: /Large/i }));

    // Tap Small's quantity badge to open TouchQuantityPadModal
    fireEvent.click(screen.getByRole('button', { name: /Small quantity 1/i }));
    fireEvent.click(screen.getByRole('button', { name: '20' }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm: 20/i }));

    // Tap Large's quantity badge to open TouchQuantityPadModal
    fireEvent.click(screen.getByRole('button', { name: /Large quantity 1/i }));
    fireEvent.click(screen.getByRole('button', { name: '10' }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm: 10/i }));

    // Total: 20 * 30 (₹600) + 10 * 60 (₹600) = 30 items @ ₹1,200.00
    const confirmBtn = screen.getByRole('button', { name: /Add · ₹1,200/i });
    fireEvent.click(confirmBtn);

    const [bulkItems] = onConfirm.mock.calls[0];
    expect(bulkItems[0].qty).toBe(20);
    expect(bulkItems[1].qty).toBe(10);
  });

  it('keeps single-item callback signature when only one size is chosen', () => {
    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={saladItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Large/i }));
    // Increase Large quantity to 5 via inline stepper
    const incLarge = screen.getByRole('button', { name: /Increase Large quantity/i });
    fireEvent.click(incLarge);
    fireEvent.click(incLarge);
    fireEvent.click(incLarge);
    fireEvent.click(incLarge);

    const confirmBtn = screen.getByRole('button', { name: /Add · ₹300/i });
    fireEvent.click(confirmBtn);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [mods, flatPrice, qty] = onConfirm.mock.calls[0];
    expect(mods).toHaveLength(1);
    expect(mods[0].name).toBe('Large');
    expect(flatPrice).toBeNull();
    expect(qty).toBe(5);
  });

  it('combines multi-size quantities with optional extra modifier groups accurately', () => {
    const pizzaItem = {
      id: 'item_pizza',
      name: 'Margherita',
      price: 100,
      modifierGroups: [
        {
          id: 'grp_size',
          name: 'Size',
          required: true,
          maxSelect: 1,
          options: [
            { id: 'opt_reg', name: 'Regular', priceAdd: 0 },
            { id: 'opt_lg', name: 'Large', priceAdd: 80 },
          ],
        },
        {
          id: 'grp_extras',
          name: 'Add-ons',
          required: false,
          maxSelect: 3,
          options: [
            { id: 'opt_cheese', name: 'Extra Cheese', priceAdd: 30 },
          ],
        },
      ],
    };

    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={pizzaItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Regular/i }));
    fireEvent.click(screen.getByRole('button', { name: /Large/i }));
    fireEvent.click(screen.getByRole('button', { name: /Extra Cheese/i }));

    // Regular + Cheese = 100 + 0 + 30 = 130; Large + Cheese = 100 + 80 + 30 = 210; Total = 340
    const confirmBtn = screen.getByRole('button', { name: /Add · ₹340/i });
    fireEvent.click(confirmBtn);

    const [bulkItems] = onConfirm.mock.calls[0];
    expect(bulkItems).toHaveLength(2);
    expect(bulkItems[0].flatPrice).toBe(130);
    expect(bulkItems[0].selectedModifiers.map(m => m.name)).toEqual(['Regular', 'Extra Cheese']);
    expect(bulkItems[1].flatPrice).toBe(210);
    expect(bulkItems[1].selectedModifiers.map(m => m.name)).toEqual(['Large', 'Extra Cheese']);
  });
});

describe('ModifierModal — Variant Matrix multi-style tabbed selection (e.g. Gravy & Paste)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const garlicChicken = {
    id: 'item_garlic_chicken',
    name: 'Garlic chicken',
    price: 0,
    modifierGroups: [
      {
        id: 'grp_gravy',
        name: 'Gravy',
        required: true,
        maxSelect: 1,
        options: [
          { id: 'opt_g_qtr', name: 'Quarter', priceAdd: 250 },
          { id: 'opt_g_half', name: 'Half', priceAdd: 350 },
          { id: 'opt_g_full', name: 'Full', priceAdd: 750 },
        ],
      },
      {
        id: 'grp_paste',
        name: 'Paste',
        required: true,
        maxSelect: 1,
        options: [
          { id: 'opt_p_qtr', name: 'Quarter', priceAdd: 270 },
          { id: 'opt_p_half', name: 'Half', priceAdd: 340 },
          { id: 'opt_p_full', name: 'Full', priceAdd: 780 },
        ],
      },
    ],
  };

  it('preserves Gravy quantities when switching to Paste and submits both styles together', () => {
    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={garlicChicken}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    // Pick 2 Gravy Quarter (2 * 250 = 500)
    fireEvent.click(screen.getByRole('button', { name: /Quarter/i }));
    fireEvent.click(screen.getByRole('button', { name: /Increase Quarter quantity/i }));
    expect(screen.getByRole('button', { name: /Add · ₹500/i })).toBeTruthy();

    // Switch to Paste tab — Quarter should NOT carry over to Paste, while Gravy keeps its 2 badge
    fireEvent.click(screen.getByRole('button', { name: /Paste/i }));
    expect(screen.getByRole('button', { name: /^Gravy\s*2$/i })).toBeTruthy();

    // Pick 1 Paste Full (780)
    fireEvent.click(screen.getByRole('button', { name: /Full/i }));
    expect(screen.getByRole('button', { name: /^Paste\s*1$/i })).toBeTruthy();
    expect(screen.getByText('✓ 2 styles')).toBeTruthy();

    // Combined total: 2 Gravy Quarter (₹500) + 1 Paste Full (₹780) = 3 items @ ₹1,280.00
    const confirmBtn = screen.getByRole('button', { name: /Add · ₹1,280/i });
    fireEvent.click(confirmBtn);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [bulkItems] = onConfirm.mock.calls[0];
    expect(bulkItems).toHaveLength(2);

    expect(bulkItems[0]).toMatchObject({ flatPrice: 250, qty: 2 });
    expect(bulkItems[0].selectedModifiers.map(m => m.name)).toEqual(['Gravy', 'Quarter']);

    expect(bulkItems[1]).toMatchObject({ flatPrice: 780, qty: 1 });
    expect(bulkItems[1].selectedModifiers.map(m => m.name)).toEqual(['Paste', 'Full']);
  });
});

describe('ModifierModal — Petpooja Style Variations & Sides workflow', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const bhaajiPav = {
    id: 'item_bhaaji_pav',
    name: 'Bhaaji Pav',
    price: 0,
    modifierGroups: [
      {
        id: 'grp_variation',
        name: 'Variation',
        required: true,
        maxSelect: 1,
        options: [
          { id: 'opt_oil', name: 'Oil', priceAdd: 300 },
          { id: 'opt_butter', name: 'Butter', priceAdd: 400 },
        ],
      },
      {
        id: 'grp_sides',
        name: 'Sides',
        required: false,
        maxSelect: 5,
        options: [
          { id: 'opt_onions', name: 'Onions', priceAdd: 25 },
          { id: 'opt_coriander', name: 'Coriander Chutney', priceAdd: 25 },
          { id: 'opt_curd', name: 'Curd', priceAdd: 25 },
          { id: 'opt_pudina', name: 'Pudina Chutney', priceAdd: 25 },
        ],
      },
    ],
  };

  it('selects Butter variation with Onions and Coriander Chutney sides accurately', () => {
    const onConfirm = vi.fn();
    render(
      <ModifierModal
        item={bhaajiPav}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    // Initial state: variation required
    expect(screen.getByRole('button', { name: /Select Variation/i }).disabled).toBe(true);

    // Select Butter variation (₹400)
    fireEvent.click(screen.getByRole('button', { name: /Butter/i }));
    expect(screen.getAllByText(/₹400\.00/).length).toBeGreaterThanOrEqual(1);

    // Select Onions (+₹25) and Coriander Chutney (+₹25)
    fireEvent.click(screen.getByRole('button', { name: /Onions/i }));
    fireEvent.click(screen.getByRole('button', { name: /Coriander Chutney/i }));

    // Total: 400 + 25 + 25 = ₹450.00
    const confirmBtn = screen.getByRole('button', { name: /Add · ₹450/i });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [mods, flatPrice, qty] = onConfirm.mock.calls[0];
    expect(mods.map(m => m.name)).toEqual(['Butter', 'Onions', 'Coriander Chutney']);
    expect(qty).toBe(1);
  });

  it('filters sides via search addon item input', () => {
    render(
      <ModifierModal
        item={bhaajiPav}
        currency="INR"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const searchInput = screen.getByPlaceholderText(/Search addon item/i);
    fireEvent.change(searchInput, { target: { value: 'Pudina' } });

    // Pudina Chutney should be visible, while Onions should be filtered out
    expect(screen.getByRole('button', { name: /Pudina Chutney/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Onions/i })).toBeNull();
  });

  it('supports adding multiple quantities of the same extra (e.g. 2x Cheese)', () => {
    const onConfirm = vi.fn();
    const wingsItem = {
      id: 'wings-1',
      name: 'Buffalo Wings',
      price: 350,
      modifierGroups: [
        {
          id: 'addons-1',
          name: 'Add-ons & Extras',
          required: false,
          maxSelect: 5,
          options: [
            { id: 'mayo', name: 'Mayo', priceAdd: 10 },
            { id: 'cheese', name: 'Cheese', priceAdd: 15 },
            { id: 'ketchup', name: 'Ketchup', priceAdd: 5 },
          ],
        },
      ],
    };

    render(
      <ModifierModal
        item={wingsItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    // 1 tap selects Cheese (1x = +₹15)
    fireEvent.click(screen.getByRole('button', { name: /Cheese/i }));
    // Tap + stepper to make it 2x Cheese (+₹30)
    fireEvent.click(screen.getByRole('button', { name: /Increase Cheese/i }));
    // Also select 1x Mayo (+₹10)
    fireEvent.click(screen.getByRole('button', { name: /Mayo/i }));

    // Total: 350 + 30 + 10 = ₹390.00
    const confirmBtn = screen.getByRole('button', { name: /Add · ₹390/i });
    fireEvent.click(confirmBtn);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [mods] = onConfirm.mock.calls[0];
    expect(mods).toEqual([
      expect.objectContaining({ id: 'cheese', name: '2× Cheese', qty: 2, priceAdd: 30 }),
      expect.objectContaining({ id: 'mayo', name: 'Mayo', priceAdd: 10 }),
    ]);
  });

  it('splits multi-style priced variations (e.g. GREVY FULL + PASTE HALF) into separate cart items', () => {
    const onConfirm = vi.fn();
    const kondattam = {
      id: 'item_kondattam',
      name: 'CKN KONDATTAM',
      price: 0,
      modifierGroups: [
        {
          id: 'grp_grevy',
          name: 'GREVY',
          required: false,
          maxSelect: 3,
          options: [
            { id: 'g_full', name: 'FULL', priceAdd: 630 },
            { id: 'g_half', name: 'HALF', priceAdd: 350 },
            { id: 'g_qtr', name: 'QTR', priceAdd: 200 },
          ],
        },
        {
          id: 'grp_paste',
          name: 'PASTE',
          required: false,
          maxSelect: 3,
          options: [
            { id: 'p_full', name: 'FULL', priceAdd: 630 },
            { id: 'p_half', name: 'HALF', priceAdd: 350 },
            { id: 'p_qtr', name: 'QTR', priceAdd: 200 },
          ],
        },
      ],
    };

    render(
      <ModifierModal
        item={kondattam}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    const fullButtons = screen.getAllByRole('button', { name: /FULL/i });
    const halfButtons = screen.getAllByRole('button', { name: /HALF/i });
    fireEvent.click(fullButtons[0]); // GREVY FULL ₹630
    fireEvent.click(halfButtons[1]); // PASTE HALF ₹350

    fireEvent.click(screen.getByRole('button', { name: /Add · ₹980/i }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [bulkItems] = onConfirm.mock.calls[0];
    expect(Array.isArray(bulkItems)).toBe(true);
    expect(bulkItems).toHaveLength(2);
    expect(bulkItems[0]).toMatchObject({
      flatPrice: 630,
      qty: 1,
      selectedModifiers: [
        expect.objectContaining({ modifierGroupName: 'GREVY', name: 'FULL', isVariantAxis: true }),
      ],
    });
    expect(bulkItems[1]).toMatchObject({
      flatPrice: 350,
      qty: 1,
      selectedModifiers: [
        expect.objectContaining({ modifierGroupName: 'PASTE', name: 'HALF', isVariantAxis: true }),
      ],
    });
  });

  it('pre-populates existing extras when editing a cart item so adding Cheese/Ketchup updates instead of adding a new product', () => {
    const onConfirm = vi.fn();
    const wingsItem = {
      id: 'wings-1',
      name: 'Buffalo Wings',
      price: 350,
      modifierGroups: [
        {
          id: 'addons',
          name: 'ADD-ONS & EXTRAS',
          required: false,
          maxSelect: 5,
          options: [
            { id: 'mayo', name: 'Mayo', priceAdd: 10 },
            { id: 'cheese', name: 'Cheese', priceAdd: 15 },
            { id: 'ketchup', name: 'Ketchup', priceAdd: 5 },
          ],
        },
      ],
    };

    render(
      <ModifierModal
        item={wingsItem}
        currency="INR"
        initialModifiers={[
          { modifierGroupId: 'addons', modifierGroupName: 'ADD-ONS & EXTRAS', id: 'mayo', name: 'Mayo', priceAdd: 10 },
        ]}
        initialQty={1}
        submitLabel="Update"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    // Mayo is already pre-selected (₹350 + ₹10 = ₹360)
    expect(screen.getByRole('button', { name: /Update · ₹360/i })).toBeTruthy();

    // Add Cheese (+15) and Ketchup (+5) -> ₹380
    fireEvent.click(screen.getByRole('button', { name: /Cheese/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ketchup/i }));

    fireEvent.click(screen.getByRole('button', { name: /Update · ₹380/i }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [selectedMods, flatPrice, qty] = onConfirm.mock.calls[0];
    expect(flatPrice).toBeNull();
    expect(qty).toBe(1);
    expect(selectedMods.map(m => m.id)).toEqual(['mayo', 'cheese', 'ketchup']);
  });

  it('allows unlimited add-ons and quantities when maxSelect is 0 and shows Optional label', () => {
    const onConfirm = vi.fn();
    const wingsItem = {
      id: 'wings-unlimited',
      name: 'Buffalo Wings',
      price: 350,
      modifierGroups: [
        {
          id: 'addons',
          name: 'ADD-ONS & EXTRAS',
          required: false,
          maxSelect: 0,
          options: [
            { id: 'mayo', name: 'Mayo', priceAdd: 10 },
            { id: 'cheese', name: 'Cheese', priceAdd: 15 },
            { id: 'ketchup', name: 'Ketchup', priceAdd: 5 },
          ],
        },
      ],
    };

    render(
      <ModifierModal
        item={wingsItem}
        currency="INR"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Optional')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Mayo/i }));
    fireEvent.click(screen.getByRole('button', { name: /Cheese/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ketchup/i }));

    // Increment Mayo 5 more times (total add-on qty = 8, beyond old cap of 5)
    const incMayo = screen.getByRole('button', { name: 'Increase Mayo' });
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(incMayo);
    }

    // 350 + 6*10 + 15 + 5 = 430
    fireEvent.click(screen.getByRole('button', { name: /Add · ₹430/i }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [selectedMods] = onConfirm.mock.calls[0];
    expect(selectedMods).toHaveLength(3);
    expect(selectedMods.find(m => m.id === 'mayo')?.qty).toBe(6);
  });
});
