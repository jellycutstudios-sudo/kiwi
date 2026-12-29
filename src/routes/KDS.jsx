import { useEffect, useState, useRef, useMemo, useCallback, memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { useOrderStore } from '../stores/orderStore';
import { useMenuStore } from '../stores/menuStore';
import { useKdsStore } from '../stores/kdsStore';
import { useTokenStore } from '../stores/tokenStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { useUpdateStore } from '../stores/updateStore';
import toast from 'react-hot-toast';
import { 
  ChefHat, 
  Clock, 
  AlertTriangle, 
  Flame, 
  RotateCcw, 
  Maximize2, 
  Minimize2, 
  Volume2, 
  VolumeX, 
  Check, 
  Printer,
  CheckCircle2,
  Zap,
  Keyboard,
  X,
  LogOut,
  ArrowLeft,
  Bell,
  Monitor,
  Utensils,
  ShoppingBag,
  Globe,
  Megaphone,
  FileText,
  MoreVertical
} from 'lucide-react';
import { printSingleKitchenTicket } from '../utils/print';
import { useWakeLock } from '../hooks/useWakeLock';
import { getKitchenStations } from '../utils/stations';
import { getOrderTimestampMs, getOrderElapsedSeconds, formatOrderStopwatch } from '../utils/timezoneUtils';
import { getActiveModes } from '../hooks/useBusinessConfig';
import { playNotificationTone, isKdsSoundMuted, setKdsSoundMuted } from '../utils/soundNotifications';
import { splitItemModifiersForBill } from '../utils/taxUtils';

// High-Decibel Web Audio synthesizer for kitchen notifications (cuts through kitchen exhaust & noise)
function playKitchenChime() {
  playNotificationTone('loud-siren', 1.0);
}

// Pure helper for ticket urgency styling
function computeKdsUrgency(elapsedSeconds) {
  const mins = Math.floor(elapsedSeconds / 60);
  if (mins < 10) {
    return {
      type: 'normal',
      label: 'FRESH',
      color: '#10b981',
      bannerBg: 'linear-gradient(90deg, #065f46 0%, #047857 100%)',
      badgeBg: 'rgba(16, 185, 129, 0.25)',
      badgeColor: '#34d399',
      borderClass: 'status-normal'
    };
  }
  if (mins < 20) {
    return {
      type: 'delayed',
      label: 'DELAYED',
      color: '#f59e0b',
      bannerBg: 'linear-gradient(90deg, #92400e 0%, #b45309 100%)',
      badgeBg: 'rgba(245, 158, 11, 0.25)',
      badgeColor: '#fbbf24',
      borderClass: 'status-delayed'
    };
  }
  if (mins < 60) {
    return {
      type: 'late',
      label: 'RUSH',
      color: '#ef4444',
      bannerBg: 'linear-gradient(90deg, #991b1b 0%, #b91c1c 100%)',
      badgeBg: 'rgba(239, 68, 68, 0.35)',
      badgeColor: '#f87171',
      borderClass: 'status-late'
    };
  }
  return {
    type: 'overdue',
    label: 'OVERDUE',
    color: '#e11d48',
    bannerBg: 'linear-gradient(90deg, #881337 0%, #9f1239 100%)',
    badgeBg: 'rgba(225, 29, 72, 0.45)',
    badgeColor: '#fda4af',
    borderClass: 'status-overdue'
  };
}

// Shared single 1-second clock across KDS header and ticket stopwatches
const kdsClockListeners = new Set();
let kdsClockInterval = null;
function useSharedKdsSecond() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const listener = (ts) => setNow(ts);
    kdsClockListeners.add(listener);
    if (!kdsClockInterval) {
      kdsClockInterval = setInterval(() => {
        const ts = Date.now();
        kdsClockListeners.forEach(fn => fn(ts));
      }, 1000);
    }
    return () => {
      kdsClockListeners.delete(listener);
      if (kdsClockListeners.size === 0 && kdsClockInterval) {
        clearInterval(kdsClockInterval);
        kdsClockInterval = null;
      }
    };
  }, []);
  return now;
}

// Independent ticking clock for kitchen topbar — prevents parent KDS re-renders
const KDSClock = memo(function KDSClock() {
  const time = useSharedKdsSecond();
  return (
    <div className="kds-clock-box">
      {new Date(time).toLocaleTimeString()}
    </div>
  );
});

// Tiny leaf stopwatch so only the time string re-renders each second instead of the whole ticket card
const KDSTicketStopwatch = memo(function KDSTicketStopwatch({ order }) {
  const now = useSharedKdsSecond();
  return <>{formatOrderStopwatch(order, now)}</>;
});

