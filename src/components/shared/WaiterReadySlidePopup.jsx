import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { useOrderStore } from '../../stores/orderStore';
import { playNotificationTone, vibrateDevice } from '../../utils/soundNotifications';
import { Check, Utensils, X, ShoppingBag, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, Printer, User } from 'lucide-react';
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
 * Ultra-clean Ambient Food-Ready Pass Banner (Dynamic Island / Capsule Style)
 * 
 * Clean, organized, zero-clutter horizontal pill:
 * [ Icon ] [ Table G9  READY  < 1/5 ▾ > ]    [ v ] [ ✓ Mark Served ] [ ✕ ]
 *          [ 3 items · Mojito, Fries... ]
 * Tapping "1/5 ▾" expands the full multi-order Pass Queue when 2+ orders are ready.
 */
export default function WaiterReadySlidePopup() {
  const location = useLocation();
  const navigate = useNavigate();
  const isEligibleTab = location.pathname === '/tables' || location.pathname === '/pos';
  const isEditMode = location.search.includes('edit=true');
  const { restaurant, staffDoc } = useAuthStore();
  const activeOrders = useOrderStore(s => s.activeOrders);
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

  const [dismissedReadyMap, setDismissedReadyMap] = useState(() => {
    try {
      const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('kiwi_ready_dismissed_map') : null;
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [currentOrder, setCurrentOrder] = useState(null);
  const [isServing, setIsServing] = useState(false);
  const [servingOrderId, setServingOrderId] = useState(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [isCollapsedToNotif, setIsCollapsedToNotif] = useState(false);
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
            sessionStorage.setItem('kiwi_ready_dismissed_map', JSON.stringify(next));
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
        setIsCollapsedToNotif(false);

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
                icon: '/favicon.ico',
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

  // Auto-collapse banner into a compact top notification pill after 15s if untouched
  useEffect(() => {
    if (!currentOrder || isCollapsedToNotif || isExpanded || isQueueOpen || isServing) return;
    const timer = setTimeout(() => {
      setIsCollapsedToNotif(true);
    }, 15000);
    return () => clearTimeout(timer);
  }, [currentOrder, isCollapsedToNotif, isExpanded, isQueueOpen, isServing]);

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

  const handleSwitchNextOrder = useCallback((e) => {
    e?.stopPropagation();
    if (readyOrdersList.length <= 1) return;
    const currentIndex = readyOrdersList.findIndex(o => o.id === currentOrderIdRef.current);
    const nextIndex = (currentIndex + 1) % readyOrdersList.length;
    const next = readyOrdersList[nextIndex];
    currentOrderIdRef.current = next.id;
    setCurrentOrder(next);
    setIsServing(false);
  }, [readyOrdersList]);

  const handleSwitchPrevOrder = useCallback((e) => {
    e?.stopPropagation();
    if (readyOrdersList.length <= 1) return;
    const currentIndex = readyOrdersList.findIndex(o => o.id === currentOrderIdRef.current);
    const prevIndex = (currentIndex - 1 + readyOrdersList.length) % readyOrdersList.length;
    const prev = readyOrdersList[prevIndex];
    currentOrderIdRef.current = prev.id;
    setCurrentOrder(prev);
    setIsServing(false);
  }, [readyOrdersList]);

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
          sessionStorage.setItem('kiwi_ready_dismissed_map', JSON.stringify(next));
        }
      } catch { /* ignore */ }
      return next;
    });
    setCurrentOrder(null);
    setIsServing(false);
    setServingOrderId(null);
    setIsExpanded(false);
  }, []);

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
          sessionStorage.setItem('kiwi_ready_dismissed_map', JSON.stringify(next));
        }
      } catch { /* ignore */ }
      return next;
    });
    setCurrentOrder(null);
    setIsServing(false);
    setServingOrderId(null);
    setIsExpanded(false);
    setIsQueueOpen(false);
  }, [readyOrdersList]);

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

  const isTakeaway = currentOrder.type === 'takeaway' || currentOrder.type === 'delivery' || currentOrder.type === 'pickup';
  const isCurrentUnpaidTakeaway = isTakeaway && (!currentOrder.paymentMethod || String(currentOrder.paymentMethod).toLowerCase().includes('unpaid'));
  const openReadyOrdersForPayment = () => {
    setIsQueueOpen(false);
    setIsExpanded(false);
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
  const currentIndex = readyOrdersList.findIndex(o => o.id === currentOrder.id);
  const readyVisibleItems = currentOrder.status === 'ready'
    ? (currentOrder.items || [])
    : (currentOrder.items || []).filter(i => i.status === 'ready');
  const displayItemsList = readyVisibleItems.length > 0 ? readyVisibleItems : (currentOrder.items || []);
  const itemsCount = displayItemsList.reduce((sum, item) => sum + (item.qty || 1), 0);
  const itemsSummary = displayItemsList.map(i => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name}`).slice(0, 2).join(', ');
  const moreCount = Math.max(0, displayItemsList.length - 2);

  const shortOrderRef = currentOrder.id ? `#${String(currentOrder.id).slice(-4).toUpperCase()}` : '';
  const displayTitle = currentOrder.tableName
    ? `Table ${currentOrder.tableName}`
    : (currentOrder.token
      ? `Token #${currentOrder.token}`
      : (currentOrder.customerName ? `Takeaway · ${currentOrder.customerName}` : `Takeaway ${shortOrderRef}`));
  const currentWaiterName = currentOrder.assignedWaiterName || currentOrder.lastFoodReadyAlert?.waiterName || currentOrder.waiterName || currentOrder.serverName || null;

  const isOnPosRoute = location.pathname === '/pos';

  if (isCollapsedToNotif) {
    return (
      <div
        id="waiter-ready-ambient-banner"
        className={isOnPosRoute ? 'on-pos' : undefined}
        style={{
          position: 'fixed',
          top: 'calc(12px + env(safe-area-inset-top, 0px))',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 99999,
          height: 40,
          padding: '0 8px 0 14px',
          borderRadius: 9999,
          background: 'rgba(16, 19, 26, 0.94)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          border: isTakeaway
            ? '1px solid rgba(245, 158, 11, 0.45)'
            : '1px solid rgba(16, 185, 129, 0.45)',
          boxShadow: '0 8px 20px rgba(0, 0, 0, 0.4)',
          color: '#ffffff',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 13.5,
          fontWeight: 800,
          userSelect: 'none',
        }}
      >
        <button
          type="button"
          onClick={() => setIsCollapsedToNotif(false)}
          title="Tap to view ready orders"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            font: 'inherit',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: 0,
            cursor: 'pointer',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: isTakeaway ? '#fbbf24' : '#34d399',
            }}
          />
          <span>
            {readyOrdersList.length} Ready · {displayTitle}
            {currentWaiterName ? ` · ${currentWaiterName}` : ''}
          </span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleDismissAll();
          }}
          title="Clear ready notifications"
          aria-label="Clear ready notifications"
          style={{
            width: 24,
            height: 24,
            borderRadius: '50%',
            background: 'rgba(255, 255, 255, 0.12)',
            border: 'none',
            color: '#cbd5e1',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <X size={13} />
        </button>
      </div>
    );
  }

  return (
    <div
      id="waiter-ready-ambient-banner"
      className={isOnPosRoute ? 'on-pos' : undefined}
      style={{
        position: 'fixed',
        top: 'calc(12px + env(safe-area-inset-top, 0px))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 99999,
        maxWidth: 500,
        width: 'calc(100vw - 24px)',
        background: 'rgba(16, 19, 26, 0.94)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        borderRadius: 16,
        border: isTakeaway
          ? '1px solid rgba(245, 158, 11, 0.32)'
          : '1px solid rgba(16, 185, 129, 0.32)',
        boxShadow: '0 12px 28px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.06)',
        padding: '8px 12px',
        color: '#ffffff',
        fontFamily: 'var(--font-family)',
        animation: 'foodReadySlideDown 0.24s cubic-bezier(0.16, 1, 0.3, 1)',
        userSelect: 'none',
      }}
    >
      <div className="waiter-ready-inner">
        {/* Top Info Row (Desktop: left side; Mobile: top full row) */}
        <div className="waiter-ready-top-row">
          <div 
            onClick={() => handleSelectTableOnMap(currentOrder)}
            title={currentOrder.tableId ? "Click to highlight table on map" : undefined}
            className="waiter-ready-info-clickable"
            style={{ 
              display: 'flex', 
              alignItems: 'center', 
              gap: 11, 
              minWidth: 0, 
              flex: 1,
              cursor: currentOrder.tableId ? 'pointer' : 'default',
            }}
          >
            {/* Compact Minimal Icon */}
            <div style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              background: isTakeaway ? 'rgba(245, 158, 11, 0.2)' : 'rgba(16, 185, 129, 0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: isTakeaway ? '#fbbf24' : '#34d399',
              flexShrink: 0,
            }}>
              {isTakeaway ? <ShoppingBag size={16} /> : <Utensils size={16} />}
            </div>

            {/* Clean 2-Line Text Block (Guaranteed No Overlap) */}
            <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              {/* Row 1: Table Name + READY tag + Pager */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <span style={{ 
                  fontSize: 15, 
                  fontWeight: 800, 
                  color: '#ffffff', 
                  letterSpacing: '-0.2px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: 'min(170px, 42vw)',
                }}>
                  {displayTitle}
                </span>

                <span style={{
                  background: isTakeaway ? 'rgba(245, 158, 11, 0.22)' : 'rgba(16, 185, 129, 0.22)',
                  color: isTakeaway ? '#fbbf24' : '#34d399',
                  border: isTakeaway ? '1px solid rgba(245, 158, 11, 0.4)' : '1px solid rgba(16, 185, 129, 0.4)',
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '2px 6px',
                  borderRadius: 5,
                  letterSpacing: '0.04em',
                  lineHeight: 1.2,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}>
                  READY
                </span>

                {currentWaiterName && (
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    background: 'rgba(59, 130, 246, 0.2)',
                    color: '#93c5fd',
                    border: '1px solid rgba(59, 130, 246, 0.35)',
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 6px',
                    borderRadius: 5,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}>
                    <User size={10} />
                    <span>{currentWaiterName}</span>
                  </span>
                )}

                {/* Single Touch-Friendly Queue Pill (replaces tiny < 1/5 > arrows) */}
                {readyOrdersList.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsQueueOpen(prev => !prev);
                      setIsExpanded(false);
                    }}
                    title={`View all ${readyOrdersList.length} ready orders`}
                    aria-label={`View all ${readyOrdersList.length} ready orders`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      height: 28,
                      padding: '0 10px',
                      borderRadius: 14,
                      background: isQueueOpen ? 'rgba(16, 185, 129, 0.24)' : 'rgba(255, 255, 255, 0.12)',
                      border: isQueueOpen ? '1px solid rgba(16, 185, 129, 0.5)' : '1px solid rgba(255, 255, 255, 0.16)',
                      fontSize: 11.5,
                      fontWeight: 800,
                      color: isQueueOpen ? '#6ee7b7' : '#e2e8f0',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                      cursor: 'pointer',
                      touchAction: 'manipulation',
                    }}
                  >
                    <span>{currentIndex + 1}/{readyOrdersList.length}</span>
                    {isQueueOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                )}
              </div>

              {/* Row 2: Subtitle Items Preview */}
              <div style={{ 
                fontSize: 12, 
                color: '#94a3b8', 
                fontWeight: 500,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                lineHeight: 1.35,
                marginTop: 2,
                maxWidth: 'min(240px, 55vw)',
              }}>
                <span style={{ color: '#e2e8f0', fontWeight: 600 }}>{itemsCount} item{itemsCount !== 1 ? 's' : ''}</span>
                {itemsSummary && ` · ${itemsSummary}`}
                {moreCount > 0 && ` +${moreCount}`}
              </div>
            </div>
          </div>

          {/* Mobile Utility Icons (Expand + Dismiss) */}
          <div className="waiter-ready-mobile-tools">
            {(currentOrder.items || []).length > 0 && (
              <button
                type="button"
                onClick={() => {
                setIsQueueOpen(false);
                setIsExpanded(prev => !prev);
              }}
                title={isExpanded ? "Collapse items" : "View items"}
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: isExpanded ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.08)',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  color: isExpanded ? '#ffffff' : '#cbd5e1',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  touchAction: 'manipulation',
                }}
              >
                {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
            )}

            <button
              type="button"
              onClick={() => handleDismiss(currentOrder.id)}
              title="Dismiss notification"
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                background: 'rgba(255, 255, 255, 0.08)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#94a3b8',
                cursor: 'pointer',
                touchAction: 'manipulation',
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Action Buttons (Desktop: right inline cluster; Mobile: bottom row) */}
        <div className="waiter-ready-actions">
          {/* Desktop-only: Expand toggle */}
          {(currentOrder.items || []).length > 0 && (
            <button
              type="button"
              onClick={() => {
                setIsQueueOpen(false);
                setIsExpanded(prev => !prev);
              }}
              className="waiter-ready-desktop-only"
              title={isExpanded ? "Collapse items" : "View items"}
              style={{
                width: 38,
                height: 38,
                borderRadius: '50%',
                background: isExpanded ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.08)',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                color: isExpanded ? '#ffffff' : '#cbd5e1',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'all 0.15s ease',
              }}
            >
              {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
          )}

          {/* Primary Action Button: "Mark Served", "Hand Over", or "Collect ₹..." for unpaid Takeaway */}
          <button
            type="button"
            onClick={() => {
              if (isCurrentUnpaidTakeaway) {
                openReadyOrdersForPayment();
              } else {
                handleMarkServed(currentOrder);
              }
            }}
            disabled={isServing}
            id="food-ready-serve-btn"
            className="waiter-ready-serve-btn"
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 18,
              background: isCurrentUnpaidTakeaway ? '#2563eb' : (isTakeaway ? '#d97706' : '#059669'),
              border: 'none',
              color: '#ffffff',
              fontSize: 12.5,
              fontWeight: 800,
              cursor: isServing ? 'default' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              transition: 'none',
              whiteSpace: 'nowrap',
              touchAction: 'manipulation',
            }}
          >
            {isServing ? (
              <span style={{ fontSize: 12 }}>Serving...</span>
            ) : isCurrentUnpaidTakeaway ? (
              <span>
                {Number(currentOrder.total) > 0
                  ? `Collect ${formatCurrency(currentOrder.total, restaurant?.currency || 'INR')}`
                  : 'Collect & Hand Over'}
              </span>
            ) : (
              <>
                <Check size={16} strokeWidth={2.8} />
                <span>{isTakeaway ? 'Hand Over' : 'Mark Served'}</span>
              </>
            )}
          </button>

          {/* Desktop-only: Dismiss Button */}
          <button
            type="button"
            onClick={() => handleDismiss(currentOrder.id)}
            className="waiter-ready-desktop-only"
            title="Dismiss notification"
            style={{
              width: 38,
              height: 38,
              borderRadius: '50%',
              background: 'rgba(255, 255, 255, 0.08)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#94a3b8',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
              touchAction: 'manipulation',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* ── Multi-Order Pass Queue Drawer (when 2+ orders are ready) ── */}
        {isQueueOpen && readyOrdersList.length > 1 && (
          <div className="waiter-ready-tray-wrap" role="region" aria-label="Ready orders queue">
            <div style={{
              background: 'rgba(0, 0, 0, 0.42)',
              borderRadius: 12,
              padding: '6px',
              maxHeight: 220,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}>
              {readyOrdersList.map((ord) => {
                const ordTakeaway = ord.type === 'takeaway' || ord.type === 'delivery' || ord.type === 'pickup';
                const ordShortRef = ord.id ? `#${String(ord.id).slice(-4).toUpperCase()}` : '';
                const ordTitle = ord.tableName
                  ? `Table ${ord.tableName}`
                  : (ord.token
                    ? `Token #${ord.token}`
                    : (ord.customerName ? `Takeaway · ${ord.customerName}` : `Takeaway ${ordShortRef}`));
                const ordUnpaid = !ord.paymentMethod || String(ord.paymentMethod).toLowerCase().includes('unpaid');
                const ordCount = (ord.items || []).reduce((s, it) => s + (it.qty || 1), 0);
                const ordSummary = (ord.items || []).map(it => `${it.qty > 1 ? `${it.qty}× ` : ''}${it.name}`).slice(0, 2).join(', ');
                const isSelected = ord.id === currentOrder.id;
                const wait = getElapsedWaitInfo(ord);
                const isRowServing = isServing && servingOrderId === ord.id;

                return (
                  <div
                    key={ord.id}
                    onClick={() => {
                      currentOrderIdRef.current = ord.id;
                      setCurrentOrder(ord);
                      setIsQueueOpen(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      minHeight: 52,
                      padding: '9px 10px',
                      borderRadius: 10,
                      background: isSelected ? 'rgba(16, 185, 129, 0.14)' : 'rgba(255, 255, 255, 0.04)',
                      border: isSelected ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(255, 255, 255, 0.06)',
                      cursor: 'pointer',
                      touchAction: 'manipulation',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                      <span style={{
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        background: ordTakeaway ? 'rgba(245, 158, 11, 0.2)' : 'rgba(16, 185, 129, 0.2)',
                        color: ordTakeaway ? '#fbbf24' : '#34d399',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}>
                        {ordTakeaway ? <ShoppingBag size={12} /> : <Utensils size={12} />}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12.5, fontWeight: 800, color: '#ffffff' }}>{ordTitle}</span>
                          {(ord.assignedWaiterName || ord.lastFoodReadyAlert?.waiterName || ord.waiterName) && (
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
                              {ord.assignedWaiterName || ord.lastFoodReadyAlert?.waiterName || ord.waiterName}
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
                        <div style={{ fontSize: 11, color: '#94a3b8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {ordCount} item{ordCount !== 1 ? 's' : ''}{ordSummary ? ` · ${ordSummary}` : ''}
                        </div>
                      </div>
                    </div>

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
                        height: 36,
                        padding: '0 14px',
                        borderRadius: 18,
                        border: 'none',
                        background: (ordTakeaway && ordUnpaid) ? '#2563eb' : (ordTakeaway ? '#d97706' : '#059669'),
                        color: '#ffffff',
                        fontSize: 12,
                        fontWeight: 800,
                        cursor: isServing ? 'default' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        flexShrink: 0,
                        touchAction: 'manipulation',
                      }}
                    >
                      {!(ordTakeaway && ordUnpaid) && <Check size={13} strokeWidth={3} />}
                      <span>
                        {isRowServing
                          ? '...'
                          : (ordTakeaway && ordUnpaid)
                            ? (Number(ord.total) > 0 ? `Collect ${formatCurrency(ord.total, restaurant?.currency || 'INR')}` : 'Collect')
                            : (ordTakeaway ? 'Hand Over' : 'Served')}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, padding: '0 4px', gap: 8 }}>
              <button
                type="button"
                onClick={handleDismissAll}
                style={{
                  height: 36,
                  padding: '0 12px',
                  borderRadius: 18,
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  color: '#cbd5e1',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  touchAction: 'manipulation',
                }}
              >
                Dismiss All
              </button>
              <button
                type="button"
                disabled={isServing}
                onClick={handleServeAll}
                style={{
                  height: 36,
                  padding: '0 16px',
                  borderRadius: 18,
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  background: 'rgba(16, 185, 129, 0.2)',
                  color: '#6ee7b7',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: isServing ? 'default' : 'pointer',
                  touchAction: 'manipulation',
                }}
              >
                {readyOrdersList.every(o => o.type === 'takeaway' || o.type === 'delivery' || o.type === 'pickup')
                  ? `Hand Over All (${readyOrdersList.length})`
                  : `Serve All (${readyOrdersList.length})`}
              </button>
            </div>
          </div>
        )}

        {/* ── Expandable Quick Peek Items Tray ── */}
        {isExpanded && !isQueueOpen && (
          <div className="waiter-ready-tray-wrap">
            <div style={{
              background: 'rgba(0, 0, 0, 0.4)',
              borderRadius: 12,
              padding: '7px 10px',
              maxHeight: 110,
              overflowY: 'auto',
            }}>
              {(currentOrder.items || []).map((item, idx) => (
                <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: '#f1f5f9', padding: '2.5px 0' }}>
                  <span style={{
                    background: isTakeaway ? '#f59e0b' : '#10b981',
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
                  {item.selectedModifiers && item.selectedModifiers.length > 0 && (
                    <span style={{ fontSize: 10, color: '#38bdf8' }}>
                      +{item.selectedModifiers.length} mod
                    </span>
                  )}
                </div>
              ))}
            </div>

            {/* Footer attribution + secondary Bill print */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, fontSize: 11, color: '#94a3b8', padding: '0 4px' }}>
              <span>
                {currentOrder.assignedWaiterName
                  ? `Server: ${currentOrder.assignedWaiterName}`
                  : (currentOrder.staffName ? `Punched by: ${currentOrder.staffName}` : (isTakeaway ? 'Takeaway Counter' : 'Open Floor'))}
                {currentOrder.token ? ` · Token #${currentOrder.token}` : ''}
              </span>
              <button
                type="button"
                onClick={(e) => handlePrintReceipt(currentOrder, e)}
                style={{
                  height: 28,
                  padding: '0 10px',
                  borderRadius: 14,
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
                <Printer size={12} />
                <span>Print Bill</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Animations & Responsive Styles */}
      <style>{`
        @keyframes foodReadySlideUp {
          from {
            transform: translate(-50%, 20px) scale(0.97);
            opacity: 0;
          }
          to {
            transform: translate(-50%, 0) scale(1);
            opacity: 1;
          }
        }
        @media (min-width: 901px) {
          #waiter-ready-ambient-banner.on-pos {
            left: calc((100vw - 380px) / 2) !important;
            max-width: min(460px, calc(100vw - 420px)) !important;
          }
        }

        .waiter-ready-inner {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          width: 100%;
        }

        .waiter-ready-top-row {
          display: flex;
          align-items: center;
          gap: 12px;
          min-width: 0;
          flex: 1;
          order: 1;
        }

        .waiter-ready-mobile-tools {
          display: none;
        }

        .waiter-ready-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
          order: 2;
        }

        .waiter-ready-tray-wrap {
          width: 100%;
          order: 3;
          margin-top: 8px;
          padding-top: 8px;
          border-top: 1px solid rgba(255, 255, 255, 0.08);
          animation: fadeIn 0.2s ease;
        }

        /* Mobile Responsive Breakpoint (<= 580px) */
        @media (max-width: 580px) {
          .waiter-ready-top-row {
            width: 100%;
            flex: none;
            justify-content: space-between;
            gap: 10px;
          }

          .waiter-ready-mobile-tools {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
          }

          .waiter-ready-desktop-only {
            display: none !important;
          }

          .waiter-ready-tray-wrap {
            order: 2;
            margin-top: 6px;
            margin-bottom: 4px;
          }

          .waiter-ready-actions {
            width: 100%;
            order: 3;
            gap: 8px;
            margin-top: 2px;
          }

          .waiter-ready-bill-btn {
            flex: 1 !important;
            justify-content: center !important;
            height: 40px !important;
          }

          .waiter-ready-serve-btn {
            flex: 1.8 !important;
            justify-content: center !important;
            height: 40px !important;
          }
        }
      `}</style>
    </div>
  );
}
