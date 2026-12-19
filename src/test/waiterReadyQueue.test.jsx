// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen, act } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import WaiterReadySlidePopup from '../components/shared/WaiterReadySlidePopup';
import { useAuthStore } from '../stores/authStore';
import { useOrderStore } from '../stores/orderStore';

vi.mock('../utils/soundNotifications', () => ({
  playNotificationTone: vi.fn(),
  vibrateDevice: vi.fn(),
}));

vi.mock('../utils/print', () => ({
  printReceipt: vi.fn(),
}));

describe('WaiterReadySlidePopup — Multi-Notification Pass Queue (5+ ready orders)', () => {
  const updateOrderStatusMock = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Bistro',
        notifications: { waiterSlidePopupEnabled: true, vibrateOnReady: false },
      },
      staffDoc: { id: 'staff-1', name: 'Alex', role: 'admin' },
    });

    const now = Date.now();
    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-1', status: 'ready', type: 'dine-in', tableName: 'T2', readyAt: now - 4 * 60000, items: [{ name: 'Garlic Bread', qty: 1 }] },
        { id: 'ord-2', status: 'ready', type: 'dine-in', tableName: 'T5', readyAt: now - 2 * 60000, items: [{ name: 'Buffalo Wings', qty: 2 }] },
        { id: 'ord-3', status: 'ready', type: 'takeaway', token: '14', readyAt: now - 60000, items: [{ name: 'Cheeseburger', qty: 1 }] },
        { id: 'ord-4', status: 'ready', type: 'dine-in', tableName: 'G9', readyAt: now - 30000, items: [{ name: 'Carbonara', qty: 1 }] },
        { id: 'ord-5', status: 'ready', type: 'dine-in', tableName: 'B1', readyAt: now - 10000, items: [{ name: 'Ribeye Steak', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });
  });

  it('shows 1/5 queue toggle and expands all 5 ready orders with per-row Serve & Serve All', async () => {
    render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    const queueToggle = screen.getByRole('button', { name: /View 5 ready orders/i });
    expect(queueToggle.textContent).toContain('Ready · 5');
    // Collapsed by default — no popup queue blocking the screen
    expect(screen.queryByRole('region', { name: /Ready orders queue/i })).not.toBeInTheDocument();

    // Open Pass Queue drawer
    fireEvent.click(queueToggle);

    const queueRegion = screen.getByRole('region', { name: /Ready orders queue/i });
    expect(queueRegion.textContent).toContain('Table T2');
    expect(queueRegion.textContent).toContain('Table T5');
    expect(queueRegion.textContent).toContain('Token #14');
    expect(queueRegion.textContent).toContain('Table G9');
    expect(queueRegion.textContent).toContain('Table B1');

    // Serve All button shows count
    const serveAllBtn = screen.getByRole('button', { name: /Serve All \(5\)/i });
    await act(async () => {
      fireEvent.click(serveAllBtn);
    });

    expect(updateOrderStatusMock).toHaveBeenCalledTimes(5);
  });

  it('shows Collect button and opens Ready Orders for unpaid Takeaway instead of marking served', () => {
    vi.useFakeTimers();
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-unpaid-tk', status: 'ready', type: 'takeaway', token: '21', total: 450, paymentMethod: 'unpaid', items: [{ name: 'Biryani', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });

    render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /View 1 ready order/i }));
    const collectBtn = screen.getByRole('button', { name: /Collect/i });
    fireEvent.click(collectBtn);

    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(updateOrderStatusMock).not.toHaveBeenCalled();
    expect(dispatchSpy).toHaveBeenCalled();
    dispatchSpy.mockRestore();
    vi.useRealTimers();
  });

  it('re-alerts on the same orderId when a second Add-On round is bumped Ready with a newer readyAt timestamp', () => {
    sessionStorage.clear();
    const firstReadyAt = Date.now() - 60000;
    const secondReadyAt = Date.now();
    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-addon', status: 'ready', type: 'dine-in', tableName: 'T8', readyAt: firstReadyAt, items: [{ name: 'Starters', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /View 1 ready order/i }));
    expect(screen.getByText(/Table T8/i)).toBeInTheDocument();
    // Dismiss the first ready batch
    fireEvent.click(screen.getByTitle(/Dismiss notification/i));
    expect(screen.queryByRole('button', { name: /View 1 ready order/i })).not.toBeInTheDocument();

    // Kitchen bumps Add-On round on same orderId with a newer readyAt
    act(() => {
      useOrderStore.setState({
        activeOrders: [
          { id: 'ord-addon', status: 'ready', type: 'dine-in', tableName: 'T8', readyAt: secondReadyAt, items: [{ name: 'Starters', qty: 1 }, { name: 'Brownie', qty: 1 }] },
        ],
      });
    });

    rerender(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    const pillAfterAddon = screen.getByRole('button', { name: /View 1 ready order/i });
    expect(pillAfterAddon).toBeInTheDocument();
    fireEvent.click(pillAfterAddon);
    expect(screen.getByText(/Table T8/i)).toBeInTheDocument();
  });

  it('keeps Cashiers quiet by default in smart_hybrid mode on /pos, and routes Takeaway/unassigned orders when cashierReadyBannerEnabled is true', () => {
    sessionStorage.clear();
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Bistro',
        notifications: { waiterSlidePopupEnabled: true, slidePopupAudienceMode: 'smart_hybrid', vibrateOnReady: false },
      },
      staffDoc: { id: 'cashier-1', name: 'Riya', role: 'cashier' },
    });

    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-dinein-waiter', status: 'ready', type: 'dine-in', tableName: 'T9', assignedWaiterId: 'waiter-5', assignedWaiterName: 'Shaz', staffId: 'waiter-5', items: [{ name: 'Pasta', qty: 1 }] },
        { id: 'ord-tk-cashier', status: 'ready', type: 'takeaway', token: '31', items: [{ name: 'Burger', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });

    // Default: Cashier stays quiet on /tables (no stacked floating banners)
    const { rerender } = render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );
    expect(screen.queryByRole('button', { name: /View .* ready order/i })).not.toBeInTheDocument();

    // When Cashier Takeaway/Counter alerts are opted in, Takeaway shows while waiter-assigned Dine-In stays hidden
    act(() => {
      useAuthStore.setState({
        restaurant: {
          id: 'rest-1',
          name: 'Kiwi Bistro',
          notifications: { waiterSlidePopupEnabled: true, slidePopupAudienceMode: 'smart_hybrid', cashierReadyBannerEnabled: true, vibrateOnReady: false },
        },
      });
    });
    rerender(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    const pill = screen.getByRole('button', { name: /View 1 ready order/i });
    expect(pill.textContent).toContain('Pickup · 1');
    fireEvent.click(pill);
    expect(screen.queryByText(/Table T9/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Token #31/i)).toBeInTheDocument();
  });

  it('displays the assigned waiter name on the ready banner', () => {
    sessionStorage.clear();
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Bistro',
        notifications: { waiterSlidePopupEnabled: true, slidePopupAudienceMode: 'smart_hybrid', vibrateOnReady: false },
      },
      staffDoc: { id: 'waiter-5', name: 'Shaz', role: 'waiter' },
    });

    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-w1', status: 'ready', type: 'dine-in', tableName: 'T6', assignedWaiterId: 'waiter-5', assignedWaiterName: 'Shaz', items: [{ name: 'Biryani', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });

    render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /View 1 ready order/i }));
    expect(screen.getByText(/Table T6/i)).toBeInTheDocument();
    expect(screen.getByText('Shaz')).toBeInTheDocument();
  });

  it('in per_dish trigger mode, alerts waiter when a single dish finishes and serves only ready items', async () => {
    sessionStorage.clear();
    const markItemsServedMock = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Bistro',
        notifications: {
          waiterSlidePopupEnabled: true,
          slidePopupAudienceMode: 'smart_hybrid',
          foodReadyTriggerMode: 'per_dish',
          vibrateOnReady: false,
        },
      },
      staffDoc: { id: 'waiter-5', name: 'Shaz', role: 'waiter' },
    });

    useOrderStore.setState({
      activeOrders: [
        {
          id: 'ord-partial-dish',
          status: 'preparing',
          type: 'dine-in',
          tableName: 'T4',
          assignedWaiterId: 'waiter-5',
          lastFoodReadyAlert: { timestamp: Date.now(), itemName: 'Garlic Bread' },
          items: [
            { name: 'Garlic Bread', qty: 1, status: 'ready' },
            { name: 'Ribeye Steak', qty: 1, status: 'preparing' },
          ],
        },
      ],
      updateOrderStatus: updateOrderStatusMock,
      markOrderOrItemsServed: markItemsServedMock,
    });

    render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /View 1 ready order/i }));
    expect(screen.getByText(/Table T4/i)).toBeInTheDocument();
    expect(screen.getByText(/Garlic Bread/i)).toBeInTheDocument();

    const serveBtn = screen.getByRole('button', { name: /Served/i });
    await act(async () => {
      fireEvent.click(serveBtn);
    });

    expect(markItemsServedMock).toHaveBeenCalledWith('rest-1', 'ord-partial-dish');
    expect(updateOrderStatusMock).not.toHaveBeenCalled();
  });

  it('does not show self-notification when current terminal acknowledges Ready with readyAt before store updates', () => {
    sessionStorage.clear();
    const readyAtIso = '2026-12-18T16:51:40.000Z';
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Bistro',
        notifications: {
          waiterSlidePopupEnabled: true,
          slidePopupAudienceMode: 'smart_hybrid',
          cashierReadyBannerEnabled: true,
          vibrateOnReady: false,
        },
      },
      staffDoc: { id: 'admin-1', name: 'Owner', role: 'admin' },
    });

    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-self-ready', status: 'preparing', type: 'dine-in', tableName: 'T31', items: [{ name: 'Buffalo Wings', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });

    render(
      <MemoryRouter initialEntries={['/pos']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    expect(screen.queryByText(/Table T31/i)).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('kiwi:ack-ready-order', {
        detail: { orderId: 'ord-self-ready', readyAt: readyAtIso },
      }));
      useOrderStore.setState({
        activeOrders: [
          { id: 'ord-self-ready', status: 'ready', readyAt: readyAtIso, type: 'dine-in', tableName: 'T31', items: [{ name: 'Buffalo Wings', qty: 1 }] },
        ],
      });
    });

    expect(screen.queryByText(/Table T31/i)).not.toBeInTheDocument();
  });

  it('pulses for 5 seconds then settles into a calm static Ready pill until served or dismissed', () => {
    vi.useFakeTimers();
    sessionStorage.clear();
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Bistro',
        notifications: { waiterSlidePopupEnabled: true, slidePopupAudienceMode: 'smart_hybrid', vibrateOnReady: false },
      },
      staffDoc: { id: 'waiter-5', name: 'Shaz', role: 'waiter' },
    });

    useOrderStore.setState({
      activeOrders: [
        { id: 'ord-persist', status: 'ready', type: 'dine-in', tableName: 'T12', assignedWaiterId: 'waiter-5', items: [{ name: 'Pasta', qty: 1 }] },
      ],
      updateOrderStatus: updateOrderStatusMock,
    });

    render(
      <MemoryRouter initialEntries={['/tables']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );

    const pill = screen.getByRole('button', { name: /View 1 ready order/i });
    expect(pill).toBeInTheDocument();
    expect(pill.className).not.toContain('is-calm');

    act(() => {
      vi.advanceTimersByTime(5100);
    });

    expect(pill).toBeInTheDocument();
    expect(pill.className).toContain('is-calm');
    vi.useRealTimers();
  });

  it('renders no floating pill on /pos so it never overlaps the existing header Ready button', () => {
    sessionStorage.clear();
    const { container } = render(
      <MemoryRouter initialEntries={['/pos']}>
        <WaiterReadySlidePopup />
      </MemoryRouter>
    );
    expect(container.firstChild).toBeNull();
  });
});