// Independent ticket card — urgency updates every 15s (stopwatch ticks in leaf span via shared clock)
const KDSTicketCard = memo(function KDSTicketCard({
  order,
  orderIdx,
  activeStation,
  modes,
  restaurant,
  handleCallToken,
  printSingleKitchenTicket,
  cycleItemStatus,
  handleStartPreparing,
  handleMarkReady,
  handleRingWaiter,
}) {
  const [now, setNow] = useState(() => Date.now());
  const [headerRang, setHeaderRang] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  const elapsedSeconds = getOrderElapsedSeconds(order, now);
  const urgency = computeKdsUrgency(elapsedSeconds);

  const normalizedActiveStation = activeStation && activeStation !== 'All'
    ? String(activeStation).trim().toLowerCase()
    : null;
  const stationItems = (order.items ?? []).filter(
    i => !i.skipKitchen &&
      (!normalizedActiveStation || String(i.station || 'Kitchen').trim().toLowerCase() === normalizedActiveStation) &&
      i.prepState !== 'hold' &&
      i.status !== 'cancelled' &&
      i.status !== 'void'
  );
  const anyStationPending = stationItems.some(i => !i.status || i.status === 'pending');
  const allStationReady = stationItems.length > 0 && stationItems.every(i => ['ready', 'served'].includes(i.status));

  const stateClass = allStationReady
    ? 'is-ready'
    : (urgency.type === 'late' || urgency.type === 'overdue')
      ? 'is-late'
      : (urgency.type === 'delayed' || order.status === 'preparing')
        ? 'is-preparing'
        : 'is-queued';

  const orderTitle = order.source === 'kiosk'
    ? (order.tableName?.replace(/^Table\s+/i, '') || 'Kiosk')
    : order.type === 'dine-in'
      ? (order.tableName ? `Table ${order.tableName.replace(/^Table\s+/i, '')}` : 'Dine-In')
      : order.type === 'takeaway'
        ? 'Takeaway'
        : (order.type === 'delivery' || order.orderType === 'delivery')
          ? 'Delivery'
          : 'Online';

  const channelLabel = order.type === 'dine-in' ? 'Dine In' : (order.type === 'takeaway' ? 'Takeaway' : 'Delivery');
  const pm = String(order.paymentMethod || '').toLowerCase().trim();
  const isPaid = order.paymentStatus === 'paid' || order.paid === true || (Boolean(pm) && pm !== 'unpaid' && !pm.includes('unpaid'));

  return (
    <div
      className={`kds-order-card ${urgency.borderClass} ${stateClass}`}
      id={`kds-order-${order.id}`}
    >
      {/* Matte Sticky-Note Header Strip */}
      <div className="kds-ticket-header" style={{
        padding: '10px 12px',
        position: 'relative'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {modes.includes('token') && order.token && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCallToken(order.token);
                }}
                style={{
                  padding: '2px 7px',
                  fontSize: 11,
                  fontWeight: 900,
                  borderRadius: 5,
                  background: '#000000',
                  color: '#fbbf24',
                  border: 'none',
                  cursor: 'pointer',
                  flexShrink: 0
                }}
                title="Tap to call token on TV display"
              >
                #{String(order.token).padStart(3, '0')}
              </button>
            )}
            <span style={{
              fontSize: 16,
              fontWeight: 800,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              letterSpacing: '-0.2px'
            }}>
              {orderTitle}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            <span style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 13,
              fontWeight: 800,
              letterSpacing: '-0.2px',
              background: 'rgba(15, 23, 42, 0.09)',
              padding: '2px 7px',
              borderRadius: 5,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4
            }}>
              <Clock size={11} />
              <KDSTicketStopwatch order={order} />
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen(v => !v);
              }}
              style={{
                background: 'rgba(15, 23, 42, 0.09)',
                border: 'none',
                color: 'inherit',
                width: 26,
                height: 26,
                borderRadius: 6,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                padding: 0
              }}
              title="Ticket actions"
              aria-label="Ticket actions"
            >
              <MoreVertical size={14} />
            </button>
          </div>
        </div>

        <div style={{ fontSize: 11.5, marginTop: 4, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ opacity: 0.92 }}>
            {orderIdx < 9 ? `#${orderIdx + 1} · ` : ''}{channelLabel}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {isPaid && (
              <span style={{
                padding: '1px 6px',
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 800,
                background: '#16a34a',
                color: '#ffffff',
                letterSpacing: '0.03em'
              }}>
                PAID
              </span>
            )}
            <span style={{
              fontSize: 10.5,
              fontWeight: 800,
              letterSpacing: '0.04em',
              opacity: 0.88
            }}>
              {allStationReady ? 'READY' : (order.status === 'preparing' ? 'COOKING' : 'QUEUED')}
            </span>
          </div>
        </div>

        {menuOpen && (
          <div
            onClick={e => e.stopPropagation()}
            style={{
              position: 'absolute',
              top: 38,
              right: 8,
              zIndex: 30,
              background: 'var(--color-bg-elevated)',
              border: '1px solid var(--color-separator)',
              borderRadius: 8,
              boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
              padding: 4,
              minWidth: 140,
              display: 'flex',
              flexDirection: 'column',
              gap: 2
            }}
          >
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ justifyContent: 'flex-start', gap: 6, padding: '6px 8px', fontSize: 12 }}
              onClick={() => {
                setMenuOpen(false);
                const kitchenPrinters = (restaurant?.peripheralConfig?.printers ?? []).filter(p => p.type === 'kitchen');
                const normalizedActive = activeStation && activeStation !== 'All'
                  ? String(activeStation).trim().toLowerCase()
                  : null;
                const matchedPrinter = normalizedActive
                  ? kitchenPrinters.find(p =>
                      Array.isArray(p.stations) &&
                      p.stations.some(s => String(s).trim().toLowerCase() === normalizedActive)
                    )
                  : null;
                printSingleKitchenTicket({
                  restaurant,
                  order,
                  items: stationItems,
                  staffName: order.staffName,
                  printerId: matchedPrinter?.id
                });
              }}
            >
              <Printer size={13} /> Print KOT
            </button>
            {handleRingWaiter && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ justifyContent: 'flex-start', gap: 6, padding: '6px 8px', fontSize: 12, color: '#f59e0b' }}
                onClick={() => {
                  setMenuOpen(false);
                  handleRingWaiter(order);
                  setHeaderRang(true);
                  setTimeout(() => setHeaderRang(false), 2500);
                }}
              >
                <Bell size={13} /> {headerRang ? 'Rang Waiter!' : 'Ring Waiter'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Card Items List */}
      <div className="kds-order-items">
        {(() => {
          const COURSES = ['Appetizers', 'Mains', 'Desserts', 'Beverages'];
          const courseBuckets = COURSES.map(courseName => ({
            courseName,
            courseItems: (order.items ?? [])
              .map((item, idx) => ({ ...item, originalIndex: idx }))
              .filter(item => {
                const itemStationNorm = String(item.station || 'Kitchen').trim().toLowerCase();
                const matchesStation = !item.skipKitchen && (!normalizedActiveStation || itemStationNorm === normalizedActiveStation);
                const matchesCourse = (item.course === courseName) || (!COURSES.includes(item.course) && courseName === 'Mains');
                const isActiveItem = item.prepState !== 'hold' && item.status !== 'cancelled' && item.status !== 'void';
                return matchesStation && matchesCourse && isActiveItem;
              })
          })).filter(b => b.courseItems.length > 0);
          const showCourseHeaders = courseBuckets.length > 1;

          return courseBuckets.map(({ courseName, courseItems }) => {
            return (
              <div key={courseName} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {showCourseHeaders && (
                  <div className="kds-course-bar">
                    {courseName}
                  </div>
                )}
                {courseItems.map(item => {
                  const isReady = item.status === 'ready';
                  const isServed = item.status === 'served';
                  const isPreparing = item.status === 'preparing';
                  const isDone = isReady || isServed;
                  const addonMs = order.lastAddonAt ? getOrderTimestampMs(order.lastAddonAt) : 0;
                  const itemReadyMs = item.readyAt ? getOrderTimestampMs(item.readyAt) : 0;
                  const isLockedPreAddon = isReady && !item.isAddon && addonMs > 0 && itemReadyMs > 0 && itemReadyMs < addonMs;
                  const isDisabledDone = isServed || isLockedPreAddon;
                  const originalIndex = item.originalIndex;

                  return (
                    <div
                      key={originalIndex}
                      onClick={isDisabledDone ? undefined : () => cycleItemStatus(order, originalIndex, item.status || 'pending')}
                      aria-disabled={isDisabledDone || undefined}
                      className={`kds-ticket-item-row ${isDone ? 'is-done' : ''} ${isPreparing ? 'is-preparing' : ''}`}
                      style={isDisabledDone ? { opacity: 0.45, cursor: 'default', pointerEvents: 'none' } : undefined}
                      title={isServed ? 'Already delivered' : (isDisabledDone ? 'Already cooked' : 'Tap to cycle item status')}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                          <span style={{
                            width: 18,
                            height: 22,
                            flexShrink: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}>
                            {isDone ? (
                              <span style={{
                                width: 17,
                                height: 17,
                                borderRadius: '50%',
                                background: '#16a34a',
                                color: '#ffffff',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                              }}>
                                <Check size={11} strokeWidth={3} />
                              </span>
                            ) : isPreparing ? (
                              <span style={{
                                width: 9,
                                height: 9,
                                borderRadius: '50%',
                                background: '#f59e0b'
                              }} />
                            ) : null}
                          </span>
                          <span style={{
                            textDecoration: isDone ? 'line-through' : 'none',
                            color: isDone ? '#64748b' : '#111827',
                            opacity: isDone ? 0.6 : 1,
                            fontSize: 16,
                            fontWeight: 700,
                            lineHeight: 1.3,
                            display: 'inline-flex',
                            alignItems: 'baseline',
                            flexWrap: 'wrap',
                            gap: 6
                          }}>
                            <strong style={{ fontSize: 17, fontWeight: 900, minWidth: 18 }}>{item.qty}×</strong>
                            <span>{item.name}</span>
                            {isDone && (
                              <span style={{
                                fontSize: 9.5,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: isServed ? 'rgba(2, 132, 199, 0.14)' : 'rgba(22, 163, 74, 0.15)',
                                color: isServed ? '#0369a1' : '#15803d',
                                border: `1px solid ${isServed ? 'rgba(2, 132, 199, 0.35)' : 'rgba(22, 163, 74, 0.35)'}`,
                                letterSpacing: '0.04em'
                              }}>
                                {isServed ? 'DELIVERED' : 'COOKED'}
                              </span>
                            )}
                            {item.isAddon && !isDone && (
                              <span style={{
                                fontSize: 10,
                                fontWeight: 900,
                                padding: '1px 6px',
                                borderRadius: 4,
                                background: 'rgba(2, 132, 199, 0.15)',
                                color: '#0369a1',
                                border: '1px solid rgba(2, 132, 199, 0.4)',
                                letterSpacing: '0.04em'
                              }}>
                                + NEW
                              </span>
                            )}
                            {!isDone && (item.itemId || item.id) && restaurant?.id && (
                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  const targetId = item.itemId || item.id;
                                  const res = await useMenuStore.getState().toggleItemAvailability(targetId, restaurant.id);
                                  if (res?.ok) {
                                    toast(
                                      res.available
                                        ? `${item.name} back in stock`
                                        : `${item.name} marked 86 (Out of Stock)`,
                                      { icon: res.available ? '✅' : '🚫', id: `kds-86-${targetId}` }
                                    );
                                  } else {
                                    toast.error(
                                      res?.error?.toLowerCase().includes('permission')
                                        ? 'Ask a manager to mark items 86 (Out of Stock)'
                                        : `Could not update 86 status for ${item.name}`,
                                      { id: `kds-86-err-${targetId}` }
                                    );
                                  }
                                }}
                                title="Toggle 86 / Out of Stock on POS & Online"
                                style={{
                                  marginLeft: 'auto',
                                  fontSize: 10,
                                  fontWeight: 900,
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  border: '1px solid rgba(239, 68, 68, 0.35)',
                                  background: 'rgba(239, 68, 68, 0.1)',
                                  color: '#dc2626',
                                  cursor: 'pointer'
                                }}
                              >
                                86
                              </button>
                            )}
                            {item.seatNumber && (
                              <span className="kds-seat-badge">
                                Seat {item.seatNumber}
                              </span>
                            )}
                            {item.isTakeaway && (
                              <span className="kds-pack-badge">
                                PACK
                              </span>
                            )}
                          </span>
                        </div>
                        {item.allergies && item.allergies.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4, paddingLeft: 26 }}>
                            {item.allergies.map(a => (
                              <span key={a} style={{
                                fontSize: 11,
                                fontWeight: 900,
                                background: 'rgba(239, 68, 68, 0.14)',
                                color: '#b91c1c',
                                border: '1px solid rgba(185, 28, 28, 0.45)',
                                padding: '2px 7px',
                                borderRadius: 4,
                                textTransform: 'uppercase',
                                letterSpacing: '0.04em',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3
                              }}>
                                <AlertTriangle size={11} />
                                {a.replace(/_/g, ' ')}
                              </span>
                            ))}
                          </div>
                        )}
                        {(item.itemNote || item.notes) && (
                          <div className="kds-item-note">
                            <FileText size={12} style={{ flexShrink: 0 }} />
                            <span>{item.itemNote || item.notes}</span>
                          </div>
                        )}
                        {item.selectedModifiers && item.selectedModifiers.length > 0 && (() => {
                          const { variants, addons } = splitItemModifiersForBill(item);
                          if (variants.length === 0 && addons.length === 0) return null;
                          return (
                            <div style={{ paddingLeft: 34, marginTop: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
                              {variants.map((modLabel, mIdx) => (
                                <span key={`v-${mIdx}`} className="kds-mod-line" style={{ fontWeight: 700 }}>
                                  {modLabel}
                                </span>
                              ))}
                              {addons.map((addon, aIdx) => (
                                <span key={`a-${aIdx}`} className="kds-mod-line">
                                  + {addon.name}
                                </span>
                              ))}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          });
        })()}
        
        {order.note && (
          <div className="kds-order-note">
            <FileText size={13} style={{ flexShrink: 0 }} />
            <span>{order.note}</span>
          </div>
        )}
      </div>

      {/* Calm Toast-Style Ticket Footer Bump Bar */}
      <div className="kds-order-action kds-toast-footer">
        {allStationReady ? (
          <div style={{ display: 'flex', gap: 6, width: '100%' }}>
            <div className="kds-toast-ready-badge">
              <CheckCircle2 size={15} /> Ready at Pass
            </div>
            {handleRingWaiter && (
              <button
                type="button"
                className={`kds-toast-ring-btn ${headerRang ? 'is-rang' : ''}`}
                onClick={() => {
                  handleRingWaiter(order, 'Entire Order');
                  setHeaderRang(true);
                  setTimeout(() => setHeaderRang(false), 2500);
                }}
                title="Ring Waiter"
              >
                <Bell size={13} />
                <span>{headerRang ? 'Rang' : 'Ring'}</span>
              </button>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 6, width: '100%' }}>
            {['pending', 'accepted'].includes(order.status) && anyStationPending && (
              <button
                type="button"
                className="kds-toast-start-btn"
                onClick={() => handleStartPreparing(order, activeStation)}
              >
                <ChefHat size={14} /> Start
              </button>
            )}
            <button
              type="button"
              className="kds-toast-bump-btn"
              onClick={() => handleMarkReady(order, activeStation)}
            >
              <Check size={15} strokeWidth={2.8} /> Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export default function KDS() {
  const navigate = useNavigate();
  const restaurant = useAuthStore(s => s.restaurant);
  const user = useAuthStore(s => s.user);
  const staffDoc = useAuthStore(s => s.staffDoc);
  const signOut = useAuthStore(s => s.signOut);
  const isOnline = useOfflineQueueStore(s => s.isOnline);
  const hasUpdate = useUpdateStore(s => s.hasUpdate);
  const isUpdating = useUpdateStore(s => s.isUpdating);
  const applyUpdate = useUpdateStore(s => s.applyUpdate);
  const userRole = staffDoc?.role ?? (user && !user.isAnonymous && !user.isPinLogin ? 'admin' : 'kitchen');
  const isDedicatedKitchen = userRole === 'kitchen';
  const modes = useMemo(() => getActiveModes(restaurant), [restaurant]);
  const activeOrders = useOrderStore(s => s.activeOrders);
  const { updateKDSItemStatus, updateKDSStationStatus, ringWaiterForOrder } = useKdsStore();
  const { callSpecificToken } = useTokenStore();
  
  const [activeStation, setActiveStation] = useState(() => {
    try {
      const urlStation = new URLSearchParams(window.location.search).get('station');
      if (urlStation && urlStation.trim()) return urlStation.trim();
      return localStorage.getItem('dineos_kds_station') || 'All';
    } catch {
      return 'All';
    }
  });
  const handleStationChange = useCallback((station) => {
    setActiveStation(station);
    try {
      localStorage.setItem('dineos_kds_station', station);
    } catch {}
  }, []);
  const [viewTab, setViewTab] = useState('active'); // 'active' | 'recent'
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [soundEnabled, setSoundEnabledState] = useState(() => !isKdsSoundMuted());
  const setSoundEnabled = useCallback((next) => {
    setSoundEnabledState(prev => {
      const value = typeof next === 'function' ? next(prev) : next;
      setKdsSoundMuted(!value);
      return value;
    });
  }, []);
  const [showBumpBarHelp, setShowBumpBarHelp] = useState(false);
  const [showKdsMenu, setShowKdsMenu] = useState(false);
  const kdsMenuRef = useRef(null);
  useWakeLock(true);

  useEffect(() => {
    if (!showKdsMenu) return undefined;
    const handleOutside = (e) => {
      if (kdsMenuRef.current && !kdsMenuRef.current.contains(e.target)) {
        setShowKdsMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [showKdsMenu]);
  
  // Kitchen display card sort order: 'oldest' (FIFO standard) | 'newest' (LIFO) | 'urgency' (Rush)
  const [kdsSortOrder, setKdsSortOrder] = useState(() => {
    try {
      return localStorage.getItem('dineos_kds_sort_order') || 'oldest';
    } catch {
      return 'oldest';
    }
  });

  const handleSortOrderChange = useCallback((order) => {
    setKdsSortOrder(order);
    try {
      localStorage.setItem('dineos_kds_sort_order', order);
    } catch {}
  }, []);
  
  const seenActiveOrderIdsRef = useRef(new Set());
  const hasSeededOrdersRef = useRef(false);
  const prevAddonKeyRef = useRef('');

  const stationsList = useMemo(() => {
    const configured = getKitchenStations(restaurant);
    const orderStations = new Set();
    activeOrders.forEach(o => {
      (o.items || []).forEach(i => {
        if (i.station && i.station !== 'All') {
          orderStations.add(i.station);
        }
      });
    });
    const combined = ['All', ...configured];
    orderStations.forEach(st => {
      if (!combined.some(s => s.toLowerCase() === st.toLowerCase())) {
        combined.push(st);
      }
    });
    return combined;
  }, [restaurant, activeOrders]);

  useEffect(() => {
    if (!restaurant?.id) return;
    if (activeStation !== 'All' && !stationsList.some(s => s.toLowerCase() === activeStation.toLowerCase())) {
      handleStationChange('All');
    }
  }, [restaurant?.id, stationsList, activeStation, handleStationChange]);

  // Listen for browser fullscreen changes
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    }
  }, []);

  const handleCallToken = useCallback(async (tokenNumber) => {
    if (!restaurant?.id) return;
    try {
      await callSpecificToken(restaurant.id, tokenNumber);
      toast.success(`Calling Token #${tokenNumber}!`);
    } catch {
      toast.error("Failed to call token");
    }
  }, [restaurant?.id, callSpecificToken]);

  // Low-frequency tick (every 30s) to refresh time-based expiry windows without frequent re-renders
  const [expiryTick, setExpiryTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setExpiryTick(t => t + 1), 30000);
    return () => clearInterval(timer);
  }, []);

  // Locally dismissed stale KDS tickets (keeps POS billing intact while clearing forgotten KDS clutter)
  const dismissedStorageKey = restaurant?.id ? `kds_dismissed_${restaurant.id}` : 'kds_dismissed_default';
  const loadDismissedKdsMap = (key) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const pruned = {};
      for (const [id, ts] of Object.entries(parsed)) {
        if (typeof ts === 'number' && ts > cutoff) pruned[id] = ts;
      }
      return pruned;
    } catch {
      return {};
    }
  };
  const [dismissedKdsMap, setDismissedKdsMap] = useState(() => loadDismissedKdsMap(dismissedStorageKey));
  useEffect(() => {
    setDismissedKdsMap(loadDismissedKdsMap(dismissedStorageKey));
  }, [dismissedStorageKey]);

  const dismissOrdersFromKds = useCallback((ids) => {
    const now = Date.now();
    setDismissedKdsMap(prev => {
      const next = { ...prev };
      ids.forEach(id => { next[id] = now; });
      try { localStorage.setItem(dismissedStorageKey, JSON.stringify(next)); } catch {}
      return next;
    });
  }, [dismissedStorageKey]);

  const LIVE_KDS_MS = 3 * 60 * 60 * 1000;
  const STALE_KDS_MS = 12 * 60 * 60 * 1000;

  const kdsOrders = useMemo(() => {
    void expiryTick; // Re-evaluates on low-frequency expiryTick
    const now = Date.now();
    const list = activeOrders
      .filter(o => ['pending', 'accepted', 'preparing'].includes(o.status))
      .filter(o => !dismissedKdsMap[o.id])
      .filter(o => {
        const orderTime = getOrderTimestampMs(o);
        const lastAddonTime = getOrderTimestampMs(o.lastAddonAt);
        const effectiveTime = Math.max(orderTime || 0, lastAddonTime || 0) || orderTime;
        if (effectiveTime && (now - effectiveTime) > LIVE_KDS_MS) return false;
        const activeItems = (o.items || []).filter(i => !i.skipKitchen && i.prepState !== 'hold' && i.status !== 'cancelled' && i.status !== 'void');
        if (activeStation === 'All') {
          return activeItems.length > 0;
        }
        const activeNorm = String(activeStation).trim().toLowerCase();
        return activeItems.some(i => String(i.station || 'Kitchen').trim().toLowerCase() === activeNorm);
      });

    return list.slice().sort((a, b) => {
      const timeA = getOrderTimestampMs(a) || 0;
      const timeB = getOrderTimestampMs(b) || 0;

      if (kdsSortOrder === 'newest') {
        // Most recent ticket first (LIFO)
        return timeB - timeA;
      }

      if (kdsSortOrder === 'urgency') {
        // 1. Manually flagged Rush tickets first
        const isRushA = a.priority === 'rush' || a.isRush || a.rush ? 1 : 0;
        const isRushB = b.priority === 'rush' || b.isRush || b.rush ? 1 : 0;
        if (isRushB !== isRushA) return isRushB - isRushA;

        // 2. Highest elapsed wait time next (oldest ticket first)
        return timeA - timeB;
      }

      // Default: 'oldest' (FIFO standard kitchen queue - oldest orders at top-left)
      return timeA - timeB;
    });
  }, [activeOrders, activeStation, kdsSortOrder, expiryTick, dismissedKdsMap]);

  const staleKdsOrders = useMemo(() => {
    void expiryTick;
    const now = Date.now();
    return activeOrders
      .filter(o => ['pending', 'accepted', 'preparing'].includes(o.status))
      .filter(o => !dismissedKdsMap[o.id])
      .filter(o => {
        const orderTime = getOrderTimestampMs(o);
        const lastAddonTime = getOrderTimestampMs(o.lastAddonAt);
        const effectiveTime = Math.max(orderTime || 0, lastAddonTime || 0) || orderTime;
        if (!effectiveTime) return false;
        const age = now - effectiveTime;
        return age > LIVE_KDS_MS && age <= STALE_KDS_MS;
      })
      .filter(o => {
        const activeItems = (o.items || []).filter(i => !i.skipKitchen && i.prepState !== 'hold' && i.status !== 'cancelled' && i.status !== 'void');
        const activeNorm = String(activeStation).trim().toLowerCase();
        return activeStation === 'All' ? activeItems.length > 0 : activeItems.some(i => String(i.station || 'Kitchen').trim().toLowerCase() === activeNorm);
      })
      .slice()
      .sort((a, b) => (getOrderTimestampMs(b) || 0) - (getOrderTimestampMs(a) || 0));
  }, [activeOrders, activeStation, expiryTick, dismissedKdsMap]);

  useEffect(() => {
    if (viewTab === 'stale' && staleKdsOrders.length === 0) {
      setViewTab('active');
    }
  }, [viewTab, staleKdsOrders.length]);

  const recentReadyOrders = useMemo(() => {
    void expiryTick; // Re-evaluates on low-frequency expiryTick
    const now = Date.now();
    return activeOrders
      .filter(o => {
        if (o.status !== 'ready') return false;
        const readyTimeMs = getOrderTimestampMs(o.prepCompletedAt || o.updatedAt || o);
        if (readyTimeMs && (now - readyTimeMs) > 30 * 60 * 1000) return false;
        if (activeStation === 'All') return true;
        const activeNorm = String(activeStation).trim().toLowerCase();
        return (o.items || []).some(
          i => !i.skipKitchen && String(i.station || 'Kitchen').trim().toLowerCase() === activeNorm && i.status !== 'cancelled' && i.status !== 'void'
        );
      })
      .slice()
      .sort((a, b) => {
        const timeA = getOrderTimestampMs(a.prepCompletedAt || a.updatedAt || a) || 0;
        const timeB = getOrderTimestampMs(b.prepCompletedAt || b.updatedAt || b) || 0;
        return timeB - timeA;
      });
  }, [activeOrders, activeStation, expiryTick]);

  const handleRecallOrder = useCallback(async (order) => {
    if (!restaurant?.id || !order?.id) return;
    try {
      await updateKDSStationStatus(restaurant.id, order, activeStation, 'preparing');
      toast.success('Recalled order to kitchen!');
    } catch (err) {
      toast.error('Failed to recall order: ' + err.message);
    }
  }, [restaurant?.id, activeStation, updateKDSStationStatus]);

  const activeKitchenOrderIds = useMemo(() => {
    return activeOrders
      .filter(o => ['pending', 'accepted', 'preparing'].includes(o.status) && o.id)
      .map(o => o.id);
  }, [activeOrders]);

  const latestAddonMap = useMemo(() => {
    const map = new Map();
    for (const o of activeOrders) {
      if (!['pending', 'accepted', 'preparing'].includes(o.status) || !o.id || !o.lastAddonAt) continue;
      const ms = getOrderTimestampMs(o.lastAddonAt);
      if (ms > 0) map.set(o.id, ms);
    }
    return map;
  }, [activeOrders]);

  useEffect(() => {
    const currentSet = new Set(activeKitchenOrderIds);
    if (!hasSeededOrdersRef.current) {
      if (currentSet.size === 0) return;
      seenActiveOrderIdsRef.current = currentSet;
      hasSeededOrdersRef.current = true;
      return;
    }
    let hasNewTicket = false;
    for (const id of currentSet) {
      if (!seenActiveOrderIdsRef.current.has(id)) {
        hasNewTicket = true;
        break;
      }
    }
    if (hasNewTicket && soundEnabled) {
      playKitchenChime();
      toast('New kitchen ticket received!');
    }
    seenActiveOrderIdsRef.current = currentSet;
  }, [activeKitchenOrderIds, soundEnabled]);

  useEffect(() => {
    const prevMap = prevAddonKeyRef.current instanceof Map ? prevAddonKeyRef.current : null;
    if (!prevMap) {
      // Wait until initial active orders load so existing tickets don't trigger an add-on siren on reload
      if (activeKitchenOrderIds.length === 0) return;
      prevAddonKeyRef.current = latestAddonMap;
      return;
    }
    let hasNewAddon = false;
    for (const [id, ms] of latestAddonMap.entries()) {
      const prevMs = prevMap.get(id) || 0;
      if (ms > prevMs) {
        hasNewAddon = true;
        break;
      }
    }
    if (hasNewAddon && soundEnabled) {
      playKitchenChime();
      toast('New items added to kitchen ticket!');
    }
    prevAddonKeyRef.current = latestAddonMap;
  }, [latestAddonMap, activeKitchenOrderIds.length, soundEnabled]);

  // Single-pass count calculation across all stations (matches kdsOrders dismissed & live window filters)
  const stationCounts = useMemo(() => {
    void expiryTick;
    const now = Date.now();
    const counts = { All: 0 };
    const canonicalByNorm = new Map();
    for (const s of stationsList) {
      counts[s] = 0;
      canonicalByNorm.set(String(s).trim().toLowerCase(), s);
    }
    for (const o of activeOrders) {
      if (!['pending', 'accepted', 'preparing'].includes(o.status)) continue;
      if (dismissedKdsMap[o.id]) continue;
      const orderTime = getOrderTimestampMs(o);
      const lastAddonTime = getOrderTimestampMs(o.lastAddonAt);
      const effectiveTime = Math.max(orderTime || 0, lastAddonTime || 0) || orderTime;
      if (effectiveTime && (now - effectiveTime) > LIVE_KDS_MS) continue;
      const unreadyItems = (o.items || []).filter(
        i => !i.skipKitchen && i.status !== 'ready' && i.status !== 'served' && i.status !== 'cancelled' && i.status !== 'void' && i.prepState !== 'hold'
      );
      if (unreadyItems.length > 0) {
        counts.All = (counts.All || 0) + 1;
        const seen = new Set();
        for (const item of unreadyItems) {
          const norm = String(item.station || 'Kitchen').trim().toLowerCase();
          const canonical = canonicalByNorm.get(norm) || item.station || 'Kitchen';
          if (!seen.has(norm)) {
            seen.add(norm);
            counts[canonical] = (counts[canonical] || 0) + 1;
          }
        }
      }
    }
    return counts;
  }, [activeOrders, stationsList, expiryTick, dismissedKdsMap]);

  const handleStartPreparing = useCallback(async (order, station) => {
    if (!restaurant?.id || !order?.id) return;
    await updateKDSStationStatus(restaurant.id, order, station, 'preparing');
    toast('Station preparation started...');
  }, [restaurant?.id, updateKDSStationStatus]);

  const handleMarkReady = useCallback(async (order, station) => {
    if (!restaurant?.id || !order?.id) return;
    const res = await updateKDSStationStatus(restaurant.id, order, station, 'ready');
    toast.success('Station items marked as ready!');

    if ((station === 'All' || res?.overallStatus === 'ready') && order.token && modes.includes('token')) {
      try {
        await callSpecificToken(restaurant.id, order.token);
        toast.success(`Auto-called Token #${order.token} on TV display!`);
      } catch (err) {
        console.error("Auto-call failed", err);
      }
    }
  }, [restaurant?.id, modes, updateKDSStationStatus, callSpecificToken]);

  const cycleItemStatus = useCallback(async (order, itemIndex, currentStatus) => {
    if (!restaurant?.id || !order?.id) return;
    if (currentStatus === 'served') return;
    // 1-tap fast bump: if pending or preparing -> mark ready. If ready -> revert to pending (instant undo)
    const nextStatus = currentStatus === 'ready' ? 'pending' : 'ready';
    const res = await updateKDSItemStatus(restaurant.id, order, itemIndex, nextStatus);
    if (nextStatus === 'ready' && res?.overallStatus === 'ready' && order.token && modes.includes('token')) {
      try {
        await callSpecificToken(restaurant.id, order.token);
        toast.success(`Auto-called Token #${order.token} on TV display!`);
      } catch (err) {
        console.error("Auto-call failed", err);
      }
    }
  }, [restaurant?.id, modes, updateKDSItemStatus, callSpecificToken]);

  const handleRingWaiter = useCallback(async (order, itemName = null) => {
    if (!restaurant?.id || !order?.id) return;
    await ringWaiterForOrder(restaurant.id, order, itemName);
    toast.success(`Rang waiter for ${order.tableName ? `Table ${String(order.tableName).replace(/^Table\s+/i, '')}` : (order.tableId ? `Table ${String(order.tableId).replace(/^Table\s+/i, '')}` : 'Order')}!`);
  }, [restaurant?.id, ringWaiterForOrder]);

  // ── Commercial Hardware Bump Bar & Keyboard Shortcuts ──
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Escape always closes open modals/menus
      if (e.key === 'Escape') {
        setShowBumpBarHelp(false);
        setShowKdsMenu(false);
        return;
      }

      // Ignore if typing in text inputs, dialogs, or activating a focused button/select, or while help/menu is open
      if (showBumpBarHelp || showKdsMenu) {
        return;
      }
      if (e.target && (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(e.target.tagName) || e.target.isContentEditable)) {
        return;
      }

      // Keys '1' to '9': Bump ticket at position 1..9 (active queue only)
      if (e.key >= '1' && e.key <= '9') {
        if (viewTab !== 'active') return;
        const index = parseInt(e.key, 10) - 1;
        const targetOrder = kdsOrders[index];
        if (targetOrder) {
          e.preventDefault();
          handleMarkReady(targetOrder, activeStation);
          const identifier = (modes.includes('token') && targetOrder.token) ? targetOrder.token : targetOrder.id.slice(-4);
          toast.success(`Bumped Ticket #${identifier} via Bump Bar [${e.key}]!`);
        }
        return;
      }

      // Spacebar or Enter: Bump oldest/first ticket (FIFO, active queue only)
      if (e.key === ' ' || e.key === 'Enter') {
        if (viewTab !== 'active') return;
        if (kdsOrders.length > 0) {
          e.preventDefault();
          const oldestOrder = kdsOrders[0];
          handleMarkReady(oldestOrder, activeStation);
          const identifier = (modes.includes('token') && oldestOrder.token) ? oldestOrder.token : oldestOrder.id.slice(-4);
          toast.success(`Bumped Ticket #${identifier} Ready!`);
        }
        return;
      }

      // 'R' or 'r': Recall the last plated order back to kitchen
      if (e.key === 'r' || e.key === 'R') {
        if (recentReadyOrders.length > 0) {
          e.preventDefault();
          const lastReady = recentReadyOrders[0];
          handleRecallOrder(lastReady);
        }
        return;
      }

      // 'F' or 'f': Fullscreen toggle
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      // 'M' or 'm': Mute / Unmute audio chime
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setSoundEnabled(prev => !prev);
        return;
      }

      // 'S' or 's': Cycle Sort Mode
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        const nextSort = kdsSortOrder === 'oldest' ? 'newest' : (kdsSortOrder === 'newest' ? 'urgency' : 'oldest');
        handleSortOrderChange(nextSort);
        toast(`Sort: ${nextSort.toUpperCase()}`);
        return;
      }

      // ArrowLeft / ArrowRight: Switch Station Filter
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const currentIdx = stationsList.indexOf(activeStation);
        if (currentIdx >= 0) {
          const nextIdx = e.key === 'ArrowRight'
            ? (currentIdx + 1) % stationsList.length
            : (currentIdx - 1 + stationsList.length) % stationsList.length;
          handleStationChange(stationsList[nextIdx]);
        }
        return;
      }

      // '?' or 'h' / 'H': Toggle bump bar shortcuts help modal
      if (e.key === '?' || e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        setShowBumpBarHelp(prev => !prev);
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [viewTab, kdsOrders, recentReadyOrders, activeStation, stationsList, kdsSortOrder, handleSortOrderChange, toggleFullscreen, handleMarkReady, handleRecallOrder, modes, showBumpBarHelp, showKdsMenu]);





  return (
    <div className="kds-layout">
      {/* ── Clean Toast-Style Kitchen Header ── */}
      <div className="kds-compact-header">
        {/* Left Section: POS Back + Active/Ready Switcher + Sort + Station Filters */}
        <div className="kds-header-left">
          {!isDedicatedKitchen && (
            <button
              type="button"
              className="kds-back-btn"
              onClick={() => navigate('/pos')}
              title="Return to POS register"
              aria-label="Return to POS register"
            >
              <ArrowLeft size={16} />
              <span className="desktop-only">POS</span>
            </button>
          )}

          {/* Active Queue vs Plated & Ready Tabs */}
          <div className="kds-queue-tabs">
            <button
              type="button"
              onClick={() => setViewTab('active')}
              className={`kds-tab-btn ${viewTab === 'active' ? 'active' : ''}`}
            >
              <span>Active</span>
              <span className={`kds-count-badge ${kdsOrders.length > 0 ? 'badge-has-orders' : ''}`}>
                {kdsOrders.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setViewTab('recent')}
              className={`kds-tab-btn ${viewTab === 'recent' ? 'active' : ''}`}
            >
              <span>Ready</span>
              <span className="kds-count-badge">
                {recentReadyOrders.length}
              </span>
            </button>
            {staleKdsOrders.length > 0 && (
              <button
                type="button"
                onClick={() => setViewTab('stale')}
                className={`kds-tab-btn ${viewTab === 'stale' ? 'active' : ''}`}
                title="Unbumped tickets older than 3 hours"
              >
                <span>Stale</span>
                <span className="kds-count-badge" style={{ background: 'rgba(245, 158, 11, 0.2)', color: '#fbbf24' }}>
                  {staleKdsOrders.length}
                </span>
              </button>
            )}
          </div>

          {/* Unclipped Station Filters */}
          <div className="kds-header-stations no-scrollbar touch-scroll-x">
            {stationsList.map(station => {
              const count = stationCounts[station] || 0;
              const isActive = activeStation === station;
              return (
                <button
                  key={station}
                  type="button"
                  onClick={() => handleStationChange(station)}
                  className={`kds-station-chip ${isActive ? 'active' : ''}`}
                  title={`Filter by ${station}`}
                >
                  <span>{station}</span>
                  {count > 0 && <span className="kds-station-count">{count}</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Section: Muted Indicator (if off), Clock, Sync Status, Overflow ⋮ Menu */}
        <div className="kds-header-right" ref={kdsMenuRef}>
          {!soundEnabled && (
            <button
              type="button"
              className="kds-icon-btn kds-muted-pill"
              onClick={() => {
                setSoundEnabled(true);
                playKitchenChime();
              }}
              title="Sound is muted (tap to unmute)"
              aria-label="Unmute kitchen chime"
            >
              <VolumeX size={15} />
            </button>
          )}

          <div className={`kds-sync-beacon ${isOnline ? 'online' : 'offline'}`} title={isOnline ? 'Live Online' : 'Offline'}>
            <span className="kds-dot" />
            {!isOnline && <span className="desktop-only">Offline</span>}
          </div>

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`kds-icon-btn kds-more-trigger ${showKdsMenu ? 'active' : ''}`}
              onClick={() => setShowKdsMenu(v => !v)}
              title={hasUpdate ? 'Kitchen display options (Update available)' : 'Kitchen display options'}
              aria-label="Kitchen display options"
              aria-expanded={showKdsMenu}
              style={{ position: 'relative' }}
            >
              <MoreVertical size={17} />
              {hasUpdate && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 5,
                    right: 5,
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: '#f97316',
                    border: '1.5px solid var(--color-bg-elevated, #1c1f2e)',
                  }}
                />
              )}
            </button>

            {showKdsMenu && (
              <div className="kds-more-dropdown" role="menu">
                {hasUpdate && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="kds-more-item"
                      onClick={() => {
                        setShowKdsMenu(false);
                        applyUpdate();
                      }}
                      style={{ color: '#f97316', fontWeight: 700 }}
                    >
                      <RotateCcw size={15} />
                      <span>{isUpdating ? 'Updating...' : 'Update App'}</span>
                      <span className="kds-more-status on">New</span>
                    </button>
                    <div className="kds-more-divider" />
                  </>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="kds-more-item"
                  onClick={() => {
                    const nextState = !soundEnabled;
                    setSoundEnabled(nextState);
                    if (nextState) playKitchenChime();
                    setShowKdsMenu(false);
                  }}
                >
                  {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
                  <span>Sound Chimes</span>
                  <span className={`kds-more-status ${soundEnabled ? 'on' : ''}`}>
                    {soundEnabled ? 'On' : 'Muted'}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="kds-more-item"
                  onClick={() => {
                    toggleFullscreen();
                    setShowKdsMenu(false);
                  }}
                >
                  {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                  <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Display'}</span>
                  <kbd className="kds-more-kbd">F</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="kds-more-item"
                  onClick={() => {
                    setShowBumpBarHelp(v => !v);
                    setShowKdsMenu(false);
                  }}
                >
                  <Keyboard size={15} />
                  <span>Bump Bar Shortcuts</span>
                  <kbd className="kds-more-kbd">?</kbd>
                </button>

                <div className="kds-more-divider" />

                <button
                  type="button"
                  role="menuitem"
                  className="kds-more-item danger"
                  onClick={() => {
                    setShowKdsMenu(false);
                    signOut();
                  }}
                >
                  <LogOut size={15} />
                  <span>Logout Station</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Grid Content */}
      {viewTab === 'recent' ? (
        recentReadyOrders.length === 0 ? (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: '48px 20px',
            background: 'var(--color-bg-elevated)',
            borderRadius: 'var(--radius-xl)',
            border: '1px solid var(--color-separator-opaque)',
            boxShadow: 'var(--shadow-xs)',
            minHeight: 320
          }}>
            <div style={{
              width: 60,
              height: 60,
              borderRadius: '50%',
              background: 'linear-gradient(135deg, rgba(16,185,129,0.12), rgba(59,130,246,0.12))',
              border: '1px solid rgba(16,185,129,0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-green)',
              marginBottom: '16px',
              boxShadow: '0 6px 20px rgba(16,185,129,0.12)'
            }}>
              <CheckCircle2 size={26} />
            </div>

            <h3 className="text-title3" style={{ margin: 0, fontWeight: 700, color: 'var(--color-label)' }}>
              No Completed Orders Yet
            </h3>

            <p className="text-secondary text-subhead" style={{ maxWidth: 420, margin: '8px auto 20px auto', lineHeight: 1.5 }}>
              Tickets bumped or completed within the last 30 minutes will show up here for quick review or recall back to the queue.
            </p>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setViewTab('active')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0 16px', minHeight: 36, borderRadius: 'var(--radius-md)' }}
            >
              <span>Return to Active Queue</span>
            </button>
          </div>
        ) : (
          <div className="kds-grid">
            {recentReadyOrders.map(order => (
              <div key={order.id} className="kds-order-card status-normal" id={`kds-recent-${order.id}`}>
                <div className="kds-ticket-header" style={{
                  padding: '9px 12px',
                  background: '#15803d',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: 12.5
                }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Check size={13} strokeWidth={3} /> READY & PLATED
                  </span>
                  <span>Completed</span>
                </div>
                <div className="kds-order-header">
                  <div>
                    <div className="kds-order-id" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {modes.includes('token') && order.token && (
                        <span style={{
                          background: 'var(--color-accent-light)',
                          color: 'var(--color-accent)',
                          padding: '2px 8px',
                          borderRadius: 6,
                          fontSize: 13,
                          fontWeight: 800,
                          border: '1px solid var(--color-accent)'
                        }}>
                          Token #{order.token}
                        </span>
                      )}
                      <span>
                        {order.source === 'kiosk' ? (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Monitor size={12} color="#f59e0b" />
                            <span>{order.tableName?.replace(/^Table\s+/i, '') || 'Kiosk'}</span>
                          </span>
                        ) : order.tableName ? (
                          `Table ${order.tableName.replace(/^Table\s+/i, '')}`
                        ) : order.type === 'takeaway' ? (
                          'Takeaway'
                        ) : order.type === 'online' ? (
                          'Online'
                        ) : (
                          'Dine-In'
                        )}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: '#475569', marginTop: 3 }}>
                      Order #{order.id.slice(-6).toUpperCase()}
                    </div>
                  </div>
                </div>
                <div className="kds-order-items">
                  {(order.items || [])
                    .filter(item => item && !item.skipKitchen && item.prepState !== 'hold' && item.status !== 'cancelled' && item.status !== 'void' && (activeStation === 'All' || String(item.station || 'Kitchen').trim().toLowerCase() === String(activeStation).trim().toLowerCase()))
                    .map((item, idx) => (
                    <div key={idx} style={{ display: 'flex', flexDirection: 'column', padding: '6px 0', borderBottom: '1px solid rgba(30, 41, 59, 0.14)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span className="kds-item-qty">×{item.qty}</span>
                        <span style={{ color: '#0f172a', fontSize: 14, fontWeight: 600 }}>{item.name}</span>
                      </div>
                      {item.selectedModifiers && item.selectedModifiers.length > 0 && (() => {
                        const safeMods = item.selectedModifiers.filter(Boolean);
                        const vm = safeMods.filter(m => m.isVariantAxis);
                        const rm = safeMods.filter(m => !m.isVariantAxis);
                        return (
                          <div style={{ paddingLeft: 36, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {vm.length > 0 && (
                              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                                {vm.map((m, i) => (
                                  <span key={i} style={{ background: i === 0 ? 'rgba(217, 119, 6, 0.16)' : 'rgba(126, 34, 206, 0.14)', color: i === 0 ? '#92400e' : '#6b21a8', border: `1.5px solid ${i === 0 ? '#b45309' : '#7e22ce'}`, padding: '2px 8px', borderRadius: 5, fontSize: 11, fontWeight: 800, textTransform: 'uppercase' }}>
                                    {m.modifierGroupName}: {m.name}
                                  </span>
                                ))}
                              </div>
                            )}
                            {rm.length > 0 && (
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {rm.map((m, i) => (
                                  <span key={i} style={{ background: 'rgba(15, 23, 42, 0.08)', color: '#334155', border: '1px solid rgba(15, 23, 42, 0.16)', padding: '1px 5px', borderRadius: 4, fontSize: 10, fontWeight: 700 }}>
                                    {m.modifierGroupName ? `${m.modifierGroupName}: ${m.name}` : `+ ${m.name}`}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  ))}
                </div>
                <div className="kds-order-action">
                  <button
                    onClick={() => handleRecallOrder(order)}
                    style={{
                      width: '100%',
                      padding: '10px',
                      fontSize: 13,
                      fontWeight: 800,
                      background: 'rgba(217, 119, 6, 0.16)',
                      color: '#92400e',
                      border: '1px solid #b45309',
                      borderRadius: 10,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6
                    }}
                  >
                    <RotateCcw size={15} /> Recall to Kitchen Queue
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : viewTab === 'stale' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            padding: '10px 14px',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--color-bg-elevated)',
            border: '1px solid var(--color-separator-opaque)'
          }}>
            <span style={{ fontSize: 12.5, color: 'var(--color-label-secondary)' }}>
              Unbumped tickets older than 3 hours. Dismissing hides them from KDS without affecting POS billing.
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                dismissOrdersFromKds(staleKdsOrders.map(o => o.id));
                toast.success('Cleared stale tickets from KDS');
              }}
              style={{ height: 34, padding: '0 14px', fontSize: 12, fontWeight: 700 }}
            >
              Clear All ({staleKdsOrders.length})
            </button>
          </div>
          <div className="kds-grid">
            {staleKdsOrders.map(order => (
              <div key={order.id} className="kds-order-card status-normal">
                <div className="kds-order-header">
                  <div>
                    <div className="kds-order-title">
                      {order.tableName ? `Table ${String(order.tableName).replace(/^Table\s+/i, '')}` : (order.token ? `#${order.token}` : `#${order.id.slice(-4).toUpperCase()}`)}
                    </div>
                    <div style={{ fontSize: 11.5, color: '#475569' }}>
                      {Math.floor(getOrderElapsedSeconds(order, Date.now()) / 3600)}h+ old · {(order.items || []).filter(i => !i.skipKitchen && i.prepState !== 'hold' && i.status !== 'cancelled' && i.status !== 'void' && (activeStation === 'All' || String(i.station || 'Kitchen').trim().toLowerCase() === String(activeStation).trim().toLowerCase())).length} items
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0' }}>
                  {(order.items || []).filter(i => !i.skipKitchen && i.prepState !== 'hold' && i.status !== 'cancelled' && i.status !== 'void' && (activeStation === 'All' || String(i.station || 'Kitchen').trim().toLowerCase() === String(activeStation).trim().toLowerCase())).map((it, idx) => (
                    <div key={idx} style={{ fontSize: 12.5, color: '#1e293b', display: 'flex', justifyContent: 'space-between' }}>
                      <span>{it.qty || 1}x {it.name}</span>
                    </div>
                  ))}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 'auto', paddingTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      dismissOrdersFromKds([order.id]);
                      toast.success('Dismissed from KDS');
                    }}
                    style={{ height: 36, fontSize: 12, fontWeight: 700 }}
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleMarkReady(order, activeStation)}
                    style={{ height: 36, fontSize: 12, fontWeight: 700 }}
                  >
                    Mark Ready
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        kdsOrders.length === 0 ? (
          <div style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: '48px 20px',
            marginTop: 14,
            background: 'var(--color-bg-elevated)',
            borderRadius: 'var(--radius-xl)',
            border: '1px solid var(--color-separator-opaque)',
            boxShadow: 'var(--shadow-xs)',
            minHeight: 'calc(100vh - 120px)'
          }}>
            <div style={{
              width: 60,
              height: 60,
              borderRadius: '50%',
              background: 'linear-gradient(135deg, rgba(245,158,11,0.14), rgba(16,185,129,0.14))',
              border: '1px solid rgba(245,158,11,0.3)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-yellow)',
              marginBottom: '16px',
              boxShadow: '0 6px 20px rgba(245,158,11,0.12)'
            }}>
              <ChefHat size={26} strokeWidth={2.3} />
            </div>

            <h3 className="text-title3" style={{ margin: 0, fontWeight: 700, color: 'var(--color-label)' }}>
              Kitchen Queue Is All Clear!
            </h3>

            <p className="text-secondary text-subhead" style={{ maxWidth: 440, margin: '8px auto 20px auto', lineHeight: 1.5 }}>
              All tickets have been prepared and plated. Incoming food orders from POS, dining tables, and delivery channels will appear here with instant sound chimes.
            </p>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  playKitchenChime();
                  toast.success('Chime tested! Sound volume is working.');
                }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0 16px', minHeight: 36, borderRadius: 'var(--radius-md)' }}
              >
                <Volume2 size={14} color="var(--color-accent)" />
                <span>Test Audio Chime</span>
              </button>

              {recentReadyOrders.length > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setViewTab('recent')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0 16px', minHeight: 36, borderRadius: 'var(--radius-md)' }}
                >
                  <Check size={14} />
                  <span>View Plated ({recentReadyOrders.length})</span>
                </button>
              )}

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={toggleFullscreen}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0 16px', minHeight: 36, borderRadius: 'var(--radius-md)' }}
              >
                {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Display'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="kds-grid">
            {kdsOrders.map((order, orderIdx) => (
              <KDSTicketCard
                key={order.id}
                order={order}
                orderIdx={orderIdx}
                activeStation={activeStation}
                modes={modes}
                restaurant={restaurant}
                handleCallToken={handleCallToken}
                printSingleKitchenTicket={printSingleKitchenTicket}
                cycleItemStatus={cycleItemStatus}
                handleStartPreparing={handleStartPreparing}
                handleMarkReady={handleMarkReady}
                handleRingWaiter={handleRingWaiter}
              />
            ))}
          </div>
        )
      )}

      {/* ── Bump Bar & Keyboard Shortcuts Modal ── */}
      {showBumpBarHelp && (
        <div 
          onClick={() => setShowBumpBarHelp(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'var(--modal-backdrop)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16
          }}
        >
          <div 
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--color-bg-elevated)',
              border: '1px solid var(--color-separator-opaque)',
              borderRadius: 'var(--radius-lg)',
              maxWidth: 520,
              width: '100%',
              maxHeight: '88vh',
              overflowY: 'auto',
              boxShadow: '0 20px 40px rgba(0,0,0,0.3)'
            }}
          >
            {/* Modal Header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '16px 20px',
              borderBottom: '1px solid var(--color-separator-opaque)',
              background: 'var(--color-bg)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Keyboard size={20} color="var(--color-accent)" />
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--color-label)' }}>
                  Kitchen Bump Bar & Hotkeys
                </h3>
                <span style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '2px 6px',
                  borderRadius: 4,
                  background: 'rgba(16, 185, 129, 0.15)',
                  color: 'var(--color-accent)'
                }}>
                  HARDWARE COMPATIBLE
                </span>
              </div>
              <button 
                type="button"
                onClick={() => setShowBumpBarHelp(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--color-label-tertiary)',
                  cursor: 'pointer',
                  padding: 4,
                  display: 'flex'
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--color-label-secondary)' }}>
                Supports standard kitchen bump bars (Logic Controls, MicroTouch, Bematech) and mechanical USB/wireless keyboards.
              </p>

              <div style={{
                display: 'grid',
                gridTemplateColumns: 'auto 1fr',
                gap: '8px 16px',
                marginTop: 6,
                alignItems: 'center'
              }}>
                <div style={{ display: 'flex', gap: 4 }}>
                  <kbd className="kds-kbd">1</kbd>
                  <span style={{ color: 'var(--color-label-tertiary)' }}>…</span>
                  <kbd className="kds-kbd">9</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Bump ticket #1 to #9</strong> directly by card order
                </div>

                <div>
                  <kbd className="kds-kbd">Space</kbd> or <kbd className="kds-kbd">Enter</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Bump oldest pending ticket</strong> (FIFO priority)
                </div>

                <div>
                  <kbd className="kds-kbd">R</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Recall last plated order</strong> back to active kitchen
                </div>

                <div>
                  <kbd className="kds-kbd">S</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Cycle sort mode</strong> (Oldest FIFO ↔ Newest LIFO ↔ Urgency)
                </div>

                <div>
                  <kbd className="kds-kbd">←</kbd> <kbd className="kds-kbd">→</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Switch station filter</strong> (All, Grill, Fryer, etc.)
                </div>

                <div>
                  <kbd className="kds-kbd">F</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Toggle Fullscreen</strong> display mode
                </div>

                <div>
                  <kbd className="kds-kbd">M</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Mute / Unmute</strong> kitchen chime alert
                </div>

                <div>
                  <kbd className="kds-kbd">?</kbd>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-label)' }}>
                  <strong>Open / close this guide</strong>
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div style={{
              padding: '12px 20px',
              borderTop: '1px solid var(--color-separator-opaque)',
              background: 'var(--color-bg)',
              display: 'flex',
              justifyContent: 'flex-end'
            }}>
              <button
                type="button"
                onClick={() => setShowBumpBarHelp(false)}
                style={{
                  padding: '6px 16px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-accent)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 600,
                  fontSize: 12.5,
                  cursor: 'pointer'
                }}
              >
                Got It (Esc)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
