import { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../../firebase';
import Sidebar from './Sidebar';
import { useAuthStore } from '../../stores/authStore';
import { useOrderStore } from '../../stores/orderStore';
import { useMenuStore } from '../../stores/menuStore';
import { useStaffStore } from '../../stores/staffStore';
import { useTableStore } from '../../stores/tableStore';
import {
  Bell, Menu, Search, X, Download, Minimize2, Maximize2,
  RefreshCw, LayoutGrid, ArrowLeft, Flame, Zap, Banknote, Languages, MoreHorizontal, Moon, Sun,
  Receipt, ArrowUpRight, Armchair, ClipboardList, Printer, FlaskConical
} from 'lucide-react';
import { SUPPORTED_WAITER_LANGUAGES } from '../../utils/foodTransliteration';
import { useThemeStore } from '../../stores/themeStore';
import { usePosTemplate } from '../../utils/posTemplate';
import { useBusinessConfig } from '../../hooks/useBusinessConfig';
import { computePosOrdersSummary } from '../../utils/posOrdersSummary';
import toast from 'react-hot-toast';
import ErrorBoundary from '../shared/ErrorBoundary';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { useUpdateStore } from '../../stores/updateStore';
import ThemeToggle from '../shared/ThemeToggle';
import { triggerMorningCheer } from '../../utils/morningCheer';
import { playNotificationTone } from '../../utils/soundNotifications';
import { useOfflineQueueStore } from '../../stores/offlineQueueStore';
import { useShiftStore } from '../../stores/shiftStore';
import { useSandboxStore } from '../../stores/sandboxStore';

const WaiterReadySlidePopup = lazy(() => import('../shared/WaiterReadySlidePopup'));
const OfflineSyncModal = lazy(() => import('../pos/OfflineSyncModal'));
const ActiveOrdersModal = lazy(() => import('../pos/ActiveOrdersModal'));
const PwaInstallModal = lazy(() => import('../shared/PwaInstallModal'));

function TopbarOrdersButton() {
  const activeOrders = useOrderStore(s => s.activeOrders);
  const settledOrderOverrides = useOrderStore(s => s.settledOrderOverrides);
  const { runningOrders, readyOrdersCount, pendingOnlineOrdersCount, defaultFilter } = useMemo(
    () => computePosOrdersSummary(activeOrders, settledOrderOverrides),
    [activeOrders, settledOrderOverrides]
  );

  return (
    <button
      type="button"
      id="pos-topbar-orders-btn"
      className={`pos-topbar-nav-btn ${readyOrdersCount > 0 ? 'has-ready' : runningOrders.length > 0 ? 'has-live' : ''}`}
      onClick={() => window.dispatchEvent(new CustomEvent('kiwi:open-active-orders', { detail: { filter: defaultFilter } }))}
      title="Open Active Orders, Bills & Voids (F9)"
    >
      {readyOrdersCount > 0 ? (
        <Bell size={15} strokeWidth={1.75} />
      ) : (
        <ClipboardList size={15} strokeWidth={1.75} />
      )}
      <span>
        {readyOrdersCount > 0
          ? `${readyOrdersCount} READY`
          : pendingOnlineOrdersCount > 0
            ? `${pendingOnlineOrdersCount} ONLINE`
            : runningOrders.length > 0
              ? `ORDERS · ${runningOrders.length}`
              : 'ORDERS'}
      </span>
      {readyOrdersCount > 0 ? (
        <span className="pos-op-pulse-dot" />
      ) : runningOrders.length > 0 ? (
        <span className="pos-op-live-dot" />
      ) : null}
    </button>
  );
}

function BottomOrdersButton({ onOpenOrders }) {
  const activeOrders = useOrderStore(s => s.activeOrders);
  const settledOrderOverrides = useOrderStore(s => s.settledOrderOverrides);
  const { runningOrders, readyOrdersCount, pendingOnlineOrdersCount, defaultFilter } = useMemo(
    () => computePosOrdersSummary(activeOrders, settledOrderOverrides),
    [activeOrders, settledOrderOverrides]
  );

  return (
    <button
      type="button"
      id="pos-bottom-orders-btn"
      className={`pos-global-nav-btn is-orders ${readyOrdersCount > 0 ? 'has-ready' : runningOrders.length > 0 ? 'has-live' : ''}`}
      onClick={() => onOpenOrders(defaultFilter || 'all')}
      title="Open Active Orders, Bills & Voids (F9)"
    >
      {readyOrdersCount > 0 ? <Bell size={16} strokeWidth={1.75} /> : <ClipboardList size={16} strokeWidth={1.75} />}
      <span>
        {readyOrdersCount > 0
          ? `${readyOrdersCount} READY`
          : pendingOnlineOrdersCount > 0
            ? `${pendingOnlineOrdersCount} ONLINE`
            : runningOrders.length > 0
              ? `ORDERS · ${runningOrders.length}`
              : 'ORDERS'}
      </span>
      {readyOrdersCount > 0 ? (
        <span className="pos-op-pulse-dot" />
      ) : runningOrders.length > 0 ? (
        <span className="pos-op-live-dot" />
      ) : null}
    </button>
  );
}

const MAX_ONLINE_ORDER_REPEATS = 5;

function PendingOnlineOrdersChime({ role, pathname }) {
  const activeOrders = useOrderStore(s => s.activeOrders);
  const settledOrderOverrides = useOrderStore(s => s.settledOrderOverrides);
  const { pendingOnlineOrdersCount } = useMemo(
    () => computePosOrdersSummary(activeOrders, settledOrderOverrides),
    [activeOrders, settledOrderOverrides]
  );
  const [silencedCount, setSilencedCount] = useState(0);

  // Clear silence when pending count drops to 0 or a new online order arrives
  useEffect(() => {
    if (silencedCount > 0 && (pendingOnlineOrdersCount <= 0 || pendingOnlineOrdersCount > silencedCount)) {
      setSilencedCount(0);
    }
  }, [pendingOnlineOrdersCount, silencedCount]);

  useEffect(() => {
    if (pendingOnlineOrdersCount <= 0) return;
    if (silencedCount > 0 && pendingOnlineOrdersCount <= silencedCount) return;
    if (role === 'kitchen') return;
    if (!['/pos', '/tables', '/online-orders', '/orders', '/dashboard'].includes(pathname)) return;

    let repeats = 0;
    const timer = setInterval(() => {
      repeats += 1;
      const notifConfig = useAuthStore.getState().restaurant?.notifications ?? {};
      const vol = notifConfig.soundVolume === 'soft' ? 0.6 : notifConfig.soundVolume === 'normal' ? 0.8 : 1.0;
      playNotificationTone('alert', vol);
      toast((t) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>🔔 {pendingOnlineOrdersCount} online {pendingOnlineOrdersCount === 1 ? 'order' : 'orders'} waiting for approval</span>
          <button
            type="button"
            onClick={() => {
              setSilencedCount(pendingOnlineOrdersCount);
              toast.dismiss(t.id);
            }}
            style={{
              background: 'rgba(255,255,255,0.16)',
              color: 'inherit',
              border: '1px solid rgba(255,255,255,0.28)',
              borderRadius: 6,
              padding: '3px 8px',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Silence
          </button>
        </div>
      ), {
        id: 'online-order-pending-repeat',
        duration: 6000,
      });
      if (repeats >= MAX_ONLINE_ORDER_REPEATS) {
        clearInterval(timer);
      }
    }, 20000);

    return () => clearInterval(timer);
  }, [pendingOnlineOrdersCount, silencedCount, role, pathname]);

  return null;
}

function BottomActiveCheckPill({ currency, onNavigatePos }) {
  const cartItems = useOrderStore(s => s.items);
  const cartTableName = useOrderStore(s => s.tableName);
  const editingOrderId = useOrderStore(s => s.editingOrderId);

  const cartItemCount = (cartItems || []).reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
  const cartSubtotal = (cartItems || []).reduce((sum, item) => sum + ((Number(item.price) || 0) * (Number(item.qty) || 1)), 0);

  if (!(cartItemCount > 0 || cartTableName || editingOrderId)) return null;

  return (
    <button
      type="button"
      id="pos-active-check-pill"
      className="pos-global-active-check-pill"
      onClick={onNavigatePos}
      title="Return to active check on POS"
    >
      <span className="pos-global-check-dot" />
      <span>
        {cartTableName ? `T·${cartTableName}` : 'Active Check'}
        {cartItemCount > 0 ? ` · ${cartItemCount} item${cartItemCount === 1 ? '' : 's'} · ${currency}${Math.round(cartSubtotal)}` : ''}
      </span>
      <ArrowUpRight size={14} strokeWidth={2.5} />
    </button>
  );
}

const PAGE_TITLES = {
  '/dashboard': 'dashboard',
  '/pos': 'pos',
  '/tables': 'tables',
  '/online-orders': 'onlineOrders',
  '/orders': 'onlineOrders',
  '/kds': 'kitchen',
  '/reports': 'reports',
  '/admin/staff': 'staff',
  '/admin/menu': 'menu',
  '/admin/floor': 'floorPlan',
  '/admin/settings': 'settings',
  '/admin/restaurants': 'restaurants',
};

const SUPPORTED_LANGS = [
  { code: 'en', label: 'English', flag: '🇬🇧' },
  { code: 'hi', label: 'हिन्दी', flag: '🇮🇳' },
  { code: 'ta', label: 'தமிழ்', flag: '🇮🇳' },
  { code: 'te', label: 'తెలుగు', flag: '🇮🇳' },
  { code: 'mr', label: 'मराठी', flag: '🇮🇳' },
  { code: 'kn', label: 'ಕನ್ನಡ', flag: '🇮🇳' },
  { code: 'ar', label: 'العربية', flag: '🇦🇪' },
];

export default function AppShell() {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const restaurant = useAuthStore(s => s.restaurant);
  const staffDoc = useAuthStore(s => s.staffDoc);
  const isSuperAdmin = staffDoc?.role === 'super_admin';
  const effectiveType = restaurant?.businessType || restaurant?.accountType || 'restaurant';
  const { modes, isBillOnly: cfgIsBillOnly } = useBusinessConfig();
  const isBillOnly = cfgIsBillOnly || effectiveType === 'bill_only';

  // Enforce tier route protection: Block Just Billing users from accessing advanced dine-in/KDS routes
  useEffect(() => {
    if (!isBillOnly || isSuperAdmin) return;
    const lockedPrefixes = ['/tables', '/kds', '/admin/reservations', '/admin/delivery-hub', '/admin/posters', '/admin/floor'];
    const path = location.pathname.toLowerCase();
    const isLocked = lockedPrefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
    if (isLocked) {
      toast.error('Feature unavailable on the Just Billing plan.');
      navigate('/pos', { replace: true });
    }
  }, [location.pathname, isBillOnly, isSuperAdmin, navigate]);

  const unreadOnlineCount = useOrderStore(s => s.unreadOnlineCount);
  const sandboxEnabled = useSandboxStore(s => s.enabled);
  const sandboxOrdersByRest = useSandboxStore(s => s.ordersByRestaurant);
  const sandboxOrderCount = (sandboxOrdersByRest[restaurant?.id] || []).length;

  const [sandboxBannerDismissed, setSandboxBannerDismissed] = useState(false);

  const handleToggleSandbox = (nextVal) => {
    useSandboxStore.getState().setEnabled(nextVal);
    if (nextVal) {
      setSandboxBannerDismissed(false);
    }
    useOrderStore.getState().refreshSandboxOrdersView?.(restaurant?.id);
    useTableStore.getState().refreshSandboxView?.(restaurant?.id);
    toast(nextVal ? 'Sandbox active — orders saved locally only' : 'Exited Sandbox (orders kept locally)', {
      icon: nextVal ? '🧪' : '✅',
      duration: 2600,
    });
  };

  const handleClearSandbox = () => {
    useSandboxStore.getState().clearSandbox(restaurant?.id);
    useOrderStore.getState().refreshSandboxOrdersView?.(restaurant?.id);
    useTableStore.getState().refreshSandboxView?.(restaurant?.id);
    toast.success('Sandbox orders cleared');
  };
  const cartTableName = useOrderStore(s => s.tableName);
  const setTable = useOrderStore(s => s.setTable);
  const clearCart = useOrderStore(s => s.clearCart);
  const editingOrderId = useOrderStore(s => s.editingOrderId);
  const loadOrderToCart = useOrderStore(s => s.loadOrderToCart);
  const subscribeActiveOrders = useOrderStore(s => s.subscribeActiveOrders);
  const markOnlineOrdersRead = useOrderStore(s => s.markOnlineOrdersRead);
  const currency = restaurant?.currency || '₹';
  const [showActiveOrdersModal, setShowActiveOrdersModal] = useState(false);
  const [activeOrdersFilter, setActiveOrdersFilter] = useState('all');

  useEffect(() => {
    useOrderStore.getState().setActiveOrdersModalOpen?.(showActiveOrdersModal);
    return () => {
      useOrderStore.getState().setActiveOrdersModalOpen?.(false);
    };
  }, [showActiveOrdersModal]);

  useEffect(() => {
    const handleOpenOrders = (e) => {
      const requestedFilter = e?.detail?.filter || 'all';
      setActiveOrdersFilter(requestedFilter);
      setShowActiveOrdersModal(true);
    };
    const handleOpenOfflineSync = () => setShowOfflineModal(true);
    const handleOpenSidebar = () => setMobileSidebarOpen(true);
    const handleOpenTables = () => navigate('/tables');
    window.addEventListener('kiwi:open-active-orders', handleOpenOrders);
    window.addEventListener('kiwi:open-offline-sync', handleOpenOfflineSync);
    window.addEventListener('kiwi:open-sidebar', handleOpenSidebar);
    window.addEventListener('kiwi:open-tables', handleOpenTables);
    return () => {
      window.removeEventListener('kiwi:open-active-orders', handleOpenOrders);
      window.removeEventListener('kiwi:open-offline-sync', handleOpenOfflineSync);
      window.removeEventListener('kiwi:open-sidebar', handleOpenSidebar);
      window.removeEventListener('kiwi:open-tables', handleOpenTables);
    };
  }, []);
  const subscribeMenu = useMenuStore(s => s.subscribeMenu);
  const search = useMenuStore(s => s.search);
  const setSearch = useMenuStore(s => s.setSearch);
  const menuDensity = useMenuStore(s => s.menuDensity);
  const setMenuDensity = useMenuStore(s => s.setMenuDensity);
  const isFocusMode = useMenuStore(s => s.isFocusMode);
  const setIsFocusMode = useMenuStore(s => s.setIsFocusMode);
  const catFirstOverview = useMenuStore(s => s.catFirstOverview);
  const setCatFirstOverview = useMenuStore(s => s.setCatFirstOverview);
  const dietaryFilter = useMenuStore(s => s.dietaryFilter);
  const setDietaryFilter = useMenuStore(s => s.setDietaryFilter);
  const { isCategoryFirst } = usePosTemplate();
  const subscribeStaff = useStaffStore(s => s.subscribeStaff);
  const subscribeTables = useTableStore(s => s.subscribe);
  const activeShift = useShiftStore(s => s.activeShift);
  const subscribeActiveShift = useShiftStore(s => s.subscribeActiveShift);
  const isOnline = useOfflineQueueStore(s => s.isOnline);
  const offlineQueue = useOfflineQueueStore(s => s.queue);
  const isSyncingQueue = useOfflineQueueStore(s => s.isSyncing);
  const [showOfflineModal, setShowOfflineModal] = useState(false);

  useEffect(() => {
    let rafId = null;
    if (showActiveOrdersModal) {
      rafId = requestAnimationFrame(() => {
        setShowActiveOrdersModal(false);
      });
    }
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [location.pathname]);

  // Initialize network monitoring listeners
  useEffect(() => {
    const cleanup = useOfflineQueueStore.getState().initNetworkListeners();
    return () => cleanup && cleanup();
  }, []);

  // Repeat alert chime handled in isolated <PendingOnlineOrdersChime />

  // 1-tap Reconnect & Print toast when Bluetooth/Serial printer loses persistent OS link after update or sleep
  useEffect(() => {
    const handleReconnectNeeded = (e) => {
      const { mode, printerConfig, buffer } = e?.detail || {};
      if (!mode) return;
      const printerName = printerConfig?.name || (mode === 'bluetooth' ? 'Bluetooth Printer' : 'USB Printer');
      toast(
        (tObj) => (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              🖨️ {printerName} {buffer ? 'needs reconnect' : 'disconnected'}
            </span>
            <button
              type="button"
              onClick={async () => {
                toast.dismiss(tObj.id);
                const { reconnectAndPrintBuffer } = await import('../../utils/print');
                await reconnectAndPrintBuffer({ mode, printerConfig, buffer });
              }}
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--color-accent, #2563eb)',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              {buffer ? 'Reconnect & Print' : 'Connect Printer'}
            </button>
          </div>
        ),
        { id: `printer-reconnect-${printerConfig?.id || mode}`, duration: 15000 }
      );
    };
    window.addEventListener('kiwi:printer-reconnect-needed', handleReconnectNeeded);
    return () => window.removeEventListener('kiwi:printer-reconnect-needed', handleReconnectNeeded);
  }, []);

  // Subtle 1-time transition toast when entering or recovering from offline mode (debounced against micro-blips)
  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    const timer = setTimeout(() => {
      if (!isOnline) {
        toast('Offline Mode active — POS, tables & receipts work without internet.', {
          id: 'offline-mode-status',
          duration: 3000
        });
      } else {
        toast.success('Connection restored — cloud auto-sync active.', {
          id: 'offline-mode-status',
          duration: 2200
        });
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [isOnline]);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [showPosMoreMenu, setShowPosMoreMenu] = useState(false);
  const [showBottomMoreMenu, setShowBottomMoreMenu] = useState(false);
  const posMoreMenuRef = useRef(null);
  const bottomMoreMenuRef = useRef(null);
  const effectiveTheme = useThemeStore(s => s.effectiveTheme);
  const setTheme = useThemeStore(s => s.setTheme);
  const isDarkTheme = effectiveTheme === 'dark';

  useEffect(() => {
    if (!showPosMoreMenu && !showBottomMoreMenu) return;
    const handleOutside = (e) => {
      if (showPosMoreMenu && posMoreMenuRef.current && !posMoreMenuRef.current.contains(e.target)) {
        setShowPosMoreMenu(false);
      }
      if (showBottomMoreMenu && bottomMoreMenuRef.current && !bottomMoreMenuRef.current.contains(e.target)) {
        setShowBottomMoreMenu(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setShowPosMoreMenu(false);
        setShowBottomMoreMenu(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showPosMoreMenu, showBottomMoreMenu]);

  const [waiterLang, setWaiterLang] = useState(() => {
    try { return localStorage.getItem('kiwi_waiter_lang') || 'en'; } catch { return 'en'; }
  });
  const handleCycleWaiterLang = () => {
    const idx = SUPPORTED_WAITER_LANGUAGES.findIndex(l => l.code === waiterLang);
    const next = SUPPORTED_WAITER_LANGUAGES[(idx + 1) % SUPPORTED_WAITER_LANGUAGES.length];
    setWaiterLang(next.code);
    try { localStorage.setItem('kiwi_waiter_lang', next.code); } catch { }
    window.dispatchEvent(new CustomEvent('kiwi:waiter-lang-change', { detail: next.code }));
    toast.success(`Menu language: ${next.label}`, { id: 'pos-lang-toast', duration: 1500 });
  };
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const { canInstall, isStandalone, isIOS, promptInstall } = usePwaInstall();
  const [showInstallModal, setShowInstallModal] = useState(false);

  // Global listener so any component can open the install modal via window.dispatchEvent(new CustomEvent('open-install-modal'))
  useEffect(() => {
    const handleOpenInstall = () => setShowInstallModal(true);
    window.addEventListener('open-install-modal', handleOpenInstall);
    return () => window.removeEventListener('open-install-modal', handleOpenInstall);
  }, []);

  const hasUpdate = useUpdateStore(s => s.hasUpdate);
  const isUpdating = useUpdateStore(s => s.isUpdating);
  const applyUpdate = useUpdateStore(s => s.applyUpdate);
  const setHasUpdate = useUpdateStore(s => s.setHasUpdate);

  // Morning Cheer: confetti shower & encouraging greeting on first open of the day
  useEffect(() => {
    // Expose test helper on window so user or developer can trigger it anytime via window.testMorningCheer()
    if (isSuperAdmin) return;
    if (typeof window !== 'undefined') {
      window.testMorningCheer = (force = true) => {
        triggerMorningCheer({ staffName: staffDoc?.name || restaurant?.name, force });
      };
    }

    const timer = setTimeout(() => {
      triggerMorningCheer({ staffName: staffDoc?.name || restaurant?.name });
    }, 1200);
    return () => clearTimeout(timer);
  }, [isSuperAdmin, staffDoc?.name, restaurant?.name]);

  // Listen for Service Worker update prompt and notify cashier/staff gracefully
  useEffect(() => {
    window.__swUpdateReady = () => {
      setHasUpdate(true);
      toast((t) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '13px', color: 'var(--color-label)' }}>New Update Ready!</div>
            <div style={{ fontSize: '12px', color: 'var(--color-label-secondary)' }}>DineOS has an upgrade available.</div>
          </div>
          <button
            type="button"
            onClick={() => {
              toast.dismiss(t.id);
              applyUpdate();
            }}
            style={{
              background: 'linear-gradient(135deg, #f97316, #ef4444)',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              padding: '6px 12px',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            Update Now
          </button>
          <button
            type="button"
            onClick={() => toast.dismiss(t.id)}
            aria-label="Dismiss update notification"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--color-label-tertiary)',
              cursor: 'pointer',
              padding: '4px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            ✕
          </button>
        </div>
      ), {
        id: 'sw-update-toast',
        duration: 10000,
        style: {
          background: 'var(--color-bg-elevated)',
          color: 'var(--color-label)',
          border: '1px solid var(--color-separator)',
        },
      });
    };
    return () => {
      window.__swUpdateReady = null;
    };
  }, [applyUpdate, setHasUpdate]);

  const prevPathnameRef = useRef(location.pathname);

  // Close mobile sidebar whenever the route actually changes
  useEffect(() => {
    if (prevPathnameRef.current === location.pathname) return;
    prevPathnameRef.current = location.pathname;
    const id = setTimeout(() => setMobileSidebarOpen(false), 0);
    return () => clearTimeout(id);
  }, [location.pathname]);

  const pageTitle = (isSuperAdmin && location.pathname === '/admin/restaurants')
    ? 'Businesses & Branches'
    : t(PAGE_TITLES[location.pathname] ?? 'appName');

  // Subscribe to real-time data globally
  useEffect(() => {
    if (!restaurant?.id) return;
    const unsubOrders = subscribeActiveOrders(restaurant.id);
    const unsubMenu = subscribeMenu(restaurant.id);
    const unsubStaff = subscribeStaff(restaurant.id);
    const unsubTables = subscribeTables(restaurant.id);
    const unsubRestaurant = onSnapshot(doc(db, 'restaurants', restaurant.id), snap => {
      if (snap.exists()) {
        const updated = { id: snap.id, ...snap.data() };
        useAuthStore.setState({ restaurant: updated });
        useMenuStore.getState().setStoreDefaultLayout(updated.defaultMenuLayout);
        try {
          localStorage.setItem(`dineos_cached_settings_${snap.id}`, JSON.stringify(updated));
        } catch { }
      }
    });

    return () => {
      unsubOrders();
      unsubMenu();
      unsubStaff();
      unsubTables();
      unsubRestaurant();
    };
  }, [restaurant?.id, subscribeActiveOrders, subscribeMenu, subscribeStaff, subscribeTables]);

  // Keep active Cash Drawer shift synced across all routes (/tables, /orders, /pos, etc.)
  // so payments settled outside /pos always increment the open drawer.
  useEffect(() => {
    if (!restaurant?.id || typeof subscribeActiveShift !== 'function') return;
    const effectiveShiftMode = restaurant?.shiftMode ?? restaurant?.settings?.shiftMode ?? 'global';
    return subscribeActiveShift(restaurant.id, effectiveShiftMode, staffDoc?.id);
  }, [restaurant?.id, restaurant?.shiftMode, restaurant?.settings?.shiftMode, staffDoc?.id, subscribeActiveShift]);


  // On POS-sized screens (≤ 1366px) collapse the sidebar everywhere by default —
  // 240px of nav labels wastes ~23% of a 1024px screen on every page.
  // Users on large monitors (> 1366px) get the expanded sidebar.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => window.innerWidth <= 1366
  );

  const isPOS = location.pathname === '/pos';
  const isKDS = location.pathname === '/kds';
  const isTableMap = location.pathname === '/tables';
  const isFullscreenTerminal = isKDS || isTableMap;

  useEffect(() => {
    if (isPOS || isTableMap) {
      // Defer to avoid synchronous setState-in-effect lint rule.
      // Always collapse to icon-only on POS & Tables — maximises screen space on every screen size.
      const id = setTimeout(() => setSidebarCollapsed(true), 0);
      return () => clearTimeout(id);
    }
    // On other pages we respect whatever state the user has set (or the screen-size default above).
  }, [isPOS, isTableMap]);

  // Always hide the far-left icon rail on /pos to free horizontal space (≡ in bottom dock opens it as a drawer).
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const shouldHideSidebar = Boolean(isPOS);
    document.body.classList.toggle('pos-focus-mode', shouldHideSidebar);
    return () => {
      document.body.classList.remove('pos-focus-mode');
    };
  }, [isPOS]);

  return (
    <div className={`app-shell ${isFullscreenTerminal ? 'kds-app-shell' : ''}`}>
      {(!isFullscreenTerminal || mobileSidebarOpen) && (
        <Sidebar
          collapsed={sidebarCollapsed}
          setCollapsed={setSidebarCollapsed}
          mobileOpen={mobileSidebarOpen}
          setMobileOpen={setMobileSidebarOpen}
        />
      )}

      {mobileSidebarOpen && (
        <div
          className="mobile-sidebar-overlay"
          onClick={() => setMobileSidebarOpen(false)}
          onTouchEnd={(e) => {
            e.preventDefault();
            setMobileSidebarOpen(false);
          }}
          role="button"
          tabIndex={0}
          aria-label="Close navigation menu"
          onKeyDown={(e) => {
            if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
              setMobileSidebarOpen(false);
            }
          }}
        />
      )}

      <div className={`main-content ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${isFullscreenTerminal ? 'kds-main-content' : ''}`}>
        {/* Pinned Sandbox Pill (Local-only testing space, 0px layout footprint) */}
        {sandboxEnabled && !sandboxBannerDismissed && (
          <div
            id="sandbox-mode-banner"
            className="no-print"
            title="Sandbox Mode: orders are saved locally only and will not affect live sales"
            style={{
              position: 'fixed',
              top: '6px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 950,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              height: '24px',
              padding: '0 4px 0 9px',
              borderRadius: '999px',
              background: '#d97706',
              color: '#ffffff',
              fontSize: '11px',
              fontWeight: 700,
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.28)',
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{
              fontSize: '10px',
              fontWeight: 800,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}>
              Sandbox
            </span>
            {sandboxOrderCount > 0 && (
              <span style={{
                padding: '0 5px',
                borderRadius: '999px',
                background: 'rgba(0, 0, 0, 0.22)',
                fontSize: '10px',
                fontWeight: 700,
                lineHeight: '16px',
              }}>
                {sandboxOrderCount}
              </span>
            )}
            {sandboxOrderCount > 0 && (
              <button
                type="button"
                id="sandbox-clear-btn"
                onClick={handleClearSandbox}
                style={{
                  height: '18px',
                  padding: '0 6px',
                  borderRadius: '999px',
                  border: '1px solid rgba(255,255,255,0.4)',
                  background: 'rgba(0,0,0,0.18)',
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  lineHeight: 1,
                }}
              >
                Clear
              </button>
            )}
            <button
              type="button"
              id="sandbox-exit-btn"
              onClick={() => handleToggleSandbox(false)}
              style={{
                height: '18px',
                padding: '0 8px',
                borderRadius: '999px',
                border: 'none',
                background: '#ffffff',
                color: '#92400e',
                fontSize: '10px',
                fontWeight: 800,
                cursor: 'pointer',
                lineHeight: 1,
              }}
            >
              Exit
            </button>
            <button
              type="button"
              id="sandbox-dismiss-btn"
              aria-label="Hide sandbox pill"
              title="Hide pill (Sandbox stays active — exit anytime from More or Settings)"
              onClick={() => {
                setSandboxBannerDismissed(true);
                toast('Sandbox badge hidden (mode still active — exit in More or Settings)', {
                  icon: '🧪',
                  duration: 2400,
                });
              }}
              style={{
                width: '18px',
                height: '18px',
                padding: 0,
                borderRadius: '999px',
                border: 'none',
                background: 'rgba(0, 0, 0, 0.22)',
                color: '#ffffff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <X size={11} strokeWidth={2.5} />
            </button>
          </div>
        )}

        {/* Top Bar - hidden on KDS, Tables & POS to maximize operational screen space */}
        {!isFullscreenTerminal && !isPOS && (
          <header className={`top-bar no-print ${isPOS ? 'pos-top-bar' : ''}`}>
            {/* Burger menu button visible only on non-POS mobile/tablet */}
            {!isPOS && (
              <button
                className="btn btn-secondary btn-icon burger-menu-btn"
                onClick={() => setMobileSidebarOpen(true)}
                id="burger-menu-btn"
                title="Open menu"
                aria-label="Open menu"
                aria-expanded={mobileSidebarOpen}
              >
                <Menu size={20} />
              </button>
            )}

            {/* Clean Rupos SVG Logo on POS */}
            {isPOS && (
              <button
                type="button"
                className="pos-topbar-brand-btn"
                onClick={() => setMobileSidebarOpen(prev => !prev)}
                id="pos-topbar-brand-btn"
                title="Rupos"
                aria-label="Rupos"
              >
                <img
                  src="/logorupos.svg"
                  alt="Rupos"
                  className="pos-topbar-brand-logo"
                />
              </button>
            )}

            {!isPOS && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <h1 className="top-bar-title text-title3">{pageTitle}</h1>
              </div>
            )}

            {isPOS && (
              <div className="pos-topbar-center">
                {/* Back to All Categories button for Template 3 (Category Cards) */}
                {isCategoryFirst && (!catFirstOverview || Boolean(search?.trim())) && (
                  <button
                    type="button"
                    id="topbar-back-to-categories-btn"
                    className="pos-topbar-all-categories-btn"
                    onClick={() => {
                      setCatFirstOverview(true);
                      setSearch('');
                      setDietaryFilter('all');
                    }}
                    title="Back to all Category Cards"
                  >
                    <ArrowLeft size={15} strokeWidth={2.5} />
                    <span className="pos-topbar-all-cats-text">All Categories</span>
                    <span className="pos-topbar-short-cats-text">Categories</span>
                  </button>
                )}

                {dietaryFilter !== 'all' && (
                  <button
                    type="button"
                    id="topbar-active-dietary-chip"
                    className="pos-topbar-active-filter-chip"
                    onClick={() => setDietaryFilter('all')}
                    title="Clear active dietary filter"
                    aria-label={`Clear ${dietaryFilter} filter`}
                  >
                    <span className={`pos-diet-dot ${dietaryFilter === 'veg' ? 'veg' : dietaryFilter === 'non-veg' ? 'nonveg' : ''}`} />
                    <span>
                      {dietaryFilter === 'veg' ? 'Veg' : dietaryFilter === 'non-veg' ? 'Non-Veg' : 'Popular'}
                    </span>
                    <X size={12} />
                  </button>
                )}

                {/* Minimal CAPS Quick Access: Tables & Orders (shown outside /pos; /pos uses the bottom thumb dock) */}
                {!isPOS && (
                <div className="pos-topbar-quick-nav">
                  {(restaurant?.features?.table || modes.includes('table')) && !isBillOnly && (
                    <button
                      type="button"
                      id="pos-topbar-tables-btn"
                      className={`pos-topbar-nav-btn ${cartTableName ? 'has-table' : ''}`}
                      onClick={() => navigate('/tables')}
                      title="Open Floor Map & Tables"
                    >
                      <Armchair size={15} strokeWidth={1.75} />
                      <span>{cartTableName ? `T·${cartTableName}` : 'TABLES'}</span>
                    </button>
                  )}

                  <TopbarOrdersButton />
                </div>
                )}
              </div>
            )}

            <div className="top-bar-actions">
              {/* Priority 2: Till Drawer Button on POS (Cashier Shift Operation) */}
              {isPOS && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm pos-topbar-till-btn"
                  id="till-drawer-btn"
                  onClick={() => useShiftStore.getState().setShowTillModal(true)}
                  disabled={!activeShift}
                  title={!activeShift ? 'Open a shift first' : 'Till Drawer (Cash & Shift Management)'}
                  style={{
                    height: '34px',
                    padding: '0 11px',
                    fontSize: '12px',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    borderRadius: '10px',
                    cursor: activeShift ? 'pointer' : 'not-allowed',
                    opacity: activeShift ? 1 : 0.6,
                    color: 'var(--color-label)',
                    flexShrink: 0
                  }}
                >
                  <Banknote size={15} strokeWidth={2.2} />
                  <span>Till</span>
                  {activeShift && (
                    <span
                      className="pos-cart-till-dot"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: '#10b981',
                        boxShadow: '0 0 6px #10b981',
                        display: 'inline-block'
                      }}
                      title="Shift active"
                    />
                  )}
                </button>
              )}

              {/* Direct 1-Click Update Button for Devices */}
              {hasUpdate && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={applyUpdate}
                  id="topbar-update-app-btn"
                  title="A new version of DineOS is ready. Tap to update now."
                  style={{
                    height: '32px',
                    padding: '0 12px',
                    fontSize: '12px',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: 'linear-gradient(135deg, #f97316, #ef4444)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: 'var(--radius-sm)',
                    boxShadow: '0 2px 8px rgba(239, 68, 68, 0.4)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  <RefreshCw size={13} className={isUpdating ? 'animate-spin' : ''} />
                  <span>{isUpdating ? 'Updating...' : 'Update Ready'}</span>
                </button>
              )}
              {/* Install App button if running in browser (hidden on POS to keep cashier header clean) */}
              {!isPOS && (canInstall || isIOS) && !isStandalone && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowInstallModal(true)}
                  style={{
                    height: '32px',
                    padding: '0 10px',
                    fontSize: '12px',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: 'rgba(255, 255, 255, 0.08)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-border)',
                    color: 'var(--color-text)',
                    cursor: 'pointer'
                  }}
                  title="Install DineOS as a native App"
                  id="install-pwa-btn"
                >
                  <Download size={14} />
                  <span className="desktop-only">Install</span>
                </button>
              )}

              {/* Language selector — hidden on POS to keep cashier terminal clean and focused */}
              {!isPOS && (
                <div className="desktop-only" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <select
                    id="lang-select"
                    value={SUPPORTED_LANGS.some(l => l.code === i18n.language) ? i18n.language : 'en'}
                    onChange={e => i18n.changeLanguage(e.target.value)}
                    aria-label="Select interface language"
                    style={{
                      height: '32px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--color-border)',
                      background: 'var(--color-surface)',
                      color: 'var(--color-text)',
                      fontSize: '12px',
                      fontWeight: 500,
                      padding: '0 8px',
                      cursor: 'pointer'
                    }}
                  >
                    {SUPPORTED_LANGS.map(lang => (
                      <option key={lang.code} value={lang.code}>
                        {lang.flag} {lang.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Zero-Downtime Offline Outbox, Private Sales & Network Status Pill */}
              {(() => {
                const isLocalOnly = Boolean(restaurant?.localStorageOnly);
                const isPrivateSales = Boolean(restaurant?.privateSalesMode);

                let borderColor = 'var(--color-border)';
                let bgColor = 'var(--color-surface)';
                let textColor = 'var(--color-text-secondary)';
                let dotColor = '#22c55e';
                let dotGlow = '0 0 6px #22c55e';
                let statusText = 'Live Online';

                if (!isOnline) {
                  borderColor = 'rgba(245, 158, 11, 0.45)';
                  bgColor = 'rgba(245, 158, 11, 0.14)';
                  textColor = '#d97706';
                  dotColor = '#f59e0b';
                  dotGlow = '0 0 8px rgba(245, 158, 11, 0.6)';
                  statusText = `Offline${offlineQueue.length > 0 ? ` (${offlineQueue.length})` : ''}`;
                } else if (offlineQueue.length > 0) {
                  borderColor = 'rgba(245, 158, 11, 0.45)';
                  bgColor = 'rgba(245, 158, 11, 0.14)';
                  textColor = '#d97706';
                  dotColor = '#f59e0b';
                  dotGlow = '0 0 6px #f59e0b';
                  statusText = isSyncingQueue ? `Syncing (${offlineQueue.length})` : `Outbox (${offlineQueue.length})`;
                } else if (isLocalOnly) {
                  borderColor = 'rgba(56, 189, 248, 0.45)';
                  bgColor = 'rgba(56, 189, 248, 0.12)';
                  textColor = '#38bdf8';
                  dotColor = '#38bdf8';
                  dotGlow = '0 0 8px rgba(56, 189, 248, 0.6)';
                  statusText = 'Local Mode';
                } else if (isPrivateSales) {
                  borderColor = 'rgba(16, 185, 129, 0.45)';
                  bgColor = 'rgba(16, 185, 129, 0.12)';
                  textColor = '#10b981';
                  dotColor = '#10b981';
                  dotGlow = '0 0 8px rgba(16, 185, 129, 0.6)';
                  statusText = 'Private Sales';
                }

                // Clean state: online and 0 pending offline queue orders
                const isClean = isOnline && offlineQueue.length === 0;
                const useQuietPosPill = isPOS && isClean;

                return (
                  <button
                    type="button"
                    id="network-outbox-status-btn"
                    className={`network-outbox-status-btn ${isClean ? 'is-clean-online' : ''}`}
                    onClick={() => setShowOfflineModal(true)}
                    title={isLocalOnly
                      ? `Local-Only Mode Active — ${offlineQueue.length} order(s) stored on device. Tap to inspect.`
                      : (isPrivateSales
                        ? `Private Sales Mode Active — Financial records & transactions stay strictly on this device. Tap to inspect.`
                        : (!isOnline
                          ? `Offline Mode Active — ${offlineQueue.length} order(s) buffered locally. Tap to inspect.`
                          : (offlineQueue.length > 0 ? `${offlineQueue.length} orders buffered — tap to inspect` : 'Connected to cloud server')))}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      height: useQuietPosPill ? '34px' : '36px',
                      padding: useQuietPosPill ? '0 8px' : '0 12px',
                      borderRadius: useQuietPosPill ? 'var(--radius-sm)' : '10px',
                      fontSize: '12px',
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      border: (isPOS && isClean) ? '1px solid transparent' : `1px solid ${useQuietPosPill ? 'transparent' : borderColor}`,
                      background: (isPOS && isClean) ? 'transparent' : bgColor,
                      color: textColor,
                      transition: 'none',
                      flexShrink: 0
                    }}
                  >
                    <span className="network-status-dot" style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: dotColor,
                      boxShadow: dotGlow,
                      flexShrink: 0
                    }} />
                    {(!isPOS || !isClean) && (
                      <span className="network-status-text">
                        {statusText}
                      </span>
                    )}
                  </button>
                );
              })()}

              {/* POS Topbar More / Terminal Utilities Dropdown (keeps Search wide & top bar uncrowded) */}
              {isPOS ? (
                <div ref={posMoreMenuRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {unreadOnlineCount > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-icon pos-topbar-bell has-unread"
                      style={{ position: 'relative' }}
                      onClick={() => {
                        const count = unreadOnlineCount;
                        markOnlineOrdersRead();
                        toast.success(`Marked ${count} pending online orders as read.`);
                      }}
                      title="Unread online order notifications"
                      aria-label={`Notifications (${unreadOnlineCount} unread)`}
                      id="notification-bell-btn"
                    >
                      <Bell size={16} />
                      <span style={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: 'var(--color-red)',
                      }} />
                    </button>
                  )}

                  <button
                    type="button"
                    id="pos-topbar-more-btn"
                    className={`btn btn-secondary btn-icon pos-topbar-more-btn ${(showPosMoreMenu || waiterLang !== 'en' || isFocusMode) ? 'is-non-default' : ''}`}
                    style={{ position: 'relative' }}
                    onClick={() => setShowPosMoreMenu(v => !v)}
                    aria-expanded={showPosMoreMenu}
                    aria-haspopup="menu"
                    aria-label="More terminal options"
                    title="View mode, Fullscreen, Language, Theme & Notifications"
                  >
                    <MoreHorizontal size={17} />
                    {(offlineQueue.length > 0 || !isOnline) && (
                      <span
                        className="pos-more-mobile-alert-dot"
                        title={offlineQueue.length > 0 ? `${offlineQueue.length} order(s) in outbox` : 'Offline mode'}
                      />
                    )}
                  </button>

                  {showPosMoreMenu && (
                    <div className="pos-more-dropdown" role="menu" aria-label="Terminal options">
                      {/* Menu Layout Segmented Switch */}
                      <div className="pos-more-section-label">Menu Layout</div>
                      <div className="pos-more-layout-switch">
                        <button
                          type="button"
                          id="pos-switch-cards-btn"
                          onClick={() => { setMenuDensity('visual', true); setShowPosMoreMenu(false); }}
                          className={`pos-more-layout-btn ${menuDensity === 'visual' ? 'active' : ''}`}
                        >
                          <LayoutGrid size={14} />
                          <span>Visual Cards</span>
                        </button>
                        <button
                          type="button"
                          id="pos-switch-keys-btn"
                          onClick={() => { setMenuDensity('dense', true); setShowPosMoreMenu(false); }}
                          className={`pos-more-layout-btn ${menuDensity === 'dense' ? 'active' : ''}`}
                        >
                          <Zap size={14} />
                          <span>Fast Keys</span>
                        </button>
                      </div>

                      <div className="pos-more-divider" />

                      {/* Fullscreen Focus */}
                      <button
                        type="button"
                        className="pos-more-item"
                        role="menuitem"
                        onClick={() => {
                          const next = !isFocusMode;
                          setIsFocusMode(next);
                          setShowPosMoreMenu(false);
                          try {
                            if (next && !document.fullscreenElement) {
                              document.documentElement.requestFullscreen?.().catch?.(() => {});
                            } else if (!next && document.fullscreenElement) {
                              document.exitFullscreen?.().catch?.(() => {});
                            }
                          } catch { /* ignore fullscreen errors */ }
                        }}
                      >
                        <span className="pos-more-item-left">
                          {isFocusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                          <span>Fullscreen</span>
                        </span>
                        <span className="pos-more-pill">{isFocusMode ? 'ON' : 'OFF'}</span>
                      </button>

                      {/* Menu Language */}
                      <button
                        type="button"
                        id="pos-waiter-lang-btn"
                        className="pos-more-item"
                        role="menuitem"
                        onClick={handleCycleWaiterLang}
                      >
                        <span className="pos-more-item-left">
                          <Languages size={15} />
                          <span>Menu Language</span>
                        </span>
                        <span className="pos-more-pill">
                          {SUPPORTED_WAITER_LANGUAGES.find(l => l.code === waiterLang)?.label || 'English'}
                        </span>
                      </button>

                      {/* End-of-Day Sales Thermal Print */}
                      <button
                        type="button"
                        id="pos-print-day-summary-btn"
                        className="pos-more-item"
                        role="menuitem"
                        onClick={() => {
                          setShowPosMoreMenu(false);
                          window.dispatchEvent(new CustomEvent('kiwi:print-day-summary'));
                        }}
                      >
                        <span className="pos-more-item-left">
                          <Printer size={15} />
                          <span>Print Day Sales</span>
                        </span>
                      </button>

                      <div className="pos-more-divider" />

                      {/* Theme */}
                      <div className="pos-more-section-label">Theme</div>
                      <div className="pos-more-layout-switch" id="pos-more-theme-btn" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                        <button
                          type="button"
                          onClick={() => {
                            setTheme('sunlight');
                            toast('Sunlight mode enabled', { icon: '☀️', id: 'theme-toast', duration: 2000 });
                          }}
                          className={`pos-more-layout-btn ${!isDarkTheme ? 'active' : ''}`}
                          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                        >
                          <Sun size={14} />
                          <span>Sunlight</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTheme('dark');
                            toast('Dark mode enabled', { icon: '🌙', id: 'theme-toast', duration: 2000 });
                          }}
                          className={`pos-more-layout-btn ${isDarkTheme ? 'active' : ''}`}
                          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                        >
                          <Moon size={14} />
                          <span>Dark</span>
                        </button>
                      </div>

                      <div className="pos-more-divider" />

                      {/* Dietary Filter */}
                      <div className="pos-more-section-label">Dietary Filter</div>
                      <div className="pos-more-layout-switch" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                        <button
                          type="button"
                          onClick={() => { setDietaryFilter('all'); setShowPosMoreMenu(false); }}
                          className={`pos-more-layout-btn ${dietaryFilter === 'all' ? 'active' : ''}`}
                        >
                          <span>All</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => { setDietaryFilter(f => f === 'veg' ? 'all' : 'veg'); setShowPosMoreMenu(false); }}
                          className={`pos-more-layout-btn ${dietaryFilter === 'veg' ? 'active' : ''}`}
                        >
                          <span className="food-badge-veg" style={{ width: 11, height: 11, borderWidth: 1.5 }} />
                          <span>Veg</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => { setDietaryFilter(f => f === 'non-veg' ? 'all' : 'non-veg'); setShowPosMoreMenu(false); }}
                          className={`pos-more-layout-btn ${dietaryFilter === 'non-veg' ? 'active' : ''}`}
                        >
                          <span className="food-badge-nonveg" style={{ width: 11, height: 11, borderWidth: 1.5 }} />
                          <span>Non-Veg</span>
                        </button>
                      </div>

                      <div className="pos-more-divider" />

                      {/* Till Drawer (Mobile quick access) */}
                      <button
                        type="button"
                        className="pos-more-item pos-more-mobile-only"
                        role="menuitem"
                        disabled={!activeShift}
                        onClick={() => {
                          setShowPosMoreMenu(false);
                          useShiftStore.getState().setShowTillModal(true);
                        }}
                        style={{ opacity: activeShift ? 1 : 0.55 }}
                      >
                        <span className="pos-more-item-left">
                          <Banknote size={15} />
                          <span>Till Drawer</span>
                        </span>
                        <span className="pos-more-pill">{activeShift ? 'Open' : 'Closed'}</span>
                      </button>

                      {/* Outbox / Sync Status (Mobile quick access) */}
                      <button
                        type="button"
                        className="pos-more-item pos-more-mobile-only"
                        role="menuitem"
                        onClick={() => {
                          setShowPosMoreMenu(false);
                          setShowOfflineModal(true);
                        }}
                      >
                        <span className="pos-more-item-left">
                          <RefreshCw size={15} />
                          <span>Sync & Outbox</span>
                        </span>
                        <span className="pos-more-pill">
                          {offlineQueue.length > 0 ? `${offlineQueue.length} queued` : (isOnline ? 'Online' : 'Offline')}
                        </span>
                      </button>

                      {/* Sandbox Mode Switch */}
                      <button
                        type="button"
                        id="pos-more-sandbox-btn"
                        className="pos-more-item"
                        role="menuitem"
                        onClick={() => {
                          setShowPosMoreMenu(false);
                          handleToggleSandbox(!sandboxEnabled);
                        }}
                      >
                        <span className="pos-more-item-left">
                          <span>Sandbox Mode</span>
                        </span>
                        <span
                          className="pos-more-pill"
                          style={sandboxEnabled ? { background: 'rgba(245, 158, 11, 0.2)', color: '#f59e0b' } : undefined}
                        >
                          {sandboxEnabled ? 'Active' : 'Off'}
                        </span>
                      </button>

                      {/* Notifications */}
                      <button
                        type="button"
                        id={unreadOnlineCount > 0 ? 'pos-more-notifications-btn' : 'notification-bell-btn'}
                        className="pos-more-item"
                        role="menuitem"
                        onClick={() => {
                          setShowPosMoreMenu(false);
                          if (unreadOnlineCount > 0) {
                            const count = unreadOnlineCount;
                            markOnlineOrdersRead();
                            toast.success(`Marked ${count} pending online orders as read.`);
                          } else {
                            toast('You don\'t have any new notifications.');
                          }
                        }}
                      >
                        <span className="pos-more-item-left">
                          <Bell size={15} />
                          <span>Notifications</span>
                        </span>
                        <span className="pos-more-pill">
                          {unreadOnlineCount > 0 ? `${unreadOnlineCount} new` : 'Clear'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Theme Toggle (Obsidian Dark / Light) */}
                  <div className="pos-topbar-theme-toggle">
                    <ThemeToggle />
                  </div>

                  {/* Notification bell */}
                  <button
                    className={`btn btn-secondary btn-icon pos-topbar-bell ${unreadOnlineCount > 0 ? 'has-unread' : ''}`}
                    style={{ position: 'relative' }}
                    onClick={() => {
                      if (unreadOnlineCount > 0) {
                        const count = unreadOnlineCount;
                        markOnlineOrdersRead();
                        toast.success(`Marked ${count} pending online orders as read.`);
                      } else {
                        toast('You don\'t have any new notifications.');
                      }
                    }}
                    title="Notifications"
                    aria-label={`Notifications ${unreadOnlineCount > 0 ? `(${unreadOnlineCount} unread)` : ''}`}
                    id="notification-bell-btn"
                  >
                    <Bell size={16} />
                    {unreadOnlineCount > 0 && (
                      <span style={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: 'var(--color-red)',
                      }} />
                    )}
                  </button>
                </>
              )}
            </div>
          </header>
        )}

        {/* Page content */}
        <main className={isPOS || isKDS || isTableMap ? '' : 'page-content'} style={isPOS ? { flex: 1, minHeight: 0, overflow: 'hidden' } : (isKDS ? { flex: 1, minHeight: 0, overflow: 'auto', padding: '0 16px 16px' } : (isTableMap ? { flex: 1, minHeight: 0, overflow: 'hidden', padding: 0 } : { flex: 1 }))}>
          <ErrorBoundary isPageLevel resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>

        {/* Unified Global Bottom Navigation Bar (POS Terminal only — Tables & KDS use single top bar for max vertical space) */}
        {isPOS && (
        <nav
          className={`pos-global-bottom-nav ${isPOS ? 'is-pos' : ''}`}
          aria-label="Primary terminal navigation"
        >
          <button
            type="button"
            id="pos-nav-more-btn"
            className="pos-global-nav-btn is-brand-menu"
            onClick={() => setMobileSidebarOpen(true)}
            title="Rupos — Open navigation menu"
            aria-label="Open navigation menu"
          >
            <Menu size={18} strokeWidth={2.2} />
            <img
              src="/logorupos.svg"
              alt="Rupos"
              className="pos-dock-brand-logo"
            />
          </button>

          {(restaurant?.features?.table || modes.includes('table')) && !isBillOnly && (
            <div className={`pos-global-nav-tables-wrap ${cartTableName ? 'has-table' : ''}`}>
              <button
                type="button"
                id="pos-bottom-tables-btn"
                className={`pos-global-nav-btn is-tables ${isTableMap ? 'is-active' : ''} ${cartTableName ? 'has-table' : ''}`}
                onClick={() => navigate('/tables')}
                title="Open Floor Map & Tables"
              >
                <Armchair size={16} strokeWidth={1.75} />
                <span>{cartTableName ? `T·${cartTableName}` : 'TABLES'}</span>
              </button>
              {cartTableName && (
                <button
                  type="button"
                  id="pos-bottom-table-clear-btn"
                  className="pos-global-nav-table-clear"
                  onClick={() => {
                    if (editingOrderId) {
                      clearCart();
                    } else {
                      setTable(null, null);
                    }
                  }}
                  title={editingOrderId ? `Exit Table ${cartTableName} order` : `Remove Table ${cartTableName}`}
                  aria-label={editingOrderId ? `Exit Table ${cartTableName} order` : `Remove Table ${cartTableName}`}
                >
                  <X size={14} strokeWidth={2.5} />
                </button>
              )}
            </div>
          )}

          <BottomOrdersButton
            onOpenOrders={(filter) => {
              setActiveOrdersFilter(filter);
              setShowActiveOrdersModal(true);
            }}
          />

          {isPOS && (
            <div className="pos-global-nav-search-wrap" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                id="pos-bottom-search-btn"
                className={`pos-global-nav-btn is-search ${search?.trim() ? 'is-active' : 'is-icon-only'}`}
                onClick={() => window.dispatchEvent(new CustomEvent('kiwi:open-pos-search'))}
                title="Search dishes, codes (e.g. 101*2), or filters (/)"
                aria-label="Search menu"
              >
                <Search size={18} strokeWidth={2.4} />
                {search?.trim() && (
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 90 }}>
                    “{search.trim()}”
                  </span>
                )}
              </button>
              {search?.trim() && (
                <button
                  type="button"
                  className="pos-global-nav-search-clear"
                  onClick={() => setSearch('')}
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <X size={14} strokeWidth={2.5} />
                </button>
              )}

              <div ref={bottomMoreMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
                <button
                  type="button"
                  id="pos-bottom-more-btn"
                  className={`pos-global-nav-btn is-icon-only ${(showBottomMoreMenu || waiterLang !== 'en' || isFocusMode) ? 'is-active' : ''}`}
                  onClick={() => setShowBottomMoreMenu(v => !v)}
                  aria-expanded={showBottomMoreMenu}
                  aria-haspopup="menu"
                  aria-label="More terminal options"
                  title="Menu Layout, Fullscreen, Language & Theme"
                  style={{ position: 'relative' }}
                >
                  <MoreHorizontal size={18} strokeWidth={2.2} />
                  {(offlineQueue.length > 0 || !isOnline) && (
                    <span
                      className="pos-more-mobile-alert-dot"
                      title={offlineQueue.length > 0 ? `${offlineQueue.length} order(s) in outbox` : 'Offline mode'}
                    />
                  )}
                </button>

                {showBottomMoreMenu && (
                  <>
                    <div
                      onClick={() => setShowBottomMoreMenu(false)}
                      aria-hidden="true"
                      style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(15, 23, 42, 0.24)',
                        zIndex: 1190,
                      }}
                    />
                    <div className="pos-more-dropdown is-upward" role="menu" aria-label="Terminal options">
                    <div className="pos-more-section-label">Menu Layout</div>
                    <div className="pos-more-layout-switch">
                      <button
                        type="button"
                        onClick={() => { setMenuDensity('visual', true); setShowBottomMoreMenu(false); }}
                        className={`pos-more-layout-btn ${menuDensity === 'visual' ? 'active' : ''}`}
                      >
                        <LayoutGrid size={14} />
                        <span>Visual Cards</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setMenuDensity('dense', true); setShowBottomMoreMenu(false); }}
                        className={`pos-more-layout-btn ${menuDensity === 'dense' ? 'active' : ''}`}
                      >
                        <Zap size={14} />
                        <span>Fast Keys</span>
                      </button>
                    </div>

                    <div className="pos-more-divider" />

                    <button
                      type="button"
                      className="pos-more-item"
                      role="menuitem"
                      onClick={() => {
                        const next = !isFocusMode;
                        setIsFocusMode(next);
                        setShowBottomMoreMenu(false);
                        try {
                          if (next && !document.fullscreenElement) {
                            document.documentElement.requestFullscreen?.().catch?.(() => {});
                          } else if (!next && document.fullscreenElement) {
                            document.exitFullscreen?.().catch?.(() => {});
                          }
                        } catch { /* ignore fullscreen errors */ }
                      }}
                    >
                      <span className="pos-more-item-left">
                        {isFocusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                        <span>Fullscreen</span>
                      </span>
                      <span className="pos-more-pill">{isFocusMode ? 'ON' : 'OFF'}</span>
                    </button>

                    <button
                      type="button"
                      className="pos-more-item"
                      role="menuitem"
                      onClick={handleCycleWaiterLang}
                    >
                      <span className="pos-more-item-left">
                        <Languages size={15} />
                        <span>Menu Language</span>
                      </span>
                      <span className="pos-more-pill">
                        {SUPPORTED_WAITER_LANGUAGES.find(l => l.code === waiterLang)?.label || 'English'}
                      </span>
                    </button>

                    <button
                      type="button"
                      id="pos-bottom-sandbox-btn"
                      className="pos-more-item"
                      role="menuitem"
                      onClick={() => {
                        setShowBottomMoreMenu(false);
                        handleToggleSandbox(!sandboxEnabled);
                      }}
                    >
                      <span className="pos-more-item-left">
                        <FlaskConical size={15} color={sandboxEnabled ? '#f59e0b' : undefined} />
                        <span>Sandbox</span>
                      </span>
                      <span
                        className="pos-more-pill"
                        style={sandboxEnabled ? { background: 'rgba(245, 158, 11, 0.2)', color: '#f59e0b' } : undefined}
                      >
                        {sandboxEnabled ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    {sandboxOrderCount > 0 && (
                      <button
                        type="button"
                        id="pos-bottom-sandbox-clear-btn"
                        className="pos-more-item"
                        role="menuitem"
                        onClick={() => {
                          setShowBottomMoreMenu(false);
                          handleClearSandbox();
                        }}
                      >
                        <span className="pos-more-item-left">
                          <span>Clear Sandbox Data</span>
                        </span>
                        <span className="pos-more-pill">{sandboxOrderCount}</span>
                      </button>
                    )}

                    <div className="pos-more-divider" />

                    <div className="pos-more-section-label">Theme</div>
                    <div className="pos-more-layout-switch" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setTheme('sunlight');
                          toast('Sunlight mode enabled', { icon: '☀️', id: 'theme-toast', duration: 2000 });
                        }}
                        className={`pos-more-layout-btn ${!isDarkTheme ? 'active' : ''}`}
                        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                      >
                        <Sun size={14} />
                        <span>Sunlight</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTheme('dark');
                          toast('Dark mode enabled', { icon: '🌙', id: 'theme-toast', duration: 2000 });
                        }}
                        className={`pos-more-layout-btn ${isDarkTheme ? 'active' : ''}`}
                        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                      >
                        <Moon size={14} />
                        <span>Dark</span>
                      </button>
                    </div>
                  </div>
                  </>
                )}
              </div>
            </div>
          )}

          {!isPOS && (
            <BottomActiveCheckPill currency={currency} onNavigatePos={() => navigate('/pos')} />
          )}
        </nav>
        )}
      </div>

      <PendingOnlineOrdersChime role={staffDoc?.role} pathname={location.pathname} />

      {/* Mobile Search Modal Overlay */}
      {isSearchOpen && (
        <div className="modal-overlay" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1100, paddingTop: '10vh' }} onClick={e => e.target === e.currentTarget && setIsSearchOpen(false)}>
          <div className="modal animate-slide-up" style={{ maxWidth: '90%', width: '400px' }}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                <Search size={16} /> {t('search')} Menu
              </h3>
              <button className="btn btn-secondary btn-icon btn-sm" onClick={() => setIsSearchOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ padding: 'var(--space-4)' }}>
              <input
                className="form-input"
                placeholder="Type to search menu..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                autoFocus
                style={{ height: '44px', fontSize: 'var(--text-body)', padding: '10px 16px', width: '100%' }}
              />
            </div>
            <div className="modal-footer" style={{ display: 'flex', gap: 'var(--space-2)' }}>
              <button
                className="btn btn-secondary btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setSearch('');
                  setIsSearchOpen(false);
                }}
              >
                Clear Search
              </button>
              <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => setIsSearchOpen(false)}>
                Apply Search
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unified PWA Install Modal */}
      {showInstallModal && (
        <Suspense fallback={null}>
          <PwaInstallModal
            isOpen={showInstallModal}
            onClose={() => setShowInstallModal(false)}
            canInstall={canInstall}
            promptInstall={promptInstall}
            isIOS={isIOS}
            isStandalone={isStandalone}
          />
        </Suspense>
      )}

      {/* Interactive Food Ready Alert Banner - shown on /tables and /pos for fast pass pickup */}
      {(location.pathname === '/tables' || location.pathname === '/pos') && !location.search.includes('edit=true') && !showActiveOrdersModal && (
        <Suspense fallback={null}>
          <WaiterReadySlidePopup />
        </Suspense>
      )}

      {/* Zero-Downtime Offline Buffer & Cloud Sync Modal */}
      {showOfflineModal && (
        <Suspense fallback={null}>
          <OfflineSyncModal isOpen={showOfflineModal} onClose={() => setShowOfflineModal(false)} />
        </Suspense>
      )}

      {/* Global Active Kitchen, Dine-in & Takeaway Orders Modal */}
      {showActiveOrdersModal && (
        <Suspense fallback={null}>
          <ActiveOrdersModal
            isOpen={showActiveOrdersModal}
            onClose={() => setShowActiveOrdersModal(false)}
            onOpenPOS={() => {
              if (!isPOS) {
                navigate('/pos');
              } else {
                setShowActiveOrdersModal(false);
              }
            }}
            onOpenTables={() => {
              if (!isTableMap) {
                navigate('/tables');
              } else {
                setShowActiveOrdersModal(false);
              }
            }}
            restaurant={restaurant}
            currency={currency}
            staffName={staffDoc?.name || 'Cashier'}
            initialFilter={activeOrdersFilter}
            onLoadOrderToCart={(order) => {
              loadOrderToCart(order);
              if (!isPOS) navigate('/pos');
            }}
            onOpenPayment={(opts = {}) => {
              const detail = {
                defaultMethod: opts?.defaultMethod || null,
                returnTo: isPOS ? 'orders' : location.pathname,
                returnToOrders: true,
              };
              if (!isPOS) {
                navigate('/pos');
                setTimeout(() => {
                  window.dispatchEvent(new CustomEvent('kiwi:open-payment', { detail }));
                }, 80);
              } else {
                window.dispatchEvent(new CustomEvent('kiwi:open-payment', { detail }));
              }
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
