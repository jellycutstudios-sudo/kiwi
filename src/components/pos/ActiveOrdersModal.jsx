import { useState, useMemo, useEffect, useRef } from 'react';
import { useOrderStore } from '../../stores/orderStore';
import { useMenuStore } from '../../stores/menuStore';
import { useAuthStore } from '../../stores/authStore';
import { useOfflineQueueStore } from '../../stores/offlineQueueStore';
import { useTableStore } from '../../stores/tableStore';
import { useSandboxStore } from '../../stores/sandboxStore';
import { formatCurrency } from '../../utils/formatCurrency';
import { getOrderSplitBreakdown } from '../../utils/paymentBreakdown';
import SlidingTabPill from '../shared/SlidingTabPill';
import { printReceipt } from '../../utils/print';
import { splitItemModifiersForBill, calculateBillSummary } from '../../utils/taxUtils';
import { sendWhatsAppReceipt } from '../../services/whatsappService';
import { getOrderElapsedSeconds, getOrderTimestampMs, formatElapsedMinutes, isAfterTransactionReset, getBusinessDayRange } from '../../utils/timezoneUtils';
import { collection, query, where, getDocs, orderBy, limit, doc, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { 
  X, ArrowLeft, Printer, Check, ShoppingBag, Utensils, Clock, Zap, Search,
  Edit2, Bell, FileText, Globe, CreditCard, CheckCircle2, XCircle,
  ChevronDown, ChevronUp, LayoutList, LayoutGrid, Columns2, MessageCircle, AlertTriangle, AlertCircle, Armchair,
  Bike, MapPin, Phone, ChefHat, Trash2, Plus, Smartphone, Split, Tag, HeartHandshake, GitMerge, ArrowLeftRight,
  ArrowUpDown, MoreHorizontal
} from 'lucide-react';
import toast from 'react-hot-toast';

const HISTORY_CACHE_TTL_MS = 90 * 1000;
const activeOrdersHistoryCache = new Map();

export const isOrderUnpaid = (order) => {
  if (!order) return false;
  if (order.paid === true) return false;
  if (order.isComplimentary) return false;
  if (order.isPrivateSale === true) return false;
  const pm = String(order.paymentMethod || '').toLowerCase().trim();
  if (!pm || pm === 'unpaid' || pm.includes('unpaid')) return true;
  return false;
};

export const isOrderPaid = (order) => !isOrderUnpaid(order);

/**
 * Safely resolves the best unix-ms timestamp from an order across preferred fields.
 * Skips corrupt objects (e.g. unresolved serverTimestamp sentinels) so Date(null) -> 05:30 never happens.
 */
export const resolveOrderTimestampMs = (order, preferredFields = ['paidAt', 'updatedAt', 'createdAt']) => {
  if (!order) return null;
  for (const field of preferredFields) {
    const ms = getOrderTimestampMs(order[field]);
    if (ms && ms > 0) return ms;
  }
  return getOrderTimestampMs(order);
};

export const formatOrderTimestamp = (order, preferredFields = ['paidAt', 'updatedAt', 'createdAt'], { includeDate = false } = {}) => {
  const ms = resolveOrderTimestampMs(order, preferredFields);
  if (!ms || ms <= 0) return '—';
  const d = new Date(ms);
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (!includeDate) return timeStr;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (ms >= startOfToday.getTime()) return timeStr;
  const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr}, ${timeStr}`;
};

const renderOrderItemRows = (items, currency, { compact = false, showItemStatus = false } = {}) => {
  const consolidated = [];
  (items || []).forEach((item) => {
    const modKey = JSON.stringify(item.selectedModifiers ?? []);
    const statusKey = showItemStatus ? (item.status || 'pending') : '';
    const isHeld = item.prepState === 'hold';
    const key = `${item.id || item.name}__${Number(item.price) || 0}__${modKey}__${item.itemNote || ''}__${Boolean(item.isTakeaway)}__${Boolean(item.skipKitchen)}__${isHeld}__${item.mergedFromLabel || ''}__${statusKey}`;
    const existing = consolidated.find(c => c._key === key);
    const qty = Number(item.qty) || 1;
    if (existing) {
      existing.qty += qty;
    } else {
      consolidated.push({ ...item, qty, _key: key });
    }
  });

  return consolidated.map((item, idx) => {
    const { qtyNum, baseLineAmount, addons, displayName } = splitItemModifiersForBill(item);
    const label = displayName || item.name;
    const parcelTag = item.mergedFromLabel || (item.isTakeaway ? 'Parcel' : '');
    const counterTag = item.skipKitchen ? 'Counter' : '';
    const isItemHeld = !item.skipKitchen && item.prepState === 'hold';
    const isItemReady = showItemStatus && !item.skipKitchen && !isItemHeld && item.status === 'ready';
    const isItemServed = showItemStatus && !item.skipKitchen && !isItemHeld && item.status === 'served';
    return (
      <div
        key={idx}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          paddingBottom: compact ? 0 : 8,
          borderBottom: compact ? 'none' : '1px solid var(--color-separator)',
          ...(isItemReady && !compact ? {
            background: 'rgba(16, 185, 129, 0.08)',
            margin: '0 -8px',
            padding: '6px 8px',
            borderRadius: 8,
            borderBottom: '1px solid rgba(16, 185, 129, 0.22)'
          } : {})
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          {compact ? (
            <span style={{ fontSize: 11.5, color: 'var(--color-label)' }}>
              <strong style={{ color: 'var(--color-label)' }}>{qtyNum}×</strong> {label}
              {isItemReady && (
                <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 800, padding: '1px 5px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.16)', color: '#059669' }}>
                  ✓ Ready
                </span>
              )}
              {isItemServed && (
                <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'rgba(100, 116, 139, 0.14)', color: 'var(--text-2)' }}>
                  Served
                </span>
              )}
              {isItemHeld && (
                <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.16)', color: '#b45309' }}>
                  Hold
                </span>
              )}
              {parcelTag && (
                <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.14)', color: '#d97706' }}>
                  {parcelTag}
                </span>
              )}
              {counterTag && (
                <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'rgba(14, 165, 233, 0.14)', color: '#0284c7' }}>
                  {counterTag}
                </span>
              )}
            </span>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
              <span style={{ minWidth: 22, height: 22, borderRadius: 6, background: isItemReady ? 'rgba(16, 185, 129, 0.18)' : 'var(--color-fill)', color: isItemReady ? '#059669' : 'var(--color-label)', fontSize: 11.5, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                {qtyNum}
              </span>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label)' }}>{label}</span>
              {isItemReady && (
                <span style={{ fontSize: 10, fontWeight: 800, padding: '1px 7px', borderRadius: 999, background: 'rgba(16, 185, 129, 0.16)', color: '#059669', border: '1px solid rgba(16, 185, 129, 0.35)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Check size={10} strokeWidth={3} /> Ready
                </span>
              )}
              {isItemServed && (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'rgba(100, 116, 139, 0.14)', color: 'var(--text-2)', border: '1px solid rgba(100, 116, 139, 0.25)' }}>
                  Served
                </span>
              )}
              {isItemHeld && (
                <span style={{ fontSize: 10, fontWeight: 750, padding: '1px 6px', borderRadius: 999, background: 'rgba(245, 158, 11, 0.16)', color: '#b45309', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
                  Hold · Not Sent
                </span>
              )}
              {parcelTag && (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'rgba(245, 158, 11, 0.14)', color: '#d97706', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                  {parcelTag}
                </span>
              )}
              {counterTag && (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'rgba(14, 165, 233, 0.14)', color: '#0284c7', border: '1px solid rgba(14, 165, 233, 0.3)' }}>
                  {counterTag} · No KOT
                </span>
              )}
            </div>
          )}
          <span style={{ fontSize: compact ? 11.5 : 13, fontWeight: 750, color: compact ? 'var(--color-label-secondary)' : 'var(--color-label)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
            {formatCurrency(baseLineAmount, currency)}
          </span>
        </div>

        {addons.map((a, aIdx) => (
          <div
            key={aIdx}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              paddingLeft: compact ? 16 : 30,
              fontSize: compact ? 11 : 11.5,
              color: 'var(--text-muted)'
            }}
          >
            <span>+ {a.name}</span>
            {a.lineAmount > 0 && (
              <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)', fontWeight: 600 }}>
                +{formatCurrency(a.lineAmount, currency)}
              </span>
            )}
          </div>
        ))}

        {item.itemNote && (
          <div style={{ paddingLeft: compact ? 16 : 30, fontSize: 11, color: 'var(--color-orange, #d97706)', fontWeight: 600 }}>
            Note: {item.itemNote}
          </div>
        )}
      </div>
    );
  });
};

const renderSplitBreakdownBlock = (splitBreakdown, currency) => {
  if (!splitBreakdown || !splitBreakdown.legs?.length) return null;
  return (
    <div
      data-testid="split-payment-breakdown"
      style={{
        marginTop: 6,
        paddingTop: 8,
        borderTop: '1px dashed var(--color-separator)',
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
        <span>Split Breakdown</span>
        <span>{splitBreakdown.legs.length} {splitBreakdown.legs.length === 1 ? 'payment' : 'payments'}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {splitBreakdown.legs.map((leg) => (
          <div
            key={`${leg.key}-${leg.index}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 13,
              padding: '4px 8px',
              borderRadius: 7,
              background: leg.bg,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 750, color: 'var(--color-label)' }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: leg.color, flexShrink: 0 }} />
              {leg.displayLabel}
            </span>
            <span style={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: 'var(--color-label)' }}>
              {formatCurrency(leg.amount, currency)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const HISTORY_RANGES = [
  { key: 'today', label: 'Today', summary: 'today' },
  { key: 'yesterday', label: 'Yesterday', summary: 'yesterday' },
  { key: '7d', label: '7D', summary: 'last 7 days' },
  { key: '30d', label: '30D', summary: 'last 30 days' },
];

export const classifyOrderChannel = (order) => {
  const hasTable = Boolean(order?.tableId || order?.tableName);
  const isOnline = order?.type === 'online' || Boolean(order?.source);
  const isDelivery = order?.type === 'delivery' || order?.orderType === 'delivery';
  const isTakeaway = order?.type === 'takeaway' || order?.type === 'pickup' || (isOnline && order?.orderType === 'takeaway');
  const isDineIn = order?.type === 'dine-in';
  const needsApproval = isOnline && order?.status === 'pending';
  return { isOnline, isDelivery, isTakeaway, isDineIn, hasTable, needsApproval };
};

export default function ActiveOrdersModal({
  isOpen,
  onClose,
  onOpenPOS,
  onOpenTables,
  restaurant,
  currency = '₹',
  staffName = 'Cashier',
  onLoadOrderToCart,
  onOpenPayment,
  initialFilter = 'all'
}) {
  const activeOrders = useOrderStore(s => s.activeOrders);
  const staffDoc = useAuthStore(s => s.staffDoc);
  const isFloorStaff = ['waiter', 'server', 'runner', 'captain'].includes(staffDoc?.role);
  const settledOrderOverrides = useOrderStore(s => s.settledOrderOverrides);
  const updateOrderStatus = useOrderStore(s => s.updateOrderStatus);
  const settleOrder = useOrderStore(s => s.settleOrder);
  const markBillPrinted = useOrderStore(s => s.markBillPrinted);
  const offlineQueue = useOfflineQueueStore(s => s.queue);
  const tables = useTableStore(s => s.tables);
  const sandboxEnabled = useSandboxStore(s => s.enabled);
  const sandboxOrdersByRest = useSandboxStore(s => s.ordersByRestaurant);
  const [activeTableMenuOrderId, setActiveTableMenuOrderId] = useState(null);
  const [movingTableId, setMovingTableId] = useState(null);
  const [mergePickerState, setMergePickerState] = useState(null); // { sourceOrderId, primaryOrderId, targetOrderId }
  const [mergingOrders, setMergingOrders] = useState(false);

  // Primary navigation: 'open' | 'cooking' | 'completed' | 'voids'
  const [activeTab, setActiveTab] = useState('open');
  const ordersTabsRef = useRef(null);
  const ordersRangeRef = useRef(null);
  const hasAppliedSmartDefaultRef = useRef(false);
  // View mode in Open Orders: 'split' (Master-Detail Reference Hub) | 'table' | 'cards'
  const [viewMode, setViewModeState] = useState(() => {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('kiwi_orders_view_mode') : null;
      return saved === 'split' || saved === 'table' || saved === 'cards' ? saved : 'split';
    } catch {
      return 'split';
    }
  });
  const setViewMode = (mode) => {
    setViewModeState(mode);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('kiwi_orders_view_mode', mode);
      }
    } catch { /* ignore */ }
  };
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [confirmVoidId, setConfirmVoidId] = useState(null);
  const [filterType, setFilterType] = useState(initialFilter);
  const [sortMode, setSortModeState] = useState(() => {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('kiwi_orders_sort_mode') : null;
      return ['oldest', 'newest', 'ready', 'amount'].includes(saved) ? saved : 'oldest';
    } catch {
      return 'oldest';
    }
  });
  const setSortMode = (mode) => {
    setSortModeState(mode);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('kiwi_orders_sort_mode', mode);
      }
    } catch { /* ignore */ }
  };
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [settlingId, setSettlingId] = useState(null);
  const settlingLockRef = useRef(false);
  const [inlineTool, setInlineTool] = useState(null); // null | 'discount' | 'tip' | 'split'
  const [inlineDiscMode, setInlineDiscMode] = useState('percent');
  const [inlineDiscInput, setInlineDiscInput] = useState('');
  const [inlineTipMode, setInlineTipMode] = useState('fixed');
  const [inlineTipInput, setInlineTipInput] = useState('');
  const [splitSubMode, setSplitSubMode] = useState('mixed'); // 'mixed' | 'equal'
  const [splitActiveLeg, setSplitActiveLeg] = useState('cash'); // 'cash' | 'upi' | 'card'
  const [splitCashInput, setSplitCashInput] = useState('');
  const [splitUpiInput, setSplitUpiInput] = useState('');
  const [splitCardInput, setSplitCardInput] = useState('');
  const [equalGuestCount, setEqualGuestCount] = useState(2);
  const [equalGuestMethods, setEqualGuestMethods] = useState(['cash', 'upi', 'card', 'cash']);
  const [expandedOrderIds, setExpandedOrderIds] = useState(new Set());
  const [layoutCols, setLayoutCols] = useState('2');
  const [autoPrintOnSettle, setAutoPrintOnSettle] = useState(() => {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem('kiwi_orders_autoprint') !== 'false' : true;
    } catch {
      return true;
    }
  });

  const toggleAutoPrintOnSettle = () => {
    setAutoPrintOnSettle(prev => {
      const next = !prev;
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('kiwi_orders_autoprint', String(next));
      } catch {}
      return next;
    });
  };

  // History orders for Completed & Voids tabs
  const [historyOrders, setHistoryOrders] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyRange, setHistoryRange] = useState('today'); // 'today' | 'yesterday' | '7d' | '30d'
  const [now, setNow] = useState(() => Date.now());
  // Track order IDs seen in live activeOrders during this modal session so stale historyOrders
  // cannot resurrect an order that was settled or voided on another terminal.
  const seenActiveIdsRef = useRef(new Set());

  useEffect(() => {
    if (!isOpen) {
      seenActiveIdsRef.current = new Set();
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    (activeOrders || []).forEach(o => {
      if (o?.id) seenActiveIdsRef.current.add(o.id);
    });
  }, [isOpen, activeOrders]);

  const toggleOrderExpand = (orderId) => {
    setExpandedOrderIds(prev => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  useEffect(() => {
    if (isOpen) {
      setFilterType(initialFilter);
    }
    useOrderStore.getState().setActiveOrdersModalOpen?.(Boolean(isOpen));
    return () => {
      if (isOpen) useOrderStore.getState().setActiveOrdersModalOpen?.(false);
    };
  }, [isOpen, initialFilter]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Fetch recent orders (strictly isolated to local sandbox store while Sandbox Mode is active)
  useEffect(() => {
    if (!isOpen || !restaurant?.id) return;

    if (sandboxEnabled) {
      setHistoryOrders(sandboxOrdersByRest[restaurant.id] || []);
      setHistoryLoading(false);
      return;
    }

    const cacheKey = `${restaurant.id}:${historyRange}:${restaurant?.transactionResetAt || ''}`;
    const cached = activeOrdersHistoryCache.get(cacheKey);
    if (cached) {
      setHistoryOrders(cached.docs);
      if ((Date.now() - cached.fetchedAt) < HISTORY_CACHE_TTL_MS) {
        setHistoryLoading(false);
        return;
      }
    }

    const fetchLimit = historyRange === 'today' ? 250 : (historyRange === 'yesterday' ? 400 : 800);
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'orders'),
      orderBy('updatedAt', 'desc'),
      limit(fetchLimit)
    );

    if (!cached) setHistoryLoading(true);
    getDocs(q).then(snap => {
      const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      activeOrdersHistoryCache.set(cacheKey, { fetchedAt: Date.now(), docs });
      setHistoryOrders(docs);
    }).catch(err => {
      console.warn('[ActiveOrdersModal] Failed to fetch history orders:', err);
    }).finally(() => {
      setHistoryLoading(false);
    });
  }, [isOpen, restaurant?.id, restaurant?.transactionResetAt, historyRange, sandboxEnabled, sandboxOrdersByRest]);

  // Combine Firestore history + offline-queued orders with durable local settlement overrides
  const allCombinedHistoryOrders = useMemo(() => {
    const overrides = settledOrderOverrides || {};
    const byId = new Map();
    (historyOrders || []).forEach(o => {
      if (!o?.id) return;
      if (!isAfterTransactionReset(o, restaurant)) return;
      const merged = overrides[o.id] ? { ...o, ...overrides[o.id] } : o;
      byId.set(o.id, merged);
    });

    (offlineQueue || []).forEach(o => {
      if (!o?.id) return;
      if (restaurant?.id && o.restaurantId && o.restaurantId !== restaurant.id) return;
      const base = overrides[o.id] ? { ...o, ...overrides[o.id] } : o;
      const existing = byId.get(o.id);
      if (!existing) {
        byId.set(o.id, {
          ...base,
          createdAt: getOrderTimestampMs(base.createdAt) ? base.createdAt : (base.offlineQueuedAt || new Date().toISOString())
        });
      } else if (base.paid === true || base.status === 'billed' || base.status === 'cancelled') {
        byId.set(o.id, { ...existing, ...base });
      }
    });

    return Array.from(byId.values()).sort(
      (a, b) => (resolveOrderTimestampMs(b, ['paidAt', 'updatedAt', 'createdAt']) || 0) - (resolveOrderTimestampMs(a, ['paidAt', 'updatedAt', 'createdAt']) || 0)
    );
  }, [historyOrders, offlineQueue, restaurant?.id, settledOrderOverrides]);

  // Strict Today slice using restaurant business-day cutoff (keeps Open Orders orphan safeguard scoped to current shift)
  const businessDayCutoffHour = restaurant?.businessDayCutoffHour ?? restaurant?.settings?.businessDayCutoffHour ?? 4;
  const todayHistoryOrders = useMemo(() => {
    const { startMs } = getBusinessDayRange(businessDayCutoffHour, 0);
    return allCombinedHistoryOrders.filter(o => {
      const ts = resolveOrderTimestampMs(o, ['paidAt', 'cancelledAt', 'updatedAt', 'createdAt']);
      return !ts || ts >= startMs;
    });
  }, [allCombinedHistoryOrders, businessDayCutoffHour]);

  // Range-filtered slice for Paid Bills & Voids (Today · Yesterday · 7D · 30D)
  const mergedHistoryOrders = useMemo(() => {
    const todayRange = getBusinessDayRange(businessDayCutoffHour, 0);
    let minMs = todayRange.startMs;
    let maxMs = Infinity;
    if (historyRange === 'yesterday') {
      const ydayRange = getBusinessDayRange(businessDayCutoffHour, -1);
      minMs = ydayRange.startMs;
      maxMs = ydayRange.endMs;
    } else if (historyRange === '7d') {
      minMs = getBusinessDayRange(businessDayCutoffHour, -6).startMs;
    } else if (historyRange === '30d') {
      minMs = getBusinessDayRange(businessDayCutoffHour, -29).startMs;
    }

    return allCombinedHistoryOrders.filter(o => {
      const ts = resolveOrderTimestampMs(o, ['paidAt', 'cancelledAt', 'updatedAt', 'createdAt']);
      if (!ts) return historyRange === 'today';
      return ts >= minMs && ts < maxMs;
    });
  }, [allCombinedHistoryOrders, historyRange, businessDayCutoffHour]);

  // 1. Running Open Orders (All unpaid/active checks + Ready handover checks; excludes early-paid in-kitchen orders already in Paid tab)
  const runningOrders = useMemo(() => {
    const isOrphanGhostOrder = (o) => {
      if (!o) return true;
      const itemCount = Array.isArray(o.items) ? o.items.length : 0;
      const totalAmt = Number(o.total || 0);
      return (
        itemCount === 0 &&
        totalAmt <= 0 &&
        !o.tableId &&
        !o.tableName &&
        !o.type &&
        !o.orderType &&
        !o.token &&
        !o.source
      );
    };
    const overrides = settledOrderOverrides || {};
    const mergedSourceIds = new Set();
    (activeOrders || []).forEach(o => {
      if (Array.isArray(o?.mergedFromOrderIds)) {
        o.mergedFromOrderIds.forEach(id => { if (id) mergedSourceIds.add(id); });
      }
    });
    const active = (activeOrders || [])
      .map(o => overrides[o.id] ? { ...o, ...overrides[o.id] } : o)
      .filter(o => {
        if (isOrphanGhostOrder(o)) return false;
        if (mergedSourceIds.has(o.id)) return false;
        if (['cancelled', 'void', 'billed', 'merged'].includes(o.status)) return false;
        if (o.status === 'completed' && isOrderPaid(o)) return false;
        // Early-paid Counter/Takeaway/Delivery orders still cooking stay in KDS & Cooking filter — only reappear in Open once Kitchen marks Ready
        if (isOrderPaid(o) && !o.tableId && ['pending', 'preparing'].includes(o.status)) {
          return false;
        }
        return true;
      });

    // Safeguard: pull in any truly unpaid checks from today's history so no unpaid check is ever orphaned
    // Exclude IDs that were previously in activeOrders during this session (removed by live onSnapshot)
    const activeIds = new Set((activeOrders || []).map(a => a?.id).filter(Boolean));
    const historyUnpaid = todayHistoryOrders.filter(o =>
      !isOrphanGhostOrder(o) &&
      !mergedSourceIds.has(o.id) &&
      isOrderUnpaid(o) &&
      !o.autoArchived &&
      o.status !== 'cancelled' &&
      o.status !== 'void' &&
      o.status !== 'billed' &&
      o.status !== 'merged' &&
      !activeIds.has(o.id) &&
      !seenActiveIdsRef.current.has(o.id)
    );

    return [...active, ...historyUnpaid];
  }, [activeOrders, todayHistoryOrders, settledOrderOverrides]);

  // 2. Paid Bills today (ONLY genuinely paid & settled customer bills)
  const completedOrders = useMemo(() => {
    return mergedHistoryOrders.filter(o => 
      isOrderPaid(o) &&
      o.status !== 'cancelled' && 
      o.status !== 'void' &&
      o.status !== 'merged'
    );
  }, [mergedHistoryOrders]);

  // 3. Voids / Cancelled orders today
  const voidOrders = useMemo(() => {
    return mergedHistoryOrders.filter(o => o.status === 'cancelled' || o.status === 'void');
  }, [mergedHistoryOrders]);

  const readyCount = useMemo(() => {
    return runningOrders.filter(o => o.status === 'ready').length;
  }, [runningOrders]);

  const cookingPaidOrders = useMemo(() => {
    const overrides = settledOrderOverrides || {};
    return (activeOrders || [])
      .map(o => (overrides[o.id] ? { ...o, ...overrides[o.id] } : o))
      .filter(o => isOrderPaid(o) && !o.tableId && ['pending', 'preparing'].includes(o.status));
  }, [activeOrders, settledOrderOverrides]);

  const cookingCount = cookingPaidOrders.length;

  useEffect(() => {
    if (!isOpen) {
      hasAppliedSmartDefaultRef.current = false;
      return;
    }
    if (!hasAppliedSmartDefaultRef.current) {
      hasAppliedSmartDefaultRef.current = true;
      if ((!initialFilter || initialFilter === 'all') && runningOrders.length === 0 && cookingCount > 0) {
        setActiveTab('cooking');
      } else {
        setActiveTab('open');
      }
    }
  }, [isOpen, initialFilter, runningOrders.length, cookingCount]);

  const onlineOrders = useMemo(() => {
    return runningOrders.filter(o => classifyOrderChannel(o).isOnline);
  }, [runningOrders]);

  const onlineCount = onlineOrders.length;
  const pendingOnlineCount = useMemo(() => {
    return onlineOrders.filter(o => o.status === 'pending').length;
  }, [onlineOrders]);

  const deliveryCount = useMemo(() => {
    return runningOrders.filter(o => classifyOrderChannel(o).isDelivery).length;
  }, [runningOrders]);

  const takeawayCount = useMemo(() => {
    return runningOrders.filter(o => classifyOrderChannel(o).isTakeaway).length;
  }, [runningOrders]);

  const dineInCount = useMemo(() => {
    return runningOrders.filter(o => classifyOrderChannel(o).isDineIn).length;
  }, [runningOrders]);

  // Reset dynamic filter chips if their matching orders all clear out
  useEffect(() => {
    if (filterType === 'ready' && readyCount === 0) setFilterType('all');
    else if (filterType === 'needs_approval' && pendingOnlineCount === 0) setFilterType('all');
    else if (filterType === 'online' && onlineCount === 0) setFilterType('all');
  }, [filterType, readyCount, pendingOnlineCount, onlineCount]);

  const openMergeableOrders = useMemo(() => {
    return (runningOrders || []).filter(
      o => o && isOrderUnpaid(o) && !['merged', 'cancelled', 'void', 'billed'].includes(o.status)
    );
  }, [runningOrders]);

  const getMergeOrderDisplayLabel = (o) => {
    if (!o) return 'Order';
    const ticket = o.token ? `#${o.token}` : `#${String(o.id || '').slice(-4).toUpperCase()}`;
    const ch = classifyOrderChannel(o);
    if (o.tableName) return `Table ${o.tableName}`;
    if (ch.isDelivery) return `Delivery ${ticket}`;
    if (ch.isTakeaway) return `Takeaway ${ticket}`;
    if (ch.isOnline) return `${o.source ? String(o.source).toUpperCase() : 'Online'} ${ticket}`;
    return `Dine-In ${ticket}`;
  };

  const openMergePicker = (sourceOrder) => {
    if (!sourceOrder?.id) return;
    const candidates = openMergeableOrders.filter(o => o.id !== sourceOrder.id);
    if (candidates.length === 0) {
      toast('Need at least 2 open unpaid orders to merge', { icon: 'ℹ️' });
      return;
    }
    const defaultPartner = candidates.length === 1 ? candidates[0] : null;
    let primaryId = sourceOrder.id;
    let targetId = defaultPartner ? defaultPartner.id : '';
    // Smart default: if one is a Dine-In table and the other is Takeaway/Delivery, keep the Table as Primary
    if (defaultPartner) {
      const sourceIsTable = sourceOrder.type === 'dine-in' && Boolean(sourceOrder.tableId);
      const partnerIsTable = defaultPartner.type === 'dine-in' && Boolean(defaultPartner.tableId);
      if (!sourceIsTable && partnerIsTable) {
        primaryId = defaultPartner.id;
        targetId = sourceOrder.id;
      }
    }
    setMergePickerState({
      sourceOrderId: sourceOrder.id,
      primaryOrderId: primaryId,
      targetOrderId: targetId
    });
  };

  const handleConfirmMerge = async () => {
    if (!mergePickerState?.primaryOrderId || !mergePickerState?.targetOrderId || !restaurant?.id) return;
    const secondaryId = mergePickerState.primaryOrderId === mergePickerState.sourceOrderId
      ? mergePickerState.targetOrderId
      : mergePickerState.sourceOrderId;
    if (!secondaryId || secondaryId === mergePickerState.primaryOrderId) return;

    setMergingOrders(true);
    try {
      const res = await useOrderStore.getState().mergeOrders(
        restaurant.id,
        mergePickerState.primaryOrderId,
        secondaryId
      );
      if (res.ok) {
        setSelectedOrderId(mergePickerState.primaryOrderId);
        setMergePickerState(null);
        toast.success('Orders merged — ready for single bill & print!', { icon: '🧾', duration: 3500 });
      } else {
        toast.error(res.error || 'Could not merge orders');
      }
    } finally {
      setMergingOrders(false);
    }
  };

  // Filtered dataset according to active tab and search
  const displayedOrders = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();

    const sortOrderList = (list) => {
      const getReadyRank = (o) => {
        if (o.status === 'ready') return 0;
        const activeKitchen = (o.items || []).filter(
          i => !i.skipKitchen && i.prepState !== 'hold' && !['cancelled', 'void'].includes(i.status)
        );
        if (activeKitchen.some(i => i.status === 'ready')) return 1;
        if (['preparing', 'pending', 'accepted'].includes(o.status)) return 2;
        return 3;
      };
      return list.slice().sort((a, b) => {
        const timeA = getOrderTimestampMs(a) || 0;
        const timeB = getOrderTimestampMs(b) || 0;
        if (sortMode === 'newest') return timeB - timeA;
        if (sortMode === 'ready') {
          const rankDiff = getReadyRank(a) - getReadyRank(b);
          return rankDiff !== 0 ? rankDiff : timeA - timeB;
        }
        if (sortMode === 'amount') return (Number(b.total) || 0) - (Number(a.total) || 0);
        return timeA - timeB; // default: 'oldest'
      });
    };

    if (activeTab === 'cooking') {
      const filtered = cookingPaidOrders.filter(o => {
        if (!q) return true;
        const matchToken = o.token && String(o.token).includes(q);
        const matchTable = o.tableName && o.tableName.toLowerCase().includes(q);
        const matchCust = o.customerName && o.customerName.toLowerCase().includes(q);
        const matchPhone = o.customerPhone && o.customerPhone.includes(q);
        const matchId = o.id && o.id.toLowerCase().includes(q);
        return matchToken || matchTable || matchCust || matchPhone || matchId;
      });
      return sortOrderList(filtered);
    }

    if (activeTab === 'open') {
      const filtered = runningOrders.filter(o => {
        const { isOnline, isDelivery, isTakeaway, isDineIn, needsApproval } = classifyOrderChannel(o);
        const isReady = o.status === 'ready';

        if (filterType === 'needs_approval' && !needsApproval) return false;
        if (filterType === 'online' && !isOnline) return false;
        if (filterType === 'delivery' && !isDelivery) return false;
        if (filterType === 'takeaway' && !isTakeaway) return false;
        if (filterType === 'dine-in' && !isDineIn) return false;
        if (filterType === 'ready' && !isReady) return false;

        if (q) {
          const matchToken = o.token && String(o.token).includes(q);
          const matchTable = o.tableName && o.tableName.toLowerCase().includes(q);
          const matchCust = o.customerName && o.customerName.toLowerCase().includes(q);
          const matchPhone = o.customerPhone && o.customerPhone.includes(q);
          const matchId = o.id && o.id.toLowerCase().includes(q);
          return matchToken || matchTable || matchCust || matchPhone || matchId;
        }
        return true;
      });

      return sortOrderList(filtered);
    }

    if (activeTab === 'completed') {
      return completedOrders.filter(o => {
        if (!q) return true;
        const matchToken = o.token && String(o.token).includes(q);
        const matchTable = o.tableName && o.tableName.toLowerCase().includes(q);
        const matchCust = o.customerName && o.customerName.toLowerCase().includes(q);
        const matchPhone = o.customerPhone && o.customerPhone.includes(q);
        const matchMethod = o.paymentMethod && o.paymentMethod.toLowerCase().includes(q);
        const matchId = o.id && o.id.toLowerCase().includes(q);
        return matchToken || matchTable || matchCust || matchPhone || matchMethod || matchId;
      });
    }

    if (activeTab === 'voids') {
      return voidOrders.filter(o => {
        if (!q) return true;
        const matchToken = o.token && String(o.token).includes(q);
        const matchTable = o.tableName && o.tableName.toLowerCase().includes(q);
        const matchCust = o.customerName && o.customerName.toLowerCase().includes(q);
        const matchReason = (o.cancelReason || o.voidReason || '').toLowerCase().includes(q);
        const matchId = o.id && o.id.toLowerCase().includes(q);
        return matchToken || matchTable || matchCust || matchReason || matchId;
      });
    }

    return [];
  }, [activeTab, runningOrders, cookingPaidOrders, completedOrders, voidOrders, filterType, searchQuery, sortMode]);

  const selectedOrder = useMemo(() => {
    if (!displayedOrders.length) return null;
    return displayedOrders.find(o => o.id === selectedOrderId) || displayedOrders[0];
  }, [displayedOrders, selectedOrderId]);

  if (!isOpen) return null;

  const handlePrint = async (order) => {
    try {
      printReceipt({
        restaurant,
        order: order.paid ? { ...order, isReprint: true } : order,
        items: order.items || [],
        taxInfo: order.taxInfo,
        staffName: order.staffName || staffName,
        isManual: true,
      });
      await markBillPrinted(restaurant.id, order.id, order.staffName || staffName);
      toast.success(`Bill printed · ${order.tableName ? `Table ${order.tableName}` : (order.token ? `Token #${order.token}` : 'Order')}`, { id: 'pos-action', icon: '🖨️' });
    } catch (err) {
      toast.error('Print failed: ' + err.message);
    }
  };

  const handleMoveOrderTable = async (order, targetTable) => {
    if (!order?.id || !targetTable?.id || !restaurant?.id) return;
    if (order.isOffline || String(order.id).startsWith('offline_')) {
      toast.error('Cannot move an offline-buffered order until it syncs.', { id: 'pos-action' });
      return;
    }
    setMovingTableId(targetTable.id);
    const normOldName = String(order.tableName || '').trim().toLowerCase();
    const oldTableId = order.tableId || (tables || []).find(t => String(t.name || '').trim().toLowerCase() === normOldName)?.id;
    try {
      const res = await useOrderStore.getState().transferTable(
        restaurant.id,
        oldTableId || targetTable.id,
        targetTable.id,
        order.id,
        targetTable.name
      );
      if (!res?.ok) {
        toast.error(res?.error || 'Failed to move table');
        return;
      }
      toast.success(`Moved to Table ${targetTable.name}`, { id: 'pos-action' });
      setActiveTableMenuOrderId(null);
    } catch (err) {
      toast.error('Failed to move table: ' + (err?.message || 'Unknown error'));
    } finally {
      setMovingTableId(null);
    }
  };

  const handleQuickSettle = async (order, method = 'cash', shouldPrint = !order.billPrinted, additionalFields = null) => {
    if (settlingLockRef.current || settlingId) return;
    settlingLockRef.current = true;
    setSettlingId(order.id);
    const normalizedMethod = method === 'upi' ? 'upi' : method === 'card' ? 'card' : method === 'split' ? 'split' : 'cash';
    const methodLabel = normalizedMethod === 'upi' ? 'UPI' : normalizedMethod === 'card' ? 'Card' : normalizedMethod === 'split' ? 'Split' : 'Cash';
    const hasAdditional = Boolean(additionalFields && Object.keys(additionalFields).length > 0);
    const isSandboxOrder = Boolean(sandboxEnabled || order?.isSandbox || String(order?.id || '').startsWith('sandbox_'));
    const settledChecksSum = Array.isArray(order?.settledChecks)
      ? order.settledChecks.reduce((acc, c) => acc + (Number(c?.total) || 0), 0)
      : 0;
    const remainingToSettle = settledChecksSum > 0
      ? Math.max(0, Math.round(((Number(order.total) || 0) - settledChecksSum) * 100) / 100)
      : order.total;
    try {
      const settleRes = hasAdditional
        ? await settleOrder(restaurant.id, order.id, normalizedMethod, remainingToSettle, additionalFields)
        : await settleOrder(restaurant.id, order.id, normalizedMethod, remainingToSettle);
      if (!settleRes?.ok) {
        toast.error('Settle failed: ' + (settleRes?.error || 'Could not settle order'), { id: 'pos-action' });
        return;
      }
      if (order.tableId) {
        useTableStore.getState()?.freeTable?.(restaurant.id, order.tableId, order.id);
      }

      const keepInKitchen = Boolean(order.type !== 'dine-in' && ['pending', 'preparing'].includes(order.status));
      const settledOrder = {
        ...order,
        paymentMethod: normalizedMethod,
        ...(hasAdditional ? additionalFields : {}),
        paid: true,
        ...(shouldPrint ? { billPrinted: true } : {}),
        status: keepInKitchen ? order.status : 'billed',
        paidAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      setHistoryOrders(prev => [settledOrder, ...prev.filter(o => o.id !== order.id)]);
      setSelectedOrderId(prev => (prev === order.id ? null : prev));
      setInlineTool(null);
      setMobileDetailOpen(false);

      // Auto-dispatch WhatsApp digital receipt if enabled and customer phone is present (skipped in Sandbox)
      const custPhone = order.customerPhone || order.customer?.phone;
      const waConfig = restaurant?.whatsapp || restaurant?.settings?.whatsapp;
      const isWaActive = waConfig?.enabled === true || (waConfig?.enabled !== false && Boolean(waConfig?.phoneNumberId && waConfig?.accessToken));
      if (!isSandboxOrder && custPhone && isWaActive) {
        sendWhatsAppReceipt({
          restaurant,
          orderId: order.id,
          customerName: order.customerName || order.customer?.name || '',
          customerPhone: custPhone,
          items: order.items || [],
          total: order.total,
          currency: restaurant?.currency || 'INR',
          paymentMethod: normalizedMethod,
          token: order.token || null
        }).then(waRes => {
          if (waRes.ok) {
            toast.success(`WhatsApp receipt sent to +${waRes.phone}`, { icon: '📲', duration: 3000 });
          } else {
            console.warn('[ActiveOrders] WhatsApp send skipped/failed:', waRes.error);
          }
        }).catch(err => console.warn('[ActiveOrders] WhatsApp send error:', err));
      }

      if (shouldPrint) {
        toast.success(`Paid via ${methodLabel} ✓ Printing receipt`, { id: 'pos-action' });
        markBillPrinted?.(restaurant.id, order.id, order.staffName || staffName);
        setTimeout(() => {
          printReceipt({
            restaurant,
            order: { ...order, paymentMethod: normalizedMethod, ...(hasAdditional ? additionalFields : {}) },
            items: order.items || [],
            taxInfo: order.taxInfo,
            staffName,
          });
        }, 100);
      } else {
        toast.success(`Paid via ${methodLabel} ✓ (No duplicate print)`, { id: 'pos-action' });
      }
    } catch (err) {
      toast.error('Settle failed: ' + err.message);
    } finally {
      settlingLockRef.current = false;
      setSettlingId(null);
    }
  };

  const handleQuickCashSettle = (order, shouldPrint = !order.billPrinted) =>
    handleQuickSettle(order, 'cash', shouldPrint);

  const openInlineAdjust = (order, tool) => {
    if (!order) return;
    if (inlineTool === tool && selectedOrderId === order.id) {
      setInlineTool(null);
      return;
    }
    setInlineDiscMode(order.discountType || 'percent');
    setInlineDiscInput(Number(order.discount) > 0 ? String(order.discount) : '');
    setInlineTipInput(Number(order.tipAmount) > 0 ? String(order.tipAmount) : '');
    setSplitSubMode('mixed');
    setSplitActiveLeg('cash');
    setSplitCashInput('');
    setSplitUpiInput('');
    setSplitCardInput('');
    setEqualGuestCount(2);
    setEqualGuestMethods(['cash', 'upi', 'card', 'cash']);
    setInlineTool(tool);
  };

  const handleApplyOrderAdjustment = async (order, { nextDiscount, nextDiscountType, nextTipAmount }) => {
    if (!order?.id || !restaurant?.id) return;
    const discVal = nextDiscount !== undefined ? Math.max(0, Number(nextDiscount) || 0) : (Number(order.discount) || 0);
    const discType = nextDiscountType || order.discountType || 'fixed';
    const tipVal = nextTipAmount !== undefined ? Math.max(0, Math.round((Number(nextTipAmount) || 0) * 100) / 100) : (Number(order.tipAmount) || 0);

    const cats = useMenuStore.getState().categories || [];
    const categoriesMap = Object.fromEntries(cats.map(c => [c.id, c]));
    const promoAmt = Number(order.appliedOffer?.discountAmount || order.promoDiscount) || 0;

    const bill = calculateBillSummary({
      items: order.items || [],
      categoriesMap,
      restaurant,
      orderType: order.type || 'dine-in',
      discount: discVal,
      discountType: discType,
      promoDiscount: promoAmt,
      pointsDiscount: Number(order.pointsDiscount) || 0,
      isComplimentary: Boolean(order.isComplimentary),
      packagingWaived: Boolean(order.packagingWaived),
      tipAmount: tipVal,
      giftCardDeduction: Number(order.giftCardDeduction) || 0,
    });

    const totalChanged = Math.abs((Number(order.total) || 0) - bill.total) > 0.01;
    const nowIso = new Date().toISOString();
    const patch = {
      discount: discVal,
      discountType: discType,
      discountAmount: bill.discountAmount,
      subtotal: bill.subtotal,
      serviceChargeAmount: bill.serviceChargeAmount,
      packagingAmount: bill.packagingAmount,
      taxInfo: bill.taxInfo,
      taxTotal: bill.taxTotal,
      rawTotal: bill.rawTotal,
      roundOffAmount: bill.roundOffAmount,
      tipAmount: tipVal,
      total: bill.total,
      ...(totalChanged ? { billPrinted: false } : {}),
      updatedAt: nowIso,
    };

    const previousSnapshot = {
      discount: order.discount,
      discountType: order.discountType,
      discountAmount: order.discountAmount,
      subtotal: order.subtotal,
      serviceChargeAmount: order.serviceChargeAmount,
      packagingAmount: order.packagingAmount,
      taxInfo: order.taxInfo,
      taxTotal: order.taxTotal,
      rawTotal: order.rawTotal,
      roundOffAmount: order.roundOffAmount,
      tipAmount: order.tipAmount,
      total: order.total,
      billPrinted: order.billPrinted,
      updatedAt: order.updatedAt,
    };
    try {
      useOrderStore.getState().patchActiveOrder?.(order.id, patch);
      const isOfflineOrder = typeof order.id === 'string' && order.id.startsWith('offline_');
      const isSandboxOrder = Boolean(sandboxEnabled || order.isSandbox || String(order.id).startsWith('sandbox_'));
      if (isSandboxOrder) {
        useSandboxStore.getState().updateOrder(restaurant.id, order.id, patch);
      } else if (!isOfflineOrder && !restaurant?.localStorageOnly) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          useOrderStore.getState().patchActiveOrder?.(order.id, previousSnapshot);
          toast.error('Offline — connect to the internet to update discount or tip.');
          return;
        }
        await useAuthStore.getState().ensureAnonymousAuth?.();
        await updateDoc(doc(db, 'restaurants', restaurant.id, 'orders', order.id), {
          ...patch,
          updatedAt: nowIso,
        });
      }
      toast.success(
        nextTipAmount !== undefined && nextDiscount === undefined
          ? (tipVal > 0 ? 'Tip updated ✓' : 'Tip removed')
          : (discVal > 0 ? 'Discount applied ✓' : 'Discount removed'),
        { id: 'pos-action' }
      );
    } catch (err) {
      useOrderStore.getState().patchActiveOrder?.(order.id, previousSnapshot);
      toast.error('Could not update order: ' + (err?.message || 'Error'));
    }
  };

  const handleWhatsAppResend = (order) => {
    const custPhone = order.customerPhone || order.customer?.phone;
    if (!custPhone) {
      toast.error('No phone number attached to this order');
      return;
    }
    sendWhatsAppReceipt({
      restaurant,
      orderId: order.id,
      customerName: order.customerName || order.customer?.name || '',
      customerPhone: custPhone,
      items: order.items || [],
      total: order.total,
      currency: restaurant?.currency || 'INR',
      paymentMethod: order.paymentMethod || 'cash',
      token: order.token || null
    }).then(waRes => {
      if (waRes.ok) {
        toast.success(`Receipt sent to +${waRes.phone}`, { icon: '📲' });
      } else {
        toast.error('WhatsApp dispatch failed');
      }
    }).catch(err => toast.error('Error: ' + err.message));
  };

  const handleMarkComplete = async (order) => {
    if (isOrderUnpaid(order)) {
      toast.error(`Order #${order.token || order.id.slice(-4).toUpperCase()} is unpaid (${formatCurrency(order.total || 0, currency)}). Please settle payment first!`, { id: 'pos-action' });
      return;
    }
    try {
      await updateOrderStatus(restaurant.id, order.id, 'completed');
      if (order.tableId) {
        useTableStore.getState()?.freeTable?.(restaurant.id, order.tableId, order.id);
      }
      const nowIso = new Date().toISOString();
      setHistoryOrders(prev => [
        { ...order, status: 'completed', updatedAt: nowIso },
        ...prev.filter(o => o.id !== order.id)
      ]);
      setSelectedOrderId(prev => (prev === order.id ? null : prev));
      setMobileDetailOpen(false);
      toast.success(`Order completed ✓`, { id: 'pos-action' });
    } catch (err) {
      toast.error('Update failed: ' + err.message);
    }
  };

  const handleAdvanceStatus = async (order, nextStatus, label) => {
    try {
      const extraFields = {};
      if (nextStatus === 'ready' && order?.id) {
        const readyAtIso = new Date().toISOString();
        extraFields.readyAt = readyAtIso;
        try {
          if (typeof sessionStorage !== 'undefined') {
            const raw = sessionStorage.getItem('kiwi_ready_dismissed_ids');
            const ids = raw ? JSON.parse(raw) : [];
            if (!ids.includes(order.id)) {
              ids.push(order.id);
              sessionStorage.setItem('kiwi_ready_dismissed_ids', JSON.stringify(ids));
            }
          }
          window.dispatchEvent(new CustomEvent('kiwi:ack-ready-order', {
            detail: { orderId: order.id, readyAt: readyAtIso }
          }));
        } catch { /* ignore storage errors */ }
      }
      await updateOrderStatus(restaurant.id, order.id, nextStatus, extraFields);
      const nowIso = new Date().toISOString();
      setHistoryOrders(prev => {
        const exists = prev.some(o => o.id === order.id);
        if (exists) {
          return prev.map(o => o.id === order.id ? { ...o, status: nextStatus, updatedAt: nowIso } : o);
        }
        if (nextStatus === 'completed' || nextStatus === 'billed') {
          return [{ ...order, status: nextStatus, updatedAt: nowIso }, ...prev];
        }
        return prev;
      });
      if (['billed', 'cancelled', 'void'].includes(nextStatus) || (nextStatus === 'completed' && isOrderPaid(order))) {
        setSelectedOrderId(prev => (prev === order.id ? null : prev));
        setMobileDetailOpen(false);
      }
      toast.success(label || `Order marked ${nextStatus}`, { id: 'pos-action' });
    } catch (err) {
      toast.error('Update failed: ' + err.message);
    }
  };

  const handleCancelOrder = async (order) => {
    if (isFloorStaff) {
      toast.error('Waiters cannot cancel orders — ask a Manager or Cashier');
      return;
    }
    if (isOrderPaid(order)) {
      const confirmed = typeof window === 'undefined' || window.confirm(
        `This order is ALREADY PAID (${formatCurrency(order.total || 0, currency)}). Cancelling will refund the active shift and restore inventory. Continue?`
      );
      if (!confirmed) return;
    }
    try {
      const nowIso = new Date().toISOString();
      await updateOrderStatus(restaurant.id, order.id, 'cancelled', {
        cancelReason: 'Cancelled from Orders',
        cancelledAt: nowIso
      });
      if (order.tableId) {
        useTableStore.getState()?.freeTable?.(restaurant.id, order.tableId, order.id);
      }
      setHistoryOrders(prev => [
        { ...order, status: 'cancelled', cancelReason: 'Cancelled from Orders', cancelledAt: nowIso, updatedAt: nowIso },
        ...prev.filter(o => o.id !== order.id)
      ]);
      setSelectedOrderId(prev => (prev === order.id ? null : prev));
      setMobileDetailOpen(false);
      setConfirmVoidId(null);
      toast.success('Order cancelled / voided', { id: 'pos-action' });
    } catch (err) {
      toast.error('Cancel failed: ' + err.message);
    }
  };

  const formatOrderTime = (order) => formatOrderTimestamp(order, ['createdAt', 'updatedAt', 'paidAt']);

  return (
    <div
      className={`orders-modal-root ${((activeTab === 'open' || activeTab === 'cooking') && viewMode === 'split' || activeTab === 'completed') && mobileDetailOpen ? 'is-mobile-detail-open' : ''}`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99990,
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100dvh',
        background: 'var(--color-bg, #0f172a)',
        overflow: 'hidden',
      }}
    >
      {/* Single Minimal Top Bar: POS · Status Tabs · Filters · Search · Print & View */}
      <div className="orders-topbar-row1">
        <div className="orders-topbar-left">
          {/* 3-Way Cashier Peer Switcher: POS | Tables | Orders */}
          <div className="orders-segmented-tabs pos-peer-switcher" role="navigation" aria-label="Cashier workspaces">
            <button
              type="button"
              id="orders-back-to-pos-btn"
              onClick={() => (onOpenPOS ? onOpenPOS() : onClose())}
              aria-label="Back to POS"
              title="POS Terminal (Esc)"
              className="orders-seg-tab"
            >
              <ArrowLeft size={14} strokeWidth={2.2} />
              <span>POS</span>
            </button>
            {onOpenTables && (
              <button
                type="button"
                onClick={onOpenTables}
                aria-label="Tables"
                title="Tables & Floor Plan"
                className="orders-seg-tab"
              >
                <span>Tables</span>
              </button>
            )}
            <button
              type="button"
              className="orders-seg-tab active"
              aria-current="page"
            >
              <span>Orders</span>
            </button>
          </div>

          {/* Order Views Segmented Tabs */}
          <div ref={ordersTabsRef} className="orders-segmented-tabs has-sliding-pill" aria-label="Order views">
            <SlidingTabPill
              containerRef={ordersTabsRef}
              activeKey={activeTab}
              layoutSignature={`${runningOrders.length}-${cookingCount}-${completedOrders.length}-${voidOrders.length}`}
              className="sliding-tab-pill sliding-tab-pill--orders"
            />
            <button
              type="button"
              data-tab-key="open"
              aria-pressed={activeTab === 'open'}
              aria-label={`Open Orders (${runningOrders.length})`}
              className={`orders-seg-tab ${activeTab === 'open' ? 'active' : ''}`}
              onClick={() => { setActiveTab('open'); setMobileDetailOpen(false); }}
            >
              <span>Open</span>
              <span className="orders-tab-badge">{runningOrders.length}</span>
            </button>

            {(cookingCount > 0 || activeTab === 'cooking') && (
              <button
                type="button"
                data-tab-key="cooking"
                aria-pressed={activeTab === 'cooking'}
                aria-label={`Cooking (${cookingCount})`}
                title="Paid orders currently cooking in kitchen"
                className={`orders-seg-tab ${activeTab === 'cooking' ? 'active' : ''}`}
                onClick={() => { setActiveTab('cooking'); setMobileDetailOpen(false); }}
              >
                <span>Cooking</span>
                <span className="orders-tab-badge secondary">{cookingCount}</span>
              </button>
            )}

            {!isFloorStaff && (
            <>
            <button
              type="button"
              data-tab-key="completed"
              aria-pressed={activeTab === 'completed'}
              aria-label={`Paid Bills (${completedOrders.length})`}
              className={`orders-seg-tab ${activeTab === 'completed' ? 'active' : ''}`}
              onClick={() => { setActiveTab('completed'); setMobileDetailOpen(false); }}
            >
              <span>Paid</span>
              <span className="orders-tab-badge secondary">{completedOrders.length}</span>
            </button>

            <button
              type="button"
              data-tab-key="voids"
              aria-pressed={activeTab === 'voids'}
              aria-label={`Voids / Cancelled (${voidOrders.length})`}
              className={`orders-seg-tab ${activeTab === 'voids' ? 'active' : ''}`}
              onClick={() => { setActiveTab('voids'); setMobileDetailOpen(false); }}
            >
              <span>Voids</span>
              {voidOrders.length > 0 && <span className="orders-tab-badge danger">{voidOrders.length}</span>}
            </button>
            </>
            )}
          </div>

          {(activeTab === 'completed' || activeTab === 'voids') ? (
            <div ref={ordersRangeRef} className="orders-filter-pills has-sliding-pill" role="group" aria-label="Date range">
              <SlidingTabPill
                containerRef={ordersRangeRef}
                activeKey={historyRange}
                className="sliding-tab-pill sliding-tab-pill--range"
              />
              {HISTORY_RANGES.map(r => (
                <button
                  key={r.key}
                  type="button"
                  data-tab-key={r.key}
                  onClick={() => setHistoryRange(r.key)}
                  className={`orders-filter-chip ${historyRange === r.key ? 'is-active' : ''}`}
                  aria-pressed={historyRange === r.key}
                >
                  {r.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="orders-topbar-right">
          {(activeTab === 'open' || activeTab === 'cooking') && (
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                id="orders-sort-btn"
                onClick={() => {
                  setShowSortMenu(prev => !prev);
                  setShowMoreMenu(false);
                }}
                aria-haspopup="menu"
                aria-expanded={showSortMenu}
                aria-label="Sort orders"
                title="Sort orders"
                className="orders-filter-chip orders-sort-trigger"
              >
                <ArrowUpDown size={14} />
                <span>
                  {sortMode === 'oldest'
                    ? 'Oldest'
                    : sortMode === 'newest'
                      ? 'Newest'
                      : sortMode === 'ready'
                        ? 'Ready first'
                        : 'Highest bill'}
                </span>
                <ChevronDown size={13} />
              </button>

              {showSortMenu && (
                <div
                  role="menu"
                  className="orders-topbar-dropdown"
                  style={{ right: 0 }}
                >
                  {[
                    { key: 'oldest', label: 'Oldest first', icon: <Clock size={14} /> },
                    { key: 'newest', label: 'Newest first', icon: <Zap size={14} /> },
                    { key: 'ready', label: 'Ready first', icon: <CheckCircle2 size={14} /> },
                    { key: 'amount', label: 'Highest bill', icon: <CreditCard size={14} /> },
                  ].map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      role="menuitem"
                      className={`orders-topbar-dropdown-item ${sortMode === opt.key ? 'is-active' : ''}`}
                      onClick={() => {
                        setSortMode(opt.key);
                        setShowSortMenu(false);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {opt.icon}
                        <span>{opt.label}</span>
                      </span>
                      {sortMode === opt.key && <Check size={14} strokeWidth={2.8} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {searchOpen || searchQuery ? (
            <div className="orders-search-wrap" style={{ width: 200 }}>
              <Search size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--color-label-tertiary)', pointerEvents: 'none' }} />
              <input
                type="text"
                autoFocus
                placeholder={(activeTab === 'open' || activeTab === 'cooking') ? 'Search #, table...' : 'Search order #...'}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="form-input orders-search-input"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchOpen(false);
                }}
                style={{
                  position: 'absolute',
                  right: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  padding: 4,
                  cursor: 'pointer',
                  color: 'var(--color-label-tertiary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
                aria-label="Close search"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSearchOpen(true);
                setShowSortMenu(false);
                setShowMoreMenu(false);
              }}
              aria-label="Search orders"
              title="Search orders"
              className="orders-view-btn orders-search-trigger-btn"
            >
              <Search size={16} />
            </button>
          )}

          {(activeTab === 'open' || activeTab === 'cooking') && (
            <div className="orders-view-switcher" style={{ position: 'relative' }}>
              <button
                type="button"
                id="orders-more-btn"
                onClick={() => {
                  setShowMoreMenu(prev => !prev);
                  setShowSortMenu(false);
                }}
                aria-haspopup="menu"
                aria-expanded={showMoreMenu}
                aria-label="More options"
                title="Layout & print options"
                className={`orders-view-btn orders-more-btn ${showMoreMenu ? 'active' : ''}`}
              >
                <MoreHorizontal size={18} />
              </button>

              {showMoreMenu && (
                <div
                  role="menu"
                  className="orders-topbar-dropdown"
                  style={{ right: 0, minWidth: 220 }}
                >
                  {!isFloorStaff && (
                    <>
                      <button
                        type="button"
                        id="orders-autoprint-toggle"
                        role="menuitemcheckbox"
                        aria-checked={autoPrintOnSettle}
                        aria-label={autoPrintOnSettle ? 'Auto-Print ON' : 'No Bill on Cash Settle'}
                        className="orders-topbar-dropdown-item"
                        onClick={() => {
                          toggleAutoPrintOnSettle();
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <Printer size={15} />
                          <span>Auto-Print Bill</span>
                        </span>
                        <span className={`orders-chip-count ${autoPrintOnSettle ? 'is-on-pill' : ''}`}>
                          {autoPrintOnSettle ? 'ON' : 'OFF'}
                        </span>
                      </button>
                      <div className="orders-topbar-dropdown-divider" />
                    </>
                  )}
                  <div className="orders-topbar-dropdown-label">Layout</div>
                  {[
                    { key: 'split', label: 'Split View', icon: <Columns2 size={15} /> },
                    { key: 'table', label: 'Table View', icon: <LayoutList size={15} /> },
                    { key: 'cards', label: 'Cards View', icon: <LayoutGrid size={15} /> },
                  ].map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      role="menuitem"
                      aria-label={opt.label}
                      className={`orders-topbar-dropdown-item ${viewMode === opt.key ? 'is-active' : ''}`}
                      onClick={() => {
                        setViewMode(opt.key);
                        setShowMoreMenu(false);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {opt.icon}
                        <span>{opt.label}</span>
                      </span>
                      {viewMode === opt.key && <Check size={14} strokeWidth={2.8} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Slim Row 2: One-Click Open Order Filter Pills */}
      {activeTab === 'open' && (
        <div className="orders-topbar-row2" role="tablist" aria-label="Filter open orders">
          <button
            type="button"
            role="tab"
            aria-selected={filterType === 'all'}
            className={`orders-filter-chip ${filterType === 'all' ? 'is-active' : ''}`}
            onClick={() => setFilterType('all')}
          >
            <span>All</span>
            <span className="orders-chip-count">{runningOrders.length}</span>
          </button>

          {pendingOnlineCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterType === 'needs_approval'}
              className={`orders-filter-chip is-alert ${filterType === 'needs_approval' ? 'is-active' : ''}`}
              onClick={() => setFilterType(prev => (prev === 'needs_approval' ? 'all' : 'needs_approval'))}
            >
              <AlertCircle size={14} />
              <span>Approval</span>
              <span className="orders-chip-count">{pendingOnlineCount}</span>
            </button>
          )}

          {readyCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterType === 'ready'}
              className={`orders-filter-chip is-ready ${filterType === 'ready' ? 'is-active' : ''}`}
              onClick={() => setFilterType(prev => (prev === 'ready' ? 'all' : 'ready'))}
            >
              <CheckCircle2 size={14} />
              <span>Ready</span>
              <span className="orders-chip-count">{readyCount}</span>
            </button>
          )}

          {dineInCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterType === 'dine-in'}
              className={`orders-filter-chip ${filterType === 'dine-in' ? 'is-active' : ''}`}
              onClick={() => setFilterType(prev => (prev === 'dine-in' ? 'all' : 'dine-in'))}
            >
              <Utensils size={13} />
              <span>Dine-In</span>
              <span className="orders-chip-count">{dineInCount}</span>
            </button>
          )}

          {takeawayCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterType === 'takeaway'}
              className={`orders-filter-chip ${filterType === 'takeaway' ? 'is-active' : ''}`}
              onClick={() => setFilterType(prev => (prev === 'takeaway' ? 'all' : 'takeaway'))}
            >
              <ShoppingBag size={13} />
              <span>Takeaway</span>
              <span className="orders-chip-count">{takeawayCount}</span>
            </button>
          )}

          {deliveryCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterType === 'delivery'}
              className={`orders-filter-chip ${filterType === 'delivery' ? 'is-active' : ''}`}
              onClick={() => setFilterType(prev => (prev === 'delivery' ? 'all' : 'delivery'))}
            >
              <Bike size={13} />
              <span>Delivery</span>
              <span className="orders-chip-count">{deliveryCount}</span>
            </button>
          )}

          {onlineCount > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={filterType === 'online'}
              className={`orders-filter-chip is-online ${filterType === 'online' ? 'is-active' : ''}`}
              onClick={() => setFilterType(prev => (prev === 'online' ? 'all' : 'online'))}
            >
              <Globe size={13} />
              <span>Online</span>
              <span className="orders-chip-count">{onlineCount}</span>
            </button>
          )}
        </div>
      )}

      {/* Order List / Table Body */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {(activeTab === 'completed' || activeTab === 'voids') && (
          <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', fontWeight: 600, padding: '8px 18px 0' }}>
            {(() => {
              const rangeSummary = HISTORY_RANGES.find(r => r.key === historyRange)?.summary || 'today';
              if (activeTab === 'completed') {
                return `Viewing ${displayedOrders.length} finalized customer bills (${rangeSummary})`;
              }
              if (activeTab === 'voids') {
                return `Viewing ${displayedOrders.length} voided/cancelled ticket audits (${rangeSummary})`;
              }
              return null;
            })()}
          </div>
        )}
          {displayedOrders.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '48px 20px',
              color: 'var(--color-label-secondary)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              flex: 1,
              gap: 10
            }}>
              {activeTab === 'cooking' ? (
                <div className="orders-empty-card">
                  <div className="orders-empty-icon" aria-hidden="true">
                    <ChefHat size={20} strokeWidth={1.8} />
                  </div>
                  <div className="orders-empty-title">No orders cooking</div>
                  <div className="orders-empty-desc">Paid orders currently in kitchen appear here until Ready.</div>
                </div>
              ) : activeTab === 'open' ? (
                <div className="orders-empty-card">
                  <div className="orders-empty-icon" aria-hidden="true">
                    {(searchQuery.trim() || filterType !== 'all')
                      ? <Search size={20} strokeWidth={1.8} />
                      : <FileText size={20} strokeWidth={1.8} />}
                  </div>

                  <div className="orders-empty-title">
                    {(searchQuery.trim() || filterType !== 'all')
                      ? 'No matching orders'
                      : 'No active orders'}
                  </div>

                  <div className="orders-empty-desc">
                    {(searchQuery.trim() || filterType !== 'all')
                      ? 'Try clearing your search or filter.'
                      : 'New kitchen and table tickets appear here.'}
                  </div>

                  {(searchQuery.trim() || filterType !== 'all') ? (
                    <button
                      type="button"
                      className="orders-empty-btn"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchOpen(false);
                        setFilterType('all');
                      }}
                    >
                      Clear filters
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="orders-empty-btn"
                      onClick={() => (onOpenPOS ? onOpenPOS() : onClose())}
                    >
                      <Plus size={14} strokeWidth={2.2} />
                      <span>New order</span>
                    </button>
                  )}
                </div>
              ) : activeTab === 'completed' ? (
                <>
                  <CheckCircle2 size={36} color="#10b981" />
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-label)' }}>
                    {searchQuery.trim()
                      ? 'No matching paid bills found'
                      : `No paid bills ${historyRange === 'today' ? 'yet today' : `(${HISTORY_RANGES.find(r => r.key === historyRange)?.label || historyRange})`}`}
                  </div>
                  <div style={{ fontSize: 12 }}>Settled guest checks will appear here for receipt re-printing.</div>
                </>
              ) : (
                <>
                  <CheckCircle2 size={36} color="#10b981" />
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-label)' }}>
                    {searchQuery.trim()
                      ? 'No matching voided orders found'
                      : `No voided orders ${historyRange === 'today' ? 'today' : `(${HISTORY_RANGES.find(r => r.key === historyRange)?.label || historyRange})`}`}
                  </div>
                  <div style={{ fontSize: 12 }}>Clean service! No tickets have been cancelled or voided.</div>
                </>
              )}
            </div>
          ) : (
            <>
              {/* TAB 1: OPEN / COOKING ORDERS */}
              {(activeTab === 'open' || activeTab === 'cooking') && (
                <>
                  {/* MODE 0: MASTER–DETAIL SPLIT HUB (Square / Toast Reference Standard) */}
                  {viewMode === 'split' && (
                    <div className={`orders-split-layout ${mobileDetailOpen ? 'is-mobile-detail' : ''}`}>
                      {/* Left Pane: Scannable Order Queue */}
                      <div className="orders-split-list">
                        {displayedOrders.map(order => {
                          const { isOnline, isDelivery, isTakeaway, needsApproval } = classifyOrderChannel(order);
                          const isReady = order.status === 'ready';
                          const isServed = order.status === 'served';
                          const isPreparing = order.status === 'preparing';
                          const isUnpaid = isOrderUnpaid(order);
                          const isKhata = !isUnpaid && (order.paymentMethod === 'khata' || order.isKhata);
                          const elapsedMins = Math.floor(getOrderElapsedSeconds(order, now) / 60);
                          const ticketNum = order.token ? `#${order.token}` : `#${order.id.slice(-4).toUpperCase()}`;
                          const isSelected = selectedOrder?.id === order.id;
                          const itemsCount = (order.items || []).reduce((sum, i) => sum + (i.qty || 1), 0);
                          const activeKitchenItems = (order.items || []).filter(
                            i => !i.skipKitchen && i.prepState !== 'hold' && !['cancelled', 'void'].includes(i.status)
                          );
                          const readyKitchenCount = activeKitchenItems.filter(i => i.status === 'ready').length;
                          const totalKitchenCount = activeKitchenItems.length;
                          const hasPartialReady = !isReady && !isServed && readyKitchenCount > 0 && readyKitchenCount < totalKitchenCount;

                          return (
                            <button
                              key={order.id}
                              type="button"
                              onClick={() => {
                                setSelectedOrderId(order.id);
                                setMobileDetailOpen(true);
                                setConfirmVoidId(null);
                                setInlineTool(null);
                              }}
                              className={`orders-split-row ${isSelected ? 'is-selected' : ''}`}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, width: '100%' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, overflow: 'hidden' }}>
                                  <span className="orders-split-title" style={{ fontWeight: 800, fontSize: 16, color: 'var(--color-label)', display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                    {order.tableName ? (
                                      <><Armchair size={16} color="#10b981" className="orders-split-icon" /> Table {order.tableName}</>
                                    ) : isDelivery ? (
                                      <><Bike size={16} color="#f59e0b" className="orders-split-icon" /> {order.token ? `Delivery · #${order.token}` : 'Delivery'}</>
                                    ) : isTakeaway ? (
                                      order.token ? `Token #${order.token} · Takeaway` : 'Takeaway'
                                    ) : isOnline ? (
                                      order.source || 'Online'
                                    ) : (
                                      order.token ? `Token #${order.token}` : 'Counter'
                                    )}
                                  </span>
                                  <span className="orders-split-ticket" style={{ fontFamily: 'var(--font-mono, monospace)', fontWeight: 700, fontSize: 13, color: 'var(--text-2)', flexShrink: 0 }}>
                                    {ticketNum}
                                  </span>
                                  {order.customerName && (
                                    <span className="orders-split-meta" style={{ fontSize: 13.5, color: 'var(--text-secondary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      · {order.customerName}
                                    </span>
                                  )}
                                </div>
                                <span className="orders-split-total" style={{ fontSize: 16.5, fontWeight: 900, color: 'var(--color-label)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                                  {formatCurrency(order.total ?? 0, currency)}
                                </span>
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                  {isUnpaid ? (
                                    <span className="orders-split-badge" style={{
                                      fontSize: 12,
                                      fontWeight: 800,
                                      padding: '3px 8px',
                                      borderRadius: 6,
                                      background: 'color-mix(in srgb, var(--warning) 16%, transparent)',
                                      color: 'var(--warning)',
                                    }}>
                                      Due
                                    </span>
                                  ) : isKhata ? (
                                    <span className="orders-split-badge" style={{
                                      fontSize: 12,
                                      fontWeight: 800,
                                      padding: '3px 8px',
                                      borderRadius: 6,
                                      background: 'color-mix(in srgb, var(--warning) 20%, transparent)',
                                      color: 'var(--warning)',
                                      border: '1px solid color-mix(in srgb, var(--warning) 40%, transparent)'
                                    }}>
                                      KHATA
                                    </span>
                                  ) : (
                                    <span className="orders-split-badge" style={{
                                      fontSize: 12,
                                      fontWeight: 800,
                                      padding: '3px 8px',
                                      borderRadius: 6,
                                      background: 'color-mix(in srgb, var(--success) 16%, transparent)',
                                      color: 'var(--success)',
                                      border: '1px solid color-mix(in srgb, var(--success) 38%, transparent)'
                                    }}>
                                      PAID
                                    </span>
                                  )}
                                  <span className="orders-split-status" style={{
                                    fontSize: 13,
                                    fontWeight: 800,
                                    color: needsApproval ? '#9333ea' : isReady ? 'var(--success)' : (order.status === 'completed' && isUnpaid ? 'var(--danger)' : (isServed ? 'var(--text)' : 'var(--warning)'))
                                  }}>
                                    {needsApproval ? 'Needs Approval' : isReady ? 'Order Ready' : (order.status === 'completed' && isUnpaid ? 'SERVED DUE' : isServed ? 'Served' : isPreparing ? 'Preparing' : 'In Kitchen')}
                                  </span>
                                  <span className="orders-split-meta" style={{ fontSize: 13, color: 'var(--text-2)', fontWeight: 600 }}>
                                    · {itemsCount} {itemsCount === 1 ? 'item' : 'items'}
                                  </span>
                                  {hasPartialReady && (
                                    <span style={{
                                      fontSize: 11,
                                      fontWeight: 800,
                                      padding: '2px 7px',
                                      borderRadius: 999,
                                      background: isSelected ? 'rgba(255, 255, 255, 0.24)' : 'rgba(16, 185, 129, 0.15)',
                                      color: isSelected ? '#ffffff' : '#059669',
                                      border: isSelected ? '1px solid rgba(255, 255, 255, 0.4)' : '1px solid rgba(16, 185, 129, 0.35)',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 3,
                                      flexShrink: 0,
                                    }}>
                                      <Check size={10} strokeWidth={3} /> {readyKitchenCount}/{totalKitchenCount} Ready
                                    </span>
                                  )}
                                  {order.billPrinted && (
                                    <span style={{
                                      fontSize: 11,
                                      fontWeight: 750,
                                      padding: '2px 6px',
                                      borderRadius: 5,
                                      background: isSelected ? 'rgba(255, 255, 255, 0.22)' : 'rgba(2, 132, 199, 0.12)',
                                      color: isSelected ? '#ffffff' : '#0284c7',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 3,
                                      flexShrink: 0,
                                    }}>
                                      <Check size={10} strokeWidth={2.8} /> Printed
                                    </span>
                                  )}
                                </div>
                                <span className="orders-split-time" style={{ fontSize: 13.5, fontWeight: 800, color: elapsedMins > 25 ? 'var(--danger)' : (elapsedMins > 15 ? 'var(--warning)' : 'var(--success)'), flexShrink: 0 }}>
                                  {formatElapsedMinutes(elapsedMins)}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Right Pane: Sticky Live Order Inspector & Quick Actions */}
                      {selectedOrder && (() => {
                        const { isOnline, isDelivery, isTakeaway, isDineIn, hasTable, needsApproval } = classifyOrderChannel(selectedOrder);
                        const isReady = selectedOrder.status === 'ready';
                        const isServed = selectedOrder.status === 'served';
                        const isPreparing = selectedOrder.status === 'preparing';
                        const isUnpaid = isOrderUnpaid(selectedOrder);
                        const ticketNum = selectedOrder.token ? `#${selectedOrder.token}` : `#${selectedOrder.id.slice(-4).toUpperCase()}`;
                        const isConfirmingVoid = confirmVoidId === selectedOrder.id;

                        return (
                          <div className="orders-split-detail">
                            {/* Dedicated Mobile Top Navigation Strip (separated from order actions) */}
                            <div className="orders-mobile-nav-bar">
                              <button
                                type="button"
                                className="orders-mobile-back-btn"
                                onClick={() => setMobileDetailOpen(false)}
                              >
                                <ArrowLeft size={15} />
                                <span>Orders</span>
                              </button>
                              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-label-secondary)' }}>
                                {ticketNum}
                              </span>
                            </div>

                            {/* Inspector Header */}
                            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-default)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--color-label)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {selectedOrder.customerName || (selectedOrder.tableName ? `Table ${selectedOrder.tableName}` : isDelivery ? 'Delivery Order' : isTakeaway ? 'Takeaway Order' : 'Order')}
                                  </h3>
                                  <span style={{
                                    fontSize: 11,
                                    fontWeight: 750,
                                    padding: '2px 8px',
                                    borderRadius: 6,
                                    background: isReady ? 'rgba(16, 185, 129, 0.16)' : (needsApproval ? 'rgba(139, 92, 246, 0.16)' : 'rgba(217, 119, 6, 0.14)'),
                                    color: isReady ? '#059669' : (needsApproval ? '#7c3aed' : '#b45309'),
                                    flexShrink: 0,
                                  }}>
                                    {needsApproval ? 'Needs Approval' : isReady ? 'Ready' : isServed ? 'Served' : 'In Kitchen'}
                                  </span>
                                  {selectedOrder.billPrinted && (
                                    <span style={{
                                      fontSize: 11,
                                      fontWeight: 750,
                                      padding: '2px 8px',
                                      borderRadius: 6,
                                      background: 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))',
                                      color: 'var(--card-pay-color, #0369a1)',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 3,
                                      flexShrink: 0,
                                    }}>
                                      <Check size={10} strokeWidth={2.8} /> Printed
                                    </span>
                                  )}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', width: '100%', minWidth: 0 }}>
                                  {!isConfirmingVoid && (
                                    <>
                                      {needsApproval ? (
                                        <button
                                          type="button"
                                          onClick={() => handleAdvanceStatus(selectedOrder, 'preparing', 'Order accepted & sent to kitchen ✓')}
                                          style={{ flex: '1 1 auto', justifyContent: 'center', height: 38, padding: '0 10px', borderRadius: 9, background: 'var(--upi-bg, rgba(139, 92, 246, 0.14))', border: '1px solid var(--upi-border, rgba(139, 92, 246, 0.3))', color: 'var(--upi-color, #6d28d9)', fontSize: 12.5, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', whiteSpace: 'nowrap', touchAction: 'manipulation' }}
                                        >
                                          <Check size={14} strokeWidth={2.5} /> Accept
                                        </button>
                                      ) : (selectedOrder.status === 'pending' || isPreparing) ? (
                                        <button
                                          type="button"
                                          id="orders-mark-ready-btn"
                                          onClick={() => {
                                            if (!isUnpaid && !hasTable) {
                                              handleAdvanceStatus(selectedOrder, 'completed', 'Order ready & completed ✓');
                                            } else {
                                              handleAdvanceStatus(selectedOrder, 'ready', 'Order marked Ready ✓');
                                            }
                                          }}
                                          style={{ flex: '1 1 auto', justifyContent: 'center', height: 38, padding: '0 10px', borderRadius: 9, background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.32)', color: 'var(--success, #059669)', fontSize: 12.5, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', whiteSpace: 'nowrap', touchAction: 'manipulation' }}
                                        >
                                          <Bell size={13} /> Ready
                                        </button>
                                      ) : isReady && isDineIn && hasTable ? (
                                        <button
                                          type="button"
                                          onClick={() => handleAdvanceStatus(selectedOrder, 'served', 'Order marked Served ✓')}
                                          style={{ flex: '1 1 auto', justifyContent: 'center', height: 38, padding: '0 10px', borderRadius: 9, background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.32)', color: 'var(--success, #059669)', fontSize: 12.5, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', whiteSpace: 'nowrap', touchAction: 'manipulation' }}
                                        >
                                          <ChefHat size={13} /> Served
                                        </button>
                                      ) : null}
                                      <button
                                        type="button"
                                        onClick={() => handlePrint(selectedOrder)}
                                        className="orders-btn-bill"
                                        aria-label={selectedOrder.billPrinted ? 'Bill printed — tap to reprint' : 'Print Bill'}
                                        title={selectedOrder.billPrinted ? 'Bill already printed — tap to print another copy' : 'Print Customer Bill'}
                                        style={{
                                          flex: '1 1 auto',
                                          justifyContent: 'center',
                                          height: 38,
                                          padding: '0 10px',
                                          borderRadius: 9,
                                          fontSize: 12.5,
                                          fontWeight: 700,
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 5,
                                          cursor: 'pointer',
                                          whiteSpace: 'nowrap',
                                          background: 'var(--color-fill)',
                                          border: '1px solid var(--border-default)',
                                          color: 'var(--color-label)',
                                          touchAction: 'manipulation'
                                        }}
                                      >
                                        <Printer size={13} />
                                        <span>{selectedOrder.billPrinted ? 'Reprint' : (isFloorStaff ? 'Pre-Bill' : 'Print Bill')}</span>
                                      </button>
                                      {openMergeableOrders.length >= 2 && isUnpaid && (
                                        <button
                                          type="button"
                                          id="orders-inspector-merge-btn"
                                          onClick={() => openMergePicker(selectedOrder)}
                                          title="Merge another Takeaway, Delivery, or Table order into one combined bill"
                                          style={{
                                            flex: '1 1 auto',
                                            justifyContent: 'center',
                                            height: 38,
                                            padding: '0 10px',
                                            borderRadius: 9,
                                            fontSize: 12.5,
                                            fontWeight: 700,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 5,
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            background: 'rgba(139, 92, 246, 0.12)',
                                            border: '1px solid rgba(139, 92, 246, 0.32)',
                                            color: '#7c3aed',
                                            touchAction: 'manipulation'
                                          }}
                                        >
                                          <GitMerge size={13} />
                                          <span>Merge</span>
                                        </button>
                                      )}
                                      {onLoadOrderToCart && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            onLoadOrderToCart(selectedOrder);
                                            onClose();
                                          }}
                                          style={{
                                            flex: '1.2 1 auto',
                                            justifyContent: 'center',
                                            height: 38,
                                            padding: '0 12px',
                                            borderRadius: 9,
                                            fontSize: 12.5,
                                            fontWeight: 800,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 4,
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            background: '#0284c7',
                                            border: '1px solid rgba(255, 255, 255, 0.14)',
                                            color: '#ffffff',
                                            touchAction: 'manipulation'
                                          }}
                                        >
                                          <Plus size={14} strokeWidth={2.4} /> Add Items
                                        </button>
                                      )}
                                    </>
                                  )}
                                  {!isFloorStaff && (isConfirmingVoid ? (
                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: '1 1 auto' }}>
                                      <button
                                        type="button"
                                        onClick={() => handleCancelOrder(selectedOrder)}
                                        style={{ flex: 1, justifyContent: 'center', display: 'inline-flex', alignItems: 'center', height: 38, padding: '0 12px', borderRadius: 9, background: '#ef4444', border: 'none', color: '#fff', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap', touchAction: 'manipulation' }}
                                      >
                                        Yes, Cancel
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmVoidId(null)}
                                        style={{ flex: 1, justifyContent: 'center', display: 'inline-flex', alignItems: 'center', height: 38, padding: '0 12px', borderRadius: 9, background: 'var(--surface-subtle)', border: '1px solid var(--border-default)', color: 'var(--text-secondary)', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', touchAction: 'manipulation' }}
                                      >
                                        No
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmVoidId(selectedOrder.id)}
                                      title="Cancel Order"
                                      style={{ flex: '1 1 auto', justifyContent: 'center', height: 38, padding: '0 10px', borderRadius: 9, background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#dc2626', fontSize: 12.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', whiteSpace: 'nowrap', touchAction: 'manipulation' }}
                                    >
                                      <Trash2 size={13} /> Cancel
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12, color: 'var(--color-label-secondary)' }}>
                                <span>Ticket {ticketNum}</span>
                                {!selectedOrder.tableName && (
                                  <span>
                                    {isDelivery ? 'Direct Delivery' : isTakeaway ? 'Takeaway' : (isOnline ? `${selectedOrder.source || 'Online'}` : 'Counter')}
                                  </span>
                                )}
                                {selectedOrder.customerPhone && (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <Phone size={11} /> {selectedOrder.customerPhone}
                                  </span>
                                )}
                                {selectedOrder.assignedWaiterName && <span>Server: {selectedOrder.assignedWaiterName}</span>}
                                {selectedOrder.assignedRiderName && <span>Rider: {selectedOrder.assignedRiderName}</span>}
                                <span>Placed {formatOrderTime(selectedOrder)}</span>
                              </div>
                              {(selectedOrder.deliveryAddress || selectedOrder.customer?.address) && (
                                <div style={{ fontSize: 11.5, color: 'var(--color-orange, #d97706)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                                  <MapPin size={12} /> {selectedOrder.deliveryAddress || selectedOrder.customer?.address}
                                </div>
                              )}
                            </div>

                            {/* Inspector Itemized Bill Breakdown (Scrollable items; Summary pinned cleanly above action bar) */}
                            <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                              {renderOrderItemRows(selectedOrder.items, currency, { showItemStatus: true })}
                            </div>

                            {/* Inline Zero-Popup Separated Discount / Tip / Touch Split Panel */}
                            {!isFloorStaff && isUnpaid && (inlineTool === 'discount' || inlineTool === 'tip' || inlineTool === 'split') && (() => {
                              const orderTotal = Math.round((Number(selectedOrder.total) || 0) * 100) / 100;
                              const cashVal = Math.max(0, Math.round((parseFloat(splitCashInput) || 0) * 100) / 100);
                              const upiVal = Math.max(0, Math.round((parseFloat(splitUpiInput) || 0) * 100) / 100);
                              const cardVal = Math.max(0, Math.round((parseFloat(splitCardInput) || 0) * 100) / 100);
                              const splitSum = Math.round((cashVal + upiVal + cardVal) * 100) / 100;
                              const remaining = Math.round((orderTotal - splitSum) * 100) / 100;
                              const mixedReady = orderTotal > 0 && Math.abs(remaining) < 0.01;
                              const discPresets = inlineDiscMode === 'percent' ? [5, 10, 15, 20] : [50, 100, 200, 500];

                              const setLegValue = (targetKey, nextVal) => {
                                const clamped = Math.max(0, Math.round((Number(nextVal) || 0) * 100) / 100);
                                const str = clamped > 0 ? String(clamped) : '';
                                if (targetKey === 'cash') setSplitCashInput(str);
                                if (targetKey === 'upi') setSplitUpiInput(str);
                                if (targetKey === 'card') setSplitCardInput(str);
                              };

                              const addCashChipToActiveLeg = (delta) => {
                                const current = splitActiveLeg === 'cash' ? cashVal : splitActiveLeg === 'upi' ? upiVal : cardVal;
                                setLegValue(splitActiveLeg, current + delta);
                              };

                              const fillRemainderFor = (targetKey) => {
                                const othersSum = (targetKey === 'cash' ? 0 : cashVal)
                                  + (targetKey === 'upi' ? 0 : upiVal)
                                  + (targetKey === 'card' ? 0 : cardVal);
                                const bal = Math.max(0, Math.round((orderTotal - othersSum) * 100) / 100);
                                setLegValue(targetKey, bal);
                              };

                              const equalShares = Array.from({ length: equalGuestCount }, (_, idx) => {
                                const baseShare = Math.floor((orderTotal / equalGuestCount) * 100) / 100;
                                const amt = idx === equalGuestCount - 1
                                  ? Math.round((orderTotal - baseShare * (equalGuestCount - 1)) * 100) / 100
                                  : baseShare;
                                return {
                                  idx,
                                  method: equalGuestMethods[idx] || 'cash',
                                  amount: amt,
                                };
                              });

                              return (
                                <div style={{
                                  borderTop: '1px solid var(--color-separator)',
                                  background: 'var(--color-bg-elevated)',
                                  padding: '12px 16px',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 10,
                                  flexShrink: 0,
                                }}>
                                  {/* Drawer Header */}
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                      <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--color-label)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                        {inlineTool === 'discount' && <><Tag size={14} color="#10b981" /> Apply Discount</>}
                                        {inlineTool === 'tip' && <><HeartHandshake size={14} color="#0284c7" /> Add Tip</>}
                                        {inlineTool === 'split' && <><Split size={14} color="#0284c7" /> Split Payment</>}
                                      </span>
                                      {inlineTool === 'split' && (
                                        <div style={{ display: 'inline-flex', background: 'var(--color-fill)', borderRadius: 9, padding: 2, gap: 2 }}>
                                          {[
                                            { id: 'mixed', label: 'Mixed' },
                                            { id: 'equal', label: 'Equal Split' },
                                          ].map(m => (
                                            <button
                                              key={m.id}
                                              type="button"
                                              onClick={() => setSplitSubMode(m.id)}
                                              style={{
                                                height: 30,
                                                padding: '0 10px',
                                                borderRadius: 7,
                                                border: 'none',
                                                fontSize: 12,
                                                fontWeight: 750,
                                                cursor: 'pointer',
                                                background: splitSubMode === m.id ? 'var(--color-card, #ffffff)' : 'transparent',
                                                color: splitSubMode === m.id ? '#0284c7' : 'var(--color-label-secondary)',
                                                touchAction: 'manipulation',
                                              }}
                                            >
                                              {m.label}
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setInlineTool(null)}
                                      aria-label="Close panel"
                                      style={{
                                        width: 34,
                                        height: 34,
                                        borderRadius: 9,
                                        border: '1px solid var(--border-default)',
                                        background: 'var(--color-fill)',
                                        color: 'var(--color-label-secondary)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        cursor: 'pointer',
                                        touchAction: 'manipulation',
                                      }}
                                    >
                                      <X size={16} />
                                    </button>
                                  </div>

                                  {/* 1. DEDICATED TOUCH DISCOUNT PANEL */}
                                  {inlineTool === 'discount' && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                      <div style={{ display: 'grid', gridTemplateColumns: 'auto repeat(4, minmax(0, 1fr))', gap: 6 }}>
                                        <div style={{ display: 'inline-flex', background: 'var(--color-fill)', borderRadius: 9, padding: 2 }}>
                                          {['percent', 'fixed'].map(mode => (
                                            <button
                                              key={mode}
                                              type="button"
                                              onClick={() => setInlineDiscMode(mode)}
                                              style={{
                                                height: 36,
                                                minWidth: 36,
                                                padding: '0 10px',
                                                borderRadius: 7,
                                                border: 'none',
                                                fontSize: 13,
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                                background: inlineDiscMode === mode ? '#0284c7' : 'transparent',
                                                color: inlineDiscMode === mode ? '#fff' : 'var(--color-label-secondary)',
                                                touchAction: 'manipulation',
                                              }}
                                            >
                                              {mode === 'percent' ? '%' : currency}
                                            </button>
                                          ))}
                                        </div>
                                        {discPresets.map(val => {
                                          const active = selectedOrder.discountType === inlineDiscMode && Math.abs((Number(selectedOrder.discount) || 0) - val) < 0.01;
                                          return (
                                            <button
                                              key={val}
                                              type="button"
                                              onClick={() => {
                                                setInlineDiscInput(String(val));
                                                handleApplyOrderAdjustment(selectedOrder, { nextDiscount: val, nextDiscountType: inlineDiscMode });
                                              }}
                                              style={{
                                                height: 40,
                                                borderRadius: 9,
                                                border: active ? '1.5px solid #10b981' : '1px solid var(--border-default)',
                                                background: active ? 'rgba(16, 185, 129, 0.14)' : 'var(--color-fill)',
                                                color: active ? '#10b981' : 'var(--color-label)',
                                                fontSize: 13,
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                                touchAction: 'manipulation',
                                              }}
                                            >
                                              {inlineDiscMode === 'percent' ? `${val}%` : `${currency}${val}`}
                                            </button>
                                          );
                                        })}
                                      </div>

                                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <input
                                          type="number"
                                          min="0"
                                          step="any"
                                          placeholder={inlineDiscMode === 'percent' ? 'Custom %' : `Custom ${currency}`}
                                          value={inlineDiscInput}
                                          onChange={e => setInlineDiscInput(e.target.value)}
                                          style={{
                                            flex: 1,
                                            height: 42,
                                            padding: '0 12px',
                                            borderRadius: 10,
                                            border: '1px solid var(--border-default)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-label)',
                                            fontSize: 14,
                                            fontWeight: 750,
                                          }}
                                        />
                                        <button
                                          type="button"
                                          onClick={() => handleApplyOrderAdjustment(selectedOrder, {
                                            nextDiscount: Math.max(0, parseFloat(inlineDiscInput) || 0),
                                            nextDiscountType: inlineDiscMode,
                                          })}
                                          style={{
                                            height: 42,
                                            padding: '0 16px',
                                            borderRadius: 10,
                                            border: 'none',
                                            background: '#0284c7',
                                            color: '#fff',
                                            fontSize: 13.5,
                                            fontWeight: 800,
                                            cursor: 'pointer',
                                            touchAction: 'manipulation',
                                          }}
                                        >
                                          Apply
                                        </button>
                                        {Number(selectedOrder.discountAmount) > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setInlineDiscInput('');
                                              handleApplyOrderAdjustment(selectedOrder, { nextDiscount: 0, nextDiscountType: 'fixed' });
                                            }}
                                            style={{
                                              height: 42,
                                              padding: '0 14px',
                                              borderRadius: 10,
                                              border: '1px solid rgba(239, 68, 68, 0.3)',
                                              background: 'rgba(239, 68, 68, 0.1)',
                                              color: '#ef4444',
                                              fontSize: 13,
                                              fontWeight: 750,
                                              cursor: 'pointer',
                                              touchAction: 'manipulation',
                                            }}
                                          >
                                            Remove
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}

                                  {/* 2. DEDICATED TOUCH TIP PANEL */}
                                  {inlineTool === 'tip' && (() => {
                                    const orderTipBase = Math.max(0, (Number(selectedOrder.total) || 0) - (Number(selectedOrder.tipAmount) || 0)) || (Number(selectedOrder.subtotal) || 0);
                                    return (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                      <div style={{ display: 'grid', gridTemplateColumns: 'auto repeat(4, minmax(0, 1fr))', gap: 6 }}>
                                        <div style={{ display: 'inline-flex', background: 'var(--color-fill)', borderRadius: 9, padding: 2 }}>
                                          {['fixed', 'percent'].map(mode => (
                                            <button
                                              key={mode}
                                              type="button"
                                              onClick={() => {
                                                setInlineTipMode(mode);
                                                setInlineTipInput('');
                                              }}
                                              style={{
                                                height: 36,
                                                minWidth: 36,
                                                padding: '0 10px',
                                                borderRadius: 7,
                                                border: 'none',
                                                fontSize: 13,
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                                background: inlineTipMode === mode ? '#0284c7' : 'transparent',
                                                color: inlineTipMode === mode ? '#fff' : 'var(--color-label-secondary)',
                                                touchAction: 'manipulation',
                                              }}
                                            >
                                              {mode === 'percent' ? '%' : currency}
                                            </button>
                                          ))}
                                        </div>
                                        {inlineTipMode === 'percent' ? (
                                          [5, 10, 15, 20].map(pct => {
                                            const computedTip = Math.round(orderTipBase * pct) / 100;
                                            const active = orderTipBase > 0 && Math.abs((Number(selectedOrder.tipAmount) || 0) - computedTip) < 0.01 && computedTip > 0;
                                            return (
                                              <button
                                                key={pct}
                                                type="button"
                                                onClick={() => {
                                                  setInlineTipInput(String(pct));
                                                  handleApplyOrderAdjustment(selectedOrder, { nextTipAmount: computedTip });
                                                }}
                                                style={{
                                                  height: 40,
                                                  borderRadius: 9,
                                                  border: active ? '1.5px solid var(--card-pay-color, #0284c7)' : '1px solid var(--border-default)',
                                                  background: active ? 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))' : 'var(--color-fill)',
                                                  color: active ? 'var(--card-pay-color, #0284c7)' : 'var(--color-label)',
                                                  fontSize: 12.5,
                                                  fontWeight: 800,
                                                  cursor: 'pointer',
                                                  display: 'flex',
                                                  flexDirection: 'column',
                                                  alignItems: 'center',
                                                  justifyContent: 'center',
                                                  lineHeight: 1.05,
                                                  touchAction: 'manipulation',
                                                }}
                                              >
                                                <span>{pct}%</span>
                                                <span style={{ fontSize: 10, opacity: 0.8 }}>{formatCurrency(computedTip, currency).replace(/\.00$/, '')}</span>
                                              </button>
                                            );
                                          })
                                        ) : (
                                          [20, 50, 100, 200].map(tipVal => {
                                            const active = Math.abs((Number(selectedOrder.tipAmount) || 0) - tipVal) < 0.01;
                                            return (
                                              <button
                                                key={tipVal}
                                                type="button"
                                                onClick={() => {
                                                  setInlineTipInput(String(tipVal));
                                                  handleApplyOrderAdjustment(selectedOrder, { nextTipAmount: tipVal });
                                                }}
                                                style={{
                                                  height: 40,
                                                  borderRadius: 9,
                                                  border: active ? '1.5px solid var(--card-pay-color, #0284c7)' : '1px solid var(--border-default)',
                                                  background: active ? 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))' : 'var(--color-fill)',
                                                  color: active ? 'var(--card-pay-color, #0284c7)' : 'var(--color-label)',
                                                  fontSize: 13,
                                                  fontWeight: 800,
                                                  cursor: 'pointer',
                                                  touchAction: 'manipulation',
                                                }}
                                              >
                                                +{currency}{tipVal}
                                              </button>
                                            );
                                          })
                                        )}
                                      </div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <input
                                          type="number"
                                          min="0"
                                          step="any"
                                          placeholder={inlineTipMode === 'percent' ? 'Custom Tip (%)' : `Custom Tip (${currency})`}
                                          value={inlineTipInput}
                                          onChange={e => setInlineTipInput(e.target.value)}
                                          style={{
                                            flex: 1,
                                            height: 42,
                                            padding: '0 12px',
                                            borderRadius: 10,
                                            border: '1px solid var(--border-default)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-label)',
                                            fontSize: 14,
                                            fontWeight: 750,
                                          }}
                                        />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const rawVal = Math.max(0, parseFloat(inlineTipInput) || 0);
                                            const nextTip = inlineTipMode === 'percent'
                                              ? Math.round(orderTipBase * rawVal) / 100
                                              : rawVal;
                                            handleApplyOrderAdjustment(selectedOrder, { nextTipAmount: nextTip });
                                          }}
                                          style={{
                                            height: 42,
                                            padding: '0 16px',
                                            borderRadius: 10,
                                            border: 'none',
                                            background: '#0284c7',
                                            color: '#fff',
                                            fontSize: 13.5,
                                            fontWeight: 800,
                                            cursor: 'pointer',
                                            touchAction: 'manipulation',
                                          }}
                                        >
                                          Apply
                                        </button>
                                        {Number(selectedOrder.tipAmount) > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setInlineTipInput('');
                                              handleApplyOrderAdjustment(selectedOrder, { nextTipAmount: 0 });
                                            }}
                                            style={{
                                              height: 42,
                                              padding: '0 14px',
                                              borderRadius: 10,
                                              border: '1px solid rgba(239, 68, 68, 0.3)',
                                              background: 'rgba(239, 68, 68, 0.1)',
                                              color: '#ef4444',
                                              fontSize: 13,
                                              fontWeight: 750,
                                              cursor: 'pointer',
                                              touchAction: 'manipulation',
                                            }}
                                          >
                                            Remove
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    );
                                  })()}

                                  {/* 3. TOUCH-FRIENDLY SPLIT PAYMENT PANEL */}
                                  {inlineTool === 'split' && splitSubMode === 'mixed' && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                      {/* 3 Large Touch Leg Cards */}
                                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                                        {[
                                          { key: 'cash', label: 'Cash', val: splitCashInput, setter: setSplitCashInput, color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)' },
                                          { key: 'upi', label: 'UPI', val: splitUpiInput, setter: setSplitUpiInput, color: 'var(--upi-color, #6d28d9)', bg: 'var(--upi-bg, rgba(139, 92, 246, 0.12))' },
                                          { key: 'card', label: 'Card', val: splitCardInput, setter: setSplitCardInput, color: 'var(--card-pay-color, #0369a1)', bg: 'var(--card-pay-bg, rgba(2, 132, 199, 0.12))' },
                                        ].map(leg => {
                                          const isFocusedLeg = splitActiveLeg === leg.key;
                                          return (
                                            <div
                                              key={leg.key}
                                              onClick={() => setSplitActiveLeg(leg.key)}
                                              style={{
                                                padding: 8,
                                                borderRadius: 11,
                                                border: isFocusedLeg ? `1.5px solid ${leg.color}` : '1px solid var(--border-default)',
                                                background: isFocusedLeg ? leg.bg : 'var(--color-bg)',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: 6,
                                                cursor: 'pointer',
                                              }}
                                            >
                                              <span style={{ fontSize: 12, fontWeight: 800, color: leg.color }}>{leg.label}</span>
                                              <input
                                                type="number"
                                                min="0"
                                                step="any"
                                                placeholder="0"
                                                value={leg.val}
                                                onFocus={() => setSplitActiveLeg(leg.key)}
                                                onChange={e => leg.setter(e.target.value)}
                                                style={{
                                                  width: '100%',
                                                  height: 40,
                                                  padding: '0 8px',
                                                  borderRadius: 8,
                                                  border: '1px solid var(--border-default)',
                                                  background: 'var(--color-card, #ffffff)',
                                                  color: 'var(--color-label)',
                                                  fontSize: 15,
                                                  fontWeight: 850,
                                                  boxSizing: 'border-box',
                                                }}
                                              />
                                              <button
                                                type="button"
                                                disabled={remaining <= 0.01}
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  fillRemainderFor(leg.key);
                                                }}
                                                style={{
                                                  height: 34,
                                                  borderRadius: 8,
                                                  border: remaining > 0.01 ? `1px solid ${leg.color}` : '1px solid var(--border-default)',
                                                  background: remaining > 0.01 ? leg.bg : 'var(--color-fill)',
                                                  color: remaining > 0.01 ? leg.color : 'var(--color-label-secondary)',
                                                  fontSize: 11.5,
                                                  fontWeight: 800,
                                                  cursor: remaining > 0.01 ? 'pointer' : 'default',
                                                  opacity: remaining > 0.01 ? 1 : 0.45,
                                                  touchAction: 'manipulation',
                                                }}
                                              >
                                                {remaining > 0.01 ? `Put ${formatCurrency(remaining, currency)}` : 'Filled'}
                                              </button>
                                            </div>
                                          );
                                        })}
                                      </div>

                                      {/* Quick Touch Amount Chips for Active Leg + Clear */}
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        {[100, 200, 500].map(chipAmt => (
                                          <button
                                            key={chipAmt}
                                            type="button"
                                            onClick={() => addCashChipToActiveLeg(chipAmt)}
                                            style={{
                                              height: 34,
                                              padding: '0 10px',
                                              borderRadius: 8,
                                              border: '1px solid var(--border-default)',
                                              background: 'var(--color-fill)',
                                              color: 'var(--color-label)',
                                              fontSize: 12,
                                              fontWeight: 750,
                                              cursor: 'pointer',
                                              touchAction: 'manipulation',
                                            }}
                                          >
                                            +{currency}{chipAmt} ({splitActiveLeg.toUpperCase()})
                                          </button>
                                        ))}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const half = Math.round((orderTotal / 2) * 100) / 100;
                                            setSplitCashInput(String(half));
                                            setSplitUpiInput(String(Math.round((orderTotal - half) * 100) / 100));
                                            setSplitCardInput('');
                                          }}
                                          style={{
                                            height: 34,
                                            padding: '0 10px',
                                            borderRadius: 8,
                                            border: '1px solid var(--border-default)',
                                            background: 'var(--color-fill)',
                                            color: 'var(--color-label)',
                                            fontSize: 12,
                                            fontWeight: 750,
                                            cursor: 'pointer',
                                            touchAction: 'manipulation',
                                          }}
                                        >
                                          50/50 Cash+UPI
                                        </button>
                                        {(cashVal > 0 || upiVal > 0 || cardVal > 0) && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setSplitCashInput('');
                                              setSplitUpiInput('');
                                              setSplitCardInput('');
                                            }}
                                            style={{
                                              height: 34,
                                              padding: '0 10px',
                                              borderRadius: 8,
                                              border: 'none',
                                              background: 'rgba(239, 68, 68, 0.1)',
                                              color: '#ef4444',
                                              fontSize: 12,
                                              fontWeight: 750,
                                              cursor: 'pointer',
                                              touchAction: 'manipulation',
                                            }}
                                          >
                                            Clear
                                          </button>
                                        )}
                                      </div>

                                      {/* Action Footer */}
                                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                                          <span style={{ fontSize: 12.5, fontWeight: 800, color: mixedReady ? '#10b981' : '#f59e0b' }}>
                                            {mixedReady
                                              ? 'Balanced ✓'
                                              : remaining > 0
                                                ? `Remaining: ${formatCurrency(remaining, currency)}`
                                                : `Over by ${formatCurrency(Math.abs(remaining), currency)}`}
                                          </span>
                                          {onOpenPayment && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                onLoadOrderToCart?.(selectedOrder);
                                                onClose();
                                                onOpenPayment({ defaultMethod: 'split', returnToOrders: true });
                                              }}
                                              style={{
                                                border: 'none',
                                                background: 'transparent',
                                                color: 'var(--color-label-secondary)',
                                                fontSize: 11.5,
                                                fontWeight: 650,
                                                cursor: 'pointer',
                                                textDecoration: 'underline',
                                              }}
                                            >
                                              Seat Split / Voucher →
                                            </button>
                                          )}
                                        </div>
                                        <button
                                          type="button"
                                          disabled={!mixedReady || settlingId === selectedOrder.id}
                                          onClick={() => {
                                            const legs = [
                                              ...(cashVal > 0 ? [{ method: 'cash', amount: cashVal }] : []),
                                              ...(upiVal > 0 ? [{ method: 'upi', amount: upiVal }] : []),
                                              ...(cardVal > 0 ? [{ method: 'card', amount: cardVal }] : []),
                                            ];
                                            handleQuickSettle(
                                              selectedOrder,
                                              'split',
                                              autoPrintOnSettle ? !selectedOrder.billPrinted : false,
                                              { splitPayments: legs }
                                            );
                                          }}
                                          style={{
                                            height: 44,
                                            padding: '0 18px',
                                            borderRadius: 11,
                                            border: 'none',
                                            background: mixedReady ? '#10b981' : 'var(--color-fill)',
                                            color: mixedReady ? '#ffffff' : 'var(--color-label-secondary)',
                                            fontSize: 13.5,
                                            fontWeight: 800,
                                            cursor: mixedReady ? 'pointer' : 'not-allowed',
                                            touchAction: 'manipulation',
                                          }}
                                        >
                                          Complete Split · {formatCurrency(orderTotal, currency)}
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                  {inlineTool === 'split' && splitSubMode === 'equal' && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                                        {[2, 3, 4].map(cnt => {
                                          const active = equalGuestCount === cnt;
                                          const perGuest = Math.round((orderTotal / cnt) * 100) / 100;
                                          return (
                                            <button
                                              key={cnt}
                                              type="button"
                                              onClick={() => setEqualGuestCount(cnt)}
                                              style={{
                                                height: 42,
                                                borderRadius: 10,
                                                border: active ? '1.5px solid #0284c7' : '1px solid var(--border-default)',
                                                background: active ? 'rgba(2, 132, 199, 0.12)' : 'var(--color-fill)',
                                                color: active ? '#0284c7' : 'var(--color-label)',
                                                fontSize: 12.5,
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                                touchAction: 'manipulation',
                                              }}
                                            >
                                              {cnt} Ways · {formatCurrency(perGuest, currency)}
                                            </button>
                                          );
                                        })}
                                      </div>

                                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        {equalShares.map(share => (
                                          <div
                                            key={share.idx}
                                            style={{
                                              display: 'flex',
                                              alignItems: 'center',
                                              justifyContent: 'space-between',
                                              gap: 8,
                                              padding: '6px 10px',
                                              borderRadius: 9,
                                              background: 'var(--color-bg)',
                                              border: '1px solid var(--border-default)',
                                            }}
                                          >
                                            <span style={{ fontSize: 12.5, fontWeight: 750, color: 'var(--color-label)' }}>
                                              Guest {share.idx + 1} · {formatCurrency(share.amount, currency)}
                                            </span>
                                            <div style={{ display: 'inline-flex', gap: 4 }}>
                                              {[
                                                { key: 'cash', label: 'Cash', color: '#10b981' },
                                                { key: 'upi', label: 'UPI', color: 'var(--upi-color, #6d28d9)' },
                                                { key: 'card', label: 'Card', color: 'var(--card-pay-color, #0369a1)' },
                                              ].map(pm => {
                                                const active = share.method === pm.key;
                                                return (
                                                  <button
                                                    key={pm.key}
                                                    type="button"
                                                    onClick={() => {
                                                      const next = [...equalGuestMethods];
                                                      next[share.idx] = pm.key;
                                                      setEqualGuestMethods(next);
                                                    }}
                                                    style={{
                                                      height: 32,
                                                      padding: '0 10px',
                                                      borderRadius: 7,
                                                      border: active ? `1.5px solid ${pm.color}` : '1px solid var(--border-default)',
                                                      background: active ? 'rgba(2, 132, 199, 0.1)' : 'var(--color-fill)',
                                                      color: active ? pm.color : 'var(--color-label-secondary)',
                                                      fontSize: 12,
                                                      fontWeight: 750,
                                                      cursor: 'pointer',
                                                      touchAction: 'manipulation',
                                                    }}
                                                  >
                                                    {pm.label}
                                                  </button>
                                                );
                                              })}
                                            </div>
                                          </div>
                                        ))}
                                      </div>

                                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                        <button
                                          type="button"
                                          disabled={orderTotal <= 0 || settlingId === selectedOrder.id}
                                          onClick={() => {
                                            handleQuickSettle(
                                              selectedOrder,
                                              'split',
                                              autoPrintOnSettle ? !selectedOrder.billPrinted : false,
                                              { splitPayments: equalShares.map(s => ({ method: s.method, amount: s.amount })) }
                                            );
                                          }}
                                          style={{
                                            height: 44,
                                            padding: '0 18px',
                                            borderRadius: 11,
                                            border: 'none',
                                            background: '#10b981',
                                            color: '#ffffff',
                                            fontSize: 13.5,
                                            fontWeight: 800,
                                            cursor: 'pointer',
                                            touchAction: 'manipulation',
                                          }}
                                        >
                                          Complete Equal Split · {formatCurrency(orderTotal, currency)}
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })()}

                            {/* Pinned Financial Summary directly above Action Dock */}
                            <div style={{
                              padding: '10px 16px',
                              borderTop: '1px solid var(--color-separator)',
                              background: 'var(--color-bg)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              fontSize: 12.5,
                              color: 'var(--color-label-secondary)',
                              flexShrink: 0
                            }}>
                              {!isFloorStaff && isUnpaid && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 6, marginBottom: 2, borderBottom: '1px dashed var(--color-separator)', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    onClick={() => openInlineAdjust(selectedOrder, 'discount')}
                                    style={{
                                      height: 36,
                                      padding: '0 12px',
                                      borderRadius: 9,
                                      border: inlineTool === 'discount' || Number(selectedOrder.discountAmount) > 0
                                        ? '1.5px solid #10b981'
                                        : '1px solid var(--border-default)',
                                      background: inlineTool === 'discount' || Number(selectedOrder.discountAmount) > 0
                                        ? 'rgba(16, 185, 129, 0.12)'
                                        : 'var(--color-fill)',
                                      color: inlineTool === 'discount' || Number(selectedOrder.discountAmount) > 0
                                        ? '#10b981'
                                        : 'var(--color-label)',
                                      fontSize: 12.5,
                                      fontWeight: 750,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 6,
                                      cursor: 'pointer',
                                      touchAction: 'manipulation',
                                    }}
                                  >
                                    <Tag size={13} />
                                    <span>{Number(selectedOrder.discountAmount) > 0 ? `Discount (-${formatCurrency(selectedOrder.discountAmount, currency)})` : 'Discount'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => openInlineAdjust(selectedOrder, 'tip')}
                                    style={{
                                      height: 36,
                                      padding: '0 12px',
                                      borderRadius: 9,
                                      border: inlineTool === 'tip' || Number(selectedOrder.tipAmount) > 0
                                        ? '1.5px solid #0284c7'
                                        : '1px solid var(--border-default)',
                                      background: inlineTool === 'tip' || Number(selectedOrder.tipAmount) > 0
                                        ? 'rgba(2, 132, 199, 0.12)'
                                        : 'var(--color-fill)',
                                      color: inlineTool === 'tip' || Number(selectedOrder.tipAmount) > 0
                                        ? '#0284c7'
                                        : 'var(--color-label)',
                                      fontSize: 12.5,
                                      fontWeight: 750,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 6,
                                      cursor: 'pointer',
                                      touchAction: 'manipulation',
                                    }}
                                  >
                                    <HeartHandshake size={13} />
                                    <span>{Number(selectedOrder.tipAmount) > 0 ? `Tip (+${formatCurrency(selectedOrder.tipAmount, currency)})` : 'Tip'}</span>
                                  </button>
                                </div>
                              )}
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span>Subtotal</span>
                                <span>{formatCurrency(selectedOrder.subtotal ?? selectedOrder.total ?? 0, currency)}</span>
                              </div>
                              {Number(selectedOrder.discountAmount) > 0 && (
                                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#10b981' }}>
                                  <span>Discount</span>
                                  <span>-{formatCurrency(selectedOrder.discountAmount, currency)}</span>
                                </div>
                              )}
                              {Number(selectedOrder.tipAmount) > 0 && (
                                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#10b981' }}>
                                  <span>Tip</span>
                                  <span>+{formatCurrency(selectedOrder.tipAmount, currency)}</span>
                                </div>
                              )}
                              {Number(selectedOrder.packagingAmount) > 0 && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span>Packaging</span>
                                  <span>{formatCurrency(selectedOrder.packagingAmount, currency)}</span>
                                </div>
                              )}
                              {Number(selectedOrder.taxTotal) > 0 && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span>Tax (GST)</span>
                                  <span>{formatCurrency(selectedOrder.taxTotal, currency)}</span>
                                </div>
                              )}
                              {Math.abs(Number(selectedOrder.roundOffAmount) || 0) > 0 && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span>Round Off</span>
                                  <span>{selectedOrder.roundOffAmount > 0 ? '+' : '-'}{formatCurrency(Math.abs(selectedOrder.roundOffAmount), currency)}</span>
                                </div>
                              )}
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', paddingTop: 6, marginTop: 2, borderTop: '1px solid var(--color-separator)', fontSize: 17, fontWeight: 900, color: 'var(--color-label)' }}>
                                <span>Total</span>
                                <span>{formatCurrency(selectedOrder.total ?? 0, currency)}</span>
                              </div>
                              {!isUnpaid && renderSplitBreakdownBlock(getOrderSplitBreakdown(selectedOrder, currency), currency)}
                            </div>

                            {/* Inspector Sticky Payment Dock (Payment actions only; kitchen status lives in header above) */}
                            {!isFloorStaff && (isUnpaid || ['pending', 'preparing', 'ready', 'served'].includes(selectedOrder.status)) && (
                            <div style={{ padding: '12px 16px', paddingBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))', borderTop: '1px solid var(--color-separator)', background: 'var(--color-bg-elevated)', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                              {isUnpaid && (
                                <>
                                  <button
                                    type="button"
                                    className="orders-btn-upi"
                                    aria-label="UPI Paid"
                                    disabled={settlingId === selectedOrder.id}
                                    onClick={() => handleQuickSettle(selectedOrder, 'upi', autoPrintOnSettle ? !selectedOrder.billPrinted : false)}
                                    style={{
                                      flex: 0.9,
                                      height: 46,
                                      borderRadius: 11,
                                      fontSize: 13.5,
                                      fontWeight: 800,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      background: 'var(--upi-bg, rgba(139, 92, 246, 0.14))',
                                      border: '1px solid var(--upi-border, rgba(139, 92, 246, 0.28))',
                                      color: 'var(--upi-color, #6d28d9)',
                                      whiteSpace: 'nowrap',
                                      touchAction: 'manipulation'
                                    }}
                                    title="Mark Paid via UPI (1-tap)"
                                  >
                                    <Smartphone size={14} /> UPI
                                  </button>

                                  <button
                                    type="button"
                                    className="orders-btn-card"
                                    aria-label="Card Paid"
                                    disabled={settlingId === selectedOrder.id}
                                    onClick={() => handleQuickSettle(selectedOrder, 'card', autoPrintOnSettle ? !selectedOrder.billPrinted : false)}
                                    style={{
                                      flex: 0.9,
                                      height: 46,
                                      borderRadius: 11,
                                      fontSize: 13.5,
                                      fontWeight: 800,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      background: 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))',
                                      border: '1px solid var(--card-pay-border, rgba(2, 132, 199, 0.28))',
                                      color: 'var(--card-pay-color, #0369a1)',
                                      whiteSpace: 'nowrap',
                                      touchAction: 'manipulation'
                                    }}
                                    title="Mark Paid via Card (1-tap)"
                                  >
                                    <CreditCard size={14} /> Card
                                  </button>

                                  <button
                                    type="button"
                                    aria-label="Cash Paid"
                                    onClick={() => handleQuickCashSettle(selectedOrder, autoPrintOnSettle ? !selectedOrder.billPrinted : false)}
                                    disabled={settlingId === selectedOrder.id}
                                    style={{
                                      flex: 1.3,
                                      height: 46,
                                      borderRadius: 11,
                                      fontSize: 14,
                                      fontWeight: 800,
                                      padding: '0 14px',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 6,
                                      cursor: 'pointer',
                                      background: '#10b981',
                                      border: 'none',
                                      color: '#ffffff',
                                      whiteSpace: 'nowrap',
                                      touchAction: 'manipulation'
                                    }}
                                  >
                                    <Zap size={15} fill="#fff" /> Cash Paid
                                  </button>

                                  <button
                                    type="button"
                                    className="orders-btn-split-more"
                                    aria-label="Split, Discount & More Options"
                                    onClick={() => openInlineAdjust(selectedOrder, 'split')}
                                    style={{
                                      flex: 0.9,
                                      height: 46,
                                      padding: '0 12px',
                                      borderRadius: 11,
                                      fontSize: 13,
                                      fontWeight: 750,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      background: inlineTool === 'split' ? 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))' : 'var(--color-fill)',
                                      border: inlineTool === 'split' ? '1px solid var(--card-pay-border, rgba(2, 132, 199, 0.35))' : '1px solid var(--border-default)',
                                      color: inlineTool === 'split' ? 'var(--card-pay-color, #0369a1)' : 'var(--color-label)',
                                      whiteSpace: 'nowrap',
                                      touchAction: 'manipulation'
                                    }}
                                    title="Split Cash / UPI / Card inline without popup"
                                  >
                                    <Split size={14} /> Split
                                  </button>
                                </>
                              )}
                              {(!isUnpaid && ['pending', 'preparing', 'ready', 'served'].includes(selectedOrder.status)) && (
                                <button
                                  type="button"
                                  onClick={() => handleMarkComplete(selectedOrder)}
                                  style={{ flex: 1, height: 46, borderRadius: 11, background: '#0051c3', border: 'none', color: '#ffffff', fontSize: 14, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, cursor: 'pointer', touchAction: 'manipulation' }}
                                >
                                  <Check size={16} strokeWidth={2.5} /> Complete
                                </button>
                              )}
                            </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* MODE A: STREAMLINED TABLE VIEW */}
                  {viewMode === 'table' && (
                    <div className="orders-table-wrapper">
                      <table className="orders-table">
                        <thead>
                          <tr>
                            <th className="col-time" style={{ width: 65 }}>Time</th>
                            <th style={{ minWidth: 120 }}>Order / Table</th>
                            <th className="col-items" style={{ minWidth: 140 }}>Items Summary</th>
                            <th className="col-status" style={{ width: 85 }}>Status</th>
                            <th style={{ width: 80, textAlign: 'right' }}>Total</th>
                            <th style={{ width: 270, textAlign: 'right' }}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {displayedOrders.map((order) => {
                            const { isOnline, isDelivery, isTakeaway, needsApproval } = classifyOrderChannel(order);
                            const isReady = order.status === 'ready';
                            const isServed = order.status === 'served';
                            const isPreparing = order.status === 'preparing';
                            const isUnpaid = isOrderUnpaid(order);
                            const elapsedSec = getOrderElapsedSeconds(order, now);
                            const elapsedMins = Math.floor(elapsedSec / 60);
                            const itemsCount = (order.items || []).reduce((sum, i) => sum + (i.qty || 1), 0);
                          const activeKitchenItems = (order.items || []).filter(
                            i => !i.skipKitchen && i.prepState !== 'hold' && !['cancelled', 'void'].includes(i.status)
                          );
                          const readyKitchenCount = activeKitchenItems.filter(i => i.status === 'ready').length;
                          const totalKitchenCount = activeKitchenItems.length;
                          const hasPartialReady = !isReady && !isServed && readyKitchenCount > 0 && readyKitchenCount < totalKitchenCount;
                            const isExpanded = expandedOrderIds.has(order.id);
                            const ticketNum = order.token ? `#${order.token}` : `#${order.id.slice(-4).toUpperCase()}`;

                            return (
                              <tr key={order.id}>
                                {/* 1. Time / Elapsed Timer */}
                                <td className="col-time">
                                  <span style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                    fontSize: 11.5,
                                    fontWeight: elapsedMins > 15 ? 800 : 600,
                                    color: elapsedMins > 25 ? '#ef4444' : (elapsedMins > 15 ? '#f59e0b' : '#10b981')
                                  }} title={`Placed at ${formatOrderTime(order)}`}>
                                    <Clock size={11} /> {formatElapsedMinutes(elapsedMins)}
                                  </span>
                                </td>

                                {/* 2. Order / Table */}
                                <td>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                      <span style={{
                                        fontWeight: 800,
                                        fontSize: 13,
                                        color: '#ffffff',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 4
                                      }}>
                                        {order.tableName ? (
                                          <><Armchair size={13} color="#10b981" /> Table {order.tableName}</>
                                        ) : isDelivery ? (
                                          <><Bike size={13} color="#f59e0b" /> Delivery</>
                                        ) : order.token ? (
                                          `Token #${order.token}`
                                        ) : (
                                          isTakeaway ? 'Takeaway' : (isOnline ? (order.source || 'Online') : 'Order')
                                        )}
                                      </span>
                                      <span style={{
                                        fontFamily: 'var(--font-mono, monospace)',
                                        fontSize: 10,
                                        color: 'var(--color-label-tertiary, #94a3b8)',
                                        background: 'rgba(255, 255, 255, 0.06)',
                                        padding: '1px 4px',
                                        borderRadius: 4
                                      }}>
                                        {ticketNum}
                                      </span>
                                      {isOnline && (
                                        <span className="badge badge-purple" style={{ fontSize: 9, padding: '1px 5px' }}>
                                          {order.source || 'Online'}
                                        </span>
                                      )}
                                    </div>
                                    {order.customerName && (
                                      <span style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                                        {order.customerName}
                                      </span>
                                    )}

                                    {/* Mobile-only compact subtitle with timer and status */}
                                    <div className="orders-mobile-sub">
                                      <span style={{ fontSize: 11, fontWeight: 700, color: elapsedMins > 25 ? '#ef4444' : (elapsedMins > 15 ? '#f59e0b' : '#10b981') }}>
                                        ⏱️ {formatElapsedMinutes(elapsedMins)}
                                      </span>
                                      <span className={`badge ${isReady ? 'badge-green' : (order.status === 'completed' && isUnpaid ? 'badge-red' : 'badge-yellow')}`} style={{ fontSize: 10, padding: '1px 6px' }}>
                                        {needsApproval ? 'Needs Approval' : isReady ? 'READY' : (order.status === 'completed' && isUnpaid ? 'SERVED DUE' : isServed ? 'Served' : isPreparing ? 'Preparing' : 'In Kitchen')}
                                      </span>
                                      <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                                        {itemsCount} {itemsCount === 1 ? 'item' : 'items'}
                                      </span>
                                    </div>
                                  </div>
                                </td>

                                {/* 3. Items Summary */}
                                <td className="col-items">
                                  <div 
                                    onClick={() => toggleOrderExpand(order.id)} 
                                    style={{ cursor: 'pointer' }}
                                    title="Click to view full dish breakdown"
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                      <span style={{ fontSize: 12, color: 'var(--color-label)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 180 }}>
                                        {(order.items || []).map(i => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name}`).join(', ')}
                                      </span>
                                      <span style={{ color: 'var(--color-label-tertiary)' }}>
                                        {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                      </span>
                                    </div>
                                    <span style={{ fontSize: 10, color: 'var(--color-label-tertiary)' }}>
                                      {itemsCount} {itemsCount === 1 ? 'item' : 'items'}
                                    </span>

                                    {/* Expanded Item Breakdown */}
                                    {isExpanded && (
                                      <div style={{
                                        marginTop: 6,
                                        padding: '6px 8px',
                                        background: 'var(--color-bg-elevated)',
                                        borderRadius: 6,
                                        border: '1px solid var(--color-separator)',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: 3
                                      }}>
                                        {renderOrderItemRows(order.items, currency, { compact: true, showItemStatus: true })}
                                      </div>
                                    )}
                                  </div>
                                </td>

                                {/* 4. Status Badges (Single-line, clean) */}
                                <td className="col-status">
                                  <div style={{ display: 'flex', alignItems: 'center' }}>
                                    {isReady ? (
                                      <span style={{
                                        background: 'rgba(16, 185, 129, 0.2)',
                                        color: '#34d399',
                                        border: '1px solid rgba(16, 185, 129, 0.5)',
                                        padding: '2px 8px',
                                        borderRadius: 6,
                                        fontSize: 10.5,
                                        fontWeight: 800,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 4,
                                        whiteSpace: 'nowrap'
                                      }}>
                                        <span style={{ width: 5, height: 5, borderRadius: '50%', background: '#34d399' }} />
                                        READY
                                      </span>
                                    ) : order.status === 'completed' && isUnpaid ? (
                                      <span style={{
                                        background: 'rgba(239, 68, 68, 0.15)',
                                        color: '#f87171',
                                        border: '1px solid rgba(239, 68, 68, 0.4)',
                                        padding: '2px 8px',
                                        borderRadius: 6,
                                        fontSize: 10.5,
                                        fontWeight: 800,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 4,
                                        whiteSpace: 'nowrap'
                                      }}>
                                        <AlertCircle size={9} /> SERVED DUE
                                      </span>
                                    ) : (
                                      <span style={{
                                        background: needsApproval ? 'rgba(168, 85, 247, 0.16)' : isServed ? 'rgba(56, 189, 248, 0.16)' : 'rgba(245, 158, 11, 0.15)',
                                        color: needsApproval ? '#c084fc' : isServed ? '#38bdf8' : '#fbbf24',
                                        border: `1px solid ${needsApproval ? 'rgba(168, 85, 247, 0.4)' : isServed ? 'rgba(56, 189, 248, 0.4)' : 'rgba(245, 158, 11, 0.4)'}`,
                                        padding: '2px 8px',
                                        borderRadius: 6,
                                        fontSize: 10.5,
                                        fontWeight: 700,
                                        whiteSpace: 'nowrap'
                                      }}>
                                        {needsApproval ? 'Needs Approval' : isServed ? 'Served' : isPreparing ? 'Preparing' : 'In Kitchen'}
                                      </span>
                                    )}
                                    {!isUnpaid && (
                                      <span style={{
                                        background: 'rgba(16, 185, 129, 0.14)',
                                        color: '#34d399',
                                        border: '1px solid rgba(16, 185, 129, 0.35)',
                                        padding: '2px 6px',
                                        borderRadius: 6,
                                        fontSize: 10,
                                        fontWeight: 800,
                                        whiteSpace: 'nowrap'
                                      }}>
                                        Paid
                                      </span>
                                    )}
                                    {order.billPrinted && (
                                      <span style={{
                                        background: 'rgba(2, 132, 199, 0.14)',
                                        color: '#0284c7',
                                        border: '1px solid rgba(2, 132, 199, 0.32)',
                                        padding: '2px 6px',
                                        borderRadius: 6,
                                        fontSize: 10,
                                        fontWeight: 750,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 3,
                                        whiteSpace: 'nowrap'
                                      }}>
                                        <Check size={9} strokeWidth={2.8} /> Printed
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* 5. Total Amount */}
                                <td style={{ textAlign: 'right' }}>
                                  <span style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--color-label)', letterSpacing: '-0.2px', fontVariantNumeric: 'tabular-nums' }}>
                                    {String(formatCurrency(order.total ?? 0, currency) || '').replace(/\.00$/, '')}
                                  </span>
                                </td>

                                {/* 6. Tablet-Friendly Touch Actions (40px+ Hit Targets) */}
                                <td style={{ textAlign: 'right', paddingTop: 10, paddingBottom: 10 }}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                                    {/* Edit Order in Cart */}
                                    {onLoadOrderToCart && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          onLoadOrderToCart(order);
                                          onClose();
                                        }}
                                        style={{
                                          height: 40,
                                          fontSize: 12.5,
                                          fontWeight: 700,
                                          padding: '0 13px',
                                          borderRadius: 9,
                                          background: 'var(--color-fill)',
                                          border: '1px solid var(--color-separator)',
                                          color: 'var(--color-label)',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 5,
                                          cursor: 'pointer',
                                          whiteSpace: 'nowrap',
                                          touchAction: 'manipulation'
                                        }}
                                        title="Edit or add items to this order in POS"
                                      >
                                        <Plus size={13} strokeWidth={2} /> Add Items
                                      </button>
                                    )}

                                    {/* Print Bill (42x40 touch target) */}
                                    <button
                                      type="button"
                                      onClick={() => handlePrint(order)}
                                      className="orders-btn-bill"
                                      aria-label={order.billPrinted ? 'Bill printed — tap to reprint' : 'Print Bill'}
                                      style={{
                                        width: 42,
                                        height: 40,
                                        padding: 0,
                                        borderRadius: 9,
                                        background: 'var(--color-fill)',
                                        border: '1px solid var(--color-separator)',
                                        color: 'var(--color-label)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        cursor: 'pointer',
                                        touchAction: 'manipulation'
                                      }}
                                      title={order.billPrinted ? "Bill already printed — tap to reprint" : "Print Customer Bill"}
                                    >
                                      <Printer size={16} />
                                    </button>

                                    {openMergeableOrders.length >= 2 && isUnpaid && (
                                      <button
                                        type="button"
                                        onClick={() => openMergePicker(order)}
                                        aria-label="Merge Order"
                                        title="Merge with another open order"
                                        style={{
                                          width: 42,
                                          height: 40,
                                          padding: 0,
                                          borderRadius: 9,
                                          background: 'rgba(139, 92, 246, 0.12)',
                                          border: '1px solid rgba(139, 92, 246, 0.3)',
                                          color: '#7c3aed',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                          cursor: 'pointer',
                                          touchAction: 'manipulation'
                                        }}
                                      >
                                        <GitMerge size={15} />
                                      </button>
                                    )}

                                    {/* Settle (1-tap UPI / Card / Cash) */}
                                    {!isFloorStaff && (isUnpaid ? (
                                      <>
                                        <button
                                          type="button"
                                          className="orders-btn-upi"
                                          aria-label="UPI Paid"
                                          disabled={settlingId === order.id}
                                          onClick={() => handleQuickSettle(order, 'upi', autoPrintOnSettle ? !order.billPrinted : false)}
                                          style={{
                                            height: 40,
                                            padding: '0 10px',
                                            borderRadius: 9,
                                            background: 'var(--upi-bg, rgba(139, 92, 246, 0.14))',
                                            border: '1px solid var(--upi-border, rgba(139, 92, 246, 0.28))',
                                            color: 'var(--upi-color, #6d28d9)',
                                            fontSize: 12,
                                            fontWeight: 750,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: 4,
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            touchAction: 'manipulation'
                                          }}
                                          title="Mark Paid via UPI (1-tap)"
                                        >
                                          <Smartphone size={13} /> UPI
                                        </button>

                                        <button
                                          type="button"
                                          className="orders-btn-card"
                                          aria-label="Card Paid"
                                          disabled={settlingId === order.id}
                                          onClick={() => handleQuickSettle(order, 'card', autoPrintOnSettle ? !order.billPrinted : false)}
                                          style={{
                                            height: 40,
                                            padding: '0 10px',
                                            borderRadius: 9,
                                            background: 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))',
                                            border: '1px solid var(--card-pay-border, rgba(2, 132, 199, 0.28))',
                                            color: 'var(--card-pay-color, #0369a1)',
                                            fontSize: 12,
                                            fontWeight: 750,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: 4,
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            touchAction: 'manipulation'
                                          }}
                                          title="Mark Paid via Card (1-tap)"
                                        >
                                          <CreditCard size={13} /> Card
                                        </button>

                                        {/* Single Clean Cash Paid Action */}
                                        <button
                                          type="button"
                                          aria-label="Cash Paid"
                                          onClick={() => handleQuickCashSettle(order, autoPrintOnSettle ? !order.billPrinted : false)}
                                          disabled={settlingId === order.id}
                                          style={{
                                            height: 40,
                                            fontSize: 12.5,
                                            fontWeight: 800,
                                            padding: '0 14px',
                                            borderRadius: 9,
                                            background: '#10b981',
                                            border: '1px solid rgba(52, 211, 153, 0.4)',
                                            color: '#ffffff',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: 5,
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            flexShrink: 0,
                                            touchAction: 'manipulation'
                                          }}
                                          title={order.billPrinted ? "Cash Paid (Duplicate print skipped)" : "Mark Cash Paid"}
                                        >
                                          <Zap size={13} fill="#fff" /> Cash Paid
                                        </button>

                                        <button
                                          type="button"
                                          className="orders-btn-split-more"
                                          aria-label="Split, Discount & More Options"
                                          onClick={() => {
                                            setSelectedOrderId(order.id);
                                            setViewMode('split');
                                            openInlineAdjust(order, 'split');
                                          }}
                                          style={{
                                            height: 40,
                                            padding: '0 10px',
                                            borderRadius: 9,
                                            background: 'var(--color-fill)',
                                            border: '1px solid var(--color-separator)',
                                            color: 'var(--color-label)',
                                            fontSize: 12,
                                            fontWeight: 700,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: 4,
                                            cursor: 'pointer',
                                            whiteSpace: 'nowrap',
                                            touchAction: 'manipulation'
                                          }}
                                          title="Split / Discount / Tip inline"
                                        >
                                          <Split size={13} /> Split
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleMarkComplete(order)}
                                        style={{
                                          height: 40,
                                          fontSize: 12.5,
                                          fontWeight: 800,
                                          padding: '0 14px',
                                          borderRadius: 9,
                                          background: 'var(--color-primary, #3b82f6)',
                                          border: 'none',
                                          color: '#ffffff',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 5,
                                          cursor: 'pointer',
                                          touchAction: 'manipulation'
                                        }}
                                      >
                                        <Check size={14} strokeWidth={2.5} /> Done
                                      </button>
                                    ))}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* MODE B: VISUAL CARDS VIEW */}
                  {viewMode === 'cards' && (
                    <div className="orders-cards-grid">
                      {displayedOrders.map(order => {
                        const { isOnline, isDelivery, isTakeaway, needsApproval } = classifyOrderChannel(order);
                        const isReady = order.status === 'ready';
                        const isOnlinePending = needsApproval;
                        const isUnpaid = isOrderUnpaid(order);
                        const elapsedSec = getOrderElapsedSeconds(order, now);
                        const elapsedMins = Math.floor(elapsedSec / 60);
                        const itemsCount = (order.items || []).reduce((sum, i) => sum + (i.qty || 1), 0);
                        const isExpanded = expandedOrderIds.has(order.id);
                        const cleanTableName = String(order.tableName || '').trim();
                        const cleanCustomerName = String(order.customerName || '').trim();
                        const displayCustomerName = cleanCustomerName && cleanCustomerName.toLowerCase() !== 'customer' ? cleanCustomerName : '';
                        const displayPhone = String(order.customerPhone || order.customer?.phone || '').trim();
                        const displayAddress = String(order.deliveryAddress || order.customerAddress || order.customer?.address || '').trim();

                        return (
                          <div
                            key={order.id}
                            style={{
                              background: 'var(--surface-card)',
                              borderRadius: 16,
                              border: 'none',
                              padding: '14px 16px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 10,
                              position: 'relative',
                              zIndex: activeTableMenuOrderId === order.id ? 25 : undefined,
                              boxShadow: isOnlinePending
                                ? '0 0 0 1.5px rgba(168, 85, 247, 0.55), var(--shadow-sm)'
                                : isReady
                                  ? '0 0 0 1.5px rgba(16, 185, 129, 0.5), var(--shadow-sm)'
                                  : 'var(--shadow-sm)',
                            }}
                          >
                            {/* Top Bar: Table/Order Title + Meta Info on Left, Bill Amount on Right */}
                            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', position: 'relative' }}>
                                  {cleanTableName ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setActiveTableMenuOrderId(prev => prev === order.id ? null : order.id);
                                      }}
                                      title="Tap to move table, open floor map, or edit items"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        padding: '3px 9px 3px 6px',
                                        borderRadius: 8,
                                        border: 'none',
                                        outline: 'none',
                                        background: activeTableMenuOrderId === order.id ? 'rgba(99, 102, 241, 0.14)' : 'transparent',
                                        fontSize: 16,
                                        fontWeight: 800,
                                        color: 'var(--color-label)',
                                        letterSpacing: '-0.3px',
                                        cursor: 'pointer'
                                      }}
                                    >
                                      <span>Table {cleanTableName}</span>
                                      <ChevronDown size={14} style={{ opacity: 0.7 }} />
                                    </button>
                                  ) : (
                                    <span style={{ fontSize: 16, fontWeight: 800, color: 'var(--color-label)', letterSpacing: '-0.3px' }}>
                                      {order.token
                                        ? `Token #${order.token}`
                                        : (isDelivery ? 'Delivery' : (isTakeaway ? 'Takeaway' : (isOnline ? 'Online Order' : 'Order')))}
                                    </span>
                                  )}

                                  {cleanTableName && activeTableMenuOrderId === order.id && (() => {
                                    const occupiedIds = new Set();
                                    const occupiedNames = new Set();
                                    (activeOrders || []).forEach(o => {
                                      const st = String(o.status || '').toLowerCase();
                                      if (['cancelled', 'void', 'voided', 'settled'].includes(st)) return;
                                      if (o.tableId) occupiedIds.add(o.tableId);
                                      if (o.tableName) occupiedNames.add(String(o.tableName).trim().toLowerCase());
                                    });
                                    const currentNorm = String(cleanTableName).trim().toLowerCase();
                                    const seenNames = new Set();
                                    const freeTables = (tables || [])
                                      .filter(t => {
                                        if (!t || t.deleted === true || t.isActive === false) return false;
                                        if (t.id === order.tableId) return false;
                                        const norm = String(t.name || '').trim().toLowerCase();
                                        if (!norm || norm === currentNorm) return false;
                                        if (occupiedIds.has(t.id) || occupiedNames.has(norm) || t.status === 'occupied') return false;
                                        if (seenNames.has(norm)) return false;
                                        seenNames.add(norm);
                                        return true;
                                      })
                                      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' }));
                                    return (
                                      <div
                                        onClick={e => e.stopPropagation()}
                                        style={{
                                          position: 'absolute',
                                          top: 'calc(100% + 8px)',
                                          left: 0,
                                          zIndex: 40,
                                          width: 'min(92vw, 380px)',
                                          padding: 14,
                                          borderRadius: 16,
                                          background: 'var(--color-bg-elevated, rgba(22, 26, 38, 0.96))',
                                          WebkitBackdropFilter: 'blur(20px) saturate(160%)',
                                          backdropFilter: 'blur(20px) saturate(160%)',
                                          border: '1px solid var(--color-separator-opaque, rgba(255,255,255,0.14))',
                                          boxShadow: '0 18px 44px rgba(0,0,0,0.48)',
                                          display: 'flex',
                                          flexDirection: 'column',
                                          gap: 10
                                        }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 2px' }}>
                                          <span style={{ fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-label-secondary)' }}>
                                            Table {cleanTableName} Controls
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => setActiveTableMenuOrderId(null)}
                                            style={{ background: 'rgba(148, 163, 184, 0.14)', border: 'none', borderRadius: 8, width: 30, height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-label-secondary)', cursor: 'pointer' }}
                                            aria-label="Close table controls"
                                          >
                                            <X size={15} />
                                          </button>
                                        </div>

                                        {freeTables.length > 0 && (
                                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--color-label-tertiary)' }}>
                                              Move to Free Table
                                            </span>
                                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(64px, 1fr))', gap: 8, maxHeight: 220, overflowY: 'auto', paddingRight: 2 }}>
                                              {freeTables.map(ft => (
                                                <button
                                                  key={ft.id}
                                                  type="button"
                                                  disabled={movingTableId === ft.id}
                                                  onClick={() => handleMoveOrderTable(order, ft)}
                                                  style={{
                                                    minHeight: 44,
                                                    padding: '0 8px',
                                                    borderRadius: 10,
                                                    border: '1px solid rgba(129, 140, 248, 0.4)',
                                                    background: 'rgba(99, 102, 241, 0.18)',
                                                    color: '#c7d2fe',
                                                    fontSize: 13,
                                                    fontWeight: 800,
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    whiteSpace: 'nowrap',
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                    touchAction: 'manipulation'
                                                  }}
                                                >
                                                  {movingTableId === ft.id ? '...' : ft.name}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                        )}

                                        <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
                                          <button
                                            type="button"
                                            className="btn btn-secondary"
                                            style={{ flex: 1, fontSize: 13.5, fontWeight: 700, minHeight: 46, borderRadius: 11 }}
                                            onClick={() => {
                                              setActiveTableMenuOrderId(null);
                                              onClose();
                                              window.dispatchEvent(new CustomEvent('kiwi:open-tables'));
                                            }}
                                          >
                                            <LayoutGrid size={15} /> Floor Map
                                          </button>
                                          {openMergeableOrders.length >= 2 && isUnpaid && (
                                        <button
                                          type="button"
                                          id="orders-inspector-merge-btn"
                                          onClick={() => openMergePicker(selectedOrder)}
                                          title="Merge another Takeaway, Delivery, or Table order into one combined bill"
                                          style={{
                                            height: 42,
                                            padding: '0 12px',
                                            borderRadius: 10,
                                            fontSize: 13,
                                            fontWeight: 700,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 5,
                                            cursor: 'pointer',
                                            background: 'rgba(139, 92, 246, 0.12)',
                                            border: '1px solid rgba(139, 92, 246, 0.32)',
                                            color: '#7c3aed',
                                            touchAction: 'manipulation'
                                          }}
                                        >
                                          <GitMerge size={14} />
                                          <span>Merge</span>
                                        </button>
                                      )}
                                      {onLoadOrderToCart && (
                                            <button
                                              type="button"
                                              className="btn btn-primary"
                                              style={{ flex: 1, fontSize: 13.5, fontWeight: 700, minHeight: 46, borderRadius: 11 }}
                                              onClick={() => {
                                                setActiveTableMenuOrderId(null);
                                                onLoadOrderToCart(order);
                                                onClose();
                                              }}
                                            >
                                              <Edit2 size={15} /> Edit Check
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })()}
                                  {isOnline && (
                                    <span style={{
                                      fontSize: 10,
                                      fontWeight: 800,
                                      textTransform: 'uppercase',
                                      background: 'rgba(168, 85, 247, 0.2)',
                                      color: '#c084fc',
                                      padding: '2px 6px',
                                      borderRadius: 4,
                                      border: '1px solid rgba(168, 85, 247, 0.4)'
                                    }}>
                                      {order.source ? String(order.source).toUpperCase() : 'ONLINE'}
                                    </span>
                                  )}
                                  {isReady && (
                                    <span style={{
                                      background: 'rgba(16, 185, 129, 0.2)',
                                      color: '#34d399',
                                      border: '1px solid rgba(16, 185, 129, 0.5)',
                                      padding: '2px 7px',
                                      borderRadius: 6,
                                      fontSize: 11,
                                      fontWeight: 800,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4
                                    }}>
                                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#34d399' }} />
                                      READY
                                    </span>
                                  )}
                                  {order.status === 'completed' && isUnpaid && (
                                    <span style={{
                                      background: 'rgba(239, 68, 68, 0.2)',
                                      color: '#f87171',
                                      border: '1px solid rgba(239, 68, 68, 0.5)',
                                      padding: '2px 7px',
                                      borderRadius: 6,
                                      fontSize: 11,
                                      fontWeight: 800,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4
                                    }}>
                                      <AlertCircle size={11} />
                                      SERVED · DUE
                                    </span>
                                  )}
                                  {order.billPrinted && isUnpaid && (
                                    <span style={{
                                      background: 'rgba(56, 189, 248, 0.12)',
                                      color: '#38bdf8',
                                      border: '1px solid rgba(56, 189, 248, 0.3)',
                                      padding: '2px 7px',
                                      borderRadius: 6,
                                      fontSize: 10.5,
                                      fontWeight: 700,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 3.5
                                    }}>
                                      <Printer size={10} /> Bill Printed
                                    </span>
                                  )}
                                  {openMergeableOrders.length >= 2 && isUnpaid && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openMergePicker(order);
                                      }}
                                      style={{
                                        background: 'rgba(139, 92, 246, 0.12)',
                                        color: '#7c3aed',
                                        border: '1px solid rgba(139, 92, 246, 0.3)',
                                        padding: '2px 8px',
                                        borderRadius: 6,
                                        fontSize: 11,
                                        fontWeight: 750,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 4,
                                        cursor: 'pointer',
                                        touchAction: 'manipulation'
                                      }}
                                      title="Merge with another open order"
                                    >
                                      <GitMerge size={11} /> Merge
                                    </button>
                                  )}
                                </div>

                                <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 3, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <span>{itemsCount} items</span>
                                  <span>•</span>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: elapsedMins > 25 ? '#dc2626' : (elapsedMins > 15 ? '#d97706' : 'var(--color-label-secondary)'), fontWeight: elapsedMins > 15 ? 700 : 500 }}>
                                    <Clock size={11} /> {formatElapsedMinutes(elapsedMins)}
                                  </span>
                                  {displayCustomerName && (
                                    <>
                                      <span>•</span>
                                      <span style={{ color: 'var(--color-label)', fontWeight: 600 }}>{displayCustomerName}</span>
                                    </>
                                  )}
                                </div>
                                {(isDelivery || isOnline) && (displayPhone || displayAddress) && (
                                  <div style={{
                                    marginTop: 4,
                                    fontSize: 11.5,
                                    color: 'var(--color-label-secondary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    minWidth: 0,
                                    overflow: 'hidden'
                                  }}>
                                    {displayPhone && (
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3.5, flexShrink: 0, fontWeight: 600, color: 'var(--color-label)' }}>
                                        <Phone size={10.5} color="#38bdf8" /> {displayPhone}
                                      </span>
                                    )}
                                    {displayAddress && (
                                      <span
                                        title={displayAddress}
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 3.5,
                                          minWidth: 0,
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: isExpanded ? 'normal' : 'nowrap'
                                        }}
                                      >
                                        <MapPin size={10.5} color="#f59e0b" style={{ flexShrink: 0 }} />
                                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{displayAddress}</span>
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>

                              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                <span style={{ fontSize: 18, fontWeight: 800, color: 'var(--color-label)', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' }}>
                                  {formatCurrency(order.total ?? 0, currency)}
                                </span>
                              </div>
                            </div>

                            {/* Items Preview Line */}
                            <div
                              onClick={() => toggleOrderExpand(order.id)}
                              style={{ cursor: 'pointer', padding: '4px 0' }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ fontSize: 12, color: 'var(--text-secondary)', opacity: 0.85, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                                  {(order.items || []).map(i => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name}`).join(', ')}
                                </span>
                                <span style={{ color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center' }}>
                                  {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                </span>
                              </div>

                              {isExpanded && (
                                <div style={{
                                  marginTop: 8,
                                  padding: '8px 10px',
                                  background: 'var(--surface-subtle)',
                                  borderRadius: 8,
                                  border: '1px solid var(--border-default)',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 6
                                }}>
                                  {renderOrderItemRows(order.items, currency, { compact: true })}
                                </div>
                              )}
                            </div>

                            {/* Action Buttons — clean minimal touch-optimized tiles */}
                            <div style={{ display: 'flex', alignItems: 'stretch', gap: 8, paddingTop: 6, marginTop: 'auto', width: '100%' }}>
                              {onLoadOrderToCart && (
                                <button
                                  type="button"
                                  className="active-order-tile-btn"
                                  onClick={() => {
                                    onLoadOrderToCart(order);
                                    onClose();
                                  }}
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    height: 58,
                                    padding: '6px 4px',
                                    borderRadius: 12,
                                    background: 'var(--color-fill)',
                                    border: '1px solid rgba(148, 163, 184, 0.12)',
                                    color: 'var(--color-label)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 5,
                                    cursor: 'pointer',
                                    touchAction: 'manipulation'
                                  }}
                                >
                                  <Plus size={18} strokeWidth={1.85} />
                                  <span style={{ fontSize: 11, fontWeight: 600, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>Add Items</span>
                                </button>
                              )}

                              <button
                                type="button"
                                className="active-order-tile-btn"
                                onClick={() => handlePrint(order)}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  height: 58,
                                  padding: '6px 4px',
                                  borderRadius: 12,
                                  background: 'var(--color-fill)',
                                  border: '1px solid rgba(148, 163, 184, 0.12)',
                                  color: 'var(--color-label)',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 5,
                                  cursor: 'pointer',
                                  touchAction: 'manipulation'
                                }}
                              >
                                <Printer size={18} strokeWidth={1.75} />
                                <span style={{ fontSize: 11, fontWeight: 600, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{order.billPrinted ? 'Reprint' : (isFloorStaff ? 'Pre-Bill' : 'Print Bill')}</span>
                              </button>

                              {!isFloorStaff && (isUnpaid ? (
                                <>
                                  <button
                                    type="button"
                                    className="active-order-tile-btn"
                                    aria-label="UPI Paid"
                                    disabled={settlingId === order.id}
                                    onClick={() => handleQuickSettle(order, 'upi', autoPrintOnSettle ? !order.billPrinted : false)}
                                    style={{
                                      flex: 0.9,
                                      minWidth: 0,
                                      height: 58,
                                      padding: '6px 4px',
                                      borderRadius: 12,
                                      background: 'var(--upi-bg, rgba(139, 92, 246, 0.14))',
                                      border: '1px solid var(--upi-border, rgba(139, 92, 246, 0.25))',
                                      color: 'var(--upi-color, #6d28d9)',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      touchAction: 'manipulation'
                                    }}
                                  >
                                    <Smartphone size={17} strokeWidth={1.9} />
                                    <span style={{ fontSize: 11, fontWeight: 700, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>UPI</span>
                                  </button>

                                  <button
                                    type="button"
                                    className="active-order-tile-btn"
                                    aria-label="Card Paid"
                                    disabled={settlingId === order.id}
                                    onClick={() => handleQuickSettle(order, 'card', autoPrintOnSettle ? !order.billPrinted : false)}
                                    style={{
                                      flex: 0.9,
                                      minWidth: 0,
                                      height: 58,
                                      padding: '6px 4px',
                                      borderRadius: 12,
                                      background: 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))',
                                      border: '1px solid var(--card-pay-border, rgba(2, 132, 199, 0.25))',
                                      color: 'var(--card-pay-color, #0369a1)',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      touchAction: 'manipulation'
                                    }}
                                  >
                                    <CreditCard size={17} strokeWidth={1.9} />
                                    <span style={{ fontSize: 11, fontWeight: 700, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>Card</span>
                                  </button>

                                  <button
                                    type="button"
                                    className="active-order-tile-btn"
                                    aria-label="Cash Paid"
                                    onClick={() => handleQuickCashSettle(order, autoPrintOnSettle ? !order.billPrinted : false)}
                                    disabled={settlingId === order.id}
                                    style={{
                                      flex: 1.15,
                                      minWidth: 0,
                                      height: 58,
                                      padding: '6px 4px',
                                      borderRadius: 12,
                                      background: '#059669',
                                      border: 'none',
                                      color: '#ffffff',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      touchAction: 'manipulation'
                                    }}
                                  >
                                    <Zap size={18} strokeWidth={2} />
                                    <span style={{ fontSize: 11, fontWeight: 700, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>Cash Paid</span>
                                  </button>

                                  <button
                                    type="button"
                                    className="active-order-tile-btn"
                                    aria-label="Split, Discount & More Options"
                                    onClick={() => {
                                      setSelectedOrderId(order.id);
                                      setViewMode('split');
                                      openInlineAdjust(order, 'split');
                                    }}
                                    style={{
                                      flex: 0.9,
                                      minWidth: 0,
                                      height: 58,
                                      padding: '6px 4px',
                                      borderRadius: 12,
                                      background: 'var(--color-fill)',
                                      border: '1px solid rgba(148, 163, 184, 0.14)',
                                      color: 'var(--color-label)',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      cursor: 'pointer',
                                      touchAction: 'manipulation'
                                    }}
                                  >
                                    <Split size={17} strokeWidth={1.9} />
                                    <span style={{ fontSize: 11, fontWeight: 700, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>Split</span>
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleMarkComplete(order)}
                                  style={{
                                    flex: 1.15,
                                    minWidth: 0,
                                    height: 54,
                                    padding: '6px 4px',
                                    borderRadius: 11,
                                    background: 'var(--color-primary, #3b82f6)',
                                    border: 'none',
                                    color: '#ffffff',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 4,
                                    cursor: 'pointer',
                                    touchAction: 'manipulation'
                                  }}
                                >
                                  <Check size={19} strokeWidth={2.5} />
                                  <span style={{ fontSize: 10.5, fontWeight: 800, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>Complete</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {/* TAB 2: COMPLETED ORDERS — Responsive Master–Detail Split View */}
              {activeTab === 'completed' && (
                <div className={`orders-split-layout ${mobileDetailOpen ? 'is-mobile-detail' : ''}`}>
                  {/* Left Pane: Settled Bills Queue */}
                  <div className="orders-split-list">
                    {displayedOrders.map(order => {
                      const ticketNum = order.token ? `#${order.token}` : `#${order.id.slice(-4).toUpperCase()}`;
                      const rawMethod = String(order.paymentMethod || '').trim();
                      const method = (!rawMethod || rawMethod.toLowerCase().includes('unpaid'))
                        ? (order.isPrivateSale ? 'SETTLED' : 'CASH')
                        : rawMethod.toUpperCase();
                      const isDelivery =
                        order.type === 'delivery' ||
                        (order.type === 'online' && order.orderType !== 'takeaway' && order.orderType !== 'pickup') ||
                        Boolean(order.platform);
                      const channelLabel = order.tableName
                        ? `Table ${order.tableName}`
                        : isDelivery
                          ? `${order.platform ? `Delivery · ${order.platform}` : 'Delivery'}${order.token ? ` · #${order.token}` : ''}`
                          : (order.token ? `Token #${order.token}` : 'Walk-in / Takeaway');
                      const itemsCount = (order.items || []).reduce((sum, i) => sum + (i.qty || 1), 0);
                      const settledTimeDisplay = formatOrderTimestamp(
                        order,
                        ['paidAt', 'updatedAt', 'createdAt'],
                        { includeDate: historyRange !== 'today' }
                      );
                      const isSelected = selectedOrder?.id === order.id;
                      const unpaid = isOrderUnpaid(order);
                      const splitBreakdown = !unpaid && method === 'SPLIT' ? getOrderSplitBreakdown(order, currency) : null;

                      return (
                        <button
                          key={order.id}
                          type="button"
                          onClick={() => {
                            setSelectedOrderId(order.id);
                            setMobileDetailOpen(true);
                          }}
                          className={`orders-split-row ${isSelected ? 'is-selected' : ''}`}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, width: '100%' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, overflow: 'hidden' }}>
                              <span className="orders-split-title" style={{ fontWeight: 800, fontSize: 15.5, color: 'var(--color-label)', display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                {order.tableName ? (
                                  <><Armchair size={15} color="#10b981" className="orders-split-icon" /> {channelLabel}</>
                                ) : isDelivery ? (
                                  <><Bike size={15} color="#f59e0b" className="orders-split-icon" /> {channelLabel}</>
                                ) : (
                                  channelLabel
                                )}
                              </span>
                              <span className="orders-split-ticket" style={{ fontFamily: 'var(--font-mono, monospace)', fontWeight: 700, fontSize: 12.5, color: 'var(--text-2)', flexShrink: 0 }}>
                                {ticketNum}
                              </span>
                              {order.customerName && (
                                <span className="orders-split-meta" style={{ fontSize: 13, color: 'var(--text-secondary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  · {order.customerName}
                                </span>
                              )}
                            </div>
                            <span className="orders-split-total" style={{ fontSize: 16, fontWeight: 900, color: '#10b981', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                              {formatCurrency(order.total ?? 0, currency)}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                              <span className="orders-split-badge" style={{
                                fontSize: 11.5,
                                fontWeight: 800,
                                padding: '2px 8px',
                                borderRadius: 6,
                                background: unpaid
                                  ? 'rgba(239, 68, 68, 0.16)'
                                  : (method === 'CASH' ? 'rgba(16, 185, 129, 0.16)' : (method === 'UPI' ? 'rgba(139, 92, 246, 0.16)' : 'rgba(56, 189, 248, 0.16)')),
                                color: unpaid ? '#ef4444' : (method === 'CASH' ? '#10b981' : (method === 'UPI' ? '#c084fc' : '#38bdf8')),
                              }}>
                                {unpaid ? 'UNPAID · DUE' : `✓ ${method}`}
                              </span>
                              {splitBreakdown && (
                                <span
                                  className="orders-split-meta"
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 700,
                                    color: 'var(--color-label-secondary)',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                  title={splitBreakdown.inlineSummary}
                                >
                                  {splitBreakdown.inlineSummary}
                                </span>
                              )}
                              <span className="orders-split-meta" style={{ fontSize: 12.5, color: 'var(--text-2)', fontWeight: 600, flexShrink: 0 }}>
                                {itemsCount} {itemsCount === 1 ? 'item' : 'items'}
                              </span>
                              {order.billPrinted && (
                                <span style={{
                                  fontSize: 11,
                                  fontWeight: 750,
                                  padding: '2px 6px',
                                  borderRadius: 5,
                                  background: isSelected ? 'rgba(255, 255, 255, 0.22)' : 'rgba(2, 132, 199, 0.12)',
                                  color: isSelected ? '#ffffff' : '#0284c7',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  flexShrink: 0,
                                }}>
                                  <Check size={10} strokeWidth={2.8} /> Printed
                                </span>
                              )}
                            </div>
                            <span className="orders-split-meta" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-2)', flexShrink: 0 }}>
                              {settledTimeDisplay}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Right Pane: Clean Receipt Inspector */}
                  {selectedOrder && (() => {
                    const ticketNum = selectedOrder.token ? `#${selectedOrder.token}` : `#${selectedOrder.id.slice(-4).toUpperCase()}`;
                    const rawMethod = String(selectedOrder.paymentMethod || '').trim();
                    const method = (!rawMethod || rawMethod.toLowerCase().includes('unpaid'))
                      ? (selectedOrder.isPrivateSale ? 'SETTLED' : 'CASH')
                      : rawMethod.toUpperCase();
                    const unpaid = isOrderUnpaid(selectedOrder);
                    const isDelivery =
                      selectedOrder.type === 'delivery' ||
                      (selectedOrder.type === 'online' && selectedOrder.orderType !== 'takeaway' && selectedOrder.orderType !== 'pickup') ||
                      Boolean(selectedOrder.platform);
                    const channelLabel = selectedOrder.tableName
                      ? `Table ${selectedOrder.tableName}`
                      : isDelivery
                        ? `${selectedOrder.platform ? `Delivery · ${selectedOrder.platform}` : 'Delivery'}`
                        : (selectedOrder.token ? `Token #${selectedOrder.token}` : 'Walk-in / Takeaway');
                    const settledTimeDisplay = formatOrderTimestamp(
                      selectedOrder,
                      ['paidAt', 'updatedAt', 'createdAt'],
                      { includeDate: true }
                    );

                    return (
                      <div className="orders-split-detail">
                        <div className="orders-mobile-nav-bar">
                          <button
                            type="button"
                            className="orders-mobile-back-btn"
                            onClick={() => setMobileDetailOpen(false)}
                          >
                            <ArrowLeft size={15} />
                            <span>Paid Bills</span>
                          </button>
                          <span style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 12, fontWeight: 700, color: 'var(--color-label-secondary)' }}>
                            {ticketNum}
                          </span>
                        </div>

                        <div style={{ padding: '16px 20px 14px', borderBottom: '1px solid var(--color-separator)', display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--color-label)' }}>
                                {selectedOrder.customerName || channelLabel}
                              </h3>
                              <span style={{
                                fontSize: 11,
                                fontWeight: 800,
                                padding: '2px 8px',
                                borderRadius: 6,
                                background: unpaid
                                  ? 'rgba(239, 68, 68, 0.16)'
                                  : (method === 'CASH' ? 'rgba(16, 185, 129, 0.16)' : (method === 'UPI' ? 'rgba(139, 92, 246, 0.16)' : 'rgba(56, 189, 248, 0.16)')),
                                color: unpaid ? '#ef4444' : (method === 'CASH' ? '#10b981' : (method === 'UPI' ? '#c084fc' : '#38bdf8')),
                              }}>
                                {unpaid ? 'UNPAID · DUE' : `✓ ${method}`}
                              </span>
                              {selectedOrder.billPrinted && (
                                <span style={{
                                  fontSize: 11,
                                  fontWeight: 750,
                                  padding: '2px 8px',
                                  borderRadius: 6,
                                  background: 'var(--card-pay-bg, rgba(2, 132, 199, 0.14))',
                                  color: 'var(--card-pay-color, #0369a1)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                }}>
                                  <Check size={10} strokeWidth={2.8} /> Printed
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              {unpaid && (
                                <button
                                  type="button"
                                  onClick={() => handleQuickCashSettle(selectedOrder, false)}
                                  disabled={settlingId === selectedOrder.id}
                                  style={{ height: 40, padding: '0 14px', borderRadius: 10, background: '#10b981', border: 'none', color: '#fff', fontSize: 13, fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', touchAction: 'manipulation' }}
                                >
                                  <Zap size={14} fill="#fff" /> Mark Cash Paid
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handlePrint(selectedOrder)}
                                style={{
                                  height: 40,
                                  padding: '0 14px',
                                  borderRadius: 10,
                                  background: 'var(--color-fill)',
                                  border: '1px solid var(--border-default)',
                                  color: 'var(--color-label)',
                                  fontSize: 13,
                                  fontWeight: 700,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  cursor: 'pointer',
                                  touchAction: 'manipulation'
                                }}
                                title={selectedOrder.billPrinted ? 'Bill already printed — tap to print another copy' : 'Print Receipt'}
                              >
                                <Printer size={15} />
                                <span>{selectedOrder.billPrinted ? 'Reprint Receipt' : 'Print Receipt'}</span>
                              </button>
                              {(selectedOrder.customerPhone || selectedOrder.customer?.phone) && (
                                <button
                                  type="button"
                                  onClick={() => handleWhatsAppResend(selectedOrder)}
                                  style={{ height: 40, padding: '0 14px', borderRadius: 10, background: 'rgba(37, 211, 102, 0.15)', border: '1px solid rgba(37, 211, 102, 0.35)', color: '#25d366', fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', touchAction: 'manipulation' }}
                                >
                                  <MessageCircle size={15} /> WhatsApp
                                </button>
                              )}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, color: 'var(--color-label-secondary)', flexWrap: 'wrap' }}>
                            <span>Ticket {ticketNum}</span>
                            {selectedOrder.tableName && <span>· {channelLabel}</span>}
                            {(selectedOrder.assignedWaiterName || selectedOrder.waiterName || selectedOrder.staffName) && (
                              <span>· Server: {selectedOrder.assignedWaiterName || selectedOrder.waiterName || selectedOrder.staffName}</span>
                            )}
                            <span>· Settled {settledTimeDisplay}</span>
                          </div>
                        </div>

                        {/* Itemized Receipt Body */}
                        <div style={{ flex: 1, overflowY: 'auto', padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                          {renderOrderItemRows(selectedOrder.items, currency)}
                        </div>

                        {/* Totals Footer */}
                        <div style={{ padding: '14px 20px 18px', borderTop: '1px solid var(--color-separator)', display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--color-label-secondary)' }}>
                            <span>Subtotal</span>
                            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(selectedOrder.subtotal ?? selectedOrder.total ?? 0, currency)}</span>
                          </div>
                          {Number(selectedOrder.discountAmount || selectedOrder.discount || 0) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#10b981' }}>
                              <span>Discount</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(selectedOrder.discountAmount ?? selectedOrder.discount, currency)}</span>
                            </div>
                          )}
                          {Number(selectedOrder.packagingAmount || 0) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--color-label-secondary)' }}>
                              <span>Packaging</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(selectedOrder.packagingAmount, currency)}</span>
                            </div>
                          )}
                          {Number(selectedOrder.tax || selectedOrder.taxTotal || 0) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--color-label-secondary)' }}>
                              <span>Tax</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(selectedOrder.tax ?? selectedOrder.taxTotal, currency)}</span>
                            </div>
                          )}
                          {Number(selectedOrder.tipAmount || 0) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#38bdf8' }}>
                              <span>Tip</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>+{formatCurrency(selectedOrder.tipAmount, currency)}</span>
                            </div>
                          )}
                          {Math.abs(Number(selectedOrder.roundOffAmount) || 0) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--color-label-secondary)' }}>
                              <span>Round Off</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {selectedOrder.roundOffAmount > 0 ? '+' : '-'}{formatCurrency(Math.abs(selectedOrder.roundOffAmount), currency)}
                              </span>
                            </div>
                          )}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 18, fontWeight: 900, color: 'var(--color-label)', paddingTop: 4 }}>
                            <span>Total Paid</span>
                            <span style={{ fontVariantNumeric: 'tabular-nums', color: '#10b981' }}>{formatCurrency(selectedOrder.total ?? 0, currency)}</span>
                          </div>
                          {!unpaid && renderSplitBreakdownBlock(getOrderSplitBreakdown(selectedOrder, currency), currency)}
                          {(selectedOrder.upiRef || selectedOrder.rrn || selectedOrder.authCode) && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, paddingTop: 4, fontSize: 11.5, color: 'var(--color-label-secondary)' }}>
                              {selectedOrder.upiRef && <span>UPI Ref: <strong style={{ fontFamily: 'var(--font-mono, monospace)' }}>{selectedOrder.upiRef}</strong></span>}
                              {selectedOrder.rrn && <span>RRN: <strong style={{ fontFamily: 'var(--font-mono, monospace)' }}>{selectedOrder.rrn}</strong></span>}
                              {selectedOrder.authCode && <span>Auth: <strong style={{ fontFamily: 'var(--font-mono, monospace)' }}>{selectedOrder.authCode}</strong></span>}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* TAB 3: VOIDS / CANCELLED ORDERS */}
              {activeTab === 'voids' && (
                <div className="orders-table-wrapper">
                  <table className="orders-table">
                    <thead>
                      <tr>
                        <th style={{ width: 60 }}>#</th>
                        <th style={{ width: 110 }}>Time Voided</th>
                        <th style={{ minWidth: 140 }}>Table / Order</th>
                        <th style={{ minWidth: 220 }}>Items Cancelled</th>
                        <th style={{ minWidth: 160 }}>Void Reason</th>
                        <th style={{ width: 110, textAlign: 'right' }}>Void Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedOrders.map(order => {
                        const ticketNum = order.token ? `#${order.token}` : `#${order.id.slice(-4).toUpperCase()}`;
                        const voidTimeDisplay = formatOrderTimestamp(
                          order,
                          ['cancelledAt', 'updatedAt', 'createdAt'],
                          { includeDate: historyRange !== 'today' }
                        );

                        return (
                          <tr key={order.id}>
                            {/* 1. Ticket # */}
                            <td>
                              <span style={{ fontFamily: 'var(--font-mono, monospace)', fontWeight: 800, color: '#ef4444', fontSize: 13 }}>
                                {ticketNum}
                              </span>
                            </td>

                            {/* 2. Void Time */}
                            <td>
                              <span style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                                {voidTimeDisplay}
                              </span>
                            </td>

                            {/* 3. Table / Guest */}
                            <td>
                              <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--color-label)' }}>
                                {order.tableName ? `Table ${order.tableName}` : (order.token ? `Token #${order.token}` : 'Order')}
                              </span>
                            </td>

                            {/* 4. Items Cancelled */}
                            <td>
                              <span style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                                {(order.items || []).map(i => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name}`).join(', ') || 'No items listed'}
                              </span>
                            </td>

                            {/* 5. Void Reason */}
                            <td>
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '2px 8px',
                                borderRadius: 6,
                                fontSize: 11,
                                fontWeight: 700,
                                background: 'rgba(239, 68, 68, 0.15)',
                                color: '#ef4444',
                                border: '1px solid rgba(239, 68, 68, 0.35)'
                              }}>
                                <AlertTriangle size={11} /> {order.cancelReason || order.voidReason || 'Order Voided'}
                              </span>
                            </td>

                            {/* 6. Amount */}
                            <td style={{ textAlign: 'right' }}>
                              <span style={{ fontSize: 14, fontWeight: 800, color: '#ef4444', textDecoration: 'line-through' }}>
                                {formatCurrency(order.total ?? 0, currency)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>

        {/* Cross-Channel Merge Orders Picker Overlay */}
        {mergePickerState && (() => {
          const sourceOrder = openMergeableOrders.find(o => o.id === mergePickerState.sourceOrderId);
          const partnerCandidates = openMergeableOrders.filter(o => o.id !== mergePickerState.sourceOrderId);
          const partnerOrder = partnerCandidates.find(o => o.id === mergePickerState.targetOrderId) || null;
          const primaryOrder = mergePickerState.primaryOrderId === mergePickerState.sourceOrderId ? sourceOrder : partnerOrder;
          const secondaryOrder = mergePickerState.primaryOrderId === mergePickerState.sourceOrderId ? partnerOrder : sourceOrder;
          const combinedPreviewTotal = (Number(sourceOrder?.total) || 0) + (Number(partnerOrder?.total) || 0);

          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Merge Orders"
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 100001,
                backgroundColor: 'rgba(0, 0, 0, 0.55)',
                backdropFilter: 'blur(4px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 16
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget && !mergingOrders) setMergePickerState(null);
              }}
            >
              <div
                style={{
                  width: '100%',
                  maxWidth: 460,
                  maxHeight: 'min(85vh, 620px)',
                  backgroundColor: 'var(--surface, #fff)',
                  border: '1px solid var(--border, rgba(148,163,184,0.25))',
                  borderRadius: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  boxShadow: '0 24px 56px rgba(0, 0, 0, 0.35)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', borderBottom: '1px solid var(--color-separator)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <GitMerge size={18} color="#7c3aed" />
                    <div>
                      <h4 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: 'var(--color-label)' }}>
                        Merge Into One Bill
                      </h4>
                      <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)' }}>
                        Combine Dine-In, Takeaway &amp; Delivery tickets for a single print &amp; payment
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="modal-close-touch"
                    onClick={() => !mergingOrders && setMergePickerState(null)}
                    aria-label="Close merge dialog"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div style={{ padding: '14px 18px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-label-secondary)' }}>
                    Select order to combine with {getMergeOrderDisplayLabel(sourceOrder)} ({formatCurrency(sourceOrder?.total ?? 0, currency)})
                  </div>

                  {partnerCandidates.map(cand => {
                    const isPicked = cand.id === mergePickerState.targetOrderId;
                    const itemCount = (cand.items || []).reduce((s, i) => s + (Number(i.qty) || 1), 0);
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => {
                          const sourceIsTable = sourceOrder?.type === 'dine-in' && Boolean(sourceOrder?.tableId);
                          const candIsTable = cand.type === 'dine-in' && Boolean(cand.tableId);
                          const nextPrimary = (!sourceIsTable && candIsTable) ? cand.id : sourceOrder.id;
                          setMergePickerState(prev => ({
                            ...prev,
                            targetOrderId: cand.id,
                            primaryOrderId: nextPrimary
                          }));
                        }}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '11px 14px',
                          borderRadius: 12,
                          border: isPicked ? '2px solid #7c3aed' : '1px solid var(--color-separator)',
                          background: isPicked ? 'rgba(139, 92, 246, 0.1)' : 'var(--color-bg-secondary)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          cursor: 'pointer'
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--color-label)' }}>
                            {getMergeOrderDisplayLabel(cand)}
                            {cand.customerName ? ` · ${cand.customerName}` : ''}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                            {itemCount} {itemCount === 1 ? 'item' : 'items'} · Placed {formatOrderTime(cand)}
                          </div>
                        </div>
                        <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--color-label)', fontVariantNumeric: 'tabular-nums' }}>
                          {formatCurrency(cand.total ?? 0, currency)}
                        </div>
                      </button>
                    );
                  })}

                  {primaryOrder && secondaryOrder && (
                    <div style={{
                      marginTop: 4,
                      padding: '11px 14px',
                      borderRadius: 12,
                      background: 'rgba(16, 185, 129, 0.08)',
                      border: '1px solid rgba(16, 185, 129, 0.25)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-label)' }}>
                          Primary Bill: <strong>{getMergeOrderDisplayLabel(primaryOrder)}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setMergePickerState(prev => ({
                            ...prev,
                            primaryOrderId: prev.primaryOrderId === prev.sourceOrderId ? prev.targetOrderId : prev.sourceOrderId
                          }))}
                          style={{
                            border: '1px solid var(--color-separator)',
                            background: 'var(--surface, #fff)',
                            color: 'var(--color-label)',
                            borderRadius: 8,
                            padding: '4px 9px',
                            fontSize: 11,
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            cursor: 'pointer'
                          }}
                          title="Switch which order stays open as the main bill"
                        >
                          <ArrowLeftRight size={12} /> Swap
                        </button>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                        Merging <strong>{getMergeOrderDisplayLabel(secondaryOrder)}</strong> items into <strong>{getMergeOrderDisplayLabel(primaryOrder)}</strong> · Combined est. <strong>{formatCurrency(combinedPreviewTotal, currency)}</strong>
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--color-separator)' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setMergePickerState(null)}
                    disabled={mergingOrders}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    id="confirm-merge-orders-btn"
                    className="btn btn-primary"
                    disabled={!primaryOrder || !secondaryOrder || mergingOrders}
                    onClick={handleConfirmMerge}
                    style={{ background: '#7c3aed', borderColor: '#7c3aed' }}
                  >
                    {mergingOrders ? 'Merging...' : 'Merge & Combine Bill'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
