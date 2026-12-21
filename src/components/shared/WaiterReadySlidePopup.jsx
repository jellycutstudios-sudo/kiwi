import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { useOrderStore } from '../../stores/orderStore';
import { playNotificationTone, vibrateDevice } from '../../utils/soundNotifications';
import { Check, Utensils, X, ShoppingBag, ChevronDown, ChevronUp, Printer, User, Bell } from 'lucide-react';
import { printReceipt } from '../../utils/print';
import { formatCurrency } from '../../utils/formatCurrency';
import toast from 'react-hot-toast';

function toMsOrNull(val) {
  if (!val) return null;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  const n = Number(val);
  if (Number.isFinite(n) && n > 0) return n;
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getReadyEventStamp(order) {
  const readyMs = toMsOrNull(order?.readyAt) || toMsOrNull(order?.prepCompletedAt);
  const alertMs = toMsOrNull(order?.lastFoodReadyAlert?.timestamp);
  const best = Math.max(readyMs || 0, alertMs || 0);
  if (best > 0) return String(best);
  const raw = order?.readyAt || order?.prepCompletedAt || order?.lastFoodReadyAlert?.timestamp;
  return raw ? String(raw) : 'ready';
}

function getElapsedWaitInfo(order) {
  const ts = order?.readyAt || order?.prepCompletedAt || order?.updatedAt || order?.createdAt;
  if (!ts) return { mins: 0, label: 'Just now', urgency: 'normal' };
  const ms = typeof ts?.toMillis === 'function'
    ? ts.toMillis()
    : (typeof ts?.seconds === 'number' ? ts.seconds * 1000 : Number(ts) || new Date(ts).getTime());
  if (!ms || isNaN(ms)) return { mins: 0, label: 'Just now', urgency: 'normal' };
  const mins = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  const label = mins < 1 ? '<1m' : `${mins}m`;
  const urgency = mins >= 6 ? 'urgent' : (mins >= 3 ? 'warn' : 'normal');
  return { mins, label, urgency };
}

/**
 * Compact Pulsing "Ready · N" Pass Button & Expandable Pass Queue
 *
 * Non-blocking alternative to slide-down popups: stays as a small pulsing pill
 * until tapped, then opens the full ready-orders queue with 1-tap Mark Served,
 * Collect, Print Bill, and Serve All actions.
 */
export default function WaiterReadySlidePopup() {
  const location = useLocation();
  const navigate = useNavigate();
  const isEligibleTab = location.pathname === '/tables' || location.pathname === '/pos';
  const isEditMode = location.search.includes('edit=true');
  const { restaurant, staffDoc } = useAuthStore();
  const activeOrders = useOrderStore(s => s.activeOrders);
  const isActiveOrdersModalOpen = useOrderStore(s => s.isActiveOrdersModalOpen);
  const updateOrderStatus = useOrderStore(s => s.updateOrderStatus);
  const markOrderOrItemsServed = useOrderStore(s => s.markOrderOrItemsServed);

  const userRole = staffDoc?.role ?? 'waiter';
  const staffId = staffDoc?.id ?? null;

  const notificationConfig = restaurant?.notifications;
  const isWaiterPopupEnabled = notificationConfig?.waiterSlidePopupEnabled !== false;
  const isVibrateEnabled = notificationConfig?.vibrateOnReady !== false;
  const chimeTone = notificationConfig?.readySoundTone || 'kitchen-bell';
  const audienceMode = notificationConfig?.slidePopupAudienceMode || 'smart_hybrid';
  const readyTriggerMode = notificationConfig?.foodReadyTriggerMode || 'full_order';
  const cashierReadyBannerEnabled = Boolean(notificationConfig?.cashierReadyBannerEnabled);

  const isFloorStaff = ['waiter', 'server', 'runner', 'captain'].includes(userRole);
  const isManagerOrAdmin = ['admin', 'manager', 'owner', 'super_admin'].includes(userRole);

  const dismissedKey = restaurant?.id ? `kiwi_ready_dismissed_map_${restaurant.id}` : 'kiwi_ready_dismissed_map';
  const loadDismissedMap = (key) => {
    try {
      const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null;
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };
  const [dismissedReadyMap, setDismissedReadyMap] = useState(() => loadDismissedMap(dismissedKey));
  useEffect(() => {
    setDismissedReadyMap(loadDismissedMap(dismissedKey));
  }, [dismissedKey]);
  const [currentOrder, setCurrentOrder] = useState(null);
  const [isServing, setIsServing] = useState(false);
  const [servingOrderId, setServingOrderId] = useState(null);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [expandedOrderId, setExpandedOrderId] = useState(null);
  const [isPulsing, setIsPulsing] = useState(false);
  const containerRef = useRef(null);
  const prevPulseKeyRef = useRef('');
  const currentOrderIdRef = useRef(null);
  const notifiedOrderStampMapRef = useRef(new Map());
  const hasSeededReadyRef = useRef(false);

  useEffect(() => {
    const handleAckReady = (e) => {
      const orderId = e?.detail?.orderId;
      if (!orderId) return;
      const matching = (useOrderStore.getState().activeOrders || []).find(o => o.id === orderId);
      const ackedOrder = e?.detail?.readyAt
        ? { ...(matching || {}), readyAt: e.detail.readyAt }
        : matching;
      const stamp = getReadyEventStamp(ackedOrder);
      setDismissedReadyMap(prev => {
        if (prev[orderId] === stamp) return prev;
        const next = { ...prev, [orderId]: stamp };
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(dismissedKey, JSON.stringify(next));
          }
        } catch { /* ignore */ }
        return next;
      });
    };
    window.addEventListener('kiwi:ack-ready-order', handleAckReady);
    return () => window.removeEventListener('kiwi:ack-ready-order', handleAckReady);
  }, []);

  // Filter ready orders according to role and audience mode
  const readyOrdersList = useMemo(() => {
    if (!isEligibleTab || isEditMode || !isWaiterPopupEnabled || userRole === 'kitchen') return [];

    return activeOrders.filter(o => {
      if (['served', 'billed', 'completed', 'cancelled', 'void', 'merged'].includes(o.status)) return false;
      const hasReadyItem = readyTriggerMode === 'per_dish'
        && Array.isArray(o.items)
        && o.items.some(i => i.status === 'ready');
      if (o.status !== 'ready' && !hasReadyItem) return false;
      const stamp = getReadyEventStamp(o);
      if (dismissedReadyMap[o.id] === stamp) return false;

      const isTakeaway = o.type === 'takeaway' || o.type === 'delivery' || o.type === 'pickup';

      if (audienceMode === 'waiter_only') {
        if (!isFloorStaff) return false;
        if (o.assignedWaiterId && o.assignedWaiterId === staffId) return true;
        if (o.staffId && o.staffId === staffId) return true;
        if (!o.assignedWaiterId) return true;
        return false;
      }

      if (audienceMode === 'all_staff') {
        return true;
      }

      // Smart Hybrid:
      // - Dine-in tables with an assigned waiter alert that waiter (not Cashier)
      // - Cashiers stay quiet by default on /pos unless cashierReadyBannerEnabled is enabled
      if (isFloorStaff) {
        if (o.assignedWaiterId && o.assignedWaiterId === staffId) return true;
        if (o.staffId && o.staffId === staffId) return true;
        if (!o.assignedWaiterId && !isTakeaway) return true;
        return false;
      }

      if (userRole === 'cashier') {
        if (!cashierReadyBannerEnabled) return false;
        if (isTakeaway) return true;
        if (o.staffId && o.staffId === staffId) return true;
        if (!o.assignedWaiterId) return true;
        return false;
      }

      if (isManagerOrAdmin) {
        if (o.assignedWaiterId && o.assignedWaiterId === staffId) return true;
        if (o.staffId && o.staffId === staffId) return true;
        if (!o.assignedWaiterId) return true;
        return false;
      }

      return false;
    });
  }, [isEligibleTab, isEditMode, activeOrders, dismissedReadyMap, isWaiterPopupEnabled, userRole, isFloorStaff, isManagerOrAdmin, staffId, audienceMode, readyTriggerMode, cashierReadyBannerEnabled]);

  // Handle incoming ready orders (sound, vibrate, push) — tracks ready timestamp so add-ons/recalls alert again
  useEffect(() => {
    // Clear stamps for orders no longer ready so subsequent Add-On rounds trigger fresh alerts
    const readyIds = new Set(readyOrdersList.map(o => o.id));
    for (const trackedId of notifiedOrderStampMapRef.current.keys()) {
      if (!readyIds.has(trackedId)) {
        notifiedOrderStampMapRef.current.delete(trackedId);
      }
    }

    if (!hasSeededReadyRef.current) {
      hasSeededReadyRef.current = true;
      readyOrdersList.forEach(o => notifiedOrderStampMapRef.current.set(o.id, getReadyEventStamp(o)));
    } else {
      const newlyReady = readyOrdersList.filter(o => notifiedOrderStampMapRef.current.get(o.id) !== getReadyEventStamp(o));
      if (newlyReady.length > 0) {
        newlyReady.forEach(o => notifiedOrderStampMapRef.current.set(o.id, getReadyEventStamp(o)));

        const isCashier = userRole === 'cashier';
        const isWaiter = isFloorStaff || isManagerOrAdmin;
        const allowSound = (isCashier && notificationConfig?.cashierFoodReadyChime !== false)
          || (isWaiter && notificationConfig?.waiterFoodReadyChime !== false);

        if (allowSound) {
          const vol = notificationConfig?.soundVolume === 'soft' ? 0.6 : notificationConfig?.soundVolume === 'normal' ? 0.8 : 1.0;
          playNotificationTone(chimeTone, vol);
        }

        if (isVibrateEnabled) {
          vibrateDevice([180, 90, 180]);
        }

        if (userRole !== 'cashier' && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          newlyReady.forEach(orderItem => {
            try {
              const tableLabel = orderItem.tableName ? `Table ${orderItem.tableName}` : (orderItem.token ? `Token #${orderItem.token}` : 'Takeaway');
              const itemList = (orderItem.items || []).map(i => `${i.qty}× ${i.name}`).slice(0, 3).join(', ');
              new Notification(`🔔 Order Ready: ${tableLabel}!`, {
                body: itemList ? `${itemList} ready at pass` : 'Food plated and ready for pickup!',
                icon: '/favicon-32x32.png',
                tag: `order-ready-${orderItem.id}-${getReadyEventStamp(orderItem)}`,
              });
            } catch (e) {
              console.debug('Browser notification failed:', e);
            }
          });
        }
      }
    }

    if (readyOrdersList.length > 0) {
      if (!currentOrderIdRef.current || !readyOrdersList.some(o => o.id === currentOrderIdRef.current)) {
        const nextOrder = readyOrdersList[0];
        currentOrderIdRef.current = nextOrder.id;
        setCurrentOrder(nextOrder);
        setIsServing(false);
      }
    } else if (currentOrderIdRef.current) {
      currentOrderIdRef.current = null;
      setCurrentOrder(null);
    }
  }, [readyOrdersList, chimeTone, isVibrateEnabled, notificationConfig, userRole, isFloorStaff, isManagerOrAdmin]);

  // Tab Title Flashing
  useEffect(() => {
    if (!currentOrder) return;
    const originalTitle = document.title;
    const targetLabel = currentOrder.tableName ? `Table ${currentOrder.tableName}` : (currentOrder.token ? `#${currentOrder.token}` : 'Ready');
    let isAlert = false;
    const interval = setInterval(() => {
      document.title = isAlert ? `🔔 [READY: ${targetLabel}]` : originalTitle;
      isAlert = !isAlert;
    }, 1200);

    return () => {
      clearInterval(interval);
      document.title = originalTitle;
    };
  }, [currentOrder]);

  const handleDismiss = useCallback((orderId) => {
    currentOrderIdRef.current = null;
    const matching = (useOrderStore.getState().activeOrders || []).find(o => o.id === orderId);
    const stamp = getReadyEventStamp(matching);
    setDismissedReadyMap(prev => {
      const next = { ...prev, [orderId]: stamp };
      const keys = Object.keys(next);
      if (keys.length > 100) {
        keys.slice(0, keys.length - 100).forEach(k => { delete next[k]; });
      }
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(dismissedKey, JSON.stringify(next));
        }
      } catch { /* ignore */ }
      return next;
    });
    setCurrentOrder(null);
    setIsServing(false);
    setServingOrderId(null);
    setExpandedOrderId(null);
    if (readyOrdersList.length <= 1) {
      setIsQueueOpen(false);
    }
  }, [readyOrdersList.length]);

  const handleDismissAll = useCallback(() => {
    currentOrderIdRef.current = null;
    setDismissedReadyMap(prev => {
      const next = { ...prev };
      readyOrdersList.forEach(o => {
        next[o.id] = getReadyEventStamp(o);
      });
      const keys = Object.keys(next);
      if (keys.length > 100) {
        keys.slice(0, keys.length - 100).forEach(k => { delete next[k]; });
      }
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(dismissedKey, JSON.stringify(next));
        }
      } catch { /* ignore */ }
      return next;
    });
    setCurrentOrder(null);
    setIsServing(false);
    setServingOrderId(null);
    setExpandedOrderId(null);
    setIsQueueOpen(false);
  }, [readyOrdersList]);

  // Pulse for 5 seconds when a new ready order arrives, then settle into a calm static pill
  const readyPulseKey = readyOrdersList
    .map(o => `${o.id}:${getReadyEventStamp(o)}`)
    .sort()
    .join('|');
  useEffect(() => {
    if (!readyPulseKey) {
      prevPulseKeyRef.current = '';
      setIsPulsing(false);
      return undefined;
    }
    if (readyPulseKey === prevPulseKeyRef.current) return undefined;
    prevPulseKeyRef.current = readyPulseKey;
    setIsPulsing(true);
    const timer = setTimeout(() => {
      setIsPulsing(false);
    }, 5000);
    return () => clearTimeout(timer);
  }, [readyPulseKey]);

  // Close queue popover when tapping outside (keeps the compact Ready pill visible)
  useEffect(() => {
    if (!isQueueOpen) return undefined;
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsQueueOpen(false);
        setExpandedOrderId(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [isQueueOpen]);

  const handleMarkServed = useCallback(async (order) => {
    if (!restaurant?.id || !order?.id || isServing) return;
    setIsServing(true);
    setServingOrderId(order.id);
    if (isVibrateEnabled) vibrateDevice([150]);

    const isTakeaway = order.type === 'takeaway' || order.type === 'delivery' || order.type === 'pickup';

    try {
      if (order.status === 'ready' || typeof markOrderOrItemsServed !== 'function') {
        await updateOrderStatus(restaurant.id, order.id, 'served');
      } else {
        await markOrderOrItemsServed(restaurant.id, order.id);
      }
      toast.success(
        isTakeaway 
          ? `${order.token ? `Token #${order.token}` : 'Takeaway order'} handed over!` 
          : `${order.tableName ? `Table ${order.tableName}` : 'Order'} served! ✓`,
        { icon: isTakeaway ? '🛍️' : '🍽️', duration: 2500 }
      );
      handleDismiss(order.id);
    } catch (err) {
      console.error('Failed to mark served:', err);
      toast.error('Failed to update status');
      setIsServing(false);
      setServingOrderId(null);
    }
  }, [restaurant?.id, updateOrderStatus, markOrderOrItemsServed, isVibrateEnabled, handleDismiss, isServing]);

  const handleServeAll = useCallback(async () => {
    if (!restaurant?.id || readyOrdersList.length === 0 || isServing) return;
    setIsServing(true);
    if (isVibrateEnabled) vibrateDevice([150]);

    try {
      await Promise.all(readyOrdersList.map(o => (
        (o.status === 'ready' || typeof markOrderOrItemsServed !== 'function')
          ? updateOrderStatus(restaurant.id, o.id, 'served')
          : markOrderOrItemsServed(restaurant.id, o.id)
      )));
      toast.success(`All ${readyOrdersList.length} ready orders marked served! ✓`, { duration: 2500 });
      handleDismissAll();
    } catch (err) {
      console.error('Failed to serve all:', err);
      toast.error('Failed to update some orders');
      setIsServing(false);
    }
  }, [restaurant?.id, readyOrdersList, updateOrderStatus, markOrderOrItemsServed, isVibrateEnabled, handleDismissAll, isServing]);

  const handleSelectTableOnMap = useCallback((order) => {
    if (!order?.tableId) return;
    window.dispatchEvent(new CustomEvent('kiwi:select-table', {
      detail: { tableId: order.tableId, tableName: order.tableName }
    }));
  }, []);

  const handlePrintReceipt = useCallback((order, e) => {
    e?.stopPropagation();
    if (!order) return;
    printReceipt({
      restaurant,
      order,
      items: order.items || [],
      taxInfo: order.taxInfo,
      staffName: staffDoc?.name || (userRole === 'cashier' ? 'Cashier' : 'Waiter')
    });
    toast.success(`Printing bill for ${order.tableName ? `Table ${order.tableName}` : (order.token ? `Token #${order.token}` : 'Order')}`, { icon: '🖨️' });
  }, [restaurant, staffDoc, userRole]);

  if (!isEligibleTab || isEditMode || !currentOrder) return null;

  const openReadyOrdersForPayment = () => {
    setIsQueueOpen(false);
    setExpandedOrderId(null);
    const dispatchOpen = () => {
      window.dispatchEvent(new CustomEvent('kiwi:open-active-orders', { detail: { filter: 'ready' } }));
    };
    if (location.pathname !== '/pos') {
      navigate('/pos');
      setTimeout(dispatchOpen, 80);
    } else {
      dispatchOpen();
    }
  };

  const isSuppressedRoute = ['/pos', '/orders', '/kds'].includes(location.pathname);
  // On /pos, /orders, /kds, or whenever ActiveOrdersModal is open (including from /tables),
  // hide the duplicate floating pill while keeping chime/vibration/tab-title alerts active above.
  if (isSuppressedRoute || isActiveOrdersModalOpen) return null;

  const allTakeaway = readyOrdersList.every(o => o.type === 'takeaway' || o.type === 'delivery' || o.type === 'pickup');
  const pillCount = readyOrdersList.length;

  const hasCompactTopbar = location.pathname === '/tables';

  return (
    <div
      ref={containerRef}
      id="waiter-ready-ambient-banner"
      style={{
        position: 'fixed',
        top: hasCompactTopbar
          ? 'calc(68px + env(safe-area-inset-top, 0px))'
          : 'calc(10px + env(safe-area-inset-top, 0px))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 99999,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        width: 'fit-content',
        maxWidth: 'min(440px, calc(100vw - 24px))',
        fontFamily: 'var(--font-family)',
        userSelect: 'none',
      }}
    >
      {/* Compact Pulsing Ready Pill Button (Default Non-Blocking State) */}
      <button
        type="button"
        id="food-ready-pill-btn"
        onClick={() => {
          setIsQueueOpen(prev => {
            const next = !prev;
            if (!next) setExpandedOrderId(null);
            return next;
          });
        }}
        aria-expanded={isQueueOpen}
        aria-label={`View ${pillCount} ready order${pillCount !== 1 ? 's' : ''}`}
        className={`waiter-ready-pill-btn ${allTakeaway ? 'is-pickup' : 'is-ready'} ${isQueueOpen ? 'is-open' : ''} ${!isPulsing ? 'is-calm' : ''}`}
      >
        <span className={`waiter-ready-pill-dot${!isPulsing ? ' is-calm' : ''}`} aria-hidden="true" />
        <Bell size={14} strokeWidth={2.5} aria-hidden="true" />
        <span>
          {allTakeaway ? 'Pickup' : 'Ready'} · {pillCount}
        </span>
        {isQueueOpen ? <ChevronUp size={14} strokeWidth={2.4} /> : <ChevronDown size={14} strokeWidth={2.4} />}
      </button>

      {/* Expandable Ready Pass Queue Popover (opens only when pill is tapped) */}
      {isQueueOpen && (
        <div
          className="waiter-ready-popover"
          role="region"
          aria-label="Ready orders queue"
          style={{
            marginTop: 8,
            width: 'min(420px, calc(100vw - 24px))',
            background: 'rgba(16, 19, 26, 0.96)',
            backdropFilter: 'blur(18px)',
            WebkitBackdropFilter: 'blur(18px)',
            borderRadius: 14,
            border: allTakeaway
              ? '1px solid rgba(245, 158, 11, 0.4)'
              : '1px solid rgba(16, 185, 129, 0.4)',
            boxShadow: '0 16px 36px -8px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.06)',
            padding: 8,
            color: '#ffffff',
            animation: 'readyPopoverIn 0.18s cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        >
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            maxHeight: 'min(340px, 55vh)',
            overflowY: 'auto',
          }}>
            {readyOrdersList.map((ord) => {
              const ordTakeaway = ord.type === 'takeaway' || ord.type === 'delivery' || ord.type === 'pickup';
              const ordShortRef = ord.id ? `#${String(ord.id).slice(-4).toUpperCase()}` : '';
              const ordTitle = ord.tableName
                ? `Table ${ord.tableName}`
                : (ord.token
                  ? `Token #${ord.token}`
                  : (ord.customerName ? `Takeaway · ${ord.customerName}` : `Takeaway ${ordShortRef}`));
              const ordPm = String(ord.paymentMethod || '').toLowerCase().trim();
              const ordUnpaid = ord.paid !== true && !ord.isComplimentary && ord.isPrivateSale !== true && (ord.paid === false || !ordPm || ordPm.includes('unpaid'));
              const ordReadyItems = ord.status === 'ready'
                ? (ord.items || [])
                : (ord.items || []).filter(it => it.status === 'ready');
              const ordDisplayItems = ordReadyItems.length > 0 ? ordReadyItems : (ord.items || []);
              const ordCount = ordDisplayItems.reduce((s, it) => s + (it.qty || 1), 0);
              const ordSummary = ordDisplayItems.map(it => `${it.qty > 1 ? `${it.qty}× ` : ''}${it.name}`).slice(0, 2).join(', ');
              const ordWaiterName = ord.assignedWaiterName || ord.lastFoodReadyAlert?.waiterName || ord.waiterName || ord.serverName || null;
              const wait = getElapsedWaitInfo(ord);
              const isRowServing = isServing && servingOrderId === ord.id;
              const isRowExpanded = expandedOrderId === ord.id;

              return (
                <div
                  key={ord.id}
                  style={{
                    borderRadius: 10,
                    background: 'rgba(255, 255, 255, 0.05)',
                    border: ordTakeaway
                      ? '1px solid rgba(245, 158, 11, 0.2)'
                      : '1px solid rgba(16, 185, 129, 0.2)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    onClick={() => {
                      currentOrderIdRef.current = ord.id;
                      setCurrentOrder(ord);
                      if (ord.tableId) handleSelectTableOnMap(ord);
                      setExpandedOrderId(prev => (prev === ord.id ? null : ord.id));
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      minHeight: 54,
                      padding: '8px 10px',
                      cursor: 'pointer',
                      touchAction: 'manipulation',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                      <span style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: ordTakeaway ? 'rgba(245, 158, 11, 0.2)' : 'rgba(16, 185, 129, 0.2)',
                        color: ordTakeaway ? '#fbbf24' : '#34d399',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}>
                        {ordTakeaway ? <ShoppingBag size={13} /> : <Utensils size={13} />}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 13, fontWeight: 800, color: '#ffffff' }}>{ordTitle}</span>
                          {ordWaiterName && (
                            <span style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: 4,
                              background: 'rgba(59, 130, 246, 0.2)',
                              color: '#93c5fd',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                            }}>
                              <User size={9} />
                              {ordWaiterName}
                            </span>
                          )}
                          <span style={{
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: ordUnpaid ? 'rgba(245, 158, 11, 0.18)' : 'rgba(16, 185, 129, 0.18)',
                            color: ordUnpaid ? '#fbbf24' : '#34d399',
                          }}>
                            {ordUnpaid ? 'DUE' : 'PAID'}
                          </span>
                          <span style={{
                            fontSize: 10,
                            fontWeight: 750,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: wait.urgency === 'urgent'
                              ? 'rgba(239, 68, 68, 0.22)'
                              : (wait.urgency === 'warn' ? 'rgba(245, 158, 11, 0.22)' : 'rgba(255, 255, 255, 0.08)'),
                            color: wait.urgency === 'urgent'
                              ? '#fca5a5'
                              : (wait.urgency === 'warn' ? '#fcd34d' : '#94a3b8'),
                          }}>
                            {wait.label}
                          </span>
                        </div>
                        <div style={{ fontSize: 11, color: '#94a3b8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>
                          {ordCount} item{ordCount !== 1 ? 's' : ''}{ordSummary ? ` · ${ordSummary}` : ''}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={isServing}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (ordTakeaway && ordUnpaid) {
                            openReadyOrdersForPayment();
                          } else {
                            handleMarkServed(ord);
                          }
                        }}
                        style={{
                          height: 32,
                          padding: '0 11px',
                          borderRadius: 16,
                          border: 'none',
                          background: (ordTakeaway && ordUnpaid) ? '#2563eb' : (ordTakeaway ? '#d97706' : '#059669'),
                          color: '#ffffff',
                          fontSize: 11.5,
                          fontWeight: 800,
                          cursor: isServing ? 'default' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          whiteSpace: 'nowrap',
                          touchAction: 'manipulation',
                        }}
                      >
                        {!(ordTakeaway && ordUnpaid) && <Check size={12} strokeWidth={3} />}
                        <span>
                          {isRowServing
                            ? '...'
                            : (ordTakeaway && ordUnpaid)
                              ? (Number(ord.total) > 0 ? `Collect ${formatCurrency(ord.total, restaurant?.currency || 'INR')}` : 'Collect')
                              : (ordTakeaway ? 'Hand Over' : 'Served')}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDismiss(ord.id);
                        }}
                        title="Dismiss notification"
                        aria-label={`Dismiss ${ordTitle}`}
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          background: 'rgba(255, 255, 255, 0.08)',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#94a3b8',
                          cursor: 'pointer',
                          touchAction: 'manipulation',
                        }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>

                  {/* Quick peek items + Print Bill when row is tapped */}
                  {isRowExpanded && (
                    <div style={{
                      background: 'rgba(0, 0, 0, 0.35)',
                      borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                      padding: '7px 10px',
                    }}>
                      <div style={{ maxHeight: 110, overflowY: 'auto' }}>
                        {ordDisplayItems.map((item, idx) => (
                          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: '#f1f5f9', padding: '2px 0' }}>
                            <span style={{
                              background: ordTakeaway ? '#f59e0b' : '#10b981',
                              color: '#000000',
                              fontWeight: 900,
                              fontSize: 10,
                              padding: '1px 5px',
                              borderRadius: 4,
                              minWidth: 18,
                              textAlign: 'center',
                            }}>
                              ×{item.qty}
                            </span>
                            <span style={{ fontWeight: 600, flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {item.name}
                            </span>
                          </div>
                        ))}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, fontSize: 11, color: '#94a3b8' }}>
                        <span>
                          {ord.assignedWaiterName
                            ? `Server: ${ord.assignedWaiterName}`
                            : (ord.staffName ? `Punched by: ${ord.staffName}` : (ordTakeaway ? 'Takeaway Counter' : 'Open Floor'))}
                          {ord.token ? ` · Token #${ord.token}` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => handlePrintReceipt(ord, e)}
                          style={{
                            height: 26,
                            padding: '0 10px',
                            borderRadius: 13,
                            background: 'rgba(255, 255, 255, 0.1)',
                            border: '1px solid rgba(255, 255, 255, 0.18)',
                            color: '#ffffff',
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            touchAction: 'manipulation',
                          }}
                        >
                          <Printer size={11} />
                          <span>Print Bill</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(255, 255, 255, 0.08)', gap: 8 }}>
            <button
              type="button"
              onClick={handleDismissAll}
              style={{
                height: 32,
                padding: '0 12px',
                borderRadius: 16,
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                color: '#cbd5e1',
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
                touchAction: 'manipulation',
              }}
            >
              Dismiss All
            </button>
            {pillCount > 1 && (
              <button
                type="button"
                disabled={isServing}
                onClick={handleServeAll}
                style={{
                  height: 32,
                  padding: '0 14px',
                  borderRadius: 16,
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  background: 'rgba(16, 185, 129, 0.2)',
                  color: '#6ee7b7',
                  fontSize: 11.5,
                  fontWeight: 800,
                  cursor: isServing ? 'default' : 'pointer',
                  touchAction: 'manipulation',
                }}
              >
                {allTakeaway
                  ? `Hand Over All (${pillCount})`
                  : `Serve All (${pillCount})`}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Animations & Responsive Styles */}
      <style>{`
        @keyframes readyPopoverIn {
          from {
            transform: translateY(-6px) scale(0.97);
            opacity: 0;
          }
          to {
            transform: translateY(0) scale(1);
            opacity: 1;
          }
        }
        @keyframes readyPillPulseGreen {
          0%, 100% {
            box-shadow: 0 3px 10px -2px rgba(5, 150, 105, 0.35), 0 0 0 0 rgba(16, 185, 129, 0.35);
          }
          50% {
            box-shadow: 0 4px 12px -2px rgba(5, 150, 105, 0.45), 0 0 0 5px rgba(16, 185, 129, 0);
          }
        }
        @keyframes readyPillPulseAmber {
          0%, 100% {
            box-shadow: 0 3px 10px -2px rgba(217, 119, 6, 0.35), 0 0 0 0 rgba(245, 158, 11, 0.35);
          }
          50% {
            box-shadow: 0 4px 12px -2px rgba(217, 119, 6, 0.45), 0 0 0 5px rgba(245, 158, 11, 0);
          }
        }
        @keyframes readyDotBlink {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.45; transform: scale(0.85); }
        }
        .waiter-ready-pill-btn {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          height: 36px;
          padding: 0 14px;
          border-radius: 9999px;
          border: 1px solid rgba(255, 255, 255, 0.22);
          color: #ffffff;
          font-size: 13px;
          font-weight: 800;
          letter-spacing: -0.1px;
          cursor: pointer;
          white-space: nowrap;
          touch-action: manipulation;
          transition: transform 0.12s ease, background 0.15s ease;
        }
        .waiter-ready-pill-btn:active {
          transform: scale(0.96);
        }
        .waiter-ready-pill-btn.is-ready {
          background: linear-gradient(135deg, #059669 0%, #10b981 100%);
          animation: readyPillPulseGreen 1.8s ease-in-out infinite;
        }
        .waiter-ready-pill-btn.is-pickup {
          background: linear-gradient(135deg, #d97706 0%, #f59e0b 100%);
          animation: readyPillPulseAmber 1.8s ease-in-out infinite;
        }
        .waiter-ready-pill-btn.is-open {
          animation: none;
          box-shadow: 0 6px 20px -4px rgba(0, 0, 0, 0.5);
        }
        .waiter-ready-pill-btn.is-calm {
          animation: none;
          box-shadow: 0 3px 10px -3px rgba(0, 0, 0, 0.35);
        }
        .waiter-ready-pill-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #ffffff;
          animation: readyDotBlink 1.2s ease-in-out infinite;
        }
        .waiter-ready-pill-dot.is-calm {
          animation: none;
          opacity: 0.9;
        }
        @media (min-width: 901px) {
          #waiter-ready-ambient-banner.on-pos {
            left: calc((100vw - 380px) / 2) !important;
          }
        }
      `}</style>
    </div>
  );
}
