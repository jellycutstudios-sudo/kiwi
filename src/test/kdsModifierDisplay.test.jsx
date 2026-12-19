// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import KDS from '../routes/KDS';
import { useAuthStore } from '../stores/authStore';
import { useOrderStore } from '../stores/orderStore';

describe('KDS Active Ticket modifier display', () => {
  beforeEach(() => {
    useAuthStore.setState({
      restaurant: { id: 'rest_kds_mod', name: 'Test Kitchen', stations: ['Kitchen'] },
      user: { uid: 'u1', isAnonymous: false },
      staffDoc: { role: 'kitchen', name: 'Chef' },
    });
    useOrderStore.setState({
      activeOrders: [
        {
          id: 'ord_kds_mod_1',
          tableName: 'Table 1',
          type: 'dine-in',
          status: 'pending',
          createdAt: new Date().toISOString(),
          items: [
            {
              id: 'boneless-1',
              name: 'BONELESS',
              qty: 1,
              price: 250,
              station: 'Kitchen',
              status: 'pending',
              selectedModifiers: [
                { modifierGroupName: 'CHILLY PASTE', name: 'Quarter', priceAdd: 250 },
              ],
            },
            {
              id: 'tikka-1',
              name: 'TIKKA',
              qty: 1,
              price: 250,
              station: 'Kitchen',
              status: 'pending',
              selectedModifiers: [
                { modifierGroupName: 'PASTE', name: 'Quarter', priceAdd: 250 },
              ],
            },
            {
              id: 'soup-1',
              name: 'SOUP',
              qty: 1,
              price: 90,
              station: 'Kitchen',
              status: 'pending',
              isAddon: true,
              selectedModifiers: [
                { modifierGroupName: 'Variation', name: 'CKN', priceAdd: 90 },
              ],
            },
            {
              id: 'burger-1',
              name: 'BURGER',
              qty: 1,
              price: 180,
              station: 'Kitchen',
              status: 'pending',
              selectedModifiers: [
                { modifierGroupName: 'Add-ons', name: 'Extra Cheese', priceAdd: 30 },
              ],
            },
          ],
        },
      ],
    });
  });

  it('displays modifierGroupName for non-generic variant groups while keeping generic labels concise', () => {
    render(
      <MemoryRouter>
        <KDS />
      </MemoryRouter>
    );

    expect(screen.getByText('CHILLY PASTE: Quarter')).toBeTruthy();
    expect(screen.getByText('PASTE: Quarter')).toBeTruthy();
    expect(screen.getByText('CKN')).toBeTruthy();
    expect(screen.getByText('+ Add-ons: Extra Cheese')).toBeTruthy();
  });
});
