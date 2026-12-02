// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, act, screen } from '@testing-library/react';
import React from 'react';
import AppShell from '../components/layout/AppShell';
import { BrowserRouter } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { useMenuStore } from '../stores/menuStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    doc: vi.fn(),
    onSnapshot: vi.fn(() => () => { }),
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() }
  })
}));

describe('POS Topbar Brand Logo & Clean Status Touch Optimization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      restaurant: {
        id: 'rest-1',
        name: 'Kiwi Gourmet',
        businessType: 'restaurant',
        privateSalesMode: true,
        receiptConfig: { logoUrl: 'https://example.com/logo.png' }
      },
      staffDoc: { role: 'admin' },
      user: { uid: 'u-1' }
    });
    useMenuStore.setState({
      categories: [],
      search: '',
    });
    useOfflineQueueStore.setState({
      offlineQueue: [],
      isOnline: true,
      isSyncingQueue: false
    });
  });

  it('omits the POS topbar to free vertical space and renders the streamlined bottom dock', async () => {
    window.history.pushState({}, '', '/pos');
    await act(async () => {
      render(
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      );
    });

    expect(document.querySelector('.pos-top-bar')).toBeNull();
    expect(document.getElementById('pos-topbar-brand-btn')).toBeNull();

    const dock = document.querySelector('.pos-global-bottom-nav.is-pos');
    expect(dock).toBeTruthy();
    expect(document.getElementById('pos-bottom-tables-btn')).toBeTruthy();
    expect(document.getElementById('pos-bottom-orders-btn')).toBeTruthy();
    expect(document.getElementById('pos-bottom-search-btn')).toBeTruthy();
    expect(document.getElementById('pos-nav-more-btn')).toBeTruthy();
  });

  it('keeps POS and Kitchen buttons out of the streamlined /pos bottom dock', async () => {
    window.history.pushState({}, '', '/pos');
    await act(async () => {
      render(
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      );
    });

    expect(document.getElementById('pos-nav-pos-btn')).toBeNull();
    expect(document.getElementById('pos-nav-kitchen-btn')).toBeNull();
  });

  it('still renders network status and burger menu on non-POS routes like /dashboard', async () => {
    useOfflineQueueStore.setState({
      queue: [{ id: 'order-1' }, { id: 'order-2' }],
      isOnline: false
    });

    window.history.pushState({}, '', '/dashboard');
    await act(async () => {
      render(
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      );
    });

    expect(document.querySelector('.top-bar')).toBeTruthy();
    expect(document.querySelector('.pos-global-bottom-nav')).toBeNull();

    const statusBtn = document.getElementById('network-outbox-status-btn');
    expect(statusBtn).toBeTruthy();
    const statusText = statusBtn.querySelector('.network-status-text');
    expect(statusText).toBeTruthy();
    expect(statusText.textContent).toContain('Offline (2)');
  });

  it('renders /tables (Floor Map) full-screen without the left icon sidebar', async () => {
    window.history.pushState({}, '', '/tables');
    await act(async () => {
      render(
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      );
    });

    expect(document.querySelector('.sidebar')).toBeNull();
    expect(document.querySelector('.app-shell')?.classList.contains('kds-app-shell')).toBe(true);
    expect(document.querySelector('.main-content')?.classList.contains('kds-main-content')).toBe(true);
  });
});
