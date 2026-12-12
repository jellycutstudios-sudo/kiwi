// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../firebase', () => ({
  db: {},
  functions: {},
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => vi.fn(() => Promise.resolve({ data: { ok: true } }))),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, ...parts) => ({ path: parts.join('/') })),
  doc: vi.fn((_db, ...parts) => ({ id: parts[parts.length - 1] || 'doc_1', path: parts.join('/') })),
  getDoc: vi.fn(() => Promise.resolve({
    exists: () => true,
    id: 'demo_rest',
    data: () => ({
      name: 'Demo Restaurant',
      currency: 'INR',
      modes: ['online'],
      estimatedDeliveryTime: '30-40 mins',
      deliveryFee: 30,
      freeDeliveryAbove: 500,
    }),
  })),
  getDocs: vi.fn(() => Promise.resolve({ empty: true, docs: [] })),
  onSnapshot: vi.fn((ref, cb) => {
    if (ref?.path?.endsWith('/menu')) {
      cb({
        docs: [
          {
            id: 'cat_mains',
            data: () => ({
              name: 'Pasta & Mains',
              items: [
                { id: 'item_salmon', name: 'Grilled Salmon', price: 650, description: 'Atlantic salmon with asparagus', isVeg: false, available: true },
                { id: 'item_pasta', name: 'Truffle Pasta', price: 420, description: 'Creamy mushroom tagliatelle', isVeg: true, available: true },
              ],
            }),
          },
        ],
      });
    }
    return () => {};
  }),
  query: vi.fn(),
  where: vi.fn(),
  serverTimestamp: vi.fn(() => 'MOCK_TS'),
  writeBatch: vi.fn(() => ({ set: vi.fn(), update: vi.fn(), commit: vi.fn(() => Promise.resolve()) })),
}));

import OnlineOrderPage from '../routes/OnlineOrderPage';

const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf-8');

describe('Online Delivery End-to-End Flow, Security & Minimal Storefront UI', () => {
  const onlineOrderPage = read('src/routes/OnlineOrderPage.jsx');
  const onlineOrders = read('src/routes/OnlineOrders.jsx');
  const kds = read('src/routes/KDS.jsx');
  const orderStore = read('src/stores/orderStore.js');
  const functionsIndex = read('functions/index.js');
  const firestoreRules = read('firestore.rules');
  const indexCss = read('src/index.css');

  it('mounts OnlineOrderPage without TDZ/runtime errors and handles menu -> cart -> checkout flow', async () => {
    render(
      <MemoryRouter initialEntries={['/order/demo_rest']}>
        <Routes>
          <Route path="/order/:restaurantId" element={<OnlineOrderPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Demo Restaurant')).toBeTruthy();
      expect(screen.getByText('Grilled Salmon')).toBeTruthy();
    });

    // Add an item and proceed to minimal checkout
    const addBtn = document.getElementById('online-add-item_salmon');
    expect(addBtn).toBeTruthy();
    fireEvent.click(addBtn);

    const checkoutBar = await screen.findByText(/1 item ·/i);
    fireEvent.click(checkoutBar);

    await waitFor(() => {
      expect(screen.getByText('Checkout')).toBeTruthy();
      expect(document.getElementById('online-place-order-btn')).toBeTruthy();
    });
  });

  it('writes unpaid online orders safely with sanitized delivery address and deterministic promo math', () => {
    expect(onlineOrderPage).toContain("paymentMethod: 'unpaid'");
    expect(onlineOrderPage).toContain('paid: false');
    expect(onlineOrderPage).toContain('orderPayload.deliveryAddress = cleanAddress;');
    expect(onlineOrderPage).not.toContain('orderPayload.deliveryAddress = address.trim()');
    expect(onlineOrderPage).not.toContain('}, [cart, subtotal, appliedOffer]);');
    expect(onlineOrderPage).toContain('const evaluatedOffer = useMemo(');
    expect(onlineOrderPage).toContain('effectiveSubtotal < minDeliveryAmount');
    expect(onlineOrderPage).toContain('effectiveSubtotal >= freeThreshold');
  });

  it('prevents tracker status regression on accepted/completed orders and shows full bill breakdown', () => {
    expect(onlineOrderPage).toContain("case 'accepted':");
    expect(onlineOrderPage).toContain("case 'completed':");
    expect(onlineOrderPage).toContain('activeOrder.total ?? activeOrder.subtotal ?? 0');
    expect(onlineOrderPage).toContain('activeOrder.deliveryFee');
    expect(onlineOrderPage).toContain('activeOrder.discountAmount');
    expect(onlineOrderPage).toContain('activeOrder.taxTotal');
  });

  it('handles multi-variant cart items cleanly and keeps minimal touch storefront UI', () => {
    expect(onlineOrderPage).toContain('cart.filter(c => (c.menuItemId || c.id) === item.id)');
    expect(onlineOrderPage).toContain('SlidingTabPill containerRef={modeSegmentedRef} activeKey={orderType}');
    expect(onlineOrderPage).toContain('className="oo-bare-input"');
    expect(onlineOrderPage).not.toContain('sevenDayAvg');
    expect(onlineOrderPage).not.toContain('swiggy-floating-menu-btn');
    expect(indexCss).toContain('.swiggy-search-pill input.oo-bare-input');
    expect(indexCss).toContain(':not(.oo-bare-input)');
    expect(indexCss).toMatch(/\.online-order-page\s*\{[^}]*position:\s*fixed[^}]*overflow-y:\s*auto/s);
    expect(onlineOrderPage).toContain('id="online-checkout-bar-btn"');
    expect(onlineOrderPage).not.toMatch(/<button[^>]*translateX\(-50%\)/s);
  });

  it('keeps accepted delivery orders visible across KDS and OnlineOrders and preserves payment methods', () => {
    expect(kds).toContain("['pending', 'accepted', 'preparing'].includes(o.status)");
    expect(onlineOrders).toContain("['preparing', 'accepted'].includes(o.status)");
    expect(onlineOrders).toContain("const fallbackMethod = o.paymentMethod && !String(o.paymentMethod).toLowerCase().includes('unpaid') ? o.paymentMethod : 'cash';");
  });

  it('respects explicit paid === false in orderStore settlement checks', () => {
    expect(orderStore).toContain('if (order.paid === false) return false;');
    expect(orderStore).toContain('existingOrder?.paid !== false && Boolean(existingOrder?.paymentMethod)');
  });

  it('projects full customer order totals in Cloud Functions and enforces unpaid public creates in Firestore rules', () => {
    expect(functionsIndex).toContain('discountAmount: safeNum(order.discountAmount ?? order.promoDiscount, 0)');
    expect(functionsIndex).toContain('deliveryFee: safeNum(order.deliveryFee, 0)');
    expect(functionsIndex).toContain('taxTotal: safeNum(order.taxTotal ?? order.taxAmount, 0)');
    expect(functionsIndex).toContain('total: safeNum(order.total, subtotal)');
    expect(firestoreRules).toContain("(!('paid' in request.resource.data) || request.resource.data.paid == false)");
    expect(firestoreRules).toContain("(!('paymentMethod' in request.resource.data) || request.resource.data.paymentMethod == 'unpaid')");
  });
});
