import { useState, useEffect, useMemo, Fragment } from 'react';
import { useAuthStore } from '../../stores/authStore';
import { useStaffStore } from '../../stores/staffStore';
import { collection, query, where, getDocs, orderBy, limit, doc, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { formatCurrency } from '../../utils/formatCurrency';
import { getOrderSplitBreakdown } from '../../utils/paymentBreakdown';
import { PLATFORM_META } from '../../constants/deliveryPlatforms';
import { isOnlineAggregatorMethod } from '../../stores/shiftStore';
import { Search, Download, ChevronDown, ChevronUp, Receipt, Clock, Tag, User, Flag, Printer, X, MessageSquare } from 'lucide-react';
import InfoTooltip from '../../components/shared/InfoTooltip';
import toast from 'react-hot-toast';
import { printReceipt } from '../../utils/print';
import { sendWhatsAppReceipt } from '../../services/whatsappService';
import { useOrderStore } from '../../stores/orderStore';
import { useOfflineQueueStore } from '../../stores/offlineQueueStore';
import { useSandboxStore } from '../../stores/sandboxStore';
import { getOrderTimestampMs, getBusinessDayRange, formatCutoffHourLabel, isAfterTransactionReset } from '../../utils/timezoneUtils';

const isCompletedTransaction = (d) =>
  (d.status === 'billed' || d.status === 'completed' || (d.paid !== false && d.paymentMethod && d.paymentMethod !== 'unpaid') || d.paid === true) &&
  d.status !== 'cancelled' &&
  d.status !== 'void' &&
  d.status !== 'refunded' &&
  d.status !== 'merged';

const getTransactionPaymentBadge = (paymentMethod) => {
  const m = String(paymentMethod || '').toLowerCase();
  if (m === 'card') return { color: '#3b82f6', bg: 'rgba(59, 130, 246, 0.12)', label: '💳 Card' };
  if (m === 'terminal') return { color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.12)', label: '📟 Terminal' };
  if (m === 'upi') return { color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)', label: '📱 UPI' };
  if (m === 'split') return { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', label: '🔄 Split' };
  if (m === 'cash') return { color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', label: '💵 Cash' };
  const meta = PLATFORM_META[m];
  if (meta) {
    return {
      color: meta.color,
      bg: `${meta.color}1f`,
      label: `${meta.emoji} ${meta.name}`
    };
  }
  return { color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', label: paymentMethod || 'N/A' };
};

const renderTransactionSplitBreakdown = (splitBreakdown, currency) => {
  if (!splitBreakdown?.legs?.length) return null;
  return (
    <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px dashed var(--color-separator)', display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>
        Split Breakdown
      </div>
      {splitBreakdown.legs.map((leg) => (
        <div key={`${leg.key}-${leg.index}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: leg.color }} />
            {leg.displayLabel}
          </span>
          <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(leg.amount, currency)}</span>
        </div>
      ))}
    </div>
  );
};

export default function Transactions() {
  const { restaurant } = useAuthStore();
  const { staff } = useStaffStore();
  const sandboxEnabled = useSandboxStore(s => s.enabled);
  const sandboxOrdersByRest = useSandboxStore(s => s.ordersByRestaurant);
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState(() => {
    try {
      const restId = useAuthStore.getState().restaurant?.id;
      if (restId) {
        const cached = localStorage.getItem(`dineos_cached_transactions_${restId}`);
        if (cached) return JSON.parse(cached);
      }
    } catch {}
    return [];
  });
  
  // Filters
  const [dateRange, setDateRange] = useState('today'); // today, week, month, all
  const [paymentFilter, setPaymentFilter] = useState('all'); // all, cash, card, upi, split
  const [typeFilter, setTypeFilter] = useState('all'); // all, dine-in, takeaway, online
  const [staffFilter, setStaffFilter] = useState('all'); // all or staff ID
  const [searchQuery, setSearchQuery] = useState('');
  
  // UI state
  const [expandedRows, setExpandedRows] = useState(new Set());
  
  const currency = restaurant?.currency ?? 'INR';
  const businessDayCutoffHour = restaurant?.businessDayCutoffHour ?? restaurant?.settings?.businessDayCutoffHour ?? 4;

  const staffMap = useMemo(() => {
    return staff.reduce((acc, s) => {
      acc[s.id] = s.name;
      return acc;
    }, {});
  }, [staff]);

  useEffect(() => {
    if (!restaurant?.id) return;
    const fetchOrders = async () => {
      setLoading(true);
      let rangeStartMs = new Date(2000, 0, 1).getTime();
      let rangeEndMs = Date.now() + 86400000;
      if (dateRange === 'today') {
        const todayRange = getBusinessDayRange(businessDayCutoffHour, 0);
        rangeStartMs = todayRange.startMs;
        rangeEndMs = todayRange.endMs;
      } else if (dateRange === 'week') {
        rangeStartMs = getBusinessDayRange(businessDayCutoffHour, -6).startMs;
      } else if (dateRange === 'month') {
        rangeStartMs = getBusinessDayRange(businessDayCutoffHour, -29).startMs;
      }
      const start = new Date(rangeStartMs);

      const isWithinRange = (o) => {
        const orderTime = getOrderTimestampMs(o);
        if (!orderTime) return true;
        return orderTime >= rangeStartMs && orderTime <= rangeEndMs;
      };

      if (sandboxEnabled) {
        const sbList = (sandboxOrdersByRest[restaurant.id] || []).filter(o => (
          isWithinRange(o) && isCompletedTransaction(o)
        ));
        setOrders(sbList);
        setLoading(false);
        return;
      }

      try {

        // Limit to 1000 orders to prevent heavy reads on client
        const q = query(
          collection(db, 'restaurants', restaurant.id, 'orders'),
          where('createdAt', '>=', start),
          orderBy('createdAt', 'desc'),
          limit(1000)
        );

        const snap = await getDocs(q);
        const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));

        // Merge local buffered & private sales orders
        const offlineOrders = (useOfflineQueueStore.getState().queue || []).filter(o => (
          isWithinRange(o) && (!restaurant?.id || o.restaurantId === restaurant.id)
        ));

        const existingIds = new Set(docs.map(d => d.id));
        const combined = [...docs, ...offlineOrders.filter(o => !existingIds.has(o.id))];
        
        // Filter out unpaid/cancelled/voided orders, out-of-window orders, and pre-reset orders
        const completedOrders = combined.filter(o => isWithinRange(o) && isCompletedTransaction(o) && isAfterTransactionReset(o, restaurant));
        
        setOrders(completedOrders);
        try {
          localStorage.setItem(`dineos_cached_transactions_${restaurant.id}`, JSON.stringify(completedOrders.slice(0, 150)));
        } catch {}
      } catch (error) {
        console.warn("Transactions cloud query deferred, loading from local buffer:", error);
        const offlineOrders = (useOfflineQueueStore.getState().queue || []).filter(o => (
          isWithinRange(o) && (!restaurant?.id || o.restaurantId === restaurant.id)
        ));
        const completedOffline = offlineOrders.filter(o => isCompletedTransaction(o) && isAfterTransactionReset(o, restaurant));
        if (completedOffline.length > 0) {
          setOrders(completedOffline);
          return;
        }
        try {
          const cached = localStorage.getItem(`dineos_cached_transactions_${restaurant.id}`);
          if (cached) {
            const parsed = JSON.parse(cached).filter(o => isWithinRange(o) && isCompletedTransaction(o) && isAfterTransactionReset(o, restaurant));
            setOrders(parsed);
            return;
          }
        } catch {}
        const inMemOrders = (useOrderStore.getState().activeOrders || []).filter(o => isWithinRange(o) && isCompletedTransaction(o) && isAfterTransactionReset(o, restaurant));
        if (inMemOrders.length > 0) {
          setOrders(inMemOrders);
        } else {
          toast.error("Failed to load transactions (Offline)");
        }
      } finally {
        setLoading(false);
      }
    };

    fetchOrders();
  }, [restaurant?.id, dateRange, businessDayCutoffHour, sandboxEnabled, sandboxOrdersByRest]);

  const filteredOrders = useMemo(() => {
    return orders.filter(order => {
      if (paymentFilter === 'online_aggregator') {
        if (!isOnlineAggregatorMethod(order.paymentMethod)) return false;
      } else if (paymentFilter !== 'all' && order.paymentMethod !== paymentFilter) {
        return false;
      }
      if (typeFilter !== 'all' && order.type !== typeFilter) return false;
      if (staffFilter !== 'all' && order.staffId !== staffFilter) return false;
      
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const idMatch = order.id.toLowerCase().includes(query);
        const extMatch = (order.externalOrderId || '').toLowerCase().includes(query);
        const sourceMatch = (order.source || '').toLowerCase().includes(query);
        const tableMatch = (order.tableName || '').toLowerCase().includes(query);
        const customerMatch = (order.customerName || '').toLowerCase().includes(query);
        const tokenMatch = (order.token || '').toString().toLowerCase().includes(query);
        if (!idMatch && !extMatch && !sourceMatch && !tableMatch && !customerMatch && !tokenMatch) return false;
      }
      
      return true;
    });
  }, [orders, paymentFilter, typeFilter, staffFilter, searchQuery]);

  const stats = useMemo(() => {
    const totalRevenue = filteredOrders.reduce((sum, o) => {
      const net = Math.max(0, (Number(o.total) || 0) - (Number(o.refundAmount) || 0));
      return sum + net;
    }, 0);
    const avgTicket = filteredOrders.length ? totalRevenue / filteredOrders.length : 0;
    return { count: filteredOrders.length, totalRevenue, avgTicket };
  }, [filteredOrders]);

  const toggleRow = (id) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleFlag = async (e, orderId, currentFlagState) => {
    e.stopPropagation();
    try {
      const orderRef = doc(db, 'restaurants', restaurant.id, 'orders', orderId);
      await updateDoc(orderRef, { flagged: !currentFlagState });
      setOrders(prev => prev.map(o => o.id === orderId ? { ...o, flagged: !currentFlagState } : o));
      toast.success(currentFlagState ? 'Flag removed.' : 'Transaction flagged for review.');
    } catch (error) {
      console.error('Error flagging transaction:', error);
      toast.error('Failed to update flag status');
    }
  };

  const handleReprint = (order) => {
    try {
      const staffName = staffMap[order.staffId] || (order.staffId ? `Staff` : 'Cashier');
      printReceipt({
        restaurant,
        order,
        items: order.items || [],
        taxInfo: order.taxInfo || null,
        staffName
      });
      toast.success('Reprint dispatched to printer', { icon: '🖨️' });
    } catch (err) {
      console.error('Reprint error:', err);
      toast.error('Failed to reprint: ' + err.message);
    }
  };

  const handleSendWhatsAppReceipt = async (e, order) => {
    e.stopPropagation();
    let phone = order.customerPhone || order.customer?.phone;
    if (!phone) {
      phone = window.prompt('Enter customer mobile number (e.g. 9876543210):');
      if (!phone) return;
    }
    const toastId = toast.loading('Sending receipt via WhatsApp...');
    try {
      const res = await sendWhatsAppReceipt({
        restaurant,
        orderId: order.id,
        customerName: order.customerName || order.customer?.name || '',
        customerPhone: phone,
        items: order.items || [],
        total: order.total,
        currency,
        paymentMethod: order.paymentMethod,
        token: order.token || null
      });
      if (res.ok) {
        toast.success(`WhatsApp receipt sent to +${res.phone}!`, { id: toastId, icon: '📲' });
      } else {
        toast.error(res.error || 'Failed to send WhatsApp message', { id: toastId });
      }
    } catch (err) {
      toast.error('Network error: ' + err.message, { id: toastId });
    }
  };

  const handleExportCSV = () => {
    if (filteredOrders.length === 0) {
      toast.error('No data to export');
      return;
    }

    const headers = ['Order ID', 'Date', 'Type', 'Table/Token', 'Customer', 'Staff', 'Payment Method', 'Subtotal', 'Discount', 'Tip', 'Total'];
    const rows = filteredOrders.map(o => {
      const ts = getOrderTimestampMs(o.createdAt);
      const date = ts ? new Date(ts).toLocaleString() : 'N/A';
      const staffName = staffMap[o.staffId] || (o.staffId ? `Staff (${o.staffId.slice(-4)})` : 'Self-ordered');
      const tableToken = o.tableName ? `Table ${o.tableName}` : (o.token ? `Token ${o.token}` : 'N/A');
      return [
        o.id,
        `"${date}"`,
        o.type,
        `"${tableToken}"`,
        `"${o.customerName || 'N/A'}"`,
        `"${staffName}"`,
        o.paymentMethod || 'N/A',
        o.subtotal || 0,
        o.discountAmount || 0,
        o.tipAmount || 0,
        o.total || 0
      ].join(',');
    });

    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `transactions_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
        <div>
          <h2 className="text-title2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Receipt size={24} /> Transactions Ledger
          </h2>
          <p className="text-secondary text-subhead" style={{ marginTop: 2 }}>
            View and search all completed orders and payment details.
          </p>
        </div>
        <button className="btn btn-secondary" onClick={handleExportCSV} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Download size={16} /> Export CSV
        </button>
      </div>

      {/* Filters and Search */}
      <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
          <div style={{ flex: '1 1 240px', minWidth: '220px', position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search size={16} style={{ position: 'absolute', left: 12, color: 'var(--color-label-tertiary)', pointerEvents: 'none' }} />
            <input
              type="text"
              className="form-input"
              placeholder="Search ID, table, or customer..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ width: '100%', paddingLeft: 36, paddingRight: searchQuery ? 32 : 12, height: 38, fontSize: '13px' }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: 10,
                  background: 'none',
                  border: 'none',
                  color: 'var(--color-label-tertiary)',
                  cursor: 'pointer',
                  padding: 4,
                  display: 'flex',
                  alignItems: 'center'
                }}
                title="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>
          
          <div className="transactions-filter-grid" style={{ flex: '1 1 auto', display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
            <select className="form-select" value={dateRange} onChange={e => setDateRange(e.target.value)} style={{ height: 38, fontSize: '13px', minWidth: 130 }}>
              <option value="today">Today (Since {formatCutoffHourLabel(businessDayCutoffHour)})</option>
              <option value="week">Last 7 Days</option>
              <option value="month">Last 30 Days</option>
              <option value="all">All Time (Max 1000)</option>
            </select>
            
            <select className="form-select" value={typeFilter} onChange={e => setTypeFilter(e.target.value)} style={{ height: 38, fontSize: '13px', minWidth: 120 }}>
              <option value="all">All Types</option>
              <option value="dine-in">Dine-in</option>
              <option value="takeaway">Takeaway</option>
              <option value="online">Online</option>
            </select>
            
            <select className="form-select" value={paymentFilter} onChange={e => setPaymentFilter(e.target.value)} style={{ height: 38, fontSize: '13px', minWidth: 130 }}>
              <option value="all">All Payments</option>
              <option value="cash">Cash</option>
              <option value="card">Card</option>
              <option value="upi">UPI</option>
              <option value="split">Split</option>
              <option value="zomato">Zomato</option>
              <option value="swiggy">Swiggy</option>
              <option value="online_aggregator">All Aggregators</option>
            </select>
            
            <select className="form-select" value={staffFilter} onChange={e => setStaffFilter(e.target.value)} style={{ height: 38, fontSize: '13px', minWidth: 120 }}>
              <option value="all">All Staff</option>
              {staff.map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
        </div>
        
        {/* Summary Bar */}
        <div className="transactions-summary-bar">
          <div>
            <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', fontWeight: 600 }}>Total Orders</span>
            <div style={{ fontSize: '18px', fontWeight: 800 }}>{stats.count}</div>
          </div>
          <div>
            <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', fontWeight: 600 }}>Total Revenue</span>
            <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--color-green)' }}>{formatCurrency(stats.totalRevenue, currency)}</div>
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', fontWeight: 600 }}>Avg Bill Size</span>
              <InfoTooltip text="The typical amount per order in the current filtered view" size={12} />
            </div>
            <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--color-orange)' }}>{formatCurrency(stats.avgTicket, currency)}</div>
          </div>
        </div>
      </div>

      {/* Transactions Table / Mobile Card List */}
      <div className="card" style={{ overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: 'var(--space-6)', display: 'flex', justifyContent: 'center' }}>
            <div className="skeleton" style={{ width: 40, height: 40, borderRadius: '50%' }} />
          </div>
        ) : filteredOrders.length === 0 ? (
          <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--color-label-tertiary)' }}>
            <Receipt size={40} style={{ opacity: 0.2, margin: '0 auto var(--space-3)' }} />
            <div style={{ fontWeight: 600 }}>No transactions found</div>
            <div style={{ fontSize: '13px' }}>Try adjusting your filters</div>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="desktop-only" style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: 'var(--color-bg-secondary)', borderBottom: '1px solid var(--color-separator)' }}>
                    <th style={{ padding: '12px 16px', fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>Order ID</th>
                    <th style={{ padding: '12px 16px', fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>Date</th>
                    <th style={{ padding: '12px 16px', fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>Type / Table</th>
                    <th style={{ padding: '12px 16px', fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>Staff</th>
                    <th style={{ padding: '12px 16px', fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>Payment <InfoTooltip text="Method used by customer" size={12} /></th>
                    <th style={{ padding: '12px 16px', fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>Total</th>
                    <th style={{ padding: '12px 16px', width: '40px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.map(order => {
                    const isExpanded = expandedRows.has(order.id);
                    const date = order.createdAt?.toDate ? order.createdAt.toDate() : new Date(order.createdAt);
                    const staffName = staffMap[order.staffId] || (order.staffId ? `Staff` : 'Self');
                    
                    const { color: paymentColor, bg: paymentBg, label: paymentLabel } = getTransactionPaymentBadge(order.paymentMethod);
                    const splitBreakdown = order.paymentMethod === 'split' ? getOrderSplitBreakdown(order, currency) : null;

                    return (
                      <Fragment key={order.id}>
                        <tr 
                          style={{ borderBottom: '1px solid var(--color-separator)', cursor: 'pointer' }}
                          onClick={() => toggleRow(order.id)}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--color-bg-secondary)'}
                          onMouseLeave={e => e.currentTarget.style.background = ''}
                        >
                          <td style={{ padding: '12px 16px', fontFamily: 'var(--font-mono)', fontSize: '12px', fontWeight: 600 }}>
                            #{order.id.slice(-6).toUpperCase()}
                            {order.externalOrderId && (
                              <div style={{ fontSize: '10.5px', color: 'var(--color-label-secondary)', fontWeight: 700 }}>
                                Ref #{order.externalOrderId}
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '12px 16px', fontSize: '13px' }}>
                            <div>{date.toLocaleDateString()}</div>
                            <div style={{ fontSize: '11px', color: 'var(--color-label-secondary)' }}>{date.toLocaleTimeString()}</div>
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className={`badge ${order.type === 'online' ? 'badge-purple' : order.type === 'dine-in' ? 'badge-blue' : 'badge-orange'}`} style={{ fontSize: '10px' }}>
                                {order.type === 'online' && order.source ? order.source : order.type}
                              </span>
                              {order.tableName && <span style={{ fontSize: '13px', fontWeight: 600 }}>{order.tableName}</span>}
                              {order.token && <span style={{ fontSize: '13px', fontWeight: 600 }}>T-{order.token}</span>}
                              {order.flagged && <Flag size={14} color="var(--color-red)" fill="var(--color-red)" style={{ marginLeft: 4 }} title="Flagged for review" />}
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px', fontSize: '13px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <User size={12} color="var(--color-label-secondary)" /> {staffName}
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
                              <span style={{ 
                                padding: '2px 8px', 
                                borderRadius: '12px', 
                                fontSize: '10px', 
                                fontWeight: 700, 
                                textTransform: 'uppercase',
                                color: paymentColor,
                                background: paymentBg,
                                border: `1px solid ${paymentColor}30`
                              }}>
                                {paymentLabel}
                              </span>
                              {splitBreakdown && (
                                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-label-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                                  {splitBreakdown.inlineSummary}
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px', fontWeight: 700 }}>
                            {formatCurrency(order.total || 0, currency)}
                          </td>
                          <td style={{ padding: '12px 16px', color: 'var(--color-label-tertiary)' }}>
                            {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </td>
                        </tr>
                        
                        {/* Expanded Drilldown */}
                        {isExpanded && (
                          <tr style={{ background: 'var(--color-bg-secondary)', borderBottom: '1px solid var(--color-separator)' }}>
                            <td colSpan={7} style={{ padding: '16px 24px' }}>
                              <div style={{ display: 'flex', gap: 'var(--space-6)', flexWrap: 'wrap' }}>
                                
                                {/* Order Items List */}
                                <div style={{ flex: '1 1 300px' }}>
                                  <h4 style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', marginBottom: '8px', fontWeight: 700 }}>Order Items</h4>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    {(order.items || []).map((item, idx) => (
                                      <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                                        <div style={{ display: 'flex', gap: 8 }}>
                                          <span style={{ fontWeight: 600, color: 'var(--color-label-secondary)' }}>{item.qty}x</span>
                                          <div>
                                            <div style={{ fontWeight: 500 }}>{item.name}</div>
                                            {item.modifiers && item.modifiers.length > 0 && (
                                              <div style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>
                                                + {item.modifiers.map(m => m.name).join(', ')}
                                              </div>
                                            )}
                                          </div>
                                        </div>
                                        <div style={{ fontWeight: 600 }}>{formatCurrency((item.price * item.qty) + (item.modifiers?.reduce((s,m)=>s+m.price,0) || 0)*item.qty, currency)}</div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                                
                                {/* Summary Breakdown */}
                                <div style={{ flex: '0 0 250px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px' }}>
                                  <h4 style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', marginBottom: '0px', fontWeight: 700 }}>Summary</h4>
                                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span>Subtotal</span>
                                    <span>{formatCurrency(order.subtotal || 0, currency)}</span>
                                  </div>
                                  {order.discountAmount > 0 && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-red)' }}>
                                      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><Tag size={12}/> Discount</span>
                                      <span>-{formatCurrency(order.discountAmount, currency)}</span>
                                    </div>
                                  )}
                                  {order.tipAmount > 0 && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                      <span>Tip</span>
                                      <span>{formatCurrency(order.tipAmount, currency)}</span>
                                    </div>
                                  )}
                                  {order.rrn && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-label-secondary)' }}>
                                      <span>Terminal RRN</span>
                                      <span style={{ fontFamily: 'var(--font-mono)' }}>{order.rrn}</span>
                                    </div>
                                  )}
                                  {order.authCode && (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-label-secondary)' }}>
                                      <span>Auth Code</span>
                                      <span style={{ fontFamily: 'var(--font-mono)' }}>{order.authCode}</span>
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, marginTop: 4, paddingTop: 8, borderTop: '1px dashed var(--color-separator)' }}>
                                    <span>Total</span>
                                    <span>{formatCurrency(order.total || 0, currency)}</span>
                                  </div>
                                  {renderTransactionSplitBreakdown(splitBreakdown, currency)}
                                </div>
                                
                                {/* Metadata */}
                                <div style={{ flex: '0 0 200px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px' }}>
                                  <h4 style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', marginBottom: '0px', fontWeight: 700 }}>Info</h4>
                                  {order.customerName && (
                                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                                      <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)' }}>Customer</span>
                                      <span>{order.customerName}</span>
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)' }}>Status</span>
                                    <span style={{ textTransform: 'capitalize', fontWeight: 'var(--weight-bold)', color: order.status === 'billed' ? 'var(--color-green)' : 'inherit' }}>
                                      {order.status === 'billed' ? 'Paid ✅' : order.status}
                                    </span>
                                  </div>
                                  {order.prepDuration > 0 && (
                                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                                      <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}><Clock size={10}/> Avg Kitchen Time</span>
                                      <span>{Math.round(order.prepDuration / 60)} mins</span>
                                    </div>
                                  )}
                                  <div style={{ marginTop: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button 
                                      className="btn btn-sm btn-secondary"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleReprint(order);
                                      }}
                                      style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1, justifyContent: 'center' }}
                                    >
                                      <Printer size={13} /> Reprint
                                    </button>
                                    {(restaurant?.whatsapp?.enabled || restaurant?.settings?.whatsapp?.enabled) && (
                                      <button 
                                        className="btn btn-sm btn-secondary"
                                        onClick={(e) => handleSendWhatsAppReceipt(e, order)}
                                        style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1, justifyContent: 'center', color: '#16a34a' }}
                                        title="Send digital receipt to customer on WhatsApp"
                                      >
                                        <MessageSquare size={13} color="#25D366" /> WhatsApp
                                      </button>
                                    )}
                                    <button 
                                      className={`btn btn-sm ${order.flagged ? 'btn-danger' : 'btn-secondary'}`}
                                      onClick={(e) => handleFlag(e, order.id, order.flagged)} 
                                      style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1, justifyContent: 'center' }}
                                    >
                                      <Flag size={13} fill={order.flagged ? 'currentColor' : 'none'} /> 
                                      {order.flagged ? 'Unflag' : 'Flag'}
                                    </button>
                                  </div>
                                </div>
                                
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Touch Cards View */}
            <div className="mobile-only" style={{ padding: 'var(--space-3)' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                {filteredOrders.map(order => {
                  const isExpanded = expandedRows.has(order.id);
                  const date = order.createdAt?.toDate ? order.createdAt.toDate() : new Date(order.createdAt);
                  const staffName = staffMap[order.staffId] || (order.staffId ? `Staff` : 'Self');
                  
                  const { color: paymentColor, bg: paymentBg, label: paymentLabel } = getTransactionPaymentBadge(order.paymentMethod);
                  const splitBreakdown = order.paymentMethod === 'split' ? getOrderSplitBreakdown(order, currency) : null;

                  return (
                    <div 
                      key={order.id} 
                      className="card"
                      style={{
                        padding: 'var(--space-3)',
                        borderRadius: 'var(--radius-lg)',
                        background: isExpanded ? 'var(--color-bg-secondary)' : 'var(--color-bg-elevated)',
                        border: '1px solid var(--color-separator)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-2)'
                      }}
                    >
                      {/* Top Bar: ID, Date, Payment Badge */}
                      <div 
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                        onClick={() => toggleRow(order.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '13px', fontWeight: 700 }}>
                            #{order.id.slice(-6).toUpperCase()}{order.externalOrderId ? ` · #${order.externalOrderId}` : ''}
                          </span>
                          <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)' }}>
                            {date.toLocaleDateString([], { month: 'short', day: 'numeric' })} • {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <span style={{ 
                          padding: '2px 8px', 
                          borderRadius: '12px', 
                          fontSize: '10.5px', 
                          fontWeight: 700, 
                          textTransform: 'uppercase',
                          color: paymentColor,
                          background: paymentBg,
                          border: `1px solid ${paymentColor}30`
                        }}>
                          {paymentLabel}
                        </span>
                      </div>

                      {/* Middle Bar: Tags, Staff, Total */}
                      <div 
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                        onClick={() => toggleRow(order.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`badge ${order.type === 'online' ? 'badge-purple' : order.type === 'dine-in' ? 'badge-blue' : 'badge-orange'}`} style={{ fontSize: '10px' }}>
                            {order.type === 'online' && order.source ? order.source : order.type}
                          </span>
                          {order.tableName && <span style={{ fontSize: '12.5px', fontWeight: 600 }}>{order.tableName}</span>}
                          {order.token && <span style={{ fontSize: '12.5px', fontWeight: 600 }}>T-{order.token}</span>}
                          {order.flagged && <Flag size={13} color="var(--color-red)" fill="var(--color-red)" title="Flagged for review" />}
                          <span style={{ fontSize: '12px', color: 'var(--color-label-secondary)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <User size={11} /> {staffName}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: '16px', fontWeight: 800 }}>{formatCurrency(order.total || 0, currency)}</span>
                          {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                        </div>
                      </div>

                      {/* Expanded Details */}
                      {isExpanded && (
                        <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                          {/* Order Items */}
                          <div>
                            <div style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--color-label-secondary)', fontWeight: 700, marginBottom: 6 }}>Order Items</div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              {(order.items || []).map((item, idx) => (
                                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    <span style={{ fontWeight: 600, color: 'var(--color-label-secondary)' }}>{item.qty}x</span>
                                    <div>
                                      <span>{item.name}</span>
                                      {item.modifiers && item.modifiers.length > 0 && (
                                        <div style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>
                                          + {item.modifiers.map(m => m.name).join(', ')}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  <span style={{ fontWeight: 600 }}>{formatCurrency((item.price * item.qty) + (item.modifiers?.reduce((s,m)=>s+m.price,0) || 0)*item.qty, currency)}</span>
                                </div>
                              ))}
                            </div>
                          </div>

                          {/* Breakdown */}
                          <div style={{ background: 'var(--color-bg)', padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-md)', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span>Subtotal</span>
                              <span>{formatCurrency(order.subtotal || 0, currency)}</span>
                            </div>
                            {order.discountAmount > 0 && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-red)' }}>
                                <span>Discount</span>
                                <span>-{formatCurrency(order.discountAmount, currency)}</span>
                              </div>
                            )}
                            {order.tipAmount > 0 && (
                              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                <span>Tip</span>
                                <span>{formatCurrency(order.tipAmount, currency)}</span>
                              </div>
                            )}
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, borderTop: '1px dashed var(--color-separator)', paddingTop: 4 }}>
                              <span>Total</span>
                              <span>{formatCurrency(order.total || 0, currency)}</span>
                            </div>
                            {renderTransactionSplitBreakdown(splitBreakdown, currency)}
                          </div>

                          {/* Info & Flag */}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 2, flexWrap: 'wrap', gap: 6 }}>
                            <div style={{ fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                              {order.customerName && <div>Customer: <strong style={{ color: 'var(--color-label)' }}>{order.customerName}</strong></div>}
                              {order.prepDuration > 0 && <div>Kitchen: {Math.round(order.prepDuration / 60)} mins</div>}
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                className="btn btn-sm btn-secondary"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleReprint(order);
                                }}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 36, padding: '0 10px' }}
                              >
                                <Printer size={13} /> Reprint
                              </button>
                              <button 
                                className={`btn btn-sm ${order.flagged ? 'btn-danger' : 'btn-secondary'}`}
                                onClick={(e) => handleFlag(e, order.id, order.flagged)}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 36, padding: '0 10px' }}
                              >
                                <Flag size={13} fill={order.flagged ? 'currentColor' : 'none'} />
                                {order.flagged ? 'Unflag' : 'Flag'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
