import React, { useState, useEffect, useMemo, useRef, Fragment, memo, useCallback, lazy, Suspense } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../stores/authStore';
import { useOrderStore } from '../stores/orderStore';
import { useShiftStore, getLastKeptFloat, isOnlineAggregatorMethod, reconcileShiftFromOrders } from '../stores/shiftStore';
import { PLATFORM_META, ALL_PLATFORMS, isPlatformRelevantToRestaurant } from '../constants/deliveryPlatforms';
import { useTokenStore } from '../stores/tokenStore';
import { useMenuStore } from '../stores/menuStore';
import { useTableStore } from '../stores/tableStore';
import { useGiftCardStore } from '../stores/giftCardStore';
import { useStaffStore } from '../stores/staffStore';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { useExpenseStore } from '../stores/expenseStore';
import { useShallow } from 'zustand/react/shallow';
import { collection, doc, getDoc, query, where, getDocs, addDoc, limit, orderBy } from 'firebase/firestore';
import { db, functions } from '../firebase';
import { httpsCallable } from 'firebase/functions';
import { formatCurrency } from '../utils/formatCurrency';
import { printReceipt, printReceiptSingle, printTokenTicket, printKitchenTickets, printKitchenVoidTicket, printInvoiceA4, computeDeltaKotItems, printDaySummaryReport, printTextReport, formatShiftDiscountLines, autoConnectCashierPrinters, getHardwarePrinterStatus, getTerminalBrowserFallback } from '../utils/print';
import { getBusinessDayRange, getOrderTimestampMs, isAfterTransactionReset } from '../utils/timezoneUtils';
import toast from 'react-hot-toast';
import {
  ShoppingCart, ShoppingBag, UtensilsCrossed, Bike, Trash2, Plus, X, Search,
  ChevronDown, Tag, Banknote,
  FileText, Check, Clock, LayoutGrid, Zap,
  Printer, Lock, Wallet, ArrowDownRight, Coins, HeartHandshake,
  Split, Armchair, Bell, Flame, AlertTriangle, Receipt, User, UserPlus, Sparkles, PauseCircle, Gift,
  MapPin, ChefHat, MoreHorizontal, Menu
} from 'lucide-react';
import PaymentModal from '../components/pos/PaymentModal';
import SlidingTabPill from '../components/shared/SlidingTabPill';
import TableSelectModal from '../components/pos/TableSelectModal';
import ModifierModal from '../components/pos/ModifierModal';
import { evaluateBogo, DEFAULT_OFFERS } from '../utils/promoEngine';
import { sendWhatsAppReceipt } from '../services/whatsappService';
import SwipeToDeleteRow from '../components/pos/SwipeToDeleteRow';

const SplitBillModal = lazy(() => import('../components/pos/SplitBillModal'));
const OpenItemModal = lazy(() => import('../components/pos/OpenItemModal'));
const DigitalReceiptModal = lazy(() => import('../components/pos/DigitalReceiptModal'));
const CustomerModal = lazy(() => import('../components/pos/CustomerModal'));
const OffersDrawerModal = lazy(() => import('../components/pos/OffersDrawerModal'));
const HeldOrdersModal = lazy(() => import('../components/pos/HeldOrdersModal'));
const TerminalPrinterModal = lazy(() => import('../components/pos/TerminalPrinterModal'));
const MobileWaiterHandheld = lazy(() => import('../components/pos/MobileWaiterHandheld'));
const CategoryGridModal = lazy(() => import('../components/pos/CategoryGridModal'));
const TouchQuantityPadModal = lazy(() => import('../components/pos/TouchQuantityPadModal'));
const CartItemEditModal = lazy(() => import('../components/pos/CartItemEditModal'));
const PosSearchModal = lazy(() => import('../components/pos/PosSearchModal'));
import { usePosTemplate } from '../utils/posTemplate';
import { useLongPress } from '../hooks/useLongPress';
import { useBusinessConfig } from '../hooks/useBusinessConfig';
import { useWakeLock } from '../hooks/useWakeLock';
import { hapticTap } from '../utils/soundNotifications';
import { transliterateFood, SUPPORTED_WAITER_LANGUAGES } from '../utils/foodTransliteration';
import { getItemVisuals } from '../utils/itemVisuals';
import { getCategoryChromaticColors } from '../utils/categoryColors';
import { extractDietaryFromQuery, isVegMenuItem, parsePosSearchQuery, scoreMenuItemMatch } from '../utils/posSearch';
import { computePosOrdersSummary } from '../utils/posOrdersSummary';
import { splitItemModifiersForBill } from '../utils/taxUtils';

const checkIsVegItem = isVegMenuItem;

const POS_CATEGORY_THEMES = [
  'pos-cat-theme-amber',
  'pos-cat-theme-crimson',
  'pos-cat-theme-blue',
  'pos-cat-theme-purple',
  'pos-cat-theme-orange',
  'pos-cat-theme-teal',
  'pos-cat-theme-rose',
  'pos-cat-theme-indigo',
  'pos-cat-theme-cyan',
  'pos-cat-theme-lime',
  'pos-cat-theme-fuchsia',
  'pos-cat-theme-emerald',
];

const getDisplayPrice = (item, currency) => {
  const hasModifiers = item?.modifierGroups && item.modifierGroups.length > 0;
  if (hasModifiers && parseFloat(item.price) === 0) {
    let minPrice = Infinity;
    for (let i = 0; i < item.modifierGroups.length; i++) {
      const opts = item.modifierGroups[i].options;
      if (Array.isArray(opts)) {
        for (let j = 0; j < opts.length; j++) {
          const p = opts[j].priceAdd;
          if (p > 0 && p < minPrice) {
            minPrice = p;
          }
        }
      }
    }
    const resolvedMin = minPrice === Infinity ? 0 : minPrice;
    return { isFrom: true, text: formatCurrency(resolvedMin, currency) };
  }
  return { isFrom: false, text: formatCurrency(item?.price || 0, currency) };
};

/**
 * 0ms Instant Mouse/Pen Activation: fires immediately on pointerdown instead of
 * waiting 80-120ms for pointerup/click, while preserving safe drag-scroll on touch.
 */
const fireInstantMouse = (e, fn) => {
  if (e.pointerType !== 'touch' && e.button === 0) {
    e.currentTarget.dataset.pdHandled = '1';
    fn(e);
  }
};

const fireClickIfNotHandled = (e, fn) => {
  if (e.currentTarget.dataset.pdHandled === '1') {
    delete e.currentTarget.dataset.pdHandled;
    return;
  }
  fn(e);
};

const DenseMenuKeyCard = memo(function DenseMenuKeyCard({
  item,
  displayName,
  qty,
  isAddingRound = false,
  catColors,
  catName,
  showCatTag,
  formattedPrice,
  isVegItem,
  hasModifiers,
  onActivate,
  handleDecreaseItem,
  onLongPress,
}) {
  const [isHolding, setIsHolding] = React.useState(false);

  const triggerActivate = () => {
    if (item.available === false) return;
    onActivate(item, hasModifiers);
  };

  const longPressHandlers = useLongPress(
    () => {
      setIsHolding(false);
      if (item.available === false) return;
      if (onLongPress) onLongPress(item);
    },
    {
      delay: 480,
      onStart: () => setIsHolding(true),
      onCancel: () => setIsHolding(false),
    }
  );

  return (
    <div
      id={`menu-item-${item.id}`}
      role="button"
      tabIndex={0}
      className={`menu-key-card ${item.available === false ? 'unavailable' : ''} ${qty > 0 ? 'in-cart' : ''} ${isHolding ? 'is-holding' : ''}`}
      style={{ '--key-cat-stripe': catColors.stripe }}
      onPointerDown={longPressHandlers.onPointerDown}
      onPointerMove={longPressHandlers.onPointerMove}
      onPointerUp={longPressHandlers.onPointerUp}
      onPointerLeave={longPressHandlers.onPointerLeave}
      onPointerCancel={longPressHandlers.onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (longPressHandlers.consumeClick()) return;
        triggerActivate();
      }}
      onKeyDown={e => {
        if (item.available === false) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate(item, hasModifiers);
        }
      }}
    >
      {/* Row 1: Clean Item Name (Primary Focus) */}
      <div className="menu-key-title-wrap" style={{ flexDirection: 'column', gap: 3 }}>
        {showCatTag && catName && (
          <span className="menu-key-cat-tag" style={{ color: catColors.stripe }}>
            {catName}
          </span>
        )}
        <span className="menu-key-name" title={item.name}>{displayName || item.name}</span>
      </div>

      {/* Row 2: Micro Dietary Dot + Clean Price (+ code), and Stepper ONLY when in cart */}
      <div className="menu-key-footer">
        <div className="menu-key-price-wrap" style={{ alignItems: 'center', gap: 6 }}>
          <span className={`pos-diet-dot ${isVegItem ? 'veg' : 'nonveg'}`} title={isVegItem ? 'Vegetarian' : 'Non-Vegetarian'} />
          <span className="menu-key-price">
            {String(formattedPrice.text || '').replace(/\.00$/, '')}{formattedPrice.isFrom ? '+' : ''}
          </span>
          {item.code && qty === 0 && (
            <span className="pos-card-code">#{item.code}</span>
          )}
        </div>
        {qty > 0 && (
          <button
            type="button"
            className="menu-key-qty-pill"
            onPointerDown={(e) => { e.stopPropagation(); fireInstantMouse(e, () => handleDecreaseItem(item)); }}
            onClick={(e) => { e.stopPropagation(); fireClickIfNotHandled(e, () => handleDecreaseItem(item)); }}
            title={isAddingRound ? `Added (${qty} new) — tap to remove 1` : `In cart (${qty}) — tap to remove 1`}
            aria-label={`Remove 1 ${item.name} (${qty} in cart)`}
          >
            {isAddingRound ? `+${qty}` : `×${qty}`}
          </button>
        )}
      </div>
    </div>
  );
});

const VisualMenuItemCard = memo(function VisualMenuItemCard({
  item,
  displayName,
  qty,
  isAddingRound = false,
  catColors,
  catName,
  showCatTag,
  currency,
  isVegItem,
  hasModifiers,
  formattedPrice,
  isBogoItem,
  matchedOffer,
  visuals,
  onActivate,
  handleDecreaseItem,
  onLongPress,
}) {
  const [isHolding, setIsHolding] = React.useState(false);

  const triggerActivate = () => {
    if (item.available === false) return;
    onActivate(item, hasModifiers);
  };

  const longPressHandlers = useLongPress(
    () => {
      setIsHolding(false);
      if (item.available === false) return;
      if (onLongPress) onLongPress(item);
    },
    {
      delay: 480,
      onStart: () => setIsHolding(true),
      onCancel: () => setIsHolding(false),
    }
  );

  return (
    <div
      id={`menu-item-${item.id}`}
      role="button"
      tabIndex={0}
      className={`menu-item-card ${item.available === false ? 'unavailable' : ''} ${qty > 0 ? 'in-cart' : ''} ${isHolding ? 'is-holding' : ''}`}
      style={{ '--key-cat-stripe': catColors.stripe }}
      onPointerDown={longPressHandlers.onPointerDown}
      onPointerMove={longPressHandlers.onPointerMove}
      onPointerUp={longPressHandlers.onPointerUp}
      onPointerLeave={longPressHandlers.onPointerLeave}
      onPointerCancel={longPressHandlers.onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (longPressHandlers.consumeClick()) return;
        triggerActivate();
      }}
      onKeyDown={e => {
        if (item.available === false) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate(item, hasModifiers);
        }
      }}
    >
      {/* Promotional Offer / BOGO Badge (only when active) */}
      {isBogoItem ? (
        <div style={{ position: 'absolute', top: 8, left: 8, zIndex: 'var(--z-raised)', background: '#ef4444', color: '#fff', fontSize: '9px', fontWeight: 800, padding: '2px 6px', borderRadius: '10px', boxShadow: '0 2px 6px rgba(0,0,0,0.25)', display: 'flex', alignItems: 'center', gap: '3px' }}>
          <span>🔥</span><span>BOGO</span>
        </div>
      ) : matchedOffer ? (
        <div style={{ position: 'absolute', top: 8, left: 8, zIndex: 'var(--z-raised)', background: matchedOffer.badgeColor || (matchedOffer.type === 'bogo' ? '#ef4444' : '#f59e0b'), color: '#fff', fontSize: '9px', fontWeight: 800, padding: '2px 6px', borderRadius: '10px', boxShadow: '0 2px 6px rgba(0,0,0,0.25)', display: 'flex', alignItems: 'center', gap: '3px' }}>
          <span>{matchedOffer.icon || (matchedOffer.type === 'bogo' ? '🔥' : '🍹')}</span>
          <span>{matchedOffer.type === 'bogo' ? (matchedOffer.tag || 'BOGO') : `${matchedOffer.discountPercent}% OFF`}</span>
        </div>
      ) : null}

      {qty > 0 && (
        <button
          type="button"
          className="menu-item-qty-badge"
          onPointerDown={(e) => { e.stopPropagation(); fireInstantMouse(e, () => handleDecreaseItem(item)); }}
          onClick={(e) => { e.stopPropagation(); fireClickIfNotHandled(e, () => handleDecreaseItem(item)); }}
          title={isAddingRound ? `Added (${qty} new) — tap to remove 1` : `In cart (${qty}) — tap to remove 1`}
          aria-label={`Remove 1 ${item.name} (${qty} in cart)`}
        >
          {isAddingRound ? `+${qty}` : qty}
        </button>
      )}

      <div className={`menu-item-img-wrap ${!(item.imageUrl || item.image) ? 'has-placeholder' : ''}`}>
        {item.imageUrl || item.image ? (
          <img src={item.imageUrl || item.image} alt={item.name} className="menu-item-img" loading="lazy" decoding="async" />
        ) : (
          <div className="menu-item-img-placeholder menu-item-img-placeholder--muted">
            <span className="menu-item-monogram">
              {(visuals || getItemVisuals(item)).monogram}
            </span>
          </div>
        )}
        <span
          className={`pos-diet-badge ${isVegItem ? 'veg' : 'nonveg'}`}
          title={isVegItem ? 'Vegetarian' : 'Non-Vegetarian'}
          aria-label={isVegItem ? 'Vegetarian' : 'Non-Vegetarian'}
        >
          <span className="pos-diet-badge-dot" />
        </span>
      </div>
      <div className="menu-item-body">
        {showCatTag && catName && (
          <span className="menu-item-cat-tag" style={{ color: catColors.stripe }}>
            {catName}
          </span>
        )}
        <div className="menu-item-name" title={item.name}>
          <span className="menu-item-name-text">{displayName || item.name}</span>
        </div>
        <div className="menu-item-price">
          <span className="menu-item-price-val" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>
              {String((formattedPrice.isFrom ? formattedPrice.text : formatCurrency(item.price, currency)) || '').replace(/\.00$/, '')}{formattedPrice.isFrom ? '+' : ''}
            </span>
            {item.code && (
              <span className="pos-card-code">#{item.code}</span>
            )}
          </span>
        </div>
      </div>
    </div>
  );
});

function EmptyCartState({ onAddCustomItem, onOpenOrders, openOrdersCount = 0, readyOrdersCount = 0, heldCount = 0, onOpenHeldOrders }) {
  return (
    <div className="pos-empty-cart-minimal">
      <div className="pos-empty-cart-icon-wrap">
        <FileText size={24} strokeWidth={1.6} />
      </div>
      <div className="pos-empty-cart-title">New Ticket</div>
      <div className="pos-empty-cart-subtitle">Tap menu items to add to this check</div>

      <div className="pos-empty-cart-actions">
        {heldCount > 0 && onOpenHeldOrders && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              hapticTap('light');
              onOpenHeldOrders();
            }}
            className="pos-empty-action-row pos-empty-action-row--held"
          >
            <PauseCircle size={15} />
            <span>Resume Held ({heldCount})</span>
          </button>
        )}
        {onAddCustomItem && (
          <button
            type="button"
            className="pos-empty-custom-item-btn pos-empty-action-row"
            onClick={(e) => {
              e.stopPropagation();
              hapticTap('light');
              onAddCustomItem();
            }}
            title="Add a custom or off-menu item"
          >
            <Plus size={15} strokeWidth={2.3} />
            <span>Custom Item</span>
          </button>
        )}
        {onOpenOrders && (
          <button
            type="button"
            className={`pos-empty-orders-btn pos-empty-action-row ${readyOrdersCount > 0 ? 'is-ready' : openOrdersCount > 0 ? 'is-live' : ''}`}
            id="empty-cart-orders-btn"
            onClick={(e) => {
              e.stopPropagation();
              hapticTap('light');
              onOpenOrders();
            }}
            title="Open Active Orders, Bills & Voids (F9)"
          >
            <span className="pos-empty-orders-left">
              <Receipt size={17} strokeWidth={2.2} />
              <span>Orders</span>
            </span>
            {(readyOrdersCount > 0 || openOrdersCount > 0) && (
              <span className={`pos-empty-orders-badge ${readyOrdersCount > 0 ? 'is-ready' : 'is-live'}`}>
                <span className="pos-live-ping-dot" aria-hidden="true" />
                <span>
                  {readyOrdersCount > 0 ? `${readyOrdersCount} Ready` : `${openOrdersCount} Live`}
                </span>
              </span>
            )}
          </button>
        )}
      </div>
    </div>
  );
}



export default function POS() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { restaurant, staffDoc, ensureAnonymousAuth } = useAuthStore();
  const {
    items, addItem, removeItem, updateQty, replaceCartItem, clearCart,
    orderType, setOrderType,
    deliveryChannel, setDeliveryChannel,
    externalOrderId, setExternalOrderId,
    tableId, tableName, setTable,
    customerName, customerPhone, setCustomer,
    note, setNote,
    getSubtotal, getPackagingAmount, getRoundOffAmount, getTaxInfo, getTotal,
    submitOrder,
    paymentMethod,
    setPaymentMethod,
    editingOrderId,
    discount, discountType, setDiscount, getDiscountAmount, getManualDiscountAmount,
    appliedOffer, setAppliedOffer, clearAppliedOffer,
    customer, setCustomerProfile, setRedeemingPoints,
    loadOrderToCart,
    tokenNumber, setToken,
    activeSeat, setActiveSeat, setItemSeat, setItemDetails,
    settleSubCheck, settledChecks,
    billPrinted, markBillPrinted,
    heldOrders, holdCurrentOrder, resumeHeldOrder, discardHeldOrder, clearAllHeldOrders,
    isComplimentary, setComplimentary,
    packagingWaived, togglePackagingWaived,
    tipAmount, setTipAmount,
    customerGstin, setCustomerGstin,
    assignedWaiterId, assignedWaiterName, setAssignedWaiter
  } = useOrderStore(
    useShallow((state) => ({
      items: state.items,
      addItem: state.addItem,
      removeItem: state.removeItem,
      updateQty: state.updateQty,
      replaceCartItem: state.replaceCartItem,
      clearCart: state.clearCart,
      orderType: state.orderType,
      setOrderType: state.setOrderType,
      deliveryChannel: state.deliveryChannel || 'own',
      setDeliveryChannel: state.setDeliveryChannel,
      externalOrderId: state.externalOrderId || '',
      setExternalOrderId: state.setExternalOrderId,
      tableId: state.tableId,
      tableName: state.tableName,
      setTable: state.setTable,
      customerName: state.customerName,
      customerPhone: state.customerPhone,
      setCustomer: state.setCustomer,
      note: state.note,
      setNote: state.setNote,
      getSubtotal: state.getSubtotal,
      getPackagingAmount: state.getPackagingAmount,
      getRoundOffAmount: state.getRoundOffAmount,
      getTaxInfo: state.getTaxInfo,
      getTotal: state.getTotal,
      submitOrder: state.submitOrder,
      paymentMethod: state.paymentMethod,
      setPaymentMethod: state.setPaymentMethod,
      editingOrderId: state.editingOrderId,
      discount: state.discount,
      discountType: state.discountType,
      setDiscount: state.setDiscount,
      getDiscountAmount: state.getDiscountAmount,
      getManualDiscountAmount: state.getManualDiscountAmount,
      appliedOffer: state.appliedOffer,
      setAppliedOffer: state.setAppliedOffer,
      clearAppliedOffer: state.clearAppliedOffer,
      customer: state.customer,
      setCustomerProfile: state.setCustomerProfile,
      setRedeemingPoints: state.setRedeemingPoints,
      loadOrderToCart: state.loadOrderToCart,
      tokenNumber: state.tokenNumber,
      setToken: state.setToken,
      activeSeat: state.activeSeat,
      setActiveSeat: state.setActiveSeat,
      setItemSeat: state.setItemSeat,
      setItemDetails: state.setItemDetails,
      settleSubCheck: state.settleSubCheck,
      settledChecks: state.settledChecks,
      billPrinted: state.billPrinted,
      markBillPrinted: state.markBillPrinted,
      heldOrders: state.heldOrders || [],
      holdCurrentOrder: state.holdCurrentOrder,
      resumeHeldOrder: state.resumeHeldOrder,
      discardHeldOrder: state.discardHeldOrder,
      clearAllHeldOrders: state.clearAllHeldOrders,
      isComplimentary: Boolean(state.isComplimentary),
      setComplimentary: state.setComplimentary,
      complimentaryReason: state.complimentaryReason,
      packagingWaived: Boolean(state.packagingWaived),
      togglePackagingWaived: state.togglePackagingWaived,
      tipAmount: Number(state.tipAmount) || 0,
      setTipAmount: state.setTipAmount,
      customerGstin: state.customerGstin || '',
      setCustomerGstin: state.setCustomerGstin,
      assignedWaiterId: state.assignedWaiterId || null,
      assignedWaiterName: state.assignedWaiterName || null,
      setAssignedWaiter: state.setAssignedWaiter
    }))
  );

  const offlineQueueCount = useOfflineQueueStore(s => (s.queue || []).length);
  const staffList = useStaffStore(s => s.staff);
  const subscribeStaff = useStaffStore(s => s.subscribeStaff);
  useEffect(() => {
    if (restaurant?.id) {
      return subscribeStaff(restaurant.id);
    }
  }, [restaurant?.id, subscribeStaff]);

  const waiterOptions = useMemo(() => {
    return (staffList || []).filter(
      s => s && s.active !== false && ['waiter', 'server', 'runner', 'captain'].includes(String(s.role || '').toLowerCase())
    );
  }, [staffList]);
  const [showWaiterMenu, setShowWaiterMenu] = useState(false);
  const waiterMenuRef = useRef(null);
  const [showCartMoreMenu, setShowCartMoreMenu] = useState(false);
  const cartMoreMenuRef = useRef(null);
  const extOrderIdInputRef = useRef(null);
  const isAggregatorDelivery = orderType === 'delivery' && Boolean(deliveryChannel) && deliveryChannel !== 'own';
  const activePlatformMeta = isAggregatorDelivery ? PLATFORM_META[deliveryChannel] : null;

  const deliveryChannelOptions = useMemo(() => {
    const integrations = restaurant?.deliveryIntegrations || {};
    const hasConfigured = Object.keys(integrations).length > 0;
    const country = String(restaurant?.country || '').toLowerCase();
    const isIndiaDefault = country.includes('india') || country === 'in' || String(restaurant?.currency || '').toUpperCase() === 'INR';

    const platformPills = ALL_PLATFORMS
      .filter(pid => {
        if (!isPlatformRelevantToRestaurant(pid, restaurant, integrations)) return false;
        const cfg = integrations[pid];
        if (cfg?.enabled === true) return true;
        if (cfg?.enabled === false) return false;
        // Zero-config India default: show Zomato & Swiggy immediately if not explicitly disabled
        if (!hasConfigured && isIndiaDefault && (pid === 'zomato' || pid === 'swiggy')) return true;
        return false;
      })
      .map(pid => ({
        key: pid,
        label: PLATFORM_META[pid]?.name || pid,
        color: PLATFORM_META[pid]?.color || '#6366f1',
        emoji: PLATFORM_META[pid]?.emoji || '🛵'
      }));

    return [
      { key: 'own', label: 'Own Rider', color: '#d97706', textColor: '#92400e', emoji: '🛵' },
      ...platformPills
    ];
  }, [restaurant]);

  const selectDeliveryChannel = useCallback((channelKey) => {
    if (editingOrderId && (deliveryChannel || 'own') !== channelKey) {
      toast('Delivery channel is locked on an active ticket', { icon: 'ℹ️', id: 'delivery-channel-locked' });
      return;
    }
    hapticTap('light');
    if (orderType !== 'delivery') {
      setOrderType('delivery');
      setTable(null, null);
    }
    setDeliveryChannel(channelKey);
    if (channelKey !== 'own') {
      setDeliveryInfoSkipped(true);
      // Focus optional Order ID only on desktop/PC so tablet virtual keyboards don't pop automatically
      if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches) {
        setTimeout(() => extOrderIdInputRef.current?.focus(), 40);
      }
    } else {
      setDeliveryInfoSkipped(false);
    }
  }, [editingOrderId, deliveryChannel, orderType, setOrderType, setTable, setDeliveryChannel]);
  const [autoPrintOnPay, setAutoPrintOnPay] = useState(() => {
    try {
      const saved = localStorage.getItem('kiwi_pos_autoprint_receipt');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const handleToggleAutoPrintOnPay = () => {
    hapticTap('light');
    setAutoPrintOnPay(prev => {
      const next = !prev;
      try { localStorage.setItem('kiwi_pos_autoprint_receipt', next ? 'true' : 'false'); } catch {}
      toast(next ? 'Receipt print on Pay: ON' : 'Receipt print on Pay: OFF', {
        icon: next ? '🖨️' : '🔇',
        id: 'pos-autoprint-toast',
        duration: 1800,
      });
      return next;
    });
  };
  const [expandedQtyKey, setExpandedQtyKey] = useState(null);
  useEffect(() => {
    if (!expandedQtyKey) return;
    const handleOutsideQty = (e) => {
      if (!e.target?.closest?.('.cart-qty-stepper')) {
        setExpandedQtyKey(null);
      }
    };
    document.addEventListener('pointerdown', handleOutsideQty);
    return () => document.removeEventListener('pointerdown', handleOutsideQty);
  }, [expandedQtyKey]);
  useEffect(() => {
    if (!showCartMoreMenu) return;
    const handleOutsideMore = (e) => {
      if (cartMoreMenuRef.current && !cartMoreMenuRef.current.contains(e.target)) {
        setShowCartMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideMore);
    return () => document.removeEventListener('mousedown', handleOutsideMore);
  }, [showCartMoreMenu]);
  useEffect(() => {
    if (!showWaiterMenu) return;
    const handleOutside = (e) => {
      if (waiterMenuRef.current && !waiterMenuRef.current.contains(e.target)) {
        setShowWaiterMenu(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [showWaiterMenu]);

  const {
    activeShift, openShift, closeShift, recordCashTransaction, subscribeActiveShift,
    showTillModal, setShowTillModal
  } = useShiftStore(
    useShallow((state) => ({
      activeShift: state.activeShift,
      openShift: state.openShift,
      closeShift: state.closeShift,
      recordCashTransaction: state.recordCashTransaction,
      subscribeActiveShift: state.subscribeActiveShift,
      showTillModal: state.showTillModal,
      setShowTillModal: state.setShowTillModal
    }))
  );
  const { issueToken } = useTokenStore();
  const { categories, loading: loadingMenu, search, setSearch, menuDensity, setMenuDensity, catFirstOverview, setCatFirstOverview } = useMenuStore(
    useShallow((state) => ({
      categories: state.categories,
      loading: state.loading,
      search: state.search,
      setSearch: state.setSearch,
      menuDensity: state.menuDensity,
      setMenuDensity: state.setMenuDensity,
      catFirstOverview: state.catFirstOverview,
      setCatFirstOverview: state.setCatFirstOverview
    }))
  );

  const { isBistro, isCategoryFirst } = usePosTemplate();
  const isModernGrid = !isBistro && !isCategoryFirst;
  const toastWheelTargetRef = useRef(null);
  const toastWheelRafRef = useRef(null);

  useEffect(() => {
    return () => {
      if (toastWheelRafRef.current) cancelAnimationFrame(toastWheelRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (isCategoryFirst) {
      setCatFirstOverview(true);
      setActiveCat('all');
    }
  }, [isCategoryFirst, setCatFirstOverview]);

  // When returning to category overview in category_first mode, cleanly reset active category back to 'all'
  useEffect(() => {
    if (isCategoryFirst && catFirstOverview) {
      setActiveCat('all');
    }
  }, [isCategoryFirst, catFirstOverview]);

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  const isShowingCategoryCards = isCategoryFirst && catFirstOverview && !trimmedSearch;
  const adminBypassKey = `dineos_admin_shift_bypass_${restaurant?.id || 'default'}_${staffDoc?.id || 'admin'}`;
  const [adminBypassShift, setAdminBypassShiftState] = useState(() => {
    try {
      return sessionStorage.getItem(adminBypassKey) === '1';
    } catch {
      return false;
    }
  });
  const setAdminBypassShift = useCallback((val) => {
    setAdminBypassShiftState(val);
    try {
      if (val) sessionStorage.setItem(adminBypassKey, '1');
      else sessionStorage.removeItem(adminBypassKey);
    } catch { /* ignore */ }
  }, [adminBypassKey]);
  const [activeCat, setActiveCatState] = useState(() => {
    try {
      return sessionStorage.getItem('kiwi_pos_active_cat') || 'all';
    } catch {
      return 'all';
    }
  });
  const setActiveCat = useCallback((cat) => {
    setActiveCatState(cat);
    try {
      sessionStorage.setItem('kiwi_pos_active_cat', cat);
    } catch { /* ignore */ }
  }, []);
  const [activeSubCat, setActiveSubCat] = useState('all');

  useEffect(() => {
    if (isModernGrid && activeCat !== 'all') {
      setActiveCat('all');
    }
  }, [isModernGrid, activeCat]);

  const totalMenuItemCount = useMemo(
    () => categories.reduce((sum, c) => sum + (Array.isArray(c.items) ? c.items.length : 0), 0),
    [categories]
  );
  const showAllItemsBtn = totalMenuItemCount < 60;

  // Reset stale persisted category if branch switched or category was deleted
  useEffect(() => {
    if (activeCat !== 'all' && activeCat !== 'deals' && categories.length > 0 && !categories.some(c => c.id === activeCat)) {
      setActiveCat(showAllItemsBtn ? 'all' : categories[0].id);
    } else if (!showAllItemsBtn && !isModernGrid && !isCategoryFirst && activeCat === 'all' && categories.length > 0) {
      setActiveCat(categories[0].id);
    }
  }, [activeCat, categories, setActiveCat, showAllItemsBtn, isModernGrid, isCategoryFirst]);

  // Reset subcategory filter whenever main category changes
  useEffect(() => {
    setActiveSubCat('all');
  }, [activeCat]);
  const dietaryFilter = useMenuStore(s => s.dietaryFilter);
  const setDietaryFilter = useMenuStore(s => s.setDietaryFilter);
  const searchModalOpen = useMenuStore(s => s.searchModalOpen);
  const setSearchModalOpen = useMenuStore(s => s.setSearchModalOpen);
  const [activeAddon, setActiveAddon] = useState(null); // null | 'discount' | 'tip' | 'note' | 'split'
  const [tipInputMode, setTipInputMode] = useState('fixed'); // 'fixed' | 'percent'
  const [customTipPct, setCustomTipPct] = useState('');
  const [quickPayMethod, setQuickPayMethod] = useState('cash'); // 'cash' | 'card' | 'upi' | 'split'
  const cartModeTabsRef = useRef(null);
  const quickPayBarRef = useRef(null);
  const [cartSplitSubMode, setCartSplitSubMode] = useState('mixed'); // 'mixed' | 'equal'
  const [cartSplitActiveLeg, setCartSplitActiveLeg] = useState('cash');
  const [cartSplitCash, setCartSplitCash] = useState('');
  const [cartSplitUpi, setCartSplitUpi] = useState('');
  const [cartSplitCard, setCartSplitCard] = useState('');
  const [cartEqualCount, setCartEqualCount] = useState(2);
  const [cartEqualMethods, setCartEqualMethods] = useState(['cash', 'upi', 'card', 'cash']);

  const resetInlineCheckoutTools = () => {
    setActiveAddon(null);
    setShowCustomerModal(false);
    setCustomTipPct('');
    setQuickPayMethod('cash');
    setCartSplitSubMode('mixed');
    setCartSplitActiveLeg('cash');
    setCartSplitCash('');
    setCartSplitUpi('');
    setCartSplitCard('');
    setCartEqualCount(2);
    setCartEqualMethods(['cash', 'upi', 'card', 'cash']);
  };

  const [showPayment, setShowPayment] = useState(false);
  const [paymentReturnContext, setPaymentReturnContext] = useState(null);
  const location = useLocation();
  useEffect(() => {
    if (location.state?.openPayment) {
      if (location.state?.defaultMethod) {
        setPaymentMethod(location.state.defaultMethod);
      }
      if (location.state?.returnTo || location.state?.returnToOrders) {
        setPaymentReturnContext({
          returnTo: location.state.returnTo || null,
          returnToOrders: Boolean(location.state.returnToOrders),
        });
      }
      setShowPayment(true);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state?.openPayment, location.state?.defaultMethod, location.state?.returnTo, location.state?.returnToOrders, location.pathname, navigate, setPaymentMethod]);
  const [showSplitBillModal, setShowSplitBillModal] = useState(false);
  const [showTableSel, setShowTableSel] = useState(false);
  const [activeModifierItem, setActiveModifierItem] = useState(null);
  const [editingModifierCartItem, setEditingModifierCartItem] = useState(null);
  const [touchKeypadTarget, setTouchKeypadTarget] = useState(null);
  const [editingCartItem, setEditingCartItem] = useState(null);
  const [preAddItem, setPreAddItem] = useState(null); // long-press pre-add popup
  // Cache original order items when editing — avoids a Firestore getDoc on every cart tap
  const originalOrderItemsRef = useRef(null);

  const handleAddItem = useCallback((item) => {
    hapticTap('light');
    addItem(item);
  }, [addItem]);

  const handleDecreaseItem = useCallback((menuItem) => {
    hapticTap('light');
    const state = useOrderStore.getState();
    const isEditing = Boolean(state.editingOrderId);
    const matching = state.items.filter(it =>
      (it.id === menuItem.id || it.menuItemId === menuItem.id) && (!isEditing || !it.sentToKitchen)
    );
    if (matching.length === 0) return;
    const target = matching[matching.length - 1];
    const matchSent = isEditing ? Boolean(target.sentToKitchen) : undefined;
    if (target.qty > 1) {
      updateQty(target.id, target.qty - 1, target.selectedModifiers, matchSent);
    } else {
      removeItem(target.id, target.selectedModifiers, matchSent);
    }
  }, [updateQty, removeItem]);

  const handleActivateCard = useCallback((item, hasModifiers) => {
    if (hasModifiers) {
      hapticTap('light');
      setActiveModifierItem(item);
    } else {
      handleAddItem(item);
    }
  }, [handleAddItem]);

  /** Long-press on a menu card:
   *  - Items with modifiers: opens modifier modal (has qty built in)
   *  - All other items: opens pre-add popup so adding N adds to the order (tap cart row to edit) */
  const handleLongPressCard = useCallback((item) => {
    const groups = item.modifierGroups ?? [];
    const hasModifiers = groups.some(g => g.options?.length > 0);
    if (hasModifiers) {
      hapticTap('light');
      setActiveModifierItem(item);
      return;
    }
    hapticTap('medium');
    setPreAddItem({ ...item, qty: 1, itemNote: '', prepState: 'fired', course: 'Mains', seatNumber: null, isTakeaway: false });
  }, []);

  const [custSearch, setCustSearch] = useState('');
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [showSentItems, setShowSentItems] = useState(false);
  const userRole = staffDoc?.role ?? null;
  const isFloorStaff = ['waiter', 'server', 'runner', 'captain'].includes(userRole);

  const [handheldMode, setHandheldMode] = useState(() => {
    try {
      return localStorage.getItem('kiwi_handheld_mode') === 'true';
    } catch {
      return false;
    }
  });

  // Unified POS for all roles (waiter/server/cashier/admin) — handheld only if explicitly opted in
  const isEffectiveHandheld = handheldMode;

  const [waiterLang, setWaiterLang] = useState(() => {
    try {
      return localStorage.getItem('kiwi_waiter_lang') || 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => {
    const handleLangChange = (e) => {
      if (e?.detail) setWaiterLang(e.detail);
    };
    window.addEventListener('kiwi:waiter-lang-change', handleLangChange);
    return () => window.removeEventListener('kiwi:waiter-lang-change', handleLangChange);
  }, []);

  // Battery conservation: Screen wake lock active on fixed counter POS; allowed to sleep on mobile handhelds
  useWakeLock(!isEffectiveHandheld);

  const toggleHandheldMode = (enable) => {
    setHandheldMode(enable);
    try {
      localStorage.setItem('kiwi_handheld_mode', enable ? 'true' : 'false');
    } catch { }
  };

  const handleCloseHandheld = () => {
    if (isFloorStaff) {
      // Floor staff always return to their floor map
      navigate('/tables');
    } else {
      toggleHandheldMode(false);
    }
  };

  const allMenuItems = useMemo(() => {
    return categories.flatMap(c => (c.items ?? []).map(i => ({
      ...i,
      categoryId: i.categoryId || c.id,
      categoryName: i.categoryName || c.name
    })));
  }, [categories]);

  const resolveModifierMenuItem = useCallback((cartItem) => {
    if (!cartItem) return null;
    const menuMatch = allMenuItems.find(m => m.id === (cartItem.menuItemId || cartItem.id));
    const target = menuMatch || cartItem;
    return target?.modifierGroups?.some(g => g.options?.length > 0) ? target : null;
  }, [allMenuItems]);

  const handleEditCartModifiers = useCallback((cartItem) => {
    const modItem = resolveModifierMenuItem(cartItem);
    if (!modItem) return;
    hapticTap('light');
    setEditingCartItem(null);
    setEditingModifierCartItem(cartItem);
    setActiveModifierItem(modItem);
  }, [resolveModifierMenuItem]);

  // Live active orders in store
  const activeOrders = useOrderStore(s => s.activeOrders);
  const [showCategoryModal, setShowCategoryModal] = useState(false);

  const openActiveOrdersModal = useCallback((filter = 'all') => {
    window.dispatchEvent(new CustomEvent('kiwi:open-active-orders', { detail: { filter } }));
  }, []);

  // Derive active dine-in table orders directly from orderStore (eliminates duplicate Firestore query)
  const tableOrders = useMemo(() => {
    const map = {};
    (activeOrders || []).forEach(o => {
      if (o.type === 'dine-in' && o.tableId && ['pending', 'preparing', 'ready', 'served'].includes(o.status)) {
        map[o.tableId] = o;
      }
    });
    return map;
  }, [activeOrders]);

  const {
    runningOrders,
    readyOrdersCount,
    onlineOrdersCount,
    pendingOnlineOrdersCount,
    takeawayOrdersCount,
  } = useMemo(() => computePosOrdersSummary(activeOrders), [activeOrders]);

  // Pulse the existing "N Ready" button for 5s when new ready orders arrive, then settle to calm solid green
  const [isReadyBtnPulsing, setIsReadyBtnPulsing] = useState(false);
  const prevReadyCountRef = useRef(readyOrdersCount);
  useEffect(() => {
    if (readyOrdersCount <= 0) {
      prevReadyCountRef.current = 0;
      setIsReadyBtnPulsing(false);
      return undefined;
    }
    if (readyOrdersCount > prevReadyCountRef.current) {
      prevReadyCountRef.current = readyOrdersCount;
      setIsReadyBtnPulsing(true);
      const timer = setTimeout(() => setIsReadyBtnPulsing(false), 5000);
      return () => clearTimeout(timer);
    }
    prevReadyCountRef.current = readyOrdersCount;
    return undefined;
  }, [readyOrdersCount]);

  useEffect(() => {
    const handleOpenSearch = () => {
      setSearchModalOpen(true);
    };
    const handleOpenPayment = (e) => {
      const detail = e?.detail;
      if (detail?.defaultMethod) {
        setPaymentMethod(detail.defaultMethod);
      }
      if (detail?.returnTo || detail?.returnToOrders) {
        setPaymentReturnContext({
          returnTo: detail.returnTo || null,
          returnToOrders: Boolean(detail.returnToOrders),
        });
      } else {
        setPaymentReturnContext(null);
      }
      setShowPayment(true);
    };
    window.addEventListener('kiwi:open-pos-search', handleOpenSearch);
    window.addEventListener('kiwi:open-payment', handleOpenPayment);
    return () => {
      window.removeEventListener('kiwi:open-pos-search', handleOpenSearch);
      window.removeEventListener('kiwi:open-payment', handleOpenPayment);
    };
  }, []);

  // Silently reconnect authorized USB/Bluetooth printers after PWA update or reload
  const printerAutoConnectKey = useMemo(() => {
    const printers = restaurant?.peripheralConfig?.printers || [];
    return `${restaurant?.id || ''}:${printers.map(p => `${p.id}:${p.mode}`).join(',')}`;
  }, [restaurant]);
  const lastAutoConnectKeyRef = useRef('');
  useEffect(() => {
    if (!restaurant?.id || lastAutoConnectKeyRef.current === printerAutoConnectKey) return;
    lastAutoConnectKeyRef.current = printerAutoConnectKey;
    autoConnectCashierPrinters(restaurant);
  }, [restaurant, printerAutoConnectKey]);

  // Pre-warm TableMap & ActiveOrdersModal chunks during idle time so POS <-> Tables <-> Orders swaps instantly
  useEffect(() => {
    const prefetch = () => {
      import('./TableMap').catch(() => {});
      import('../components/pos/ActiveOrdersModal').catch(() => {});
    };
    if (typeof window === 'undefined') return undefined;
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 2500 });
      return () => window.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetch, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  // Historical sales counts for calculating Bestsellers dynamically
  const [historicalSalesMap, setHistoricalSalesMap] = useState(() => {
    if (typeof localStorage === 'undefined') return {};
    try {
      const cached = localStorage.getItem(`kiwi_sales_counts_${restaurant?.id}`);
      return cached ? JSON.parse(cached) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (!restaurant?.id) return;
    const SALES_COUNTS_TTL_MS = 24 * 60 * 60 * 1000;
    try {
      if (typeof localStorage !== 'undefined') {
        const cachedTs = Number(localStorage.getItem(`kiwi_sales_counts_ts_${restaurant.id}`) || 0);
        const cachedData = localStorage.getItem(`kiwi_sales_counts_${restaurant.id}`);
        if (cachedData && cachedTs > 0 && (Date.now() - cachedTs) < SALES_COUNTS_TTL_MS) {
          return;
        }
      }
    } catch { }
    let isMounted = true;
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'orders'),
      where('status', 'in', ['billed', 'ready', 'served', 'completed']),
      limit(150)
    );
    getDocs(q).then(snap => {
      if (!isMounted) return;
      const counts = {};
      snap.docs.forEach(docSnap => {
        const data = docSnap.data();
        if (Array.isArray(data.items)) {
          data.items.forEach(item => {
            const nameKey = (item.name || '').trim().toLowerCase();
            const idKey = item.id || item.menuItemId;
            if (nameKey) counts[nameKey] = (counts[nameKey] || 0) + (item.qty || 1);
            if (idKey) counts[idKey] = (counts[idKey] || 0) + (item.qty || 1);
          });
        }
      });
      setHistoricalSalesMap(counts);
      try {
        localStorage.setItem(`kiwi_sales_counts_${restaurant.id}`, JSON.stringify(counts));
        localStorage.setItem(`kiwi_sales_counts_ts_${restaurant.id}`, String(Date.now()));
      } catch { }
    }).catch(err => {
      console.warn('Could not fetch historical sales for bestsellers:', err);
    });
    return () => { isMounted = false; };
  }, [restaurant?.id]);

  // Unified item sales map combining active open orders and past billed orders
  const itemSalesMap = useMemo(() => {
    const combined = { ...historicalSalesMap };
    (activeOrders || []).forEach(order => {
      if (!Array.isArray(order.items)) return;
      order.items.forEach(item => {
        const nameKey = (item.name || '').trim().toLowerCase();
        const idKey = item.id || item.menuItemId;
        if (nameKey) combined[nameKey] = (combined[nameKey] || 0) + (item.qty || 1);
        if (idKey) combined[idKey] = (combined[idKey] || 0) + (item.qty || 1);
      });
    });
    return combined;
  }, [historicalSalesMap, activeOrders]);

  useEffect(() => {
    if (items.length === 0) {
      // Defer to avoid synchronous setState-in-effect lint rule
      const id = setTimeout(() => {
        setMobileCartOpen(false);
        setDeliveryInfoSkipped(false);
      }, 0);
      return () => clearTimeout(id);
    }
  }, [items.length]);
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [pendingDeliveryAction, setPendingDeliveryAction] = useState(null); // 'checkout' | 'kitchen' | null
  const [deliveryInfoSkipped, setDeliveryInfoSkipped] = useState(false);
  const [modalInitialPhone, setModalInitialPhone] = useState('');
  const [showTotalsBreakdown, setShowTotalsBreakdown] = useState(false);
  const [showOffersDrawer, setShowOffersDrawer] = useState(false);

  // Touch dropdown state for fast order mode switching
  const [showOrderTypeMenu, setShowOrderTypeMenu] = useState(false);
  const orderTypeMenuRef = useRef(null);

  // Close order mode dropdown on click outside or Escape
  useEffect(() => {
    if (!showOrderTypeMenu) return;
    const handlePointerDown = (e) => {
      if (orderTypeMenuRef.current && !orderTypeMenuRef.current.contains(e.target)) {
        setShowOrderTypeMenu(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowOrderTypeMenu(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showOrderTypeMenu]);

  // Rush-hour Search Shortcuts: "/" or Ctrl/Cmd+K focuses search; Enter adds top match & clears
  useEffect(() => {
    const handleGlobalSearchShortcut = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;

      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !isTyping)) {
        e.preventDefault();
        setSearchModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleGlobalSearchShortcut);
    return () => window.removeEventListener('keydown', handleGlobalSearchShortcut);
  }, [setSearchModalOpen]);

  const [openFloatCash, setOpenFloatCash] = useState('0.00');
  const [checkingShift, setCheckingShift] = useState(true);
  const [openShiftError, setOpenShiftError] = useState(null);
  const [openingShift, setOpeningShift] = useState(false);
  const [closingShift, setClosingShift] = useState(false);

  // Till drawer modal states
  const [tillModalTab, setTillModalTab] = useState('summary'); // 'summary' | 'movement' | 'close'
  const [dayEndCloseStep, setDayEndCloseStep] = useState('overview'); // 'overview' | 'cash'
  const [dayEndOverview, setDayEndOverview] = useState({
    loading: false,
    success: { count: 0, total: 0 },
    cancelled: { count: 0, total: 0 },
    complimentary: { count: 0, total: 0 },
    refunded: { count: 0, total: 0 },
    dayAllShifts: { count: 0, total: 0, cash: 0, card: 0, upi: 0, shiftCount: 1 },
    earlierBeforeShift: { count: 0, total: 0 },
    reconciled: null,
  });
  const [tillTxType, setTillTxType] = useState('paidout'); // 'paidout' | 'cash_in' | 'drop'
  const [tillTxAmount, setTillTxAmount] = useState('');
  const [tillTxReason, setTillTxReason] = useState('');
  const [closeCountedCash, setCloseCountedCash] = useState('');
  const [closeKeptFloat, setCloseKeptFloat] = useState('');
  const [closeDepositCash, setCloseDepositCash] = useState('');
  const [closeSplitTouched, setCloseSplitTouched] = useState(false);
  const [showDenomCounter, setShowDenomCounter] = useState(false);
  const [denominations, setDenominations] = useState({ 500: '', 200: '', 100: '', 50: '', 20: '', 10: '', coins: '' });
  const [zReportToShow, setZReportToShow] = useState(null);

  // Manager PIN authorized void states
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voidAction, setVoidAction] = useState(null); // { type: 'decrement' | 'remove', item }
  const [voidReason, setVoidReason] = useState('Burnt/Kitchen Error');
  const [managerPin, setManagerPin] = useState('');
  const [confirmClearCart, setConfirmClearCart] = useState(false);

  const currency = restaurant?.currency ?? 'INR';
  const { isRetail, isBillOnly, isService, enableBarcode, modes, hasMode } = useBusinessConfig();
  const kitchenConfig = restaurant?.kitchenConfig;
  const hasKdsMode = hasMode('kds');

  // When kitchen mode is explicitly enabled via hasMode('kds'), kitchen operations are active even if businessType preset was bill_only/retail/service
  const hasNoKitchen = !hasKdsMode && (isBillOnly || isRetail || isService);
  const hasKitchenPrinters = restaurant?.peripheralConfig?.printers?.some(p => p.type === 'kitchen');
  const isKitchenActive = !hasNoKitchen && (
    kitchenConfig?.mode === 'disabled'
      ? false
      : (hasKdsMode || (hasKitchenPrinters && kitchenConfig?.mode === 'printer_only'))
  );
  const defaultKitchenMode = hasKdsMode
    ? (hasKitchenPrinters ? 'both' : 'display_only')
    : (hasKitchenPrinters ? 'printer_only' : 'disabled');
  const effectiveKitchenMode = (hasKdsMode && !hasKitchenPrinters)
    ? 'display_only'
    : (kitchenConfig?.mode || defaultKitchenMode);
  const kitchenMode = isKitchenActive
    ? effectiveKitchenMode
    : 'disabled';

  const subtotal = getSubtotal();
  const discountAmount = getDiscountAmount();
  const packagingAmount = getPackagingAmount ? getPackagingAmount(restaurant) : 0;
  const taxInfo = getTaxInfo(restaurant);
  const roundOffAmount = getRoundOffAmount ? getRoundOffAmount(restaurant) : 0;
  const total = getTotal(restaurant);
  const isPackagingModeActive = Boolean(
    !isComplimentary &&
    ['takeaway', 'delivery'].includes(orderType) &&
    restaurant?.workflowConfig?.packagingConfig?.mode &&
    restaurant.workflowConfig.packagingConfig.mode !== 'none'
  );
  const settledTotal = useMemo(() => {
    return (settledChecks || []).reduce((sum, c) => sum + (Number(c.total) || 0), 0);
  }, [settledChecks]);
  const remainingTotal = settledTotal > 0 ? Math.max(0, Math.round((total - settledTotal) * 100) / 100) : total;

  // Active Offers configured or fallback (respects restaurant-wide Master Switch)
  const activeOffers = useMemo(() => {
    if (restaurant?.offersEnabled === false) return [];
    return (restaurant?.offers || DEFAULT_OFFERS).filter(o => o.isActive !== false);
  }, [restaurant?.offers, restaurant?.offersEnabled]);

  // If viewing deals category but all offers were turned off or paused, cleanly reset to 'all'
  useEffect(() => {
    if (activeCat === 'deals' && activeOffers.length === 0) {
      setActiveCat('all');
    }
  }, [activeCat, activeOffers.length]);

  // Real-time BOGO & Upsell Evaluation
  const bogoEvaluation = useMemo(() => {
    const activeBogo = activeOffers.find(o => o.type === 'bogo');
    if (!activeBogo) return { isEligible: false, discountAmount: 0, nudge: null };
    return evaluateBogo(items, activeBogo);
  }, [items, activeOffers]);
  const [showOpenItemModal, setShowOpenItemModal] = useState(false);
  const [digitalReceiptOrder, setDigitalReceiptOrder] = useState(null);
  const [showHeldOrdersModal, setShowHeldOrdersModal] = useState(false);
  const [showTerminalPrinterModal, setShowTerminalPrinterModal] = useState(false);
  const [printerStatusTick, setPrinterStatusTick] = useState(0);

  useEffect(() => {
    const onStatus = () => setPrinterStatusTick(t => t + 1);
    window.addEventListener('kiwi:printer-status-changed', onStatus);
    return () => window.removeEventListener('kiwi:printer-status-changed', onStatus);
  }, []);

  const hardwarePrinterSummary = useMemo(() => {
    void printerStatusTick;
    const hwPrinters = (restaurant?.peripheralConfig?.printers ?? []).filter(p => p.mode === 'bluetooth' || p.mode === 'serial');
    const anyDisconnected = hwPrinters.some(p => getHardwarePrinterStatus(p) !== 'connected');
    return {
      hasHardware: hwPrinters.length > 0,
      anyDisconnected,
      browserFallback: getTerminalBrowserFallback()
    };
  }, [restaurant, printerStatusTick]);

  const handleHoldOrder = () => {
    if (!items.length) {
      toast.error('Cart is empty to hold');
      return;
    }
    const held = holdCurrentOrder();
    if (held) {
      hapticTap('medium');
      toast.success(`Order held (#${held.holdNumber || 1}) · Ready for next guest`, {
        icon: '⏸️',
        duration: 3500
      });
    }
  };

  const handleResumeHeldOrder = (heldOrId) => {
    const targetId = typeof heldOrId === 'object' && heldOrId !== null ? heldOrId.id : heldOrId;
    const targetOrder = (heldOrders || []).find(h => h.id === targetId) || (typeof heldOrId === 'object' ? heldOrId : null);
    if (!targetOrder) return;
    if (items.length > 0) {
      holdCurrentOrder();
      resumeHeldOrder(targetOrder.id);
      setShowHeldOrdersModal(false);
      toast.success(`Current cart held · Resumed Held #${targetOrder.holdNumber || 1}`, { icon: '▶️' });
    } else {
      resumeHeldOrder(targetOrder.id);
      setShowHeldOrdersModal(false);
      toast.success(`Resumed Held #${targetOrder.holdNumber || 1}!`, { icon: '▶️' });
    }
  };


  // Global Real-time Kitchen Food Ready Alerts are handled cleanly by the single
  // WaiterReadySlidePopup capsule (prevents duplicate 15s toasts & overlapping chimes).

  // Global Hardware Barcode Scanner Listener (HID Keyboard Event)
  useEffect(() => {
    if (!enableBarcode && !restaurant?.barcodeEnabled && !isRetail) return;

    let barcodeBuffer = '';
    let lastKeyTime = Date.now();

    const handleKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;

      const now = Date.now();
      if (now - lastKeyTime > 150) {
        barcodeBuffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        if (barcodeBuffer.length >= 3) {
          e.preventDefault();
          const scannedCode = barcodeBuffer.trim().toLowerCase();
          const allItems = categories.flatMap(c => c.items || []);
          const match = allItems.find(it =>
            (it.barcode && it.barcode.toLowerCase() === scannedCode) ||
            (it.sku && it.sku.toLowerCase() === scannedCode) ||
            it.id.toLowerCase() === scannedCode
          );

          if (match) {
            hapticTap('light');
            addItem(match);
          } else {
            toast.error(`Barcode not recognized: ${scannedCode}`, { id: 'barcode-err' });
          }
          barcodeBuffer = '';
        }
      } else if (e.key && e.key.length === 1) {
        barcodeBuffer += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [categories, enableBarcode, isRetail, restaurant?.barcodeEnabled, addItem]);



  const itemQtyMap = useMemo(() => {
    const map = {};
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.id) map[it.id] = (map[it.id] || 0) + (it.qty || 1);
      if (it.menuItemId && it.menuItemId !== it.id) {
        map[it.menuItemId] = (map[it.menuItemId] || 0) + (it.qty || 1);
      }
    }
    return map;
  }, [items]);

  // When adding more items to an already-sent/running order, start the menu card qty badge from 0
  // for the new round so cashiers see only newly added items (+1, +2) rather than sent + new combined.
  const sentQtyMap = useMemo(() => {
    if (!editingOrderId) return {};
    const originalItems = activeOrders.find(o => o.id === editingOrderId)?.items
      ?? originalOrderItemsRef.current
      ?? [];
    const map = {};
    for (let i = 0; i < originalItems.length; i++) {
      const it = originalItems[i];
      if (it.id) map[it.id] = (map[it.id] || 0) + (it.qty || 1);
      if (it.menuItemId && it.menuItemId !== it.id) {
        map[it.menuItemId] = (map[it.menuItemId] || 0) + (it.qty || 1);
      }
    }
    return map;
  }, [editingOrderId, activeOrders]);

  const getItemQty = (item) => itemQtyMap[item.id] || 0;




  const [prevRestId, setPrevRestId] = useState(restaurant?.id);
  if (restaurant?.id !== prevRestId) {
    setPrevRestId(restaurant?.id);
    setCheckingShift(true);
  }

  // Subscribe to active shift in real-time
  useEffect(() => {
    if (restaurant?.id) {
      const effectiveShiftMode = restaurant?.shiftMode ?? restaurant?.settings?.shiftMode ?? 'global';
      const unsub = subscribeActiveShift(restaurant.id, effectiveShiftMode, staffDoc?.id, () => {
        setCheckingShift(false);
      });
      return unsub;
    }
  }, [restaurant?.id, restaurant?.shiftMode, restaurant?.settings?.shiftMode, staffDoc?.id, subscribeActiveShift]);

  const handleOpenShiftSubmit = async () => {
    if (openingShift) return;
    setOpenShiftError(null);
    const floatVal = parseFloat(openFloatCash);
    if (isNaN(floatVal) || floatVal < 0) {
      const errMsg = 'Please enter a valid starting float cash amount.';
      toast.error(errMsg);
      setOpenShiftError(errMsg);
      return;
    }
    setOpeningShift(true);
    // Bug 2 fix: Ensure anonymous Firebase Auth session before writing to Firestore
    await ensureAnonymousAuth();
    const res = await openShift(
      restaurant.id,
      staffDoc?.id || 'unknown',
      staffDoc?.name || 'Cashier',
      floatVal
    );
    setOpeningShift(false);
    if (res.ok) {
      toast.success(`Till opened with starting float: ${formatCurrency(floatVal, currency)}`);
    } else {
      toast.error(`Failed to open till: ${res.error}`);
      setOpenShiftError(res.error);
    }
  };

  const handleTillTxSubmit = async () => {
    const amt = parseFloat(tillTxAmount);
    if (isNaN(amt) || amt <= 0) {
      toast.error('Please enter a valid amount.');
      return;
    }
    if (!tillTxReason.trim()) {
      toast.error('Please provide a reason/description.');
      return;
    }
    if (!activeShift?.id) {
      toast.error('No active shift found.');
      return;
    }
    const res = await recordCashTransaction(
      restaurant.id,
      activeShift.id,
      amt,
      tillTxType,
      tillTxReason.trim()
    );
    if (res.ok) {
      if (tillTxType === 'paidout') {
        const reasonText = tillTxReason.trim();
        const lower = reasonText.toLowerCase();
        const inferredCategory = (lower.includes('birthday') || lower.includes('staff') || lower.includes('welfare') || lower.includes('party') || lower.includes('tea'))
          ? 'staff_welfare'
          : (lower.includes('milk') || lower.includes('dairy') || lower.includes('veggie') || lower.includes('grocery') || lower.includes('ice') || lower.includes('cleaning'))
            ? 'supplies'
            : 'misc';
        useExpenseStore.getState().addExpense(restaurant.id, {
          amount: amt,
          category: inferredCategory,
          paymentMethod: 'cash_drawer',
          note: reasonText,
          createdByName: staffDoc?.name || 'Cashier',
          createdById: staffDoc?.id || null,
          shiftId: activeShift.id,
          skipDrawerSync: true,
        }).catch(() => {});
      }
      toast.success(
        tillTxType === 'cash_in'
          ? 'Added cash to Drawer!'
          : (tillTxType === 'drop' ? 'Moved to Safe!' : 'Saved to Drawer & Expenses!')
      );
      setTillTxAmount('');
      setTillTxReason('');
    } else {
      toast.error(`Transaction failed: ${res.error}`);
    }
  };

  const handleCloseShiftSubmit = async () => {
    const countedStr = (closeCountedCash ?? '').toString().trim();
    const parsedCounted = parseFloat(countedStr);
    if (!countedStr || isNaN(parsedCounted)) {
      toast.error('Please enter counted cash amount.');
      return;
    }
    if (parsedCounted < 0) {
      toast.error('Counted cash cannot be negative.');
      return;
    }
    if (!activeShift?.id) {
      toast.error('No active shift found.');
      return;
    }
    const keptVal = Math.max(0, parseFloat(closeKeptFloat) || 0);
    const depositVal = Math.max(0, parseFloat(closeDepositCash) || 0);
    if (keptVal > parsedCounted + 0.01 || depositVal > parsedCounted + 0.01) {
      toast.error('Keep in Drawer and Move to Safe / Bank cannot exceed Counted Cash.');
      return;
    }
    setClosingShift(true);
    const res = await closeShift(
      restaurant.id,
      activeShift.id,
      parsedCounted,
      staffDoc?.id || 'unknown',
      staffDoc?.name || 'Cashier',
      keptVal,
      dayEndOverview.reconciled || null
    );
    setClosingShift(false);
    if (res.ok) {
      toast.success('Shift closed successfully!');
      setZReportToShow(res.zReport);
      setShowTillModal(false);
      setCloseCountedCash('');
      setCloseKeptFloat('');
      setCloseDepositCash('');
      setCloseSplitTouched(false);
      setDenominations({ 500: '', 200: '', 100: '', 50: '', 20: '', 10: '', coins: '' });
      setShowDenomCounter(false);
      setTillModalTab('summary');
      setDayEndCloseStep('overview');
    } else {
      toast.error(`Failed to close shift: ${res.error}`);
    }
  };

  const handlePrintDaySummary = useCallback(async () => {
    if (!restaurant?.id) return;
    const toastId = toast.loading('Preparing Day Sales summary...');
    try {
      const cutoffHour = restaurant?.businessDayCutoffHour ?? restaurant?.settings?.businessDayCutoffHour ?? 4;
      const { startMs, endMs } = getBusinessDayRange(cutoffHour, 0);
      const startDate = new Date(startMs);
      const map = new Map();

      try {
        const snap = await getDocs(
          query(collection(db, 'restaurants', restaurant.id, 'orders'), where('createdAt', '>=', startDate))
        );
        snap.forEach((d) => {
          const o = { id: d.id, ...d.data() };
          const ts = getOrderTimestampMs(o);
          if (ts >= startMs && ts <= endMs) map.set(o.id, o);
        });
      } catch (fetchErr) {
        console.warn('[POS] Cloud orders fetch failed for Day Sales, using local orders:', fetchErr);
      }

      const offlineQueue = useOfflineQueueStore.getState()?.queue || [];
      [...(activeOrders || []), ...offlineQueue].forEach((o) => {
        const ts = getOrderTimestampMs(o);
        if (o?.id && ts >= startMs && ts <= endMs && !map.has(o.id)) {
          map.set(o.id, o);
        }
      });

      toast.dismiss(toastId);
      const res = printDaySummaryReport({
        restaurant,
        orders: Array.from(map.values()),
        dateLabel: 'Today',
        staffName: staffDoc?.name || 'Cashier',
      });
      if (!res?.ok) {
        toast.error('Please allow pop-ups to print the day summary.');
      }
    } catch (err) {
      toast.dismiss(toastId);
      toast.error(`Failed to load day sales: ${err.message}`);
    }
  }, [restaurant, activeOrders, staffDoc?.name]);

  useEffect(() => {
    const onPrintDay = () => { handlePrintDaySummary(); };
    window.addEventListener('kiwi:print-day-summary', onPrintDay);
    return () => window.removeEventListener('kiwi:print-day-summary', onPrintDay);
  }, [handlePrintDaySummary]);

  // Load Day End Overview & reconcile live shift totals when Till Modal opens
  useEffect(() => {
    if (!showTillModal || !restaurant?.id || !activeShift?.id) return;
    let cancelled = false;
    const loadDayEnd = async () => {
      setDayEndOverview(prev => ({ ...prev, loading: true }));
      try {
        const openedMs = getOrderTimestampMs(activeShift.openedAt) || (Date.now() - 24 * 60 * 60 * 1000);
        const cutoffHour = restaurant?.businessDayCutoffHour ?? restaurant?.settings?.businessDayCutoffHour ?? 4;
        const effectiveShiftMode = restaurant?.shiftMode ?? restaurant?.settings?.shiftMode ?? 'global';
        const dayRange = getBusinessDayRange(cutoffHour, 0);
        // Look back 6h extra so late dine-in tables opened before drawer/cutoff and settled after are included
        const queryStartDate = new Date(Math.min(openedMs, dayRange.startMs) - 6 * 60 * 60 * 1000);

        const [snap, shiftsSnap] = await Promise.all([
          getDocs(query(
            collection(db, 'restaurants', restaurant.id, 'orders'),
            where('createdAt', '>=', queryStartDate),
            limit(1500)
          )),
          getDocs(query(
            collection(db, 'restaurants', restaurant.id, 'shifts'),
            orderBy('openedAt', 'desc'),
            limit(30)
          )).catch(() => null),
        ]);
        if (cancelled) return;

        const todayShiftIds = new Set([activeShift.id]);
        if (shiftsSnap) {
          shiftsSnap.docs.forEach(sDoc => {
            const sd = { id: sDoc.id, ...sDoc.data() };
            if (!isAfterTransactionReset(sd, restaurant)) return;
            const sOpenMs = getOrderTimestampMs(sd.openedAt) || 0;
            const sCloseMs = getOrderTimestampMs(sd.closedAt) || 0;
            if (
              (sOpenMs >= dayRange.startMs && sOpenMs <= dayRange.endMs) ||
              (sCloseMs >= dayRange.startMs && sCloseMs <= dayRange.endMs)
            ) {
              todayShiftIds.add(sDoc.id);
            }
          });
        }

        const summary = {
          loading: false,
          success: { count: 0, total: 0 },
          cancelled: { count: 0, total: 0 },
          complimentary: { count: 0, total: 0 },
          refunded: { count: 0, total: 0 },
          dayAllShifts: { count: 0, total: 0, cash: 0, card: 0, upi: 0, shiftCount: Math.max(1, todayShiftIds.size) },
          earlierBeforeShift: { count: 0, total: 0 },
          reconciled: null,
        };

        const combinedOrdersMap = new Map();
        snap.docs.forEach(docSnap => {
          combinedOrdersMap.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
        });
        const settledOverrides = useOrderStore.getState()?.settledOrderOverrides || {};
        (useOrderStore.getState()?.activeOrders || []).forEach(o => {
          if (o?.id && !combinedOrdersMap.has(o.id)) {
            combinedOrdersMap.set(o.id, o);
          }
        });
        const offlineQueue = useOfflineQueueStore.getState()?.queue || [];
        offlineQueue.forEach(o => {
          if (o?.id && (!o.restaurantId || o.restaurantId === restaurant.id) && !combinedOrdersMap.has(o.id)) {
            combinedOrdersMap.set(o.id, o);
          }
        });

        const validOrders = [];
        combinedOrdersMap.forEach((rawOrder, oid) => {
          const override = settledOverrides[oid];
          const o = override ? { ...rawOrder, ...override } : rawOrder;
          if (!isAfterTransactionReset(o, restaurant)) return;
          if (o.status === 'merged') return;
          validOrders.push(o);

          const ts = getOrderTimestampMs(o.paidAt) || getOrderTimestampMs(o) || 0;
          const total = Number(o.total) || 0;
          const refundAmt = Number(o.refundAmount) || 0;
          const isVoid = o.status === 'cancelled' || o.status === 'void';
          const isComp = o.isComplimentary === true || o.paymentMethod === 'complimentary' || (total === 0 && (Number(o.discountAmount) || 0) > 0);
          const isSettled = !isVoid && !isComp && (o.status === 'billed' || o.status === 'completed' || o.paid === true || (o.paymentMethod && o.paymentMethod !== 'unpaid'));

          // Aggregate full business day across all shifts
          if (ts >= dayRange.startMs && ts <= dayRange.endMs && isSettled) {
            const net = o.status === 'refunded' && refundAmt === 0 ? 0 : Math.max(0, total - refundAmt);
            summary.dayAllShifts.count += 1;
            summary.dayAllShifts.total += net;
            if (o.paymentMethod === 'split' && Array.isArray(o.splitPayments)) {
              o.splitPayments.forEach(sp => {
                const amt = Number(sp?.amount) || 0;
                const m = String(sp?.method || 'cash').toLowerCase();
                if (m === 'cash') summary.dayAllShifts.cash += amt;
                else if (m === 'card' || m === 'terminal') summary.dayAllShifts.card += amt;
                else if (m === 'upi') summary.dayAllShifts.upi += amt;
              });
            } else {
              const m = String(o.paymentMethod || 'cash').toLowerCase();
              if (m === 'cash') summary.dayAllShifts.cash += net;
              else if (m === 'card' || m === 'terminal') summary.dayAllShifts.card += net;
              else if (m === 'upi') summary.dayAllShifts.upi += net;
            }
            if (ts > 0 && ts < openedMs && (!o.shiftId || o.shiftId !== activeShift.id)) {
              summary.earlierBeforeShift.count += 1;
              summary.earlierBeforeShift.total = Math.round((summary.earlierBeforeShift.total + net) * 100) / 100;
            }
          }

          // Current shift summary (from activeShift.openedAt forward)
          if (ts > 0 && ts < openedMs && (!o.shiftId || o.shiftId !== activeShift.id)) return;
          if (isVoid) {
            summary.cancelled.count += 1;
            summary.cancelled.total += total;
            return;
          }
          if (o.status === 'refunded' || refundAmt > 0) {
            summary.refunded.count += 1;
            summary.refunded.total += refundAmt > 0 ? refundAmt : total;
          }
          if (isComp) {
            summary.complimentary.count += 1;
            summary.complimentary.total += Number(o.discountAmount) || Number(o.subtotal) || 0;
            return;
          }
          if (isSettled) {
            summary.success.count += 1;
            summary.success.total += total;
          }
        });

        if (validOrders.length > 0) {
          summary.reconciled = reconcileShiftFromOrders(activeShift, validOrders, { shiftMode: effectiveShiftMode });
        }
        setDayEndOverview(summary);
      } catch (err) {
        console.warn('[POS] Day End overview fetch deferred:', err?.message);
        if (!cancelled) {
          const fallbackCount = (Number(activeShift?.cashSalesCount) || 0) + (Number(activeShift?.cardSalesCount) || 0) + (Number(activeShift?.upiSalesCount) || 0);
          const fallbackTotal = Number(activeShift?.totalSalesAmount) || ((Number(activeShift?.cashSalesAmount) || 0) + (Number(activeShift?.cardSalesAmount) || 0) + (Number(activeShift?.upiSalesAmount) || 0));
          setDayEndOverview(prev => ({
            ...prev,
            loading: false,
            reconciled: null,
            success: { count: fallbackCount, total: Math.round(fallbackTotal * 100) / 100 },
          }));
        }
      }
    };
    loadDayEnd();
    return () => { cancelled = true; };
  }, [showTillModal, restaurant?.id, activeShift?.id, activeShift?.openedAt, activeShift?.totalOrders, activeShift?.totalSales, activeShift?.totalSalesAmount]);

  const handleCartDecrement = async (item) => {
    hapticTap('light');
    if (!editingOrderId || item.sentToKitchen === false) {
      updateQty(item.id, item.qty - 1, item.selectedModifiers, editingOrderId ? false : undefined);
      return;
    }

    // Use cached original order items to check if a void is needed — no Firestore read on every tap
    const cachedOriginalItems = originalOrderItemsRef.current ?? [];
    const originalItem = cachedOriginalItems.find(oi =>
      oi.id === item.id &&
      JSON.stringify(oi.selectedModifiers ?? []) === JSON.stringify(item.selectedModifiers ?? [])
    );

    if (hasMode('audit_shield') && originalItem && (item.qty - 1) < originalItem.qty) {
      setVoidAction({
        type: 'decrement',
        item,
        currentQty: item.qty,
        targetQty: item.qty - 1
      });
      setVoidReason('Burnt/Kitchen Error');
      setManagerPin('');
      setShowVoidModal(true);
    } else {
      updateQty(item.id, item.qty - 1, item.selectedModifiers, Boolean(item.sentToKitchen), item._lineId);
    }
  };

  const handleCartRemove = async (item) => {
    hapticTap('medium');
    if (!editingOrderId || item.sentToKitchen === false) {
      removeItem(item.id, item.selectedModifiers, editingOrderId ? false : undefined, item._lineId);
      return;
    }

    // Use cached original order items — no per-tap Firestore read
    const cachedOriginalItems = originalOrderItemsRef.current ?? [];
    const originalItem = cachedOriginalItems.find(oi =>
      oi.id === item.id &&
      JSON.stringify(oi.selectedModifiers ?? []) === JSON.stringify(item.selectedModifiers ?? [])
    );

    if (hasMode('audit_shield') && originalItem) {
      setVoidAction({
        type: 'remove',
        item,
        currentQty: item.qty,
        targetQty: 0
      });
      setVoidReason('Burnt/Kitchen Error');
      setManagerPin('');
      setShowVoidModal(true);
    } else {
      removeItem(item.id, item.selectedModifiers, Boolean(item.sentToKitchen), item._lineId);
    }
  };

  const handleSaveCartItemEdit = (updates) => {
    if (!editingCartItem) return;
    const targetItem = editingCartItem;
    const targetQty = Math.max(1, parseInt(updates.qty, 10) || 1);
    const matchSent = editingOrderId ? Boolean(targetItem.sentToKitchen) : undefined;

    setItemDetails(
      targetItem.id,
      {
        itemNote: updates.itemNote,
        prepState: updates.prepState,
        course: updates.course,
        seatNumber: updates.seatNumber,
        isTakeaway: Boolean(updates.isTakeaway),
      },
      targetItem.selectedModifiers,
      matchSent,
      targetItem._lineId
    );

    if (targetQty !== targetItem.qty) {
      if (editingOrderId && targetItem.sentToKitchen !== false && hasMode('audit_shield') && targetQty < targetItem.qty) {
        const cachedOriginalItems = originalOrderItemsRef.current ?? [];
        const originalItem = cachedOriginalItems.find(oi =>
          oi.id === targetItem.id &&
          JSON.stringify(oi.selectedModifiers ?? []) === JSON.stringify(targetItem.selectedModifiers ?? [])
        );
        if (originalItem && targetQty < originalItem.qty) {
          setEditingCartItem(null);
          setVoidAction({
            type: 'decrement',
            item: targetItem,
            currentQty: targetItem.qty,
            targetQty,
          });
          setVoidReason('Burnt/Kitchen Error');
          setManagerPin('');
          setShowVoidModal(true);
          return;
        }
      }
      updateQty(targetItem.id, targetQty, targetItem.selectedModifiers, matchSent, targetItem._lineId);
    }

    setEditingCartItem(null);
  };

  const handleVoidAuthorizeSubmit = async () => {
    if (!managerPin.trim()) {
      toast.error('Please enter manager PIN.');
      return;
    }

    try {
      // Verify manager override PIN strictly via rate-limited validatePin Cloud Function
      // (even on manager/admin terminals, never accept an arbitrary non-empty PIN string)
      let managerDocId = null;
      let managerName = 'Manager';
      {
        const cleanPin = managerPin.trim();
        let authData = null;
        let staffId = null;

        if (!functions) {
          toast.error('Manager PIN verification service unavailable. Have a manager log in directly.');
          return;
        }
        try {
          const validatePinFn = httpsCallable(functions, 'validatePin');
          const res = await validatePinFn({ restaurantId: restaurant.id, pin: cleanPin, purpose: 'manager_override' });
          const s = res.data?.staff;
          if (s) {
            authData = s;
            staffId = s.id;
          }
        } catch (fnErr) {
          const code = String(fnErr?.code || '');
          if (code === 'resource-exhausted' || code.endsWith('/resource-exhausted')) {
            toast.error(fnErr?.message || 'Terminal locked due to too many failed attempts');
          } else if (code === 'unauthenticated' || code.endsWith('/unauthenticated')) {
            toast.error('Invalid Manager PIN');
          } else if (code === 'permission-denied' || code.endsWith('/permission-denied') || code === 'not-found' || code.endsWith('/not-found')) {
            toast.error(fnErr?.message || 'Unable to verify Manager PIN');
          } else {
            toast.error('Cannot verify Manager PIN right now. Have a manager log in directly.');
          }
          return;
        }

        if (!authData) {
          toast.error('Invalid Manager PIN');
          return;
        }

        if (authData.active === false) {
          toast.error('Manager account is inactive');
          return;
        }

        if (!['admin', 'super_admin', 'manager'].includes(authData.role)) {
          toast.error('Insufficient permissions — manager or admin PIN required');
          return;
        }

        managerDocId = staffId;
        managerName = authData.name || 'Manager';
      }

      const qtyReduced = voidAction.type === 'remove' ? voidAction.item.qty : 1;
      const voidVal = voidAction.item.price * qtyReduced;

      const voidLog = {
        timestamp: new Date(),
        orderId: editingOrderId,
        tableName: tableName || 'N/A',
        itemId: voidAction.item.id,
        itemName: voidAction.item.name,
        itemPrice: voidAction.item.price,
        reducedQty: qtyReduced,
        cashierId: staffDoc?.id || 'unknown',
        cashierName: staffDoc?.name || 'Cashier',
        managerId: managerDocId,
        managerName: managerName,
        reason: voidReason,
        value: voidVal
      };

      await addDoc(collection(db, 'restaurants', restaurant.id, 'void_logs'), voidLog);

      // Dispatch Kitchen Void Ticket so cooks immediately stop preparing voided items
      printKitchenVoidTicket({
        restaurant,
        order: {
          id: editingOrderId,
          type: orderType,
          tableName,
          token: modes.includes('token') ? tokenNumber : null
        },
        items: [{
          ...voidAction.item,
          qty: qtyReduced
        }],
        reason: voidReason,
        staffName: staffDoc?.name || 'Cashier',
        managerName: managerName
      });

      if (voidAction.type === 'remove') {
        // Pass selectedModifiers so the correct variant is removed (not all items with same id)
        removeItem(voidAction.item.id, voidAction.item.selectedModifiers);
      } else {
        updateQty(voidAction.item.id, voidAction.item.qty - 1, voidAction.item.selectedModifiers);
      }

      setShowVoidModal(false);
      setVoidAction(null);
      toast.success('Void authorized and logged!');
    } catch (e) {
      toast.error('Authorization failed: ' + e.message);
    }
  };

  const _handleCustomerLookup = async (phoneStr, openModalIfNew = false) => {
    const cleanPhone = (phoneStr || '').replace(/\D/g, '');
    if (cleanPhone.length < 8) return;

    try {
      await ensureAnonymousAuth();
      const docRef = doc(db, 'restaurants', restaurant.id, 'customers', cleanPhone);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const profile = { id: docSnap.id, ...docSnap.data() };
        setCustomerProfile(profile);
        setCustomer(profile.name || cleanPhone, cleanPhone);
        setCustSearch('');
        toast.success(`Attached returning customer: ${profile.name || cleanPhone}`, { id: 'cust-lookup', duration: 2500 });
      } else if (openModalIfNew) {
        setModalInitialPhone(cleanPhone);
        setShowCustomerModal(true);
      }
    } catch (e) {
      console.warn('Customer lookup error:', e?.message);
      if (openModalIfNew) {
        setModalInitialPhone(cleanPhone);
        setShowCustomerModal(true);
      }
    }
  };

  // Available Subcategories in currently active category view
  const availableSubCategories = useMemo(() => {
    if (activeCat === 'deals') return [];
    const candidateItems = activeCat === 'all'
      ? categories.flatMap(c => c.items || [])
      : (categories.find(c => c.id === activeCat)?.items || []);
    const counts = {};
    candidateItems.forEach(i => {
      const sub = typeof i.subCategory === 'string' ? i.subCategory.trim() : '';
      if (sub) {
        counts[sub] = (counts[sub] || 0) + 1;
      }
    });
    return Object.entries(counts).map(([name, count]) => ({ name, count }));
  }, [categories, activeCat]);

  // Menu items from active category (or all categories when searching) + dietary filter
  const displayItems = useMemo(() => {
    const searchStr = typeof search === 'string' ? search.trim() : '';
    // When searching or viewing deals, search across all items
    let rawItems;
    if (activeCat === 'deals' || activeCat === 'all' || searchStr) {
      rawItems = categories.flatMap(c => (c.items ?? []).map(i => ({ ...i, categoryId: i.categoryId || c.id, categoryName: i.categoryName || c.name })));
    } else {
      rawItems = (categories.find(c => c.id === activeCat)?.items ?? []).map(i => ({ ...i, categoryId: i.categoryId || activeCat, categoryName: i.categoryName || categories.find(c => c.id === activeCat)?.name }));
    }

    if (activeCat === 'deals') {
      rawItems = rawItems.filter(item => {
        if (item.isBogo || (Array.isArray(item.tags) && item.tags.some(t => String(t).toLowerCase() === 'bogo')) || item.name?.toLowerCase().includes('bogo')) return true;
        const cat = (item.categoryName || item.categoryId || '').toLowerCase();
        return activeOffers.some(off => {
          if (off.type === 'bogo') {
            const filters = off.categoryFilter || [];
            return filters.some(f => cat.includes(f.toLowerCase()));
          }
          if (off.type === 'percent_category') {
            const target = (off.targetCategory || '').toLowerCase();
            return target && cat.includes(target);
          }
          return false;
        });
      });
    }

    let filtered = rawItems;
    let effectiveDietary = dietaryFilter;

    if (searchStr) {
      const extracted = parsePosSearchQuery(searchStr);
      if (extracted.effectiveDietary) {
        effectiveDietary = extracted.effectiveDietary;
      }
      const cleanSearchQuery = extracted.cleanQuery;

      if (cleanSearchQuery) {
        const scored = [];
        for (let i = 0; i < filtered.length; i++) {
          const item = filtered[i];
          const score = scoreMenuItemMatch(item, cleanSearchQuery, itemSalesMap);
          if (score > 0) {
            scored.push({ item, score });
          }
        }
        scored.sort((a, b) => b.score - a.score);
        filtered = scored.map(s => s.item);
      }
    }

    if (effectiveDietary === 'veg') {
      filtered = filtered.filter(i => checkIsVegItem(i));
    } else if (effectiveDietary === 'non-veg') {
      filtered = filtered.filter(i => !checkIsVegItem(i));
    } else if (effectiveDietary === 'bestseller') {
      const getItemSales = (i) => {
        const nameKey = (i.name || '').trim().toLowerCase();
        return (itemSalesMap[i.id] || 0) + (itemSalesMap[nameKey] || 0);
      };

      // Items that qualify as bestsellers: order sales recorded or tagged as bestseller/popular/highMargin
      const qualifying = filtered.filter(i => {
        const sales = getItemSales(i);
        return i.isBestseller || i.bestseller || i.popular || i.highMargin || sales > 0;
      });

      if (qualifying.length > 0) {
        filtered = [...qualifying].sort((a, b) => {
          const scoreA = (getItemSales(a) * 10) + (a.isBestseller || a.bestseller ? 50 : 0) + (a.popular ? 30 : 0) + (a.highMargin ? 20 : 0);
          const scoreB = (getItemSales(b) * 10) + (b.isBestseller || b.bestseller ? 50 : 0) + (b.popular ? 30 : 0) + (b.highMargin ? 20 : 0);
          return scoreB - scoreA;
        });
      } else {
        // Fallback for new/demo restaurants with no sales and no tagged items yet:
        // Gracefully display the top signature dish from each category so the screen is NEVER blank
        const fallbackSet = new Set();
        const fallbackItems = [];
        categories.forEach(cat => {
          if (Array.isArray(cat.items)) {
            const topFromCat = cat.items.slice(0, 2);
            topFromCat.forEach(it => {
              if (!fallbackSet.has(it.id)) {
                fallbackSet.add(it.id);
                fallbackItems.push(it);
              }
            });
          }
        });
        filtered = (fallbackItems.length > 0 ? fallbackItems : filtered).slice(0, 12);
      }
    }

    // Filter by Active Subcategory
    if (activeSubCat === 'popular') {
      filtered = filtered.filter(i => {
        const nameKey = (i.name || '').trim().toLowerCase();
        const sales = (itemSalesMap[i.id] || 0) + (itemSalesMap[nameKey] || 0);
        return i.isBestseller || i.bestseller || i.popular || i.highMargin || sales > 0;
      });
    } else if (activeSubCat !== 'all') {
      filtered = filtered.filter(i => (i.subCategory || '').trim().toLowerCase() === activeSubCat.toLowerCase());
    }

    return filtered;
  }, [categories, activeCat, activeSubCat, search, dietaryFilter, itemSalesMap, activeOffers]);

  // Pressing Enter/Go in POS search adds the #1 matched item (supporting code*qty like "101*3") and clears search
  useEffect(() => {
    const handleSearchEnter = () => {
      const topItem = displayItems[0];
      if (!topItem || topItem.available === false) return;
      const { qty } = parsePosSearchQuery(search);
      const hasModifiers = Boolean(topItem.modifierGroups && topItem.modifierGroups.length > 0);
      if (hasModifiers) {
        handleActivateCard(topItem, true);
      } else {
        handleActivateCard({ ...topItem, qty }, false);
        if (qty > 1) {
          toast.success(`Added ${qty} × ${topItem.name}`, { id: 'pos-qty-add', duration: 1500 });
        }
      }
      setSearch('');
      setTimeout(() => {
        const input = document.getElementById('menu-search-input');
        if (input && document.activeElement !== input && !hasModifiers) {
          input.focus();
        }
      }, 0);
    };
    window.addEventListener('kiwi:pos-search-enter', handleSearchEnter);
    return () => window.removeEventListener('kiwi:pos-search-enter', handleSearchEnter);
  }, [displayItems, handleActivateCard, search, setSearch]);

  // Group displayItems into category sections when on "All Items" or multi-category views (Toast POS / Square standard)
  // When an active text query is typed, keep results sorted by relevance so the #1 match is immediately at the top-left!
  const groupedDisplayItems = useMemo(() => {
    const searchStr = typeof search === 'string' ? search.trim() : '';
    const { cleanQuery } = extractDietaryFromQuery(searchStr);
    if (cleanQuery) {
      return [{ category: { id: 'search-results', name: 'Top Matches' }, index: 0, items: displayItems }];
    }

    const isMultiCategory = activeCat === 'all' || activeCat === 'deals' || Boolean(searchStr);
    if (!isMultiCategory) {
      return [{ category: null, index: -1, items: displayItems }];
    }

    const categoryMap = new Map();
    categories.forEach((cat, idx) => {
      categoryMap.set(cat.id, {
        category: cat,
        index: idx,
        items: [],
      });
    });

    const otherGroup = {
      category: { id: 'other', name: 'Other Items' },
      index: categories.length,
      items: [],
    };

    displayItems.forEach(item => {
      const catId = item.categoryId || item.categoryName;
      if (categoryMap.has(catId)) {
        categoryMap.get(catId).items.push(item);
      } else {
        otherGroup.items.push(item);
      }
    });

    const groups = [];
    categoryMap.forEach(group => {
      if (group.items.length > 0) {
        groups.push(group);
      }
    });
    if (otherGroup.items.length > 0) {
      groups.push(otherGroup);
    }

    return groups.length > 0 ? groups : [{ category: null, index: -1, items: displayItems }];
  }, [categories, displayItems, activeCat, search]);

  // Pre-compute category & card metadata once per menu/currency/offers update (O(1) lookup per card)
  const itemCardMetaById = useMemo(() => {
    const catById = new Map();
    categories.forEach((c, idx) => {
      const colors = getCategoryChromaticColors(c, idx);
      catById.set(c.id, { cat: c, idx, colors });
      if (c.name) catById.set(c.name, { cat: c, idx, colors });
    });

    const meta = new Map();
    categories.forEach((c, cIdx) => {
      (c.items ?? []).forEach(item => {
        const key = item.categoryId || item.categoryName || c.id;
        const catInfo = catById.get(key) || { cat: c, idx: cIdx, colors: getCategoryChromaticColors(c, cIdx) };
        const hasModifiers = Boolean(item.modifierGroups && item.modifierGroups.length > 0);
        const isVegItem = checkIsVegItem(item);
        const formattedPrice = getDisplayPrice(item, currency);
        const isBogoItem = Boolean(
          item.isBogo ||
          (Array.isArray(item.tags) && item.tags.some(t => String(t).toLowerCase() === 'bogo')) ||
          item.name?.toLowerCase().includes('bogo')
        );
        let matchedOffer = null;
        if (!isBogoItem && activeOffers.length > 0) {
          const catStr = (item.categoryName || c.name || item.categoryId || c.id || '').toLowerCase();
          matchedOffer = activeOffers.find(off => {
            if (off.type === 'bogo') {
              return (off.categoryFilter || []).some(f => catStr.includes(f.toLowerCase()));
            }
            if (off.type === 'percent_category') {
              return off.targetCategory && catStr.includes(off.targetCategory.toLowerCase());
            }
            return false;
          }) || null;
        }
        const visuals = !(item.imageUrl || item.image) ? getItemVisuals(item) : null;

        meta.set(item.id, {
          catColors: catInfo.colors,
          catName: catInfo.cat?.name || item.categoryName || c.name || '',
          hasModifiers,
          isVegItem,
          formattedPrice,
          isBogoItem,
          matchedOffer,
          visuals,
        });
      });
    });
    return meta;
  }, [categories, currency, activeOffers]);

  // Order type buttons with modern Lucide icons
  const orderTypes = [
    {
      key: 'dine-in',
      label: t('dineIn') || 'Dine In',
      description: 'Table seating & dine-in service',
      Icon: UtensilsCrossed,
      enabled: !isRetail && !isService && !isBillOnly
    },
    {
      key: 'takeaway',
      label: isRetail ? 'Purchase' : (isService ? 'Service' : (isBillOnly ? 'Counter' : (t('takeaway') || 'Takeaway'))),
      description: isRetail ? 'Standard retail counter checkout' : (isService ? 'Direct service checkout' : 'Counter pickup & parcel'),
      Icon: isRetail ? ShoppingBag : (isService ? HeartHandshake : ShoppingBag),
      enabled: true
    },
    {
      key: 'delivery',
      label: t('delivery') || 'Delivery',
      description: 'Direct phone/WhatsApp with own rider',
      Icon: Bike,
      enabled: !isRetail && !isService && !isBillOnly
    },
    {
      key: 'online',
      label: t('online') || 'Online',
      description: 'Aggregators & online platform',
      Icon: ShoppingCart,
      enabled: false
    }, // online handled separately
  ].filter(o => o.enabled);

  // Default non-food retail, service or bill-only modes to 'takeaway' (counter)
  useEffect(() => {
    if ((isRetail || isService || isBillOnly) && orderType === 'dine-in') {
      setOrderType('takeaway');
    }
  }, [isRetail, isService, isBillOnly, orderType, setOrderType]);

  const [tableSelAction, setTableSelAction] = useState('select');
  const orderActionLockRef = useRef(false);

  const handleCheckout = async () => {
    if (!items.length) return;
    if (isFloorStaff) {
      toast.error('Waiters cannot settle bills — send order to kitchen or ask Cashier');
      return;
    }
    if (isComplimentary) {
      if (orderActionLockRef.current) return;
      orderActionLockRef.current = true;
      try {
        setPaymentMethod('complimentary');
        const res = await submitOrder(restaurant, staffDoc?.id);
        if (res.ok) {
          hapticTap('success');
          toast.success('Order settled as Complimentary (NC)!', { icon: '🎁' });
          if (orderType === 'dine-in' && tableId && restaurant?.id) {
            useTableStore.getState().freeTable(restaurant.id, tableId);
          }
          clearCart();
        } else {
          toast.error(`Checkout failed: ${res.error}`);
        }
      } finally {
        orderActionLockRef.current = false;
      }
      return;
    }
    setPaymentMethod('cash');
    setShowPayment(true);
  };

  const handleSendToKitchen = async (opts = {}) => {
    if (!items.length) {
      toast.error('Cart is empty');
      return { error: 'Cart is empty' };
    }
    const effectiveTableId = opts?.tableId !== undefined ? opts.tableId : tableId;
    const effectiveTableName = opts?.tableName !== undefined ? opts.tableName : tableName;
    const skipDeliveryCheck = opts?.skipDeliveryCheck === true;
    if (orderType === 'dine-in' && !effectiveTableId && modes.includes('table')) {
      if (isEffectiveHandheld) {
        toast(isKitchenActive ? 'Please select a table to send order to kitchen' : 'Please select a table to save order');
        return { needsTable: true };
      }
      setTableSelAction(opts?.printBill ? 'kitchen-print' : 'kitchen');
      setShowTableSel(true);
      return { needsTable: true };
    }
    if (orderType === 'delivery' && (deliveryChannel || 'own') === 'own' && !skipDeliveryCheck && !deliveryInfoSkipped) {
      const activePhone = customer?.phone || customerPhone;
      const activeAddress = customer?.address || customer?.deliveryAddress;
      if (!activePhone && !activeAddress) {
        hapticTap('light');
        toast('Enter customer phone & address or tap Skip', { duration: 3500, icon: '🛵' });
        setPendingDeliveryAction(opts?.printBill ? 'kitchen-print' : 'kitchen');
        setMobileCartOpen(true);
        setShowCustomerModal(true);
        return { needsDeliveryInfo: true };
      }
    }

    if (orderActionLockRef.current) return;
    orderActionLockRef.current = true;

    let res;
    let token = modes.includes('token') ? tokenNumber : null;
    const snapItems = [...items];
    const snapTableName = effectiveTableName;
    const snapTableId = effectiveTableId;
    const snapOrderType = orderType;
    const snapDeliveryChannel = deliveryChannel || 'own';
    const snapExternalOrderId = String(externalOrderId || '').trim();
    const snapIsAggregator = snapOrderType === 'delivery' && snapDeliveryChannel !== 'own';
    const snapCustomerName = customerName || (customer?.name ?? '');
    const snapNote = note;
    const snapStaffName = staffDoc?.name || 'Waiter';
    const isEdit = Boolean(editingOrderId);
    const snapEditingOrderId = editingOrderId;
    const previousOrder = snapEditingOrderId ? (activeOrders || []).find(o => o.id === snapEditingOrderId) : null;
    const kotItems = isEdit ? computeDeltaKotItems(snapItems, previousOrder?.items) : computeDeltaKotItems(snapItems, null);
    const shouldPrintCustomerBill = opts?.printBill === true;
    const snapCashierName = staffDoc?.name || 'Cashier';
    const snapTaxInfo = taxInfo;
    const storeState = shouldPrintCustomerBill ? useOrderStore.getState() : null;
    const giftCardState = shouldPrintCustomerBill ? useGiftCardStore.getState() : null;
    const snapBillOrder = shouldPrintCustomerBill ? {
      id: snapEditingOrderId || 'PRE-BILL',
      type: snapIsAggregator ? 'online' : snapOrderType,
      ...(snapIsAggregator ? { source: snapDeliveryChannel, externalOrderId: snapExternalOrderId || null } : {}),
      tableName: snapTableName,
      token: modes.includes('token') ? token : null,
      customerName: snapCustomerName,
      customerPhone,
      customerGstin: customerGstin || customer?.gstin || '',
      subtotal,
      discount,
      discountType,
      discountAmount,
      appliedOffer: storeState?.appliedOffer ?? null,
      promoDiscount: storeState?.getPromoDiscountAmount ? storeState.getPromoDiscountAmount() : 0,
      pointsDiscount: storeState?.getPointsDiscountAmount ? storeState.getPointsDiscountAmount() : 0,
      serviceChargeAmount: storeState?.getServiceChargeAmount ? storeState.getServiceChargeAmount(restaurant) : 0,
      packagingAmount,
      roundOffAmount,
      giftCardCode: giftCardState?.giftCardCode ?? null,
      giftCardDeduction: giftCardState?.giftCardDeduction ?? 0,
      total,
      paymentMethod: 'UNPAID',
      currency,
      note: snapNote,
    } : null;

    try {
      if (modes.includes('token') && (orderType === 'takeaway' || orderType === 'delivery' || orderType === 'dine-in') && !token) {
        token = await issueToken(restaurant.id);
        setToken(token);
      }

      setPaymentMethod('unpaid');
      res = await submitOrder(restaurant, staffDoc?.id, { optimistic: true, billPrinted: shouldPrintCustomerBill });
    } finally {
      orderActionLockRef.current = false;
    }
    if (!res.ok) {
      toast.error(res.error || (isKitchenActive ? 'Failed to send to kitchen' : 'Failed to save order'));
      return { error: res.error };
    }

    const kotKitchenItems = kotItems.filter(i => !i.skipKitchen);
    if (res.isOffline) {
      toast.success(modes.includes('token') && (res.token || token) ? `Order buffered offline (#${res.token || token})` : `Order buffered offline`, { id: 'pos-action', duration: 3500 });
    } else if (!isKitchenActive || kotKitchenItems.length === 0) {
      toast.success(
        shouldPrintCustomerBill
          ? (isEdit ? 'Order updated & bill printed' : 'Order saved & bill printed')
          : (isEdit
            ? 'Order updated'
            : (snapTableName
              ? `Saved to Table ${snapTableName}${kotItems.length > 0 && kotKitchenItems.length === 0 ? ' (Counter · No KOT)' : ''}`
              : 'Order saved')),
        { id: 'pos-action' }
      );
    } else {
      toast.success(
        shouldPrintCustomerBill
          ? (isEdit ? 'Order updated & bill printed' : 'KOT sent & bill printed')
          : (isEdit ? 'Order updated in kitchen' : 'Order sent to kitchen'),
        { id: 'pos-action' }
      );
    }

    // Print kitchen tickets (KOT) immediately on next tick when not in display-only (KDS paperless) mode
    // For running order edits, print only newly added / increased items as ADD-ON KOT
    const shouldPrintKot = snapOrderType === 'dine-in'
      ? (kitchenConfig?.autoPrintOnDineIn !== false)
      : (kitchenConfig?.autoPrintOnTakeaway !== false);

    const willAttemptKotPrint = kitchenMode !== 'display_only' && kitchenMode !== 'disabled' && shouldPrintKot && kotItems.length > 0;
    if (willAttemptKotPrint) {
      printKitchenTickets({
        restaurant,
        order: {
          id: res.orderId || snapEditingOrderId,
          type: snapIsAggregator ? 'online' : snapOrderType,
          ...(snapIsAggregator ? { source: snapDeliveryChannel, externalOrderId: snapExternalOrderId || null } : {}),
          tableName: snapTableName,
          tableId: snapTableId,
          token: modes.includes('token') ? (res.token || token) : null,
          isOffline: Boolean(res.isOffline),
          customerName: snapCustomerName,
          note: snapNote,
        },
        items: kotItems,
        staffName: snapStaffName,
        ticketTitle: isEdit ? 'ADD-ON KOT' : undefined,
      });
    }
    if (shouldPrintCustomerBill && snapBillOrder) {
      const printedOrderId = res.orderId || snapEditingOrderId;
      if (printedOrderId) {
        markBillPrinted(restaurant.id, printedOrderId, snapCashierName);
      }
      const dispatchBill = () => {
        printReceipt({
          restaurant,
          order: {
            ...snapBillOrder,
            id: printedOrderId,
            token: modes.includes('token') ? (res.token || token) : snapBillOrder.token,
          },
          items: snapItems,
          taxInfo: snapTaxInfo,
          staffName: snapCashierName,
          isManual: true,
        });
      };
      // Stagger slightly when a KOT print dialog just opened so browsers don't drop the 2nd dialog
      if (willAttemptKotPrint) {
        setTimeout(dispatchBill, 700);
      } else {
        dispatchBill();
      }
    }
    if (modes.includes('token') && (token || res.token)) {
      const tokenDelay = (willAttemptKotPrint ? 700 : 0) + (shouldPrintCustomerBill && snapBillOrder ? 700 : 0);
      setTimeout(() => {
        printTokenTicket({ token: res.token || token, orderType: snapOrderType, customerName: snapCustomerName, restaurant, isOffline: Boolean(res.isOffline) });
      }, tokenDelay);
    }

    const afterSendBehavior = restaurant?.afterSendBehavior || 'stay';
    if (afterSendBehavior === 'tables' && !isBillOnly && (snapOrderType === 'dine-in' || restaurant?.features?.table || modes.includes('table'))) {
      navigate('/tables');
    } else if (afterSendBehavior === 'new_order') {
      clearCart();
      setSearch('');
    }
  };

  const handlePrintPreBill = async () => {
    if (!items.length) return;
    const storeState = useOrderStore.getState();
    const { giftCardCode, giftCardDeduction } = useGiftCardStore.getState();
    const printOrder = {
      id: editingOrderId || 'PRE-BILL',
      type: orderType,
      tableName,
      token: modes.includes('token') ? tokenNumber : null,
      customerName,
      customerPhone,
      customerGstin: customerGstin || customer?.gstin || '',
      subtotal,
      discount,
      discountType,
      discountAmount,
      appliedOffer: storeState.appliedOffer ?? null,
      promoDiscount: storeState.promoDiscount ?? 0,
      pointsDiscount: storeState.pointsDiscount ?? 0,
      serviceChargeAmount: storeState.serviceChargeAmount ?? 0,
      packagingAmount,
      roundOffAmount,
      giftCardCode,
      giftCardDeduction,
      total,
      paymentMethod: 'UNPAID',
      currency,
      note,
    };
    printReceipt({
      restaurant,
      order: printOrder,
      items,
      taxInfo,
      staffName: staffDoc?.name || 'Cashier',
      isManual: true
    });
    if (editingOrderId) {
      await markBillPrinted(restaurant.id, editingOrderId, staffDoc?.name || 'Cashier');
    }
    toast.success(`Bill printed${tableName ? ` · Table ${tableName}` : ''}`, { id: 'pos-action' });
  };

  const handleReleaseTable = async () => {
    if (!tableId) return;
    const targetTableId = tableId;
    const targetTableName = tableName;
    const linkedOrderId = editingOrderId;
    const linkedOrder = linkedOrderId
      ? (useOrderStore.getState().activeOrders || []).find(o => o.id === linkedOrderId)
      : null;
    const isLinkedPaid = Boolean(
      linkedOrder && (
        linkedOrder.paid === true ||
        (linkedOrder.paid !== false && linkedOrder.paymentMethod && linkedOrder.paymentMethod !== 'unpaid')
      )
    );
    toast((toastItem) => (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '220px' }}>
        <span style={{ fontWeight: 600, fontSize: '13px' }}>Release Table {targetTableName}?</span>
        <span style={{ fontSize: '12px', color: 'var(--color-label-secondary)' }}>
          {linkedOrderId
            ? (isLinkedPaid
              ? 'This will close the paid order, mark the table free, and clear your cart.'
              : 'This will cancel the unpaid active order, mark the table free, and clear your cart.')
            : 'This will mark the table as free and clear your cart.'}
        </span>
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '6px' }}>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => toast.dismiss(toastItem.id)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger btn-xs"
            onClick={async () => {
              toast.dismiss(toastItem.id);
              try {
                if (linkedOrderId) {
                  if (isLinkedPaid) {
                    await useOrderStore.getState().updateOrderStatus(restaurant.id, linkedOrderId, 'billed');
                  } else {
                    await useOrderStore.getState().updateOrderStatus(restaurant.id, linkedOrderId, 'cancelled', {
                      cancelReason: 'Released from POS'
                    });
                  }
                }
                await useTableStore.getState().freeTable(restaurant.id, targetTableId, linkedOrderId || null);
                clearCart();
                toast.success(`Table ${targetTableName} is now free.`);
              } catch (e) {
                toast.error('Failed to release table: ' + e.message);
              }
            }}
          >
            Confirm Release
          </button>
        </div>
      </div>
    ), { duration: 6000 });
  };

  const getCartSplitState = (dueAmount) => {
    const due = Math.max(0, Math.round((Number(dueAmount) || 0) * 100) / 100);
    const cashVal = Math.max(0, Math.round((parseFloat(cartSplitCash) || 0) * 100) / 100);
    const upiVal = Math.max(0, Math.round((parseFloat(cartSplitUpi) || 0) * 100) / 100);
    const cardVal = Math.max(0, Math.round((parseFloat(cartSplitCard) || 0) * 100) / 100);
    const mixedSum = Math.round((cashVal + upiVal + cardVal) * 100) / 100;
    const mixedRemaining = Math.round((due - mixedSum) * 100) / 100;
    const mixedLegs = [
      { method: 'cash', amount: cashVal },
      { method: 'upi', amount: upiVal },
      { method: 'card', amount: cardVal },
    ].filter(l => l.amount > 0);
    const mixedReady = due > 0 && Math.abs(mixedRemaining) < 0.01 && mixedLegs.length >= 1;

    const equalShares = Array.from({ length: cartEqualCount }, (_, idx) => {
      const base = Math.floor((due / cartEqualCount) * 100) / 100;
      const amt = idx === cartEqualCount - 1
        ? Math.round((due - base * (cartEqualCount - 1)) * 100) / 100
        : base;
      return {
        guest: idx + 1,
        method: cartEqualMethods[idx] || 'cash',
        amount: amt,
      };
    });
    const equalLegs = equalShares.filter(s => s.amount > 0).map(s => ({ method: s.method, amount: s.amount }));
    const equalReady = due > 0 && equalLegs.length >= 2;

    return {
      due,
      cashVal,
      upiVal,
      cardVal,
      mixedSum,
      mixedRemaining,
      mixedLegs,
      mixedReady,
      equalShares,
      equalLegs,
      equalReady,
      activeLegs: cartSplitSubMode === 'equal' ? equalLegs : mixedLegs,
      isReady: cartSplitSubMode === 'equal' ? equalReady : mixedReady,
    };
  };

  const handleQuickSettleWithMethod = async (method = 'cash', opts = {}) => {
    if (!items.length) return;
    if (isFloorStaff) {
      toast.error('Waiters cannot settle bills — send order to kitchen or ask Cashier');
      return;
    }
    hapticTap('medium');
    if (isComplimentary) {
      await handleCheckout({ skipDeliveryCheck: true });
      return;
    }
    const targetMethod = method || 'cash';
    const shouldPrint = typeof opts.shouldPrintReceipt === 'boolean' ? opts.shouldPrintReceipt : autoPrintOnPay;
    // Smart by order type: Dine-In Pay/Pay & Print settles & closes (skip kitchen; use KOT buttons to cook);
    // Takeaway & Delivery follow pay-first flow and send to kitchen.
    const shouldSendToKitchen = typeof opts.sendToKitchen === 'boolean'
      ? opts.sendToKitchen
      : orderType !== 'dine-in';
    if (targetMethod === 'split') {
      const splitState = getCartSplitState(settledTotal > 0 ? remainingTotal : total);
      if (!splitState.isReady) {
        setQuickPayMethod('split');
        setActiveAddon('split');
        toast('Enter split amounts matching bill total', { id: 'pos-split-warn' });
        return;
      }
      setPaymentMethod('split');
      useOrderStore.setState({ paymentMethod: 'split', splitPayments: splitState.activeLegs });
      await handlePaymentConfirm({ shouldPrintReceipt: shouldPrint, sendToKitchen: shouldSendToKitchen });
      resetInlineCheckoutTools();
      return;
    }
    setPaymentMethod(targetMethod);
    useOrderStore.setState({ paymentMethod: targetMethod, splitPayments: [] });
    await handlePaymentConfirm({ shouldPrintReceipt: shouldPrint, sendToKitchen: shouldSendToKitchen });
    resetInlineCheckoutTools();
  };

  const handleQuickTakeawayCashAndPrint = async () => {
    await handleQuickSettleWithMethod('cash');
  };

  const restorePaymentOrigin = () => {
    if (!paymentReturnContext) return;
    const ctx = paymentReturnContext;
    setPaymentReturnContext(null);
    if (ctx.returnTo && ctx.returnTo !== '/pos' && ctx.returnTo !== 'orders') {
      navigate(ctx.returnTo);
      if (ctx.returnToOrders) {
        setTimeout(() => window.dispatchEvent(new CustomEvent('kiwi:open-active-orders', { detail: {} })), 80);
      }
    } else if (ctx.returnToOrders || ctx.returnTo === 'orders') {
      window.dispatchEvent(new CustomEvent('kiwi:open-active-orders', { detail: {} }));
    }
  };

  const handleClosePaymentModal = () => {
    setShowPayment(false);
    restorePaymentOrigin();
  };

  const handlePaymentConfirm = async (options = {}) => {
    if (orderActionLockRef.current) return;
    orderActionLockRef.current = true;
    // Instant-close modal for 0ms cashier latency
    setShowPayment(false);
    const toastId = toast.loading('Completing payment & placing order...', { duration: 4000 });

    try {
      // Check if pre-bill was already printed before submitOrder clears cart
      const wasBillAlreadyPrinted = Boolean(billPrinted);
      const shouldPrintReceipt = options?.shouldPrintReceipt ?? (!wasBillAlreadyPrinted);
      const shouldSendToKitchen = options?.sendToKitchen !== false;

      // If QSR mode — issue token (if not already set)
      let token = modes.includes('token') ? tokenNumber : null;
      if (modes.includes('token') && (orderType === 'takeaway' || orderType === 'delivery' || orderType === 'dine-in') && !token) {
        token = await issueToken(restaurant.id);
        setToken(token);
      }

      // Snapshot all cart and payment parameters BEFORE submitOrder clears state
      const snapItems = [...items];
      const isEdit = Boolean(editingOrderId);
      const previousOrder = editingOrderId ? (activeOrders || []).find(o => o.id === editingOrderId) : null;
      const kotItems = isEdit ? computeDeltaKotItems(snapItems, previousOrder?.items) : computeDeltaKotItems(snapItems, null);
      const snapOrderType = orderType;
      const snapDeliveryChannel = deliveryChannel || 'own';
      const snapExternalOrderId = String(externalOrderId || '').trim();
      const snapIsAggregator = snapOrderType === 'delivery' && snapDeliveryChannel !== 'own';
      const snapTableName = tableName;
      const snapCustomerName = customerName || (customer?.name ?? '');
      const snapCustomerPhone = customerPhone || (customer?.phone ?? '');
      const snapCustomerGstin = customerGstin || (customer?.gstin ?? '');
      const snapSubtotal = subtotal;
      const snapDiscount = discount;
      const snapDiscountType = discountType;
      const snapDiscountAmount = discountAmount;
      const snapPackagingAmount = packagingAmount;
      const snapRoundOffAmount = roundOffAmount;
      const snapTotal = total;
      const rawMethod = useOrderStore.getState().paymentMethod;
      const safePaymentMethod = (!rawMethod || String(rawMethod).toLowerCase().includes('unpaid')) ? 'cash' : rawMethod;
      if (safePaymentMethod !== rawMethod) {
        useOrderStore.getState().setPaymentMethod(safePaymentMethod);
      }
      const snapPaymentMethod = safePaymentMethod;
      const snapOrderState = useOrderStore.getState();
      const snapSplitPayments = snapOrderState.splitPayments ?? [];
      const snapTipAmount = snapOrderState.tipAmount ?? 0;
      const snapAppliedOffer = snapOrderState.appliedOffer ?? null;
      const snapPromoDiscount = snapOrderState.getPromoDiscountAmount ? snapOrderState.getPromoDiscountAmount() : 0;
      const snapPointsDiscount = snapOrderState.getPointsDiscountAmount ? snapOrderState.getPointsDiscountAmount() : 0;
      const snapServiceCharge = snapOrderState.getServiceChargeAmount ? snapOrderState.getServiceChargeAmount(restaurant) : 0;
      const snapTaxInfo = taxInfo;
      const snapStaffName = staffDoc?.name || 'Cashier';
      const snapNote = note;
      const { giftCardCode, giftCardDeduction } = useGiftCardStore.getState();

      const res = await submitOrder(restaurant, staffDoc?.id, { optimistic: true, skipKitchen: !shouldSendToKitchen, billPrinted: shouldPrintReceipt });
      if (!res.ok) {
        toast.error(res.error || 'Failed to place order', { id: toastId });
        return;
      }

      if (res.isSandbox) {
        toast.success('Sandbox: order saved locally only', { id: toastId });
      } else if (res.isOffline) {
        toast.success(modes.includes('token') && (res.token || token) ? `Payment buffered offline (#${res.token || token})! Tickets printing...` : `Payment buffered offline! Tickets printing...`, { id: toastId, duration: 4500 });
      } else if (snapPaymentMethod === 'khata') {
        toast.success(`Added to Khata (${snapCustomerName || snapCustomerPhone || 'Customer'})`, { id: toastId, icon: '📒' });
      } else if (isOnlineAggregatorMethod(snapPaymentMethod)) {
        const aggLabel = PLATFORM_META[snapPaymentMethod]?.name || snapPaymentMethod.toUpperCase();
        toast.success(
          `${aggLabel}${snapExternalOrderId ? ` #${snapExternalOrderId}` : ''} logged & sent to kitchen!`,
          { id: toastId, icon: PLATFORM_META[snapPaymentMethod]?.emoji || '🛵' }
        );
      } else {
        toast.success('Payment completed & order placed!', { id: toastId });
      }

      // Automated WhatsApp Digital Receipt (Meta Cloud API — skipped in Sandbox)
      const waConfig = restaurant?.whatsapp || restaurant?.settings?.whatsapp;
      const isWaActive = waConfig?.enabled === true || (waConfig?.enabled !== false && Boolean(waConfig?.phoneNumberId && waConfig?.accessToken));
      if (!res.isSandbox && snapCustomerPhone && isWaActive) {
        sendWhatsAppReceipt({
          restaurant,
          orderId: res.orderId,
          customerName: snapCustomerName,
          customerPhone: snapCustomerPhone,
          items: snapItems,
          total: snapTotal,
          currency,
          paymentMethod: snapPaymentMethod,
          token: modes.includes('token') ? (res.token || token) : null,
        }).then(waRes => {
          if (waRes.ok) {
            toast.success(`WhatsApp receipt sent to +${waRes.phone}`, { icon: '📲', duration: 3000 });
          } else {
            console.warn('[POS] Auto WhatsApp receipt failed:', waRes.error);
            toast.error(`WhatsApp receipt: ${waRes.error}`, { icon: '⚠️', duration: 4000 });
          }
        }).catch(err => {
          console.warn('[POS] WhatsApp send error:', err);
          toast.error(`WhatsApp error: ${err.message}`, { duration: 4000 });
        });
      }

      const printOrder = {
        id: res.orderId,
        type: snapIsAggregator ? 'online' : snapOrderType,
        ...(snapIsAggregator ? { source: snapDeliveryChannel, externalOrderId: snapExternalOrderId || null } : {}),
        tableName: snapTableName,
        token: modes.includes('token') ? (res.token || token) : null,
        isOffline: Boolean(res.isOffline),
        isSandbox: Boolean(res.isSandbox),
        customerName: snapCustomerName,
        customerPhone: snapCustomerPhone,
        customerGstin: snapCustomerGstin,
        subtotal: snapSubtotal,
        discount: snapDiscount,
        discountType: snapDiscountType,
        discountAmount: snapDiscountAmount,
        appliedOffer: snapAppliedOffer,
        promoDiscount: snapPromoDiscount,
        pointsDiscount: snapPointsDiscount,
        serviceChargeAmount: snapServiceCharge,
        packagingAmount: snapPackagingAmount,
        roundOffAmount: snapRoundOffAmount,
        total: snapTotal,
        paymentMethod: snapPaymentMethod,
        splitPayments: snapSplitPayments,
        giftCardCode,
        giftCardDeduction,
        tipAmount: snapTipAmount,
        currency,
        note: snapNote,
      };

      // Print tickets in background without blocking POS interface
      // (billPrinted is already written inside submitOrder when shouldPrintReceipt is true)
      setTimeout(() => {
        if (shouldPrintReceipt) {
          printReceipt({
            restaurant,
            order: printOrder,
            items: snapItems,
            taxInfo: snapTaxInfo,
            staffName: snapStaffName,
            isManual: options?.shouldPrintReceipt === true,
          });
        }

        const shouldPrintKot = snapOrderType === 'dine-in'
          ? (kitchenConfig?.autoPrintOnDineIn !== false)
          : (kitchenConfig?.autoPrintOnTakeaway !== false || Boolean(kitchenConfig?.autoPrintOnQuickPay));

        if (shouldSendToKitchen && kitchenMode !== 'display_only' && kitchenMode !== 'disabled' && shouldPrintKot && kotItems.length > 0) {
          printKitchenTickets({
            restaurant,
            order: printOrder,
            items: kotItems,
            staffName: snapStaffName,
            ticketTitle: isEdit ? 'ADD-ON KOT' : undefined,
          });
        }

        const issuedToken = res.token || token;
        if (modes.includes('token') && issuedToken) {
          printTokenTicket({ token: issuedToken, orderType: snapOrderType, customerName: snapCustomerName, restaurant, isOffline: Boolean(res.isOffline), isSandbox: Boolean(res.isSandbox) });
        }
      }, 50);

      restorePaymentOrigin();
      resetInlineCheckoutTools();
    } catch (err) {
      toast.error(err.message || 'Error processing payment', { id: toastId });
    } finally {
      orderActionLockRef.current = false;
    }
  };

  // Counter Speed Hotkeys: F2 Cash, F3 UPI QR, F4 Fire KOT, F8 Pre-Bill, F9 Orders, Alt+Z/S Delivery Channel
  useEffect(() => {
    const handleFunctionHotkeys = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !isTyping) {
        const k = e.key.toLowerCase();
        if (k === 'z' && deliveryChannelOptions.some(o => o.key === 'zomato')) {
          e.preventDefault();
          selectDeliveryChannel('zomato');
          return;
        }
        if (k === 's' && deliveryChannelOptions.some(o => o.key === 'swiggy')) {
          e.preventDefault();
          selectDeliveryChannel('swiggy');
          return;
        }
        if (k === 'o' && orderType === 'delivery') {
          e.preventDefault();
          selectDeliveryChannel('own');
          return;
        }
      }
      if (!['F2', 'F3', 'F4', 'F8', 'F9'].includes(e.key)) return;
      if (showPayment || showCustomerModal || showVoidModal || activeModifierItem || showSplitBillModal || showTableSel) return;
      e.preventDefault();
      if (e.key === 'F9') {
        openActiveOrdersModal('all');
        return;
      }
      if (!items.length) {
        toast('Add items to cart first', { id: 'pos-hotkey-empty', duration: 1500 });
        return;
      }
      if (e.key === 'F2') {
        if (isFloorStaff) return;
        setPaymentMethod('cash');
        handleCheckout();
      } else if (e.key === 'F3') {
        if (isFloorStaff) return;
        setPaymentMethod('upi');
        useOrderStore.setState({ paymentMethod: 'upi' });
        setShowPayment(true);
      } else if (e.key === 'F4') {
        if (isKitchenActive || isFloorStaff) handleSendToKitchen();
        else handleCheckout();
      } else if (e.key === 'F8') {
        handlePrintPreBill();
      }
    };
    window.addEventListener('keydown', handleFunctionHotkeys);
    return () => window.removeEventListener('keydown', handleFunctionHotkeys);
  });

  const renderAggregatorSettleButtons = () => {
    const pName = activePlatformMeta?.name || deliveryChannel;
    return (
      <>
        <button
          type="button"
          id="checkout-btn"
          className="cart-checkout-btn"
          onClick={() => handleQuickSettleWithMethod(deliveryChannel, { shouldPrintReceipt: false })}
          disabled={!items.length}
          style={{
            minWidth: 0,
            height: 58,
            borderRadius: 0,
            opacity: items.length ? 1 : 0.4,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: 1.08,
            padding: '0 8px',
            cursor: items.length ? 'pointer' : 'not-allowed',
            background: activePlatformMeta?.color || 'var(--pay)',
            color: '#ffffff',
            border: 'none',
            touchAction: 'manipulation'
          }}
          title={`Log ${pName} order & print KOT only`}
        >
          <span style={{ fontSize: 'clamp(11.5px, 2.7vw, 13px)', fontWeight: 800, whiteSpace: 'nowrap' }}>
            Log {pName}
          </span>
          <span style={{ fontSize: 9.5, fontWeight: 700, opacity: 0.9, letterSpacing: '0.03em' }}>
            {isKitchenActive ? 'KOT ONLY' : 'NO BILL'}
          </span>
        </button>
        <button
          type="button"
          id="checkout-print-btn"
          className="btn btn-secondary"
          onClick={() => handleQuickSettleWithMethod(deliveryChannel, { shouldPrintReceipt: true })}
          disabled={!items.length}
          style={{
            minWidth: 0,
            height: 58,
            borderRadius: 0,
            opacity: items.length ? 1 : 0.4,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 6px',
            fontSize: 'clamp(11px, 2.5vw, 12.5px)',
            fontWeight: 750,
            whiteSpace: 'nowrap',
            touchAction: 'manipulation'
          }}
          title={`Log ${pName} order, print KOT & print customer bill`}
        >
          Log + Bill
        </button>
      </>
    );
  };

  const handleOrderTypeChange = (newType) => {
    if (editingOrderId && orderType !== newType) {
      toast('Order type is locked for this active ticket — settle or clear it first to switch.', {
        icon: 'ℹ️',
        id: 'order-type-locked',
        duration: 3500
      });
      return;
    }
    hapticTap('light');
    setOrderType(newType);
    setDeliveryInfoSkipped(false);
    if (newType === 'delivery' || newType === 'takeaway') {
      setTable(null, null);
    }
  };

  if (checkingShift) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', flexDirection: 'column', gap: '12px' }}>
        <div className="skeleton" style={{ width: 48, height: 48, borderRadius: '50%' }} />
        <div style={{ color: 'var(--color-label-secondary)' }}>Verifying cash till status...</div>
      </div>
    );
  }

  const isAdmin = ['admin', 'super_admin', 'owner'].includes(staffDoc?.role);

  // If no active shift, overlay a starting float modal (waiters/floor staff take KOTs without opening a cash drawer)
  if (!activeShift && !adminBypassShift && !isFloorStaff && !zReportToShow) {
    return (
      <div style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'var(--scrim, rgba(15, 23, 42, 0.55))',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}>
        <div style={{
          background: 'var(--color-bg)',
          borderRadius: 'var(--radius-xl)',
          padding: 'var(--space-6)',
          maxWidth: '450px',
          width: '100%',
          boxShadow: 'var(--shadow-lg)',
          border: '1px solid var(--color-separator-opaque)'
        }}>
          <h2 style={{ fontSize: 'var(--text-title2)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-2)', color: 'var(--color-label)' }}>
            Cash Till Shift Lock
          </h2>
          <p style={{ color: 'var(--color-label-secondary)', fontSize: 'var(--text-footnote)', marginBottom: 'var(--space-4)' }}>
            To begin processing orders, checkouts, and payments, you must open a new till shift and declare the starting cash float.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-5)' }}>
            <div>
              <label style={{ display: 'block', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-bold)', color: 'var(--color-label-secondary)', marginBottom: 'var(--space-1)' }}>
                Opened By
              </label>
              <div style={{ padding: '8px 12px', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-md)', color: 'var(--color-label)', fontSize: 'var(--text-body)' }}>
                {staffDoc?.name || 'Cashier'} ({staffDoc?.role || 'Staff'})
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-bold)', color: 'var(--color-label-secondary)', marginBottom: 'var(--space-1)' }}>
                Starting Float ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                className="form-input"
                placeholder="0.00"
                value={openFloatCash}
                onChange={e => setOpenFloatCash(e.target.value)}
                style={{ fontSize: 'var(--text-title3)', padding: 'var(--space-3)', textAlign: 'center', fontWeight: 'var(--weight-bold)' }}
                autoFocus
              />
            </div>
            {(() => {
              const prevFloat = getLastKeptFloat(restaurant?.id);
              const presets = [0, 1000, 2000, 5000];
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                  {prevFloat > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setOpenFloatCash(String(prevFloat))}
                      style={{
                        width: '100%',
                        justifyContent: 'center',
                        fontSize: 12,
                        fontWeight: 700,
                        background: 'rgba(22, 163, 74, 0.1)',
                        borderColor: 'rgba(22, 163, 74, 0.35)',
                        color: 'var(--pay, #15803d)'
                      }}
                    >
                      Last shift left {formatCurrency(prevFloat, currency)} (Tap to use)
                    </button>
                  )}
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'center', flexWrap: 'wrap' }}>
                    {presets.map(amt => (
                      <button
                        key={amt}
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => setOpenFloatCash(String(amt))}
                        style={{
                          border: '1px solid var(--color-separator)',
                          borderRadius: 8,
                          padding: '4px 10px',
                          fontSize: 11.5,
                          fontWeight: 600
                        }}
                      >
                        {amt === 0 ? 'Empty (0)' : formatCurrency(amt, currency)}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>

          {openShiftError && (
            <div style={{
              background: 'var(--color-red-light)',
              border: '1px solid var(--color-red)',
              color: 'var(--color-red)',
              padding: 'var(--space-3)',
              borderRadius: 'var(--radius-md)',
              fontSize: 'var(--text-footnote)',
              marginBottom: 'var(--space-4)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '8px',
              textAlign: 'left',
              lineHeight: '1.4'
            }}>
              <AlertTriangle size={16} style={{ marginTop: '2px', flexShrink: 0 }} />
              <div>
                <div style={{ fontWeight: 'var(--weight-bold)' }}>Failed to open shift:</div>
                <div style={{ opacity: 0.9, wordBreak: 'break-word', marginTop: '2px' }}>{openShiftError}</div>
              </div>
            </div>
          )}

          <button
            className="btn btn-primary"
            onClick={handleOpenShiftSubmit}
            disabled={openingShift}
            style={{ width: '100%', height: 48, fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-bold)', opacity: openingShift ? 0.7 : 1 }}
          >
            {openingShift ? 'Opening...' : 'Open Shift & Unlock POS'}
          </button>
          <button
            className="btn btn-secondary"
            onClick={async () => {
              setAdminBypassShift(false);
              const { signOut } = useAuthStore.getState();
              await signOut();
            }}
            style={{ width: '100%', height: 40, marginTop: 'var(--space-2)', fontSize: 'var(--text-footnote)' }}
          >
            Exit to Login
          </button>
          {isAdmin && (
            <button
              className="btn btn-ghost"
              onClick={() => setAdminBypassShift(true)}
              style={{ width: '100%', height: 40, marginTop: 'var(--space-1)', fontSize: 'var(--text-footnote)', color: 'var(--color-label-secondary)' }}
            >
              Skip (Admin)
            </button>
          )}
        </div>
      </div>
    );
  }

  if (isEffectiveHandheld) {
    return (
      <Suspense fallback={null}>
        <MobileWaiterHandheld
          restaurant={restaurant}
          currency={currency}
          menuItems={allMenuItems}
          categories={categories}
          tableOrders={tableOrders}
          staffName={staffDoc?.name || 'Server'}
          isFloorStaff={isFloorStaff}
          isKitchenActive={isKitchenActive}
          onCloseHandheld={handleCloseHandheld}
          onSendToKitchen={handleSendToKitchen}
          onPrintPreBill={handlePrintPreBill}
          onOpenSplitModal={() => {
            if (isFloorStaff) {
              toast.error('Waiters cannot split bills — ask a Cashier');
              return;
            }
            setShowSplitBillModal(true);
          }}
          onOpenPayment={(opts = {}) => {
            if (isFloorStaff) {
              toast.error('Waiters cannot settle bills — send order to kitchen or ask Cashier');
              return;
            }
            if (opts?.defaultMethod) setPaymentMethod(opts.defaultMethod);
            setShowPayment(true);
          }}
        />

        {showPayment && (
          <PaymentModal
            total={total}
            currency={currency}
            onConfirm={handlePaymentConfirm}
            onClose={handleClosePaymentModal}
            isExistingOrder={Boolean(editingOrderId)}
            kitchenEnabled={kitchenMode !== 'disabled' && !hasNoKitchen}
            onOpenSplitManager={() => {
              setShowPayment(false);
              setShowSplitBillModal(true);
            }}
          />
        )}
        {showSplitBillModal && (
          <SplitBillModal
            isOpen={showSplitBillModal}
            onClose={() => setShowSplitBillModal(false)}
            items={items}
            tableName={tableName}
            tableId={tableId}
            restaurant={restaurant}
            currency={currency}
            orderDiscount={discount}
            orderDiscountType={discountType}
            editingOrderId={editingOrderId}
            settledChecks={settledChecks}
            onSettleCheck={async (check, method, details) => {
              await settleSubCheck(restaurant, check, method, details);
            }}
            onSettleMixedPayment={async (splitLegs) => {
              useOrderStore.setState({
                paymentMethod: 'split',
                splitPayments: splitLegs,
              });
              setShowSplitBillModal(false);
              await handlePaymentConfirm({ shouldPrintReceipt: true });
            }}
            onCompleteOrder={async () => {
              setShowSplitBillModal(false);
              if (tableId) {
                useTableStore.getState().setTableStatus(restaurant?.id, tableId, 'free', null);
              }
              clearCart();
            }}
          />
        )}
      </Suspense>
    );
  }

  return (
    <>
      <div className={`pos-layout ${isModernGrid ? 'is-modern-grid' : ''}`}>
        {/* ── Menu Panel ─────────────────────────────── */}
        <div className={`pos-menu-panel ${isBistro ? 'categories-left' : ''}`}>

          {/* ── Category Chips Bar (Hidden on Category Cards Overview) ─────────── */}
          {!isShowingCategoryCards && (
            <div className="pos-category-bar" role="tablist" aria-label="Menu Categories">
              {/* Pinned Quick Operations (Hidden in Modern Grid & Category First since TopBar already has Floor Map, Orders & All Categories) */}
              {!isModernGrid && !isCategoryFirst && (
                <div className="pos-category-bar-pinned">
                {/* Tables Pill (opens Table Picker in-place; Floor Map is 1 tap inside) */}
                {(restaurant?.features?.table || modes.includes('table')) && !isBillOnly && (
                  <button
                    type="button"
                    className="pos-op-card pos-op-card--tables"
                    id="pos-pinned-tables-btn"
                    onClick={() => {
                      hapticTap('light');
                      setTableSelAction('assign');
                      setShowTableSel(true);
                    }}
                    title="Select or Switch Table"
                  >
                    <Armchair size={15} className="pos-op-pill-icon" />
                    <span className="pos-op-pill-title">
                      {tableName ? `Table ${tableName}` : 'Tables'}
                    </span>
                  </button>
                )}

                {/* Always-visible Orders Pill right below Floor Map (prevents rail jump & keeps Paid/Voids 1-tap away) */}
                <button
                  type="button"
                  className={`pos-op-card pos-op-card--orders ${readyOrdersCount > 0 ? `pos-op-card--orders-ready${isReadyBtnPulsing ? ' is-pulsing' : ''}` : runningOrders.length === 0 ? 'is-idle' : ''}`}
                  id="pos-pinned-active-orders-btn"
                  onClick={() => openActiveOrdersModal(readyOrdersCount > 0 ? 'ready' : 'all')}
                  title={readyOrdersCount > 0 ? `${readyOrdersCount} order(s) ready at pass — tap to serve` : 'Orders (Open Tickets, Paid Bills & Voids — F9)'}
                >
                  {readyOrdersCount > 0 ? (
                    <Bell size={15} className="pos-op-pill-icon has-ready-bell" />
                  ) : (
                    <FileText size={15} className="pos-op-pill-icon" />
                  )}
                  <span className="pos-op-pill-title">
                    {readyOrdersCount > 0
                      ? `${readyOrdersCount} Ready`
                      : pendingOnlineOrdersCount > 0
                        ? `${pendingOnlineOrdersCount} Online`
                        : runningOrders.length > 0
                          ? `Orders (${runningOrders.length})`
                          : 'Orders'}
                  </span>
                  {readyOrdersCount > 0 ? (
                    <span className="pos-op-pulse-dot" />
                  ) : runningOrders.length > 0 ? (
                    <span className="pos-op-live-dot" title="Active kitchen orders running" />
                  ) : null}
                </button>

                {/* Pinned Category Grid Launcher (Desktop Template 1 + Mobile Popup Opener for all templates) */}
                <button
                  type="button"
                  className={`pos-op-card pos-op-card--categories ${isBistro ? 'pos-op-card--mobile-only' : ''}`}
                  id="pos-pinned-categories-btn"
                  onClick={() => { hapticTap('light'); setShowCategoryModal(true); }}
                  title="Browse all categories in full grid (Instant Access)"
                >
                  <LayoutGrid size={15} className="pos-op-pill-icon" />
                  <span className="pos-op-pill-title">
                    {activeCat === 'all'
                      ? 'All Items'
                      : activeCat === 'deals'
                        ? '⚡ Offers'
                        : (categories.find(c => c.id === activeCat)?.name || 'Categories')}
                  </span>
                  <span className="pos-op-cat-count">{categories.length}</span>
                  <ChevronDown size={13} style={{ opacity: 0.7, marginLeft: -2 }} />
                </button>
                </div>
              )}
              {!isBistro && !isModernGrid && !isCategoryFirst && <div className="pos-bar-divider" />}

              {/* Category Display (Horizontal Scrollable Chromatic Bar for Template 1, Vertical Rail for Template 2) */}
              <div className="pos-category-scroll" role="tablist">
                {/* All Items Quick Toggle (hidden on large menus with 60+ items) */}
                {showAllItemsBtn && (() => {
                  const colors = getCategoryChromaticColors('all');
                  const isActive = activeCat === 'all';
                  const selectAll = () => { hapticTap('light'); setActiveCat('all'); setCatFirstOverview(false); setSearch(''); };
                  return (
                    <button
                      id="cat-all"
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`category-chip ${isActive ? 'active' : ''}`}
                      onPointerDown={(e) => fireInstantMouse(e, selectAll)}
                      onClick={(e) => fireClickIfNotHandled(e, selectAll)}
                      title="View All Menu Items"
                      style={{
                        '--cat-stripe': colors.stripe,
                        '--cat-active-bg': colors.activeBg,
                        '--cat-active-text': colors.activeText,
                      }}
                    >
                      <span className="category-chip-accent-stripe" style={{ backgroundColor: colors.stripe }} />
                      <span className="category-chip-name">All Items</span>
                    </button>
                  );
                })()}

                {/* Deals / Offers Quick Filter (Visible only when offers are active) */}
                {activeOffers.length > 0 && (() => {
                  const colors = getCategoryChromaticColors('deals');
                  const isActive = activeCat === 'deals';
                  const selectDeals = () => {
                    hapticTap('light');
                    const fallbackCat = showAllItemsBtn ? 'all' : (categories[0]?.id || 'all');
                    setActiveCat(isActive ? fallbackCat : 'deals');
                    setCatFirstOverview(false);
                    setSearch('');
                  };
                  return (
                    <button
                      id="cat-deals-rail"
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`category-chip ${isActive ? 'active' : ''}`}
                      onPointerDown={(e) => fireInstantMouse(e, selectDeals)}
                      onClick={(e) => fireClickIfNotHandled(e, selectDeals)}
                      title="View All Promotional Deals & BOGO Items"
                      style={{
                        '--cat-stripe': colors.stripe,
                        '--cat-active-bg': colors.activeBg,
                        '--cat-active-text': colors.activeText,
                      }}
                    >
                      <span className="category-chip-accent-stripe" style={{ backgroundColor: colors.stripe }} />
                      <span className="category-chip-name">⚡ Offers</span>
                    </button>
                  );
                })()}

                {/* All Category Chips (Chromatic Toast POS Palette) */}
                {categories.map((c, idx) => {
                  const colors = getCategoryChromaticColors(c, idx);
                  const isActive = activeCat === c.id;
                  const selectCat = () => { hapticTap('light'); setActiveCat(c.id); setCatFirstOverview(false); setSearch(''); };
                  return (
                    <button
                      key={c.id}
                      id={`cat-${c.id}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`category-chip ${isActive ? 'active' : ''}`}
                      onPointerDown={(e) => fireInstantMouse(e, selectCat)}
                      onClick={(e) => fireClickIfNotHandled(e, selectCat)}
                      style={{
                        '--cat-stripe': colors.stripe,
                        '--cat-active-bg': colors.activeBg,
                        '--cat-active-text': colors.activeText,
                      }}
                    >
                      <span className="category-chip-accent-stripe" style={{ backgroundColor: colors.stripe }} />
                      <span className="category-chip-name">{c.name}</span>
                    </button>
                  );
                })}

                {/* Custom Item Chip (hidden in Modern Grid to keep the 5-col category grid balanced) */}
                {!isModernGrid && (() => {
                  const colors = getCategoryChromaticColors('custom');
                  return (
                    <button
                      type="button"
                      id="add-custom-item-chip"
                      className="category-chip category-chip--custom"
                      onClick={() => { hapticTap('light'); setShowOpenItemModal(true); }}
                      title="Add off-menu daily special or custom priced item"
                      style={{
                        '--cat-stripe': colors.stripe,
                        '--cat-active-bg': colors.activeBg,
                        '--cat-active-text': colors.activeText,
                      }}
                    >
                      <span className="category-chip-accent-stripe" style={{ backgroundColor: colors.stripe }} />
                      <span className="category-chip-name">+ Custom Item</span>
                    </button>
                  );
                })()}
              </div>
            </div>
          )}

          {/* Menu Content Area */}
          <div className="pos-menu-content-area">
            {isShowingCategoryCards ? (
              <div className="pos-category-cards-container">
                {/* Quick Operations & Utility Pill Bar (Option A: Slim, Touch-Friendly, Never Truncates) */}
                <div className="pos-operations-strip">
                  {/* 1. Tables Pill (opens Table Picker in-place) */}
                  {((restaurant?.features?.table || modes.includes('table')) && !isBillOnly) && (
                    <button
                      type="button"
                      className="pos-op-card pos-op-card--tables"
                      id="cat-card-tables"
                      onClick={() => {
                        hapticTap('light');
                        setTableSelAction('assign');
                        setShowTableSel(true);
                      }}
                      title="Select or Switch Table"
                    >
                      <Armchair size={15} className="pos-op-pill-icon" />
                      <span className="pos-op-pill-title">
                        {tableName ? `Table ${tableName}` : 'Tables'}
                      </span>
                    </button>
                  )}

                  {/* 2. Always-visible Orders Pill */}
                  <button
                    type="button"
                    className={`pos-op-card pos-op-card--orders ${readyOrdersCount > 0 ? `pos-op-card--orders-ready${isReadyBtnPulsing ? ' is-pulsing' : ''}` : runningOrders.length === 0 ? 'is-idle' : ''}`}
                    id="cat-card-active-orders"
                    onClick={() => openActiveOrdersModal(readyOrdersCount > 0 ? 'ready' : 'all')}
                    title={readyOrdersCount > 0 ? `${readyOrdersCount} order(s) ready at pass — tap to serve` : 'Orders (Open Tickets, Paid Bills & Voids — F9)'}
                  >
                    {readyOrdersCount > 0 ? (
                      <Bell size={15} className="pos-op-pill-icon has-ready-bell" />
                    ) : (
                      <FileText size={15} className="pos-op-pill-icon" />
                    )}
                    <span className="pos-op-pill-title">
                      {readyOrdersCount > 0
                        ? `${readyOrdersCount} Ready`
                        : pendingOnlineOrdersCount > 0
                          ? `${pendingOnlineOrdersCount} Online`
                          : runningOrders.length > 0
                            ? `Orders (${runningOrders.length})`
                            : 'Orders'}
                    </span>
                    {readyOrdersCount > 0 ? (
                      <span className="pos-op-pulse-dot" />
                    ) : runningOrders.length > 0 ? (
                      <span className="pos-op-live-dot" title="Active kitchen orders running" />
                    ) : null}
                  </button>

                  {/* 3. Custom Item Pill */}
                  <button
                    type="button"
                    className="pos-op-card pos-op-card--custom"
                    id="cat-card-custom"
                    onClick={() => setShowOpenItemModal(true)}
                    title="Add off-menu daily special or custom priced item"
                  >
                    <Plus size={15} strokeWidth={2.4} className="pos-op-pill-icon" />
                    <span className="pos-op-pill-title">Custom Item</span>
                  </button>
                </div>

                {/* Pure Food & Beverage Menu Categories */}
                <div className="pos-category-cards-header">
                  <div>
                    <h2 className="pos-category-cards-title">Menu Categories</h2>
                    <p className="pos-category-cards-subtitle">
                      Select a category to view items · Quick switching remains persistent on top
                    </p>
                  </div>
                </div>

                <div className="pos-category-cards-grid">
                  {/* All Items Card (hidden on large menus with 60+ items) */}
                  {showAllItemsBtn && (
                  <div
                    className="pos-category-card pos-cat-theme-emerald"
                    id="cat-card-all"
                    onClick={() => { setActiveCat('all'); setCatFirstOverview(false); setSearch(''); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActiveCat('all');
                        setCatFirstOverview(false);
                        setSearch('');
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    <div className="pos-cat-card-body">
                      <div className="pos-cat-card-name">All Items</div>
                    </div>
                    <div className="pos-cat-card-footer">
                      <span className="pos-cat-card-count">
                        {totalMenuItemCount} items
                      </span>
                      <span className="pos-cat-card-arrow">→</span>
                    </div>
                  </div>
                  )}

                  {/* Each Category Card */}
                  {categories.map((c, idx) => {
                    const themeClass = POS_CATEGORY_THEMES[idx % POS_CATEGORY_THEMES.length];
                    return (
                      <div
                        key={c.id}
                        id={`cat-card-${c.id}`}
                        className={`pos-category-card ${themeClass}`}
                        onClick={() => { setActiveCat(c.id); setCatFirstOverview(false); setSearch(''); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setActiveCat(c.id);
                            setCatFirstOverview(false);
                            setSearch('');
                          }
                        }}
                        role="button"
                        tabIndex={0}
                      >
                        <div className="pos-cat-card-body">
                          <div className="pos-cat-card-name">{c.name}</div>
                        </div>
                        <div className="pos-cat-card-footer">
                          <span className="pos-cat-card-count">
                            {c.items?.length || 0} items
                          </span>
                          <span className="pos-cat-card-arrow">→</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                {loadingMenu ? (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 'var(--space-3)', padding: 'var(--space-4)' }}>
                    {Array.from({ length: 12 }).map((_, i) => (
                      <div key={i} className="skeleton" style={{ aspectRatio: '3/4', borderRadius: 'var(--radius-lg)' }} />
                    ))}
                  </div>
                ) : displayItems.length === 0 ? (
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-label-tertiary)', flexDirection: 'column', gap: 'var(--space-3)' }}>
                    <UtensilsCrossed size={40} color="var(--color-label-tertiary)" />
                    <div>No items found</div>
                  </div>
                ) : (
                  <>
                    {/* Dual-Tier Subcategory Pill Bar — Top of menu grid */}
                    {availableSubCategories.length > 0 && (
                      <div
                        className={`pos-subcategory-bar ${activeCat === 'all' && activeSubCat === 'all' ? 'is-all-cats' : ''}`}
                        role="tablist"
                        aria-label="Sub-Categories"
                      >
                        {availableSubCategories.map(sub => {
                          const isActive = activeSubCat.toLowerCase() === sub.name.toLowerCase();
                          return (
                            <button
                              key={sub.name}
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              className={`pos-subcat-pill ${isActive ? 'active' : ''}`}
                              onPointerDown={(e) => fireInstantMouse(e, () => {
                                hapticTap('light');
                                setActiveSubCat(isActive ? 'all' : sub.name);
                              })}
                              onClick={(e) => fireClickIfNotHandled(e, () => {
                                hapticTap('light');
                                setActiveSubCat(isActive ? 'all' : sub.name);
                              })}
                            >
                              <span>{sub.name}</span>
                              <span className="pos-subcat-count">{sub.count}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div
                      className={`menu-grid ${menuDensity === 'dense' ? 'dense' : ''} ${isModernGrid && !trimmedSearch ? 'toast-board' : ''}`}
                      onWheel={isModernGrid && !trimmedSearch ? (e) => {
                        const board = e.currentTarget;
                        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
                        const colItems = e.target.closest?.('.toast-col-items');
                        if (colItems && colItems.scrollHeight > colItems.clientHeight) {
                          const atTop = colItems.scrollTop <= 0 && e.deltaY < 0;
                          const atBottom = colItems.scrollTop + colItems.clientHeight >= colItems.scrollHeight - 1 && e.deltaY > 0;
                          if (!atTop && !atBottom) return;
                        }
                        if (board.scrollWidth <= board.clientWidth) return;
                        const maxScroll = board.scrollWidth - board.clientWidth;
                        const base = toastWheelTargetRef.current !== null ? toastWheelTargetRef.current : board.scrollLeft;
                        toastWheelTargetRef.current = Math.max(0, Math.min(maxScroll, base + e.deltaY));
                        if (!toastWheelRafRef.current) {
                          const step = () => {
                            const target = toastWheelTargetRef.current;
                            if (target === null) {
                              toastWheelRafRef.current = null;
                              return;
                            }
                            const diff = target - board.scrollLeft;
                            if (Math.abs(diff) < 0.75) {
                              board.scrollLeft = target;
                              toastWheelTargetRef.current = null;
                              toastWheelRafRef.current = null;
                              return;
                            }
                            board.scrollLeft += diff * 0.24;
                            toastWheelRafRef.current = requestAnimationFrame(step);
                          };
                          toastWheelRafRef.current = requestAnimationFrame(step);
                        }
                      } : undefined}
                    >
                      {groupedDisplayItems.map(group => {
                        const { category, items: groupItems } = group;
                        if (isModernGrid && !trimmedSearch && groupItems.length === 0) return null;

                        const renderedItems = groupItems.map(item => {
                              const qty = Math.max(0, (itemQtyMap[item.id] || 0) - (sentQtyMap[item.id] || 0));
                              const isAddingRound = Boolean(editingOrderId);
                              const meta = itemCardMetaById.get(item.id);
                              const catColors = meta ? meta.catColors : getCategoryChromaticColors(item.categoryId || 'default', 0);
                              const catName = meta ? meta.catName : (item.categoryName || '');
                              const hasModifiers = meta ? meta.hasModifiers : Boolean(item.modifierGroups && item.modifierGroups.length > 0);
                              const isVegItem = meta ? meta.isVegItem : checkIsVegItem(item);
                              const formattedPrice = meta ? meta.formattedPrice : getDisplayPrice(item, currency);
                              const showCatTag = Boolean(
                                typeof search === 'string' &&
                                extractDietaryFromQuery(search).cleanQuery &&
                                catName
                              );
                              const customNative = waiterLang !== 'en'
                                ? (item[`${waiterLang}Name`] || item[`name_${waiterLang}`] || item[`name${waiterLang.toUpperCase()}`])
                                : null;
                              const displayName = waiterLang === 'en'
                                ? item.name
                                : (customNative || transliterateFood(item.name, waiterLang));

                              if (menuDensity === 'dense') {
                                return (
                                  <DenseMenuKeyCard
                                    key={item.id}
                                    item={item}
                                    displayName={displayName}
                                    qty={qty}
                                    isAddingRound={isAddingRound}
                                    catColors={catColors}
                                    catName={catName}
                                    showCatTag={showCatTag}
                                    formattedPrice={formattedPrice}
                                    isVegItem={isVegItem}
                                    hasModifiers={hasModifiers}
                                    onActivate={handleActivateCard}
                                    handleDecreaseItem={handleDecreaseItem}
                                    onLongPress={handleLongPressCard}
                                  />
                                );
                              }

                              return (
                                <VisualMenuItemCard
                                  key={item.id}
                                  item={item}
                                  displayName={displayName}
                                  qty={qty}
                                  isAddingRound={isAddingRound}
                                  catColors={catColors}
                                  catName={catName}
                                  showCatTag={showCatTag}
                                  currency={currency}
                                  isVegItem={isVegItem}
                                  hasModifiers={hasModifiers}
                                  formattedPrice={formattedPrice}
                                  isBogoItem={meta ? meta.isBogoItem : false}
                                  matchedOffer={meta ? meta.matchedOffer : null}
                                  visuals={meta ? meta.visuals : null}
                                  onActivate={handleActivateCard}
                                  handleDecreaseItem={handleDecreaseItem}
                                  onLongPress={handleLongPressCard}
                                />
                              );
                            });

                        if (isModernGrid && !trimmedSearch) {
                          return (
                            <div
                              key={category ? category.id : 'all-flat'}
                              className={`toast-col ${groupItems.length >= 7 ? 'is-wide' : ''}`}
                            >
                              <div className="toast-col-header">
                                {category?.name || 'Menu'}
                              </div>
                              <div className="toast-col-items">
                                {renderedItems}
                              </div>
                            </div>
                          );
                        }

                        return (
                          <Fragment key={category ? category.id : 'all-flat'}>
                            {renderedItems}
                          </Fragment>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          {/* Mobile POS Bottom Action Dock: Menu, Categories, Tables, Orders, Search & Cart */}
          <div className="pos-mobile-bottom-dock" role="region" aria-label="Quick operations dock">
            <div className="pos-mobile-dock-left">
              <button
                type="button"
                id="pos-mobile-menu-btn"
                className="pos-mobile-dock-icon-btn"
                onClick={() => {
                  hapticTap('light');
                  window.dispatchEvent(new CustomEvent('kiwi:open-sidebar'));
                }}
                title="Open navigation menu"
                aria-label="Open navigation menu"
              >
                <Menu size={18} />
              </button>
              <button
                type="button"
                className={`pos-mobile-dock-icon-btn pos-mobile-dock-view-btn pos-mobile-cat-dock-btn ${activeCat !== 'all' ? 'is-filtered' : ''}`}
                onClick={() => {
                  hapticTap('light');
                  setShowCategoryModal(true);
                }}
                title="Browse categories"
                aria-label="Browse categories"
              >
                <LayoutGrid size={19} className="dock-icon-grid" />
                <span className="dock-btn-label">
                  {activeCat === 'all'
                    ? 'Categories'
                    : activeCat === 'deals'
                      ? 'Offers'
                      : (categories.find(c => c.id === activeCat)?.name || 'Categories')}
                </span>
              </button>
              <button
                type="button"
                id="pos-mobile-search-btn"
                className="pos-mobile-dock-icon-btn"
                onClick={() => {
                  hapticTap('light');
                  setSearchModalOpen(true);
                }}
                title="Search Menu"
                aria-label="Search Menu"
              >
                <Search size={19} />
              </button>
            </div>

            <div className="pos-mobile-dock-right">
              {/* Tactile Cart Action Button */}
              <button
                type="button"
                className={`pos-mobile-dock-cart-btn mobile-cart-toggle-bar ${items.length === 0 ? 'empty' : ''}`}
                onClick={() => {
                  hapticTap('medium');
                  setMobileCartOpen(true);
                }}
                title={t('cart')}
                aria-label={`Open Cart (${items.reduce((sum, i) => sum + i.qty, 0)} items)`}
              >
                {items.length > 0 ? (
                  <>
                    <div className="mobile-cart-badge-wrap">
                      <ShoppingCart size={20} strokeWidth={2.4} />
                      <span className="mobile-cart-count-badge">
                        {items.reduce((sum, i) => sum + i.qty, 0)}
                      </span>
                    </div>
                    <div className="mobile-cart-total-wrap">
                      <span className="mobile-cart-total-amount">{formatCurrency(total, currency)}</span>
                      <span className="mobile-cart-caret">▲</span>
                    </div>
                  </>
                ) : (
                  <div className="mobile-cart-empty-inner">
                    <ShoppingCart size={18} strokeWidth={2.2} />
                    <span className="mobile-cart-empty-label">Cart</span>
                  </div>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Mobile Cart Overlay */}
        {mobileCartOpen && (
          <div className="mobile-cart-overlay" onClick={() => setMobileCartOpen(false)} />
        )}

        {/* ── Cart Panel ─────────────────────────────── */}
        <div className={`pos-cart-panel ${mobileCartOpen ? 'open' : ''}`}>
          {/* Mobile Pull-to-Dismiss Grab Handle */}
          <div
            className="cart-mobile-grab-handle mobile-only"
            onClick={() => setMobileCartOpen(false)}
            title="Tap to close cart"
            aria-label="Close cart"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 12px' }}
          >
            <div style={{ width: 40 }} />
            <div className="cart-mobile-grab-bar" />
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={(e) => { e.stopPropagation(); setMobileCartOpen(false); }}
              style={{ width: 40, height: 40, padding: 0, borderRadius: 10 }}
              title="Close cart"
              aria-label="Close cart"
            >
              <X size={20} />
            </button>
          </div>

          {editingOrderId && (
            <div className="cart-editing-banner">
              <span className="cart-editing-title">
                <span>{tableName ? `Table ${tableName}` : 'Active Order'}</span>
              </span>
              <div className="cart-editing-actions">
                {!(isFloorStaff && isKitchenActive) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs cart-editing-btn cart-editing-btn--bill"
                    onClick={handlePrintPreBill}
                    title="Print Guest Bill / Pre-Bill Check"
                  >
                    <Printer size={12} />
                    <span>Bill</span>
                  </button>
                )}
                {!isFloorStaff && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs cart-editing-btn cart-editing-btn--split"
                    onClick={() => {
                      hapticTap('light');
                      setQuickPayMethod('split');
                      setActiveAddon(prev => (prev === 'split' ? null : 'split'));
                    }}
                    title="Split payment inline (Cash / UPI / Card or Equal Ways)"
                  >
                    <Split size={11} /> Split
                  </button>
                )}
                {!isFloorStaff && tableId && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs cart-editing-btn cart-editing-btn--free"
                    onClick={handleReleaseTable}
                    title="Release / Free Table"
                  >
                    Free
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-xs cart-editing-close"
                  onClick={clearCart}
                  title="Close active order view"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {/* 1-Tap Order Mode Tabs (Clean text-only segmented bar, zero icon clutter) */}
          {orderTypes.length > 1 && (
            <div ref={cartModeTabsRef} className="cart-mode-tabs has-sliding-pill" role="tablist" aria-label="Order Mode Selection">
              <SlidingTabPill
                containerRef={cartModeTabsRef}
                activeKey={orderType}
                className={`sliding-tab-pill sliding-tab-pill--cart-mode is-${orderType}`}
              />
              {orderTypes.map(ot => {
                const isActive = ot.key === orderType;
                return (
                  <button
                    key={ot.key}
                    type="button"
                    role="tab"
                    data-tab-key={ot.key}
                    id={`order-type-${ot.key}`}
                    aria-selected={isActive}
                    className={`cart-mode-tab is-${ot.key} ${isActive ? 'is-active' : ''}`}
                    onClick={() => {
                      hapticTap('light');
                      handleOrderTypeChange(ot.key);
                    }}
                  >
                    <span>{ot.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* 1b. Quick Delivery Source Selector (Own Rider / Zomato / Swiggy) */}
          {orderType === 'delivery' && deliveryChannelOptions.length > 1 && (
            <div className="cart-delivery-source-bar" role="radiogroup" aria-label="Delivery Channel">
              {deliveryChannelOptions.map(opt => {
                const isSelected = (deliveryChannel || 'own') === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    id={`delivery-channel-${opt.key}`}
                    className={`cart-delivery-source-chip ${isSelected ? 'is-active' : ''}`}
                    style={isSelected ? {
                      '--channel-color': opt.color,
                      '--channel-text': opt.textColor || opt.color,
                      borderColor: opt.color,
                      background: `${opt.color}1c`,
                    } : undefined}
                    onClick={() => selectDeliveryChannel(opt.key)}
                    title={opt.key === 'zomato' ? 'Zomato Order (Alt+Z)' : opt.key === 'swiggy' ? 'Swiggy Order (Alt+S)' : 'Direct delivery with own rider (Alt+O)'}
                  >
                    <span className="cart-delivery-source-dot" style={{ background: opt.color }} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Single-Line Context Row: Table, Server, Customer & More */}
          <div className="cart-unified-header-bar">
            {orderTypes.length === 1 && (
              <div className="cart-unified-mode-btn cart-unified-mode-btn--compact is-single" title="Order Mode: Dine In">
                <UtensilsCrossed size={18} className="cart-unified-mode-icon" />
              </div>
            )}

            {/* 1. Dine-In Table Pill (1-tap selection + inline ✕ clear for draft orders) */}
            {orderType === 'dine-in' && modes.includes('table') && (
              tableName && !editingOrderId ? (
                <div
                  className="cart-unified-chip cart-unified-chip--table is-assigned"
                  title={`Table ${tableName} — tap to change or ✕ to remove`}
                >
                  <button
                    type="button"
                    id="cart-table-pill-btn"
                    className="cart-unified-chip-main"
                    onClick={() => {
                      hapticTap('light');
                      setTableSelAction('assign');
                      setShowTableSel(true);
                    }}
                  >
                    <span className="cart-unified-table-num">Table {tableName}</span>
                  </button>
                  <button
                    type="button"
                    id="cart-table-clear-btn"
                    className="cart-unified-clear-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      hapticTap('light');
                      setTable(null, null);
                    }}
                    title="Remove selected table"
                    aria-label="Remove selected table"
                  >
                    <X size={13} strokeWidth={2.4} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  id="cart-table-pill-btn"
                  className={`cart-unified-chip cart-unified-chip--table ${tableName ? 'is-assigned' : (items.length > 0 ? 'is-empty' : '')}`}
                  onClick={() => {
                    hapticTap('light');
                    setTableSelAction('assign');
                    setShowTableSel(true);
                  }}
                  title={tableName ? `Table ${tableName} — tap to change` : 'Tap to select a table'}
                >
                  <span className={tableName ? 'cart-unified-table-num' : 'cart-unified-label'}>
                    {tableName ? `Table ${tableName}` : 'Select Table'}
                  </span>
                </button>
              )
            )}

            {/* 2b. Conditional Server / Waiter Pill (Only in Dine-In when >=2 active servers or already assigned) */}
            {orderType === 'dine-in' && !isBillOnly && (waiterOptions.length >= 2 || assignedWaiterId) && (
              <div className="cart-unified-mode-wrapper" ref={waiterMenuRef}>
                <button
                  type="button"
                  id="pos-assign-waiter-btn"
                  className={`cart-unified-chip cart-unified-chip--waiter ${assignedWaiterId ? 'is-assigned' : 'is-empty'} ${showWaiterMenu ? 'is-open' : ''}`}
                  onClick={() => {
                    hapticTap('light');
                    setShowWaiterMenu(prev => !prev);
                  }}
                  aria-haspopup="listbox"
                  aria-expanded={showWaiterMenu}
                  title={assignedWaiterName ? `Server: ${assignedWaiterName}` : 'Assign waiter / server'}
                >
                  <span className="cart-unified-label">{assignedWaiterName || 'Server'}</span>
                  <ChevronDown size={12} className={`cart-unified-mode-caret ${showWaiterMenu ? 'is-open' : ''}`} />
                </button>

                {showWaiterMenu && (
                  <div className="cart-unified-mode-dropdown" role="menu" aria-label="Assign Server">
                    {assignedWaiterId && (
                      <button
                        type="button"
                        role="menuitem"
                        className="cart-unified-mode-option"
                        onClick={() => {
                          hapticTap('light');
                          setAssignedWaiter(null, null);
                          setShowWaiterMenu(false);
                        }}
                      >
                        <div className="cart-unified-mode-option-text">
                          <span className="cart-unified-mode-option-label">Unassigned</span>
                          <span className="cart-unified-mode-option-desc">Clear server assignment</span>
                        </div>
                      </button>
                    )}
                    {waiterOptions.map(w => {
                      const isActive = assignedWaiterId === w.id;
                      return (
                        <button
                          key={w.id}
                          type="button"
                          role="menuitem"
                          className={`cart-unified-mode-option ${isActive ? 'is-active' : ''}`}
                          onClick={() => {
                            hapticTap('light');
                            setAssignedWaiter(w.id, w.name || 'Server');
                            setShowWaiterMenu(false);
                          }}
                        >
                          <div className="cart-unified-mode-option-text">
                            <span className="cart-unified-mode-option-label">{w.name || 'Server'}</span>
                            {w.role && <span className="cart-unified-mode-option-desc" style={{ textTransform: 'capitalize' }}>{w.role}</span>}
                          </div>
                          {isActive && <Check size={16} strokeWidth={2.6} className="cart-unified-mode-option-check" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 3. Customer Pill (or Optional Aggregator Order ID pill when Zomato/Swiggy active) */}
            {isAggregatorDelivery ? (
              <div
                className={`cart-unified-chip cart-unified-chip--ext-id ${externalOrderId ? 'is-assigned' : ''}`}
                style={{ borderColor: activePlatformMeta?.color ? `${activePlatformMeta.color}55` : undefined }}
                title={`Optional ${activePlatformMeta?.name || 'Aggregator'} Order ID for KOT & reconciliation`}
              >
                <span
                  className="cart-ext-id-prefix"
                  style={{ color: activePlatformMeta?.color || 'var(--color-accent)' }}
                >
                  #
                </span>
                <input
                  ref={extOrderIdInputRef}
                  id="cart-external-order-id-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={14}
                  value={externalOrderId}
                  onChange={(e) => setExternalOrderId(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder={`${activePlatformMeta?.name || 'Order'} ID (optional)`}
                  aria-label="External Order ID"
                  className="cart-ext-id-input"
                />
                {externalOrderId && (
                  <button
                    type="button"
                    className="cart-unified-clear-btn"
                    onClick={() => {
                      hapticTap('light');
                      setExternalOrderId('');
                    }}
                    title="Clear Order ID"
                    aria-label="Clear Order ID"
                  >
                    <X size={13} strokeWidth={2.4} />
                  </button>
                )}
              </div>
            ) : (customer || customerName || customerPhone) ? (
              <div
                className={`cart-unified-chip cart-unified-chip--customer is-assigned ${showCustomerModal ? 'is-drawer-open' : ''}`}
                onClick={() => {
                  hapticTap('light');
                  if (showCustomerModal) {
                    setShowCustomerModal(false);
                  } else {
                    setModalInitialPhone(customer?.phone || customerPhone || '');
                    setShowCustomerModal(true);
                  }
                }}
                title="Edit customer details"
              >
                <button type="button" className="cart-unified-chip-main">
                  {orderType === 'delivery' ? (
                    <Bike size={14} className="cart-unified-icon" style={{ color: '#f59e0b' }} />
                  ) : (
                    <User size={14} className="cart-unified-icon" />
                  )}
                  <span className="cart-unified-label">
                    {customer?.name || customerName || customer?.phone || customerPhone}
                  </span>
                  {Boolean(customer?.points) && (
                    <span className="cart-unified-points-chip">{customer.points}p</span>
                  )}
                </button>
                <button
                  type="button"
                  className="cart-unified-clear-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    hapticTap('light');
                    setCustomerProfile(null);
                    setCustomer('', '');
                    setRedeemingPoints(false);
                    setCustSearch('');
                  }}
                  title="Remove customer"
                  aria-label="Remove customer"
                >
                  <X size={13} strokeWidth={2.4} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={`cart-unified-chip cart-unified-chip--customer is-empty ${showCustomerModal ? 'is-drawer-open' : ''}`}
                style={{
                  minWidth: 42,
                  height: 42,
                  padding: '0 11px',
                  gap: 6,
                }}
                onClick={() => {
                  hapticTap('light');
                  if (showCustomerModal) {
                    setShowCustomerModal(false);
                  } else {
                    setModalInitialPhone('');
                    setShowCustomerModal(true);
                  }
                }}
                title={orderType === 'delivery' ? 'Add delivery customer & address' : 'Attach customer for loyalty & receipts'}
                aria-label="Add customer"
              >
                {orderType === 'delivery' ? (
                  <>
                    <MapPin size={15} className="cart-unified-icon cart-delivery-info-accent" />
                    <span className="cart-unified-label cart-delivery-info-accent" style={{ fontWeight: 750 }}>Delivery Info</span>
                  </>
                ) : (
                  <>
                    <UserPlus size={15} className="cart-unified-icon" />
                    <span className="cart-unified-label">Customer</span>
                  </>
                )}
              </button>
            )}

            {/* 3b. Quick 1-Tap Held Orders Pill (Visible only when parked orders exist) */}
            {heldOrders?.length > 0 && (
              <button
                type="button"
                id="cart-header-held-btn"
                className="cart-unified-held-btn"
                onClick={() => {
                  hapticTap('light');
                  setShowHeldOrdersModal(true);
                }}
                title={`Resume ${heldOrders.length} held order${heldOrders.length > 1 ? 's' : ''}`}
                aria-label={`Open held orders (${heldOrders.length})`}
                style={{ flexShrink: 0, height: 42, padding: '0 10px', borderRadius: 11 }}
              >
                <PauseCircle size={14} />
                <span>Held ({heldOrders.length})</span>
              </button>
            )}

            {/* 4. Compact More Menu (Till, Offline Outbox, Held Orders, Clear Cart) */}
            {(!isFloorStaff || offlineQueueCount > 0 || heldOrders?.length > 0 || items.length > 0) && (
              <div ref={cartMoreMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
                <button
                  type="button"
                  id="cart-header-more-btn"
                  className="cart-unified-held-btn"
                  onClick={() => {
                    hapticTap('light');
                    setShowCartMoreMenu(prev => !prev);
                  }}
                  title="Till, Outbox, Held Orders & Clear Cart"
                  aria-label="More cart options"
                  aria-expanded={showCartMoreMenu}
                  style={{ position: 'relative', width: 42, height: 42, padding: 0, justifyContent: 'center', borderRadius: 11 }}
                >
                  <MoreHorizontal size={18} />
                  {(offlineQueueCount > 0 || heldOrders?.length > 0 || activeShift) && (
                    <span
                      style={{
                        position: 'absolute',
                        top: 7,
                        right: 7,
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: offlineQueueCount > 0 ? '#f59e0b' : (heldOrders?.length > 0 ? '#60a5fa' : '#10b981')
                      }}
                    />
                  )}
                </button>

                {showCartMoreMenu && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 8px)',
                      right: 0,
                      zIndex: 80,
                      minWidth: 236,
                      padding: 8,
                      borderRadius: 14,
                      background: 'var(--surface, #ffffff)',
                      border: '1px solid var(--border, rgba(148, 163, 184, 0.25))',
                      boxShadow: 'var(--shadow, 0 12px 32px rgba(0, 0, 0, 0.24))',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                  >
                    {!isFloorStaff && (
                      activeShift ? (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ justifyContent: 'space-between', padding: '0 14px', borderRadius: 12, minHeight: 48, fontSize: 14, fontWeight: 700 }}
                          onClick={() => {
                            setShowCartMoreMenu(false);
                            setShowTillModal(true);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                            <Banknote size={18} color="#34d399" /> Cash Till
                          </span>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10b981' }} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ justifyContent: 'space-between', padding: '0 14px', borderRadius: 12, minHeight: 48, fontSize: 14, fontWeight: 700 }}
                          onClick={() => {
                            setShowCartMoreMenu(false);
                            setAdminBypassShift(false);
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                            <Banknote size={18} color="#f59e0b" /> Open Cash Till
                          </span>
                          <span style={{ fontSize: 11, fontWeight: 700, color: '#f59e0b' }}>Closed</span>
                        </button>
                      )
                    )}

                    {!isFloorStaff && (
                      <button
                        type="button"
                        id="pos-terminal-printers-btn"
                        className="btn btn-ghost"
                        style={{ justifyContent: 'space-between', padding: '0 14px', borderRadius: 12, minHeight: 48, fontSize: 14, fontWeight: 700 }}
                        onClick={() => {
                          setShowCartMoreMenu(false);
                          setShowTerminalPrinterModal(true);
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          <Printer size={18} color="#60a5fa" /> Printers
                        </span>
                        {hardwarePrinterSummary.browserFallback ? (
                          <span style={{ fontSize: 10.5, fontWeight: 700, color: '#f59e0b' }}>Browser Fallback</span>
                        ) : hardwarePrinterSummary.hasHardware ? (
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: hardwarePrinterSummary.anyDisconnected ? '#f59e0b' : '#10b981'
                            }}
                            title={hardwarePrinterSummary.anyDisconnected ? 'Hardware printer disconnected' : 'Hardware printers connected'}
                          />
                        ) : null}
                      </button>
                    )}

                    {offlineQueueCount > 0 && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ justifyContent: 'space-between', padding: '0 14px', borderRadius: 12, minHeight: 48, fontSize: 14, fontWeight: 700 }}
                        onClick={() => {
                          setShowCartMoreMenu(false);
                          window.dispatchEvent(new CustomEvent('kiwi:open-offline-sync'));
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          <AlertTriangle size={18} color="#fbbf24" /> Outbox
                        </span>
                        <span className="badge badge-orange" style={{ fontSize: 11, padding: '2px 8px' }}>{offlineQueueCount}</span>
                      </button>
                    )}

                    {items.length > 0 && !editingOrderId && !isComplimentary && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ justifyContent: 'space-between', padding: '0 14px', borderRadius: 12, minHeight: 48, fontSize: 14, fontWeight: 700 }}
                        onClick={() => {
                          setShowCartMoreMenu(false);
                          handleHoldOrder();
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          <PauseCircle size={18} color="#94a3b8" /> Hold Order
                        </span>
                      </button>
                    )}

                    {heldOrders?.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ justifyContent: 'space-between', padding: '0 14px', borderRadius: 12, minHeight: 48, fontSize: 14, fontWeight: 700 }}
                        onClick={() => {
                          setShowCartMoreMenu(false);
                          setShowHeldOrdersModal(true);
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          <PauseCircle size={18} color="#60a5fa" /> Held Orders
                        </span>
                        <span className="badge badge-blue" style={{ fontSize: 11, padding: '2px 8px' }}>{heldOrders.length}</span>
                      </button>
                    )}

                    {items.length > 0 && (
                      <>
                        {(!isFloorStaff || offlineQueueCount > 0 || heldOrders?.length > 0 || (!editingOrderId && !isComplimentary)) && (
                          <div style={{ height: 1, background: 'var(--color-separator, rgba(255,255,255,0.08))', margin: '2px 4px' }} />
                        )}
                        <button
                          type="button"
                          id="clear-cart-btn"
                          className="btn btn-ghost"
                          style={{
                            justifyContent: 'space-between',
                            padding: '0 14px',
                            borderRadius: 12,
                            minHeight: 48,
                            fontSize: 14,
                            fontWeight: 700,
                            color: '#f87171',
                            background: confirmClearCart ? 'rgba(239, 68, 68, 0.16)' : 'transparent'
                          }}
                          onClick={() => {
                            if (!confirmClearCart) {
                              hapticTap('light');
                              setConfirmClearCart(true);
                              setTimeout(() => setConfirmClearCart(false), 3000);
                            } else {
                              hapticTap('medium');
                              clearCart();
                              resetInlineCheckoutTools();
                              setConfirmClearCart(false);
                              setShowCartMoreMenu(false);
                            }
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                            <Trash2 size={18} /> {confirmClearCart ? 'Tap again to clear' : 'Clear Cart'}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Inline Customer & Loyalty Panel (No Modal Overlay) */}
          {showCustomerModal && (
            <Suspense fallback={null}>
              <CustomerModal
              inline
              orderType={orderType}
              isOpen={showCustomerModal}
              onClose={() => {
                if (orderType === 'delivery') setDeliveryInfoSkipped(true);
                setShowCustomerModal(false);
                setPendingDeliveryAction(null);
                setModalInitialPhone('');
              }}
              initialPhone={modalInitialPhone || custSearch || ''}
              restaurant={restaurant}
              customer={customer}
              customerName={customerName}
              customerPhone={customerPhone}
              allowSkip={orderType === 'delivery' || Boolean(pendingDeliveryAction)}
              onSkip={() => {
                const action = pendingDeliveryAction;
                setDeliveryInfoSkipped(true);
                setShowCustomerModal(false);
                setPendingDeliveryAction(null);
                setModalInitialPhone('');
                if (action === 'checkout') {
                  handleCheckout({ skipDeliveryCheck: true });
                } else if (action === 'kitchen' || action === 'kitchen-print') {
                  handleSendToKitchen({ skipDeliveryCheck: true, printBill: action === 'kitchen-print' });
                }
              }}
              onAttach={(profile) => {
                const action = pendingDeliveryAction;
                setDeliveryInfoSkipped(false);
                setCustomerProfile(profile);
                setCustomer(profile.name || 'Customer', profile.phone);
                setCustomerGstin(profile.gstin || '');
                setCustSearch('');
                setModalInitialPhone('');
                setPendingDeliveryAction(null);
                if (action === 'checkout') {
                  handleCheckout({ skipDeliveryCheck: true });
                } else if (action === 'kitchen' || action === 'kitchen-print') {
                  handleSendToKitchen({ skipDeliveryCheck: true, printBill: action === 'kitchen-print' });
                }
              }}
              onDetach={() => {
                setCustomerProfile(null);
                setCustomer('', '');
                setCustomerGstin('');
                setCustSearch('');
                setModalInitialPhone('');
              }}
            />
            </Suspense>
          )}

          {/* Active Delivery Destination Strip (only shown once an address is attached to avoid duplicate empty prompt) */}
          {orderType === 'delivery' && !isAggregatorDelivery && (customer?.address || customer?.deliveryAddress) && (
            <div
              className="cart-delivery-destination-bar"
              onClick={() => {
                hapticTap('light');
                setModalInitialPhone(customer?.phone || customerPhone || '');
                setShowCustomerModal(true);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '5px 12px',
                background: 'rgba(245, 158, 11, 0.08)',
                borderBottom: '1px solid rgba(245, 158, 11, 0.2)',
                fontSize: 11.5,
                color: 'var(--color-label)',
                cursor: 'pointer',
                flexShrink: 0
              }}
              title="Click to edit delivery customer or address"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
                <Bike size={14} color="#f59e0b" style={{ flexShrink: 0 }} />
                <span style={{
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  color: 'var(--color-label)'
                }}>
                  {`${customer?.phone || customerPhone ? (customer?.phone || customerPhone) + ' • ' : ''}${customer?.address || customer?.deliveryAddress}`}
                </span>
              </div>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#f59e0b', flexShrink: 0, marginLeft: 8 }}>
                Edit ✎
              </span>
            </div>
          )}

          {/* Active Seats Bar for Dine-In (only when seats are actively being tagged) */}
          {orderType === 'dine-in' && items.length > 0 && (items.some(i => i.seatNumber) || activeSeat !== null) && (
            <div className="cart-seats-bar">
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Armchair size={12} /> Seat:
              </span>
              <button
                type="button"
                className={`cart-seat-chip ${activeSeat === null ? 'active' : ''}`}
                onClick={() => { hapticTap('light'); setActiveSeat(null); }}
                title="Items added will be assigned to Shared Table"
              >
                All / Table
              </button>
              {Array.from(new Set([1, 2, ...(items.map(i => i.seatNumber).filter(Boolean))])).sort((a, b) => a - b).map(seatNum => (
                <button
                  key={seatNum}
                  type="button"
                  className={`cart-seat-chip ${activeSeat === seatNum ? 'active' : ''}`}
                  onClick={() => { hapticTap('light'); setActiveSeat(seatNum); }}
                  title={`Items added will be tagged for Seat ${seatNum}`}
                >
                  Seat {seatNum}
                </button>
              ))}
              <button
                type="button"
                className="cart-seat-chip add-seat"
                onClick={() => {
                  hapticTap('light');
                  const maxSeat = Math.max(0, ...(items.map(i => i.seatNumber).filter(Boolean)));
                  setActiveSeat(maxSeat + 1);
                }}
                title="Add next seat"
              >
                + Seat
              </button>
            </div>
          )}

          {/* Cart Items */}
          <div className="cart-items">
            {items.length === 0 ? (
              <EmptyCartState
                onAddCustomItem={() => setShowOpenItemModal(true)}
                onOpenOrders={() => openActiveOrdersModal('all')}
                openOrdersCount={runningOrders.length}
                readyOrdersCount={readyOrdersCount}
                heldCount={heldOrders?.length || 0}
                onOpenHeldOrders={() => setShowHeldOrdersModal(true)}
              />
            ) : (
              (() => {
                const COURSES = ['Appetizers', 'Mains', 'Desserts', 'Beverages'];
                const courseColors = {
                  Appetizers: '#10b981',
                  Mains: '#3b82f6',
                  Desserts: '#8b5cf6',
                  Beverages: '#f59e0b',
                };

                const sentItems = editingOrderId ? items.filter(i => Boolean(i.sentToKitchen)) : [];
                const newItems = editingOrderId ? items.filter(i => !i.sentToKitchen) : items;
                const sentQty = sentItems.reduce((sum, i) => sum + (Number(i.qty) || 1), 0);
                const sentSubtotal = sentItems.reduce((sum, i) => sum + ((Number(i.price) || 0) * (Number(i.qty) || 1)), 0);
                const newQty = newItems.reduce((sum, i) => sum + (Number(i.qty) || 1), 0);

                const renderGroupedItems = (list, isSentGroup = false) => {
                  const activeCourses = COURSES.filter(c => list.some(i => (i.course ?? 'Mains') === c));
                  const showCourseHeaders = activeCourses.length > 1;
                  return COURSES.map(courseName => {
                    const courseItems = list.filter(i => (i.course ?? 'Mains') === courseName);
                    if (courseItems.length === 0) return null;
                    return (
                      <div key={`${isSentGroup ? 'sent' : 'new'}-${courseName}`} className="cart-course-section">
                        {/* Course Header — only displayed when multiple courses are in cart */}
                        {showCourseHeaders && (
                          <div className="cart-course-header">
                            <span className="cart-course-pill">
                              <span className="cart-course-dot" style={{ background: courseColors[courseName] || 'var(--color-accent)' }} />
                              {courseName}
                            </span>
                            <span className="cart-course-count">({courseItems.length})</span>
                            <div className="cart-course-header-line" />
                            {editingOrderId && courseItems.some(i => i.prepState === 'hold') && (
                              <button
                                type="button"
                                className="btn btn-primary btn-xs"
                                onClick={async () => {
                                  const res = await useOrderStore.getState().fireCourse(restaurant.id, editingOrderId, courseName);
                                  if (res.ok) toast.success(`Fired ${courseName}!`);
                                  else toast.error(`Fire failed: ${res.error}`);
                                }}
                                style={{ padding: '2px 8px', fontSize: 9, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3 }}
                              >
                                <Flame size={10} /> Fire
                              </button>
                            )}
                          </div>
                        )}

                        {/* Course Items */}
                        <div className="cart-course-cards">
                          {courseItems.map((i, courseItemIdx) => {
                          const rowKey = i._lineId || `${i.id}-${i.sentToKitchen ? 'sent' : 'new'}-${courseItemIdx}`;
                          const isQtyExpanded = expandedQtyKey === rowKey;
                          const modMenuItem = resolveModifierMenuItem(i);
                          const hasMeta = (
                            Boolean(modMenuItem) ||
                            (i.selectedModifiers?.length > 0) ||
                            i.qty > 1 ||
                            i.isTakeaway ||
                            Boolean(i.skipKitchen) ||
                            appliedOffer?.itemDiscounts?.[i.id] > 0 ||
                            i.prepState === 'hold' ||
                            (orderType === 'dine-in' && i.seatNumber)
                          );
                          return (
                            <SwipeToDeleteRow
                              key={rowKey}
                              onDelete={() => handleCartRemove(i)}
                              onToggleHold={() => setItemDetails(
                                i.id,
                                { prepState: i.prepState === 'hold' ? 'fired' : 'hold' },
                                i.selectedModifiers,
                                editingOrderId ? Boolean(i.sentToKitchen) : undefined,
                                i._lineId
                              )}
                              onTogglePack={orderType === 'dine-in' ? () => setItemDetails(
                                i.id,
                                { isTakeaway: !i.isTakeaway },
                                i.selectedModifiers,
                                editingOrderId ? Boolean(i.sentToKitchen) : undefined,
                                i._lineId
                              ) : null}
                              isHeld={i.prepState === 'hold'}
                              isPacked={Boolean(i.isTakeaway)}
                              itemLabel={i.name}
                            >
                            <div
                              className="cart-item-card cart-toast-row"
                              role="button"
                              tabIndex={0}
                              title="Tap item to adjust quantity, note, or kitchen prep"
                              onClick={() => {
                                hapticTap('light');
                                setEditingCartItem(i);
                              }}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  hapticTap('light');
                                  setEditingCartItem(i);
                                }
                              }}
                            >
                              {/* Left: Compact 1x Qty Badge (Expands to − / + stepper on tap) */}
                              {isQtyExpanded ? (
                                <div
                                  className="cart-qty-stepper is-expanded"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    className="cart-qty-step-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      hapticTap('light');
                                        if (i.qty <= 1) {
                                          setExpandedQtyKey(null);
                                          handleCartRemove(i);
                                        } else {
                                          updateQty(i.id, i.qty - 1, i.selectedModifiers, editingOrderId ? Boolean(i.sentToKitchen) : undefined, i._lineId);
                                        }
                                      }}
                                      title={i.qty <= 1 ? 'Remove item' : 'Decrease quantity'}
                                      aria-label={i.qty <= 1 ? `Remove ${i.name}` : `Decrease ${i.name} quantity`}
                                    >
                                      −
                                    </button>
                                    <button
                                      type="button"
                                      className="cart-qty-pill"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        hapticTap('light');
                                        setTouchKeypadTarget({
                                          name: i.name,
                                          qty: i.qty,
                                          unitPrice: i.price,
                                          onConfirm: (newQ) => {
                                            if (newQ === 0) {
                                              setExpandedQtyKey(null);
                                              handleCartRemove(i);
                                            } else {
                                              updateQty(i.id, newQ, i.selectedModifiers, editingOrderId ? Boolean(i.sentToKitchen) : undefined, i._lineId);
                                            }
                                          }
                                        });
                                      }}
                                      title="Tap to type custom quantity"
                                      aria-label={`Current quantity ${i.qty}. Tap to enter custom quantity`}
                                    >
                                      {i.qty}
                                    </button>
                                    <button
                                      type="button"
                                      className="cart-qty-step-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        hapticTap('light');
                                        updateQty(i.id, i.qty + 1, i.selectedModifiers, editingOrderId ? Boolean(i.sentToKitchen) : undefined, i._lineId);
                                      }}
                                    title="Increase quantity"
                                    aria-label={`Increase ${i.name} quantity`}
                                  >
                                    +
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className={`cart-qty-compact-badge ${i.qty > 1 ? 'is-multi' : ''}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    hapticTap('light');
                                    setExpandedQtyKey(rowKey);
                                  }}
                                  title="Tap to adjust quantity"
                                  aria-label={`Quantity ${i.qty}. Tap to adjust`}
                                >
                                  {i.qty}×
                                </button>
                              )}

                              {/* Middle + Right: Name, Price & Optional Secondary Metadata */}
                              <div className="cart-toast-row-main">
                                <div className="cart-toast-row-head">
                                  <span className="cart-item-card-name" title={i.name}>
                                    {i.name}
                                  </span>
                                  <div className="cart-toast-row-right">
                                    <span className="cart-item-card-price">
                                      {formatCurrency(i.price * i.qty, currency)}
                                    </span>
                                    <button
                                      type="button"
                                      className="cart-item-card-remove"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleCartRemove(i);
                                      }}
                                      title="Remove item"
                                      aria-label={`Remove ${i.name}`}
                                    >
                                      <X size={13} strokeWidth={2.2} />
                                    </button>
                                  </div>
                                </div>

                                {hasMeta && (
                                  <div className="cart-toast-row-meta">
                                    {i.selectedModifiers?.length > 0 && (() => {
                                      const { variants, addons } = splitItemModifiersForBill(i);
                                      return (
                                        <>
                                          {variants.length > 0 && (
                                            <span className="cart-toast-mod-inline" style={{ fontWeight: 700, color: 'var(--text-2)' }}>
                                              {variants.join(', ')}
                                            </span>
                                          )}
                                          {addons.length > 0 && (
                                            <span className="cart-toast-mod-inline">
                                              {addons.map(a => `+ ${a.name}${a.unitPrice > 0 ? ` (${formatCurrency(a.unitPrice, currency).replace(/\.00$/, '')})` : ''}`).join(', ')}
                                            </span>
                                          )}
                                        </>
                                      );
                                    })()}
                                    {modMenuItem && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleEditCartModifiers(i);
                                        }}
                                        style={{
                                          fontSize: 10.5,
                                          fontWeight: 700,
                                          padding: '1px 6px',
                                          borderRadius: 4,
                                          border: '1px solid rgba(59, 130, 246, 0.3)',
                                          background: 'rgba(59, 130, 246, 0.1)',
                                          color: 'var(--color-accent)',
                                          cursor: 'pointer',
                                          whiteSpace: 'nowrap',
                                        }}
                                        title={i.selectedModifiers?.length > 0 ? 'Edit add-ons & extras' : 'Add extras'}
                                      >
                                        {i.selectedModifiers?.length > 0 ? 'Edit Extras' : '+ Extras'}
                                      </button>
                                    )}
                                    {i.qty > 1 && (
                                      <span className="cart-item-card-unit-price">
                                        {formatCurrency(i.price, currency)} ea
                                      </span>
                                    )}
                                    {i.isTakeaway && (
                                      <span style={{
                                        fontSize: 10,
                                        fontWeight: 700,
                                        padding: '1px 5px',
                                        borderRadius: 4,
                                        background: 'rgba(245, 158, 11, 0.14)',
                                        color: '#f59e0b',
                                        whiteSpace: 'nowrap'
                                      }}>
                                        Pack
                                      </span>
                                    )}
                                    {i.skipKitchen && (
                                      <span style={{
                                        fontSize: 10,
                                        fontWeight: 700,
                                        padding: '1px 5px',
                                        borderRadius: 4,
                                        background: 'rgba(14, 165, 233, 0.14)',
                                        color: '#0284c7',
                                        whiteSpace: 'nowrap'
                                      }} title="Skips Kitchen KDS/KOT — direct counter serve">
                                        Counter
                                      </span>
                                    )}
                                    {appliedOffer?.itemDiscounts?.[i.id] > 0 && (
                                      <span
                                        style={{
                                          fontSize: '9.5px',
                                          fontWeight: '700',
                                          color: '#ef4444',
                                          background: 'rgba(239, 68, 68, 0.1)',
                                          padding: '1px 5px',
                                          borderRadius: '3px',
                                          letterSpacing: '0.02em'
                                        }}
                                      >
                                        {appliedOffer.tag || 'PROMO'} -{formatCurrency(appliedOffer.itemDiscounts[i.id], currency)}
                                      </span>
                                    )}
                                    {i.prepState === 'hold' && (
                                      <button
                                        type="button"
                                        className="cart-status-badge hold"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        useOrderStore.getState().toggleItemHold(i.id, i._lineId);
                                      }}
                                        title="On hold - click to fire"
                                      >
                                        <Clock size={10} /> Hold
                                      </button>
                                    )}
                                    {orderType === 'dine-in' && i.seatNumber && (
                                      <button
                                        type="button"
                                        className="cart-item-seat-badge"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          hapticTap('light');
                                          const nextSeat = i.seatNumber >= 4 ? null : i.seatNumber + 1;
                                          setItemSeat(i.id, nextSeat, i.selectedModifiers, i._lineId);
                                        }}
                                        title={`Seat ${i.seatNumber} - click to change`}
                                      >
                                        Seat {i.seatNumber}
                                      </button>
                                    )}
                                  </div>
                                )}

                                {(i.itemNote || i.notes) && (
                                  <div className="cart-item-note-preview" title={i.itemNote || i.notes}>
                                    {i.itemNote || i.notes}
                                  </div>
                                )}
                              </div>
                            </div>
                            </SwipeToDeleteRow>
                          );
                          })}
                        </div>
                      </div>
                    );
                  });
                };

                if (editingOrderId && sentItems.length > 0) {
                  return (
                    <>
                      {/* 1. New Items for This Round */}
                      {newItems.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '2px 4px',
                            fontSize: 11,
                            fontWeight: 800,
                            letterSpacing: '0.04em',
                            textTransform: 'uppercase',
                            color: '#0284c7'
                          }}>
                            <span>New Items to Send</span>
                            <span>{newQty} {newQty === 1 ? 'item' : 'items'}</span>
                          </div>
                          {renderGroupedItems(newItems, false)}
                        </div>
                      ) : (
                        <div style={{
                          padding: '12px 14px',
                          borderRadius: 10,
                          background: 'var(--surface-2, rgba(148, 163, 184, 0.08))',
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: 'var(--color-label-secondary)',
                          textAlign: 'center'
                        }}>
                          Tap menu items to add a new round
                        </div>
                      )}

                      {/* 2. Collapsible Previously Sent / Served Items */}
                      <div style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          onClick={() => setShowSentItems(prev => !prev)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '9px 12px',
                            borderRadius: 10,
                            border: 'none',
                            background: 'var(--surface-2, rgba(148, 163, 184, 0.08))',
                            color: 'var(--color-label-secondary)',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: 'pointer',
                            touchAction: 'manipulation'
                          }}
                        >
                          <span>✓ Previously Sent · {sentQty} {sentQty === 1 ? 'item' : 'items'}</span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(sentSubtotal, currency)}</span>
                            <ChevronDown size={14} style={{ transform: showSentItems ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
                          </span>
                        </button>
                        {showSentItems && (
                          <div style={{ opacity: 0.78, marginTop: 6 }}>
                            {renderGroupedItems(sentItems, true)}
                          </div>
                        )}
                      </div>
                    </>
                  );
                }

                return renderGroupedItems(items, false);
              })()
            )}
          </div>

          {/* Real-time BOGO Upsell Nudge Banner */}
          {bogoEvaluation.nudge && !appliedOffer && (
            <div
              className="cart-bogo-nudge-banner"
              style={{
                margin: '0 8px 6px 8px',
                padding: '6px 10px',
                background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.12), rgba(249, 115, 22, 0.08))',
                border: '1px dashed rgba(239, 68, 68, 0.4)',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '6px'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--color-label-primary)' }}>
                <span style={{ fontSize: '13px' }}>🔥</span>
                <span>
                  Add 1 more <strong>{bogoEvaluation.nudge.itemName}</strong> for <strong>FREE</strong>!
                </span>
              </div>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  const targetItem = items.find(i => i.id === bogoEvaluation.nudge.itemId);
                  if (targetItem) {
                    addItem(targetItem);
                    const activeBogo = activeOffers.find(o => o.type === 'bogo');
                    setAppliedOffer({
                      id: activeBogo?.id || 'bogo_pizza',
                      name: activeBogo?.name || 'BOGO - Buy 1 Get 1 Free',
                      tag: activeBogo?.tag || 'BOGO',
                      type: 'bogo',
                      discountAmount: bogoEvaluation.nudge.potentialSavings,
                      itemDiscounts: { [targetItem.id]: bogoEvaluation.nudge.potentialSavings }
                    });
                    toast.success(`BOGO applied! 1 Free ${targetItem.name}`, { icon: '🎁' });
                  }
                }}
                style={{
                  background: '#ef4444',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '5px',
                  fontSize: '10.5px',
                  fontWeight: '700',
                  padding: '3px 8px',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                + Add Free 1
              </button>
            </div>
          )}

          {/* Compact Totals & Inlined Actions Card */}
          {items.length > 0 && (
            <div className="cart-totals">
              {/* Collapsible Subtotal and Taxes Breakdown */}
              {showTotalsBreakdown && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', paddingBottom: '6px', borderBottom: '1px solid var(--color-separator)' }}>
                  <div className="cart-total-row" style={{ fontSize: '11.5px' }}>
                    <span>{t('subtotal')}</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(subtotal, currency)}</span>
                  </div>
                  {appliedOffer?.discountAmount > 0 && (
                    <div className="cart-total-row" style={{ fontSize: '11.5px', color: '#10b981', fontWeight: 600 }}>
                      <span>Offer ({appliedOffer.name})</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(appliedOffer.discountAmount, currency)}</span>
                    </div>
                  )}
                  {discount > 0 && (
                    <div className="cart-total-row" style={{ fontSize: '11.5px', color: '#10b981' }}>
                      <span>{t('discount') || 'Discount'} ({discountType === 'percent' ? `${discount}%` : 'Flat'})</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(getManualDiscountAmount ? getManualDiscountAmount() : 0, currency)}</span>
                    </div>
                  )}
                  {tipAmount > 0 && (
                    <div className="cart-total-row" style={{ fontSize: '11.5px', color: '#0284c7' }}>
                      <span>Tip</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>+{formatCurrency(tipAmount, currency)}</span>
                    </div>
                  )}
                  {taxInfo.lines.map(l => (
                    <div key={l.label} className="cart-total-row" style={{ fontSize: '11.5px' }}>
                      <span>{l.label}</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(l.amount, currency)}</span>
                    </div>
                  ))}
                  {(packagingAmount > 0 || (isPackagingModeActive && packagingWaived)) && (
                    <div className="cart-total-row" style={{ fontSize: '11.5px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        Packaging
                        <button
                          type="button"
                          onClick={() => { hapticTap('light'); togglePackagingWaived(); }}
                          style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, border: '1px solid var(--color-separator)', background: 'rgba(255,255,255,0.06)', color: packagingWaived ? '#10b981' : '#f59e0b', cursor: 'pointer', fontWeight: 700 }}
                        >
                          {packagingWaived ? '+ Re-add' : 'Waive'}
                        </button>
                      </span>
                      <span style={{ fontVariantNumeric: 'tabular-nums', textDecoration: packagingWaived ? 'line-through' : 'none', opacity: packagingWaived ? 0.55 : 1 }}>
                        {formatCurrency(packagingAmount, currency)}
                      </span>
                    </div>
                  )}
                  {Math.abs(roundOffAmount) > 0 && (
                    <div className="cart-total-row" style={{ fontSize: '11.5px', color: 'var(--color-label-secondary)' }}>
                      <span>Round Off</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {roundOffAmount > 0 ? `+${formatCurrency(roundOffAmount, currency)}` : `-${formatCurrency(Math.abs(roundOffAmount), currency)}`}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Quick Addons Micro-Bar: Offers · Discount · Tip · Note · Pack · Comp */}
              <div className="cart-addon-micro-bar">
                {/* Offers Button or Active Offer Badge */}
                {appliedOffer ? (
                  <div
                    className="cart-addon-micro-chip"
                    style={{ background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.3)' }}
                  >
                    <Sparkles size={10} color="#ef4444" />
                    <span
                      onClick={() => setShowOffersDrawer(true)}
                      style={{ cursor: 'pointer', color: '#ef4444', fontWeight: 700 }}
                      title="Click to view or change applied offer"
                    >
                      {appliedOffer.name} (-{formatCurrency(appliedOffer.discountAmount, currency)})
                    </span>
                    <button
                      type="button"
                      className="cart-addon-remove"
                      onClick={() => {
                        clearAppliedOffer();
                        toast.success('Offer removed');
                      }}
                      title="Remove offer"
                    >
                      <X size={10} />
                    </button>
                  </div>
                ) : activeOffers.length > 0 ? (
                  <button
                    type="button"
                    className="cart-addon-micro-btn"
                    onClick={() => setShowOffersDrawer(true)}
                    title="View offers, BOGO & coupons"
                    style={{
                      background: 'rgba(239, 68, 68, 0.12)',
                      color: '#f87171',
                      border: '1px solid transparent',
                      fontWeight: 700
                    }}
                  >
                    <Sparkles size={10} /> Offers
                  </button>
                ) : null}

                {/* Discount Pill / Micro-Button (hidden for floor staff or when Complimentary NC is active) */}
                {!isFloorStaff && !isComplimentary && (
                  discount > 0 ? (
                    <div className="cart-addon-micro-chip">
                      <Tag size={10} />
                      <span
                        onClick={() => setActiveAddon(activeAddon === 'discount' ? null : 'discount')}
                        style={{ cursor: 'pointer' }}
                        title="Click to edit discount"
                      >
                        {discountType === 'percent' ? `${discount}% OFF` : formatCurrency(discount, currency)}
                      </span>
                      <button
                        type="button"
                        className="cart-addon-remove"
                        onClick={() => { setDiscount(0, discountType); if (activeAddon === 'discount') setActiveAddon(null); }}
                        title="Remove discount"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={`cart-addon-micro-btn ${activeAddon === 'discount' ? 'active' : ''}`}
                      onClick={() => setActiveAddon(activeAddon === 'discount' ? null : 'discount')}
                      title="Add discount"
                    >
                      Discount
                    </button>
                  )
                )}

                {/* Tip Pill / Micro-Button (Inline Zero-Popup) */}
                {!isFloorStaff && !isComplimentary && (
                  tipAmount > 0 ? (
                    <div
                      className="cart-addon-micro-chip"
                      id="pos-tip-chip"
                      style={{ background: 'rgba(2, 132, 199, 0.12)', borderColor: 'rgba(2, 132, 199, 0.3)', color: '#0284c7' }}
                    >
                      <span
                        onClick={() => setActiveAddon(activeAddon === 'tip' ? null : 'tip')}
                        style={{ cursor: 'pointer' }}
                        title="Click to edit tip"
                      >
                        Tip +{formatCurrency(tipAmount, currency)}
                      </span>
                      <button
                        type="button"
                        className="cart-addon-remove"
                        onClick={() => { setTipAmount(0); if (activeAddon === 'tip') setActiveAddon(null); }}
                        title="Remove tip"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      id="pos-tip-btn"
                      className={`cart-addon-micro-btn ${activeAddon === 'tip' ? 'active' : ''}`}
                      onClick={() => setActiveAddon(activeAddon === 'tip' ? null : 'tip')}
                      title="Add tip"
                    >
                      Tip
                    </button>
                  )
                )}

                {/* Note Pill / Micro-Button */}
                {note ? (
                  <div className="cart-addon-micro-chip note-chip">
                    <span
                      onClick={() => setActiveAddon(activeAddon === 'note' ? null : 'note')}
                      style={{ cursor: 'pointer', maxWidth: '90px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={note}
                    >
                      "{note}"
                    </span>
                    <button
                      type="button"
                      className="cart-addon-remove"
                      onClick={() => { setNote(''); if (activeAddon === 'note') setActiveAddon(null); }}
                      title="Clear note"
                    >
                      <X size={10} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`cart-addon-micro-btn ${activeAddon === 'note' ? 'active' : ''}`}
                    onClick={() => setActiveAddon(activeAddon === 'note' ? null : 'note')}
                    title="Add note"
                  >
                    Note
                  </button>
                )}

                {/* 1-Tap Packaging Waive / Restore Chip (Takeaway & Delivery when active) */}
                {isPackagingModeActive && (packagingAmount > 0 || packagingWaived) && (
                  packagingWaived ? (
                    <button
                      type="button"
                      id="pos-packaging-restore-btn"
                      className="cart-addon-micro-btn"
                      onClick={() => { hapticTap('light'); togglePackagingWaived(); }}
                      title="Restore auto packaging charge"
                    >
                      + Pack
                    </button>
                  ) : (
                    <div className="cart-addon-micro-chip" id="pos-packaging-chip">
                      <span style={{ cursor: 'default' }}>Pack {formatCurrency(packagingAmount, currency)}</span>
                      <button
                        type="button"
                        className="cart-addon-remove"
                        onClick={() => { hapticTap('light'); togglePackagingWaived(); }}
                        title="Waive packaging charge (1-tap)"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  )
                )}

                {/* Complimentary NC Pill (hidden for floor staff — Fast-toggle 1-tap, replaces awkward floating checkbox) */}
                {!isFloorStaff && (isComplimentary ? (
                  <div
                    className="cart-addon-micro-chip cart-addon-micro-chip--nc"
                    id="pos-nc-comp-chip"
                  >
                    <span>Free / Comp</span>
                    <button
                      type="button"
                      className="cart-addon-remove"
                      onClick={() => {
                        hapticTap('light');
                        setComplimentary(false);
                      }}
                      title="Remove complimentary status"
                    >
                      <X size={10} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    id="pos-nc-comp-btn"
                    className="cart-addon-micro-btn cart-addon-micro-btn--nc"
                    onClick={() => {
                      hapticTap('light');
                      setComplimentary(true, 'Management NC');
                    }}
                    title="Mark entire order as complimentary (free)"
                  >
                    Comp
                  </button>
                ))}
              </div>

              {/* Inline Discount / Note Editor (Zero Modal Popup, Touch-Friendly) */}
              {activeAddon === 'discount' && !isComplimentary && (
                <div className="cart-inline-addon-drawer" style={{ padding: '10px', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)' }}>Order Discount</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {[5, 10, 15, 20].map(pct => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => { setDiscount(pct, 'percent'); setActiveAddon(null); }}
                          style={{
                            height: 36,
                            padding: '0 10px',
                            borderRadius: 8,
                            fontSize: 12,
                            fontWeight: 750,
                            border: '1px solid var(--border)',
                            background: discountType === 'percent' && discount === pct ? 'var(--accent)' : 'var(--surface)',
                            color: discountType === 'percent' && discount === pct ? '#fff' : 'var(--text)',
                            cursor: 'pointer',
                            touchAction: 'manipulation'
                          }}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => setDiscount(discount, discountType === 'percent' ? 'fixed' : 'percent')}
                      style={{
                        height: 40,
                        minWidth: 42,
                        padding: '0 12px',
                        borderRadius: 9,
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--text)',
                        fontSize: 13,
                        fontWeight: 800,
                        cursor: 'pointer',
                        touchAction: 'manipulation'
                      }}
                      title="Switch between % and flat amount"
                    >
                      {discountType === 'percent' ? '%' : currency}
                    </button>
                    <input
                      type="number"
                      min="0"
                      className="form-input"
                      placeholder={discountType === 'percent' ? 'Enter %...' : 'Enter amount...'}
                      value={discount || ''}
                      onChange={e => setDiscount(Math.max(0, Number(e.target.value) || 0), discountType)}
                      style={{ height: 40, fontSize: 13.5, flex: 1, padding: '0 10px' }}
                    />
                    <button
                      type="button"
                      onClick={() => setActiveAddon(null)}
                      style={{
                        height: 40,
                        padding: '0 14px',
                        borderRadius: 9,
                        border: 'none',
                        background: 'var(--accent)',
                        color: '#fff',
                        fontSize: 13,
                        fontWeight: 750,
                        cursor: 'pointer',
                        touchAction: 'manipulation'
                      }}
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}

              {activeAddon === 'tip' && !isComplimentary && (() => {
                const tipBase = Math.max(0, total - (Number(tipAmount) || 0));
                const currSym = formatCurrency(0, currency).replace(/[0-9.,\s-]/g, '') || currency;
                return (
                <div className="cart-inline-addon-drawer" style={{ padding: '10px', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)' }}>Add Tip</span>
                      <div style={{ display: 'inline-flex', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, padding: 2 }}>
                        {[
                          { id: 'fixed', label: currSym },
                          { id: 'percent', label: '%' },
                        ].map(m => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setTipInputMode(m.id)}
                            style={{
                              height: 26,
                              minWidth: 28,
                              padding: '0 8px',
                              borderRadius: 6,
                              border: 'none',
                              fontSize: 11.5,
                              fontWeight: 800,
                              cursor: 'pointer',
                              background: tipInputMode === m.id ? 'var(--accent)' : 'transparent',
                              color: tipInputMode === m.id ? '#fff' : 'var(--text-2)',
                              touchAction: 'manipulation'
                            }}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {tipInputMode === 'percent' ? (
                        [5, 10, 15, 20].map(pct => {
                          const computedTip = Math.round(tipBase * pct) / 100;
                          const isActive = tipBase > 0 && Math.abs((Number(tipAmount) || 0) - computedTip) < 0.01 && computedTip > 0;
                          return (
                            <button
                              key={pct}
                              type="button"
                              onClick={() => {
                                setTipAmount(computedTip);
                                setCustomTipPct(String(pct));
                                setActiveAddon(null);
                              }}
                              style={{
                                height: 38,
                                padding: '0 9px',
                                borderRadius: 8,
                                fontSize: 12,
                                fontWeight: 750,
                                border: '1px solid var(--border)',
                                background: isActive ? '#0284c7' : 'var(--surface)',
                                color: isActive ? '#fff' : 'var(--text)',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                lineHeight: 1.05,
                                touchAction: 'manipulation'
                              }}
                            >
                              <span>{pct}%</span>
                              <span style={{ fontSize: 10, opacity: 0.8 }}>
                                {formatCurrency(computedTip, currency).replace(/\.00$/, '')}
                              </span>
                            </button>
                          );
                        })
                      ) : (
                        [20, 50, 100, 200].map(amt => (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => {
                              setTipAmount(amt);
                              setCustomTipPct('');
                              setActiveAddon(null);
                            }}
                            style={{
                              height: 36,
                              padding: '0 10px',
                              borderRadius: 8,
                              fontSize: 12,
                              fontWeight: 750,
                              border: '1px solid var(--border)',
                              background: Number(tipAmount) === amt ? '#0284c7' : 'var(--surface)',
                              color: Number(tipAmount) === amt ? '#fff' : 'var(--text)',
                              cursor: 'pointer',
                              touchAction: 'manipulation'
                            }}
                          >
                            +{formatCurrency(amt, currency).replace(/\.00$/, '')}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {tipInputMode === 'percent' ? (
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="form-input"
                        placeholder="Custom tip %..."
                        value={customTipPct}
                        onChange={e => {
                          const raw = e.target.value;
                          setCustomTipPct(raw);
                          const pctVal = Math.max(0, Number(raw) || 0);
                          setTipAmount(Math.round(tipBase * pctVal) / 100);
                        }}
                        style={{ height: 40, fontSize: 13.5, flex: 1, padding: '0 10px' }}
                      />
                    ) : (
                      <input
                        type="number"
                        min="0"
                        className="form-input"
                        placeholder="Custom tip..."
                        value={tipAmount || ''}
                        onChange={e => {
                          setCustomTipPct('');
                          setTipAmount(Math.max(0, Number(e.target.value) || 0));
                        }}
                        style={{ height: 40, fontSize: 13.5, flex: 1, padding: '0 10px' }}
                      />
                    )}
                    {tipAmount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setTipAmount(0);
                          setCustomTipPct('');
                          setActiveAddon(null);
                        }}
                        style={{
                          height: 40,
                          padding: '0 10px',
                          borderRadius: 9,
                          border: '1px solid rgba(239, 68, 68, 0.35)',
                          background: 'rgba(239, 68, 68, 0.1)',
                          color: '#dc2626',
                          fontSize: 12.5,
                          fontWeight: 750,
                          cursor: 'pointer',
                          touchAction: 'manipulation'
                        }}
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveAddon(null)}
                      style={{
                        height: 40,
                        padding: '0 14px',
                        borderRadius: 9,
                        border: 'none',
                        background: '#0284c7',
                        color: '#fff',
                        fontSize: 13,
                        fontWeight: 750,
                        cursor: 'pointer',
                        touchAction: 'manipulation'
                      }}
                    >
                      Done
                    </button>
                  </div>
                </div>
                );
              })()}

              {activeAddon === 'split' && !isComplimentary && (() => {
                const splitDue = settledTotal > 0 ? remainingTotal : total;
                const sp = getCartSplitState(splitDue);
                const setLeg = (key, val) => {
                  const clamped = Math.max(0, Math.round((Number(val) || 0) * 100) / 100);
                  const str = clamped > 0 ? String(clamped) : '';
                  if (key === 'cash') setCartSplitCash(str);
                  if (key === 'upi') setCartSplitUpi(str);
                  if (key === 'card') setCartSplitCard(str);
                };
                const fillBal = (key) => {
                  const others = (key === 'cash' ? 0 : sp.cashVal) + (key === 'upi' ? 0 : sp.upiVal) + (key === 'card' ? 0 : sp.cardVal);
                  setLeg(key, Math.max(0, Math.round((sp.due - others) * 100) / 100));
                };
                return (
                  <div className="cart-inline-addon-drawer" data-testid="cart-inline-split-drawer" style={{ padding: '10px', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'inline-flex', background: 'var(--surface)', padding: 2, borderRadius: 8, border: '1px solid var(--border)' }}>
                        <button
                          type="button"
                          onClick={() => setCartSplitSubMode('mixed')}
                          style={{
                            height: 30,
                            padding: '0 10px',
                            borderRadius: 6,
                            border: 'none',
                            background: cartSplitSubMode === 'mixed' ? '#0f766e' : 'transparent',
                            color: cartSplitSubMode === 'mixed' ? '#fff' : 'var(--text-2)',
                            fontSize: 11.5,
                            fontWeight: 800,
                            cursor: 'pointer',
                            touchAction: 'manipulation'
                          }}
                        >
                          Mixed
                        </button>
                        <button
                          type="button"
                          onClick={() => setCartSplitSubMode('equal')}
                          style={{
                            height: 30,
                            padding: '0 10px',
                            borderRadius: 6,
                            border: 'none',
                            background: cartSplitSubMode === 'equal' ? '#0f766e' : 'transparent',
                            color: cartSplitSubMode === 'equal' ? '#fff' : 'var(--text-2)',
                            fontSize: 11.5,
                            fontWeight: 800,
                            cursor: 'pointer',
                            touchAction: 'manipulation'
                          }}
                        >
                          Equal Ways
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveAddon(null)}
                        aria-label="Close split panel"
                        style={{ height: 30, width: 30, borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-2)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', touchAction: 'manipulation' }}
                      >
                        <X size={14} />
                      </button>
                    </div>

                    {cartSplitSubMode === 'mixed' ? (
                      <>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                          {[
                            { key: 'cash', label: 'Cash', color: '#10b981', val: cartSplitCash, setVal: setCartSplitCash },
                            { key: 'upi', label: 'UPI', color: '#8b5cf6', val: cartSplitUpi, setVal: setCartSplitUpi },
                            { key: 'card', label: 'Card', color: '#0284c7', val: cartSplitCard, setVal: setCartSplitCard },
                          ].map(leg => (
                            <div
                              key={leg.key}
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                padding: 6,
                                borderRadius: 9,
                                background: 'var(--surface)',
                                border: cartSplitActiveLeg === leg.key ? `1.5px solid ${leg.color}` : '1px solid var(--border)',
                              }}
                            >
                              <span style={{ fontSize: 11, fontWeight: 800, color: leg.color }}>{leg.label}</span>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={leg.val}
                                onFocus={() => setCartSplitActiveLeg(leg.key)}
                                onChange={(e) => { setCartSplitActiveLeg(leg.key); leg.setVal(e.target.value); }}
                                placeholder="0"
                                style={{
                                  width: '100%',
                                  height: 36,
                                  borderRadius: 7,
                                  border: '1px solid var(--border)',
                                  background: 'var(--bg)',
                                  color: 'var(--text)',
                                  padding: '0 7px',
                                  fontSize: 13.5,
                                  fontWeight: 800,
                                  fontVariantNumeric: 'tabular-nums',
                                  boxSizing: 'border-box',
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => { setCartSplitActiveLeg(leg.key); fillBal(leg.key); }}
                                style={{
                                  height: 30,
                                  borderRadius: 6,
                                  border: '1px solid var(--border)',
                                  background: 'var(--surface-2)',
                                  color: leg.color,
                                  fontSize: 10.5,
                                  fontWeight: 800,
                                  cursor: 'pointer',
                                  touchAction: 'manipulation'
                                }}
                              >
                                {sp.mixedRemaining > 0.01 ? `Put ${formatCurrency(sp.mixedRemaining, currency).replace(/\.00$/, '')}` : 'Balance'}
                              </button>
                            </div>
                          ))}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            {[100, 200, 500].map(chip => (
                              <button
                                key={chip}
                                type="button"
                                onClick={() => {
                                  const cur = cartSplitActiveLeg === 'cash' ? sp.cashVal : cartSplitActiveLeg === 'upi' ? sp.upiVal : sp.cardVal;
                                  setLeg(cartSplitActiveLeg, cur + chip);
                                }}
                                style={{ height: 32, padding: '0 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 11, fontWeight: 750, cursor: 'pointer', touchAction: 'manipulation' }}
                              >
                                +{currency}{chip}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => {
                                const half = Math.round((sp.due / 2) * 100) / 100;
                                const rem = Math.round((sp.due - half) * 100) / 100;
                                setCartSplitCash(String(half));
                                setCartSplitUpi(String(rem));
                                setCartSplitCard('');
                              }}
                              style={{ height: 32, padding: '0 9px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 11, fontWeight: 750, cursor: 'pointer', touchAction: 'manipulation' }}
                            >
                              50/50
                            </button>
                            {(sp.mixedSum > 0) && (
                              <button
                                type="button"
                                onClick={() => { setCartSplitCash(''); setCartSplitUpi(''); setCartSplitCard(''); }}
                                style={{ height: 32, padding: '0 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-2)', fontSize: 11, fontWeight: 700, cursor: 'pointer', touchAction: 'manipulation' }}
                              >
                                Clear
                              </button>
                            )}
                          </div>
                          <span style={{ fontSize: 11.5, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: sp.mixedReady ? '#10b981' : (sp.mixedRemaining < -0.01 ? '#ef4444' : '#d97706') }}>
                            {sp.mixedReady ? 'Balanced ✓' : (sp.mixedRemaining > 0 ? `Left: ${formatCurrency(sp.mixedRemaining, currency)}` : `Over: ${formatCurrency(Math.abs(sp.mixedRemaining), currency)}`)}
                          </span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                          {[2, 3, 4].map(cnt => {
                            const each = Math.round((sp.due / cnt) * 100) / 100;
                            const active = cartEqualCount === cnt;
                            return (
                              <button
                                key={cnt}
                                type="button"
                                onClick={() => setCartEqualCount(cnt)}
                                style={{
                                  height: 40,
                                  borderRadius: 8,
                                  border: active ? '1.5px solid #0f766e' : '1px solid var(--border)',
                                  background: active ? 'rgba(15, 118, 110, 0.14)' : 'var(--surface)',
                                  color: active ? '#0f766e' : 'var(--text)',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: 11.5,
                                  fontWeight: 800,
                                  cursor: 'pointer',
                                  touchAction: 'manipulation'
                                }}
                              >
                                <span>{cnt} Ways</span>
                                <span style={{ fontSize: 10, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(each, currency)}/ea</span>
                              </button>
                            );
                          })}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                          {sp.equalShares.map((sh, idx) => (
                            <div key={sh.guest} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '5px 8px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)' }}>
                              <span style={{ fontSize: 11.5, fontWeight: 750, fontVariantNumeric: 'tabular-nums' }}>
                                G{sh.guest} · {formatCurrency(sh.amount, currency)}
                              </span>
                              <div style={{ display: 'inline-flex', gap: 4 }}>
                                {['cash', 'upi', 'card'].map(m => (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() => setCartEqualMethods(prev => prev.map((cur, i) => (i === idx ? m : cur)))}
                                    style={{
                                      height: 28,
                                      padding: '0 8px',
                                      borderRadius: 6,
                                      border: sh.method === m ? 'none' : '1px solid var(--border)',
                                      background: sh.method === m ? (m === 'cash' ? '#10b981' : m === 'upi' ? '#8b5cf6' : '#0284c7') : 'var(--surface-2)',
                                      color: sh.method === m ? '#fff' : 'var(--text-2)',
                                      fontSize: 10.5,
                                      fontWeight: 800,
                                      textTransform: 'uppercase',
                                      cursor: 'pointer',
                                      touchAction: 'manipulation'
                                    }}
                                  >
                                    {m}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 2 }}>
                      {orderType === 'dine-in' ? (
                        <button
                          type="button"
                          onClick={() => { hapticTap('light'); setShowSplitBillModal(true); }}
                          style={{ background: 'none', border: 'none', padding: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textDecoration: 'underline', cursor: 'pointer' }}
                        >
                          By Seat / Item →
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => { hapticTap('light'); handleCheckout(); }}
                          style={{ background: 'none', border: 'none', padding: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textDecoration: 'underline', cursor: 'pointer' }}
                        >
                          Voucher / Credit →
                        </button>
                      )}
                      <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 650 }}>
                        {sp.isReady ? 'Ready — tap Pay below' : 'Match total to pay'}
                      </span>
                    </div>
                  </div>
                );
              })()}

              {activeAddon === 'note' && (
                <div className="cart-inline-addon-drawer" style={{ padding: '10px', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Order note (e.g. Less spicy, No onion)..."
                      value={note}
                      onChange={e => setNote(e.target.value)}
                      style={{ height: 40, fontSize: 13, flex: 1, padding: '0 10px' }}
                    />
                    <button
                      type="button"
                      onClick={() => setActiveAddon(null)}
                      style={{
                        height: 40,
                        padding: '0 14px',
                        borderRadius: 9,
                        border: 'none',
                        background: 'var(--accent)',
                        color: '#fff',
                        fontSize: 13,
                        fontWeight: 750,
                        cursor: 'pointer',
                        touchAction: 'manipulation'
                      }}
                    >
                      Done
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {['No Onion', 'Less Spicy', 'Jain', 'Extra Hot'].map(tag => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setNote(note ? (note.includes(tag) ? note : `${note}, ${tag}`) : tag)}
                        style={{
                          height: 34,
                          padding: '0 10px',
                          borderRadius: 8,
                          fontSize: 11.5,
                          fontWeight: 650,
                          border: '1px solid var(--border)',
                          background: 'var(--surface)',
                          color: 'var(--text-2)',
                          cursor: 'pointer',
                          touchAction: 'manipulation'
                        }}
                      >
                        + {tag}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Grand Total Line */}
              <div className="cart-total-row grand-total" style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', padding: '6px 0 2px', borderTop: '1px solid var(--color-separator)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => setShowTotalsBreakdown(!showTotalsBreakdown)}
                    className="cart-breakdown-toggle-btn"
                    style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-label-primary)', fontWeight: 700, fontSize: 13 }}
                    title="Click to toggle tax and discount breakdown details"
                  >
                    <span>{t('total')}</span>
                    <span className="cart-tax-indicator" style={{ fontSize: 9, opacity: 0.7 }}>
                      {showTotalsBreakdown ? '▲' : '▼'}
                    </span>
                    {isComplimentary ? (
                      <span style={{ fontSize: 9.5, color: '#10b981', background: 'rgba(16, 185, 129, 0.12)', padding: '1px 5px', borderRadius: 4, fontWeight: 750 }}>
                        NC · ₹0
                      </span>
                    ) : (discount > 0 || appliedOffer) && (
                      <span style={{ fontSize: 9.5, color: '#10b981', opacity: 0.85, fontWeight: 600 }}>
                        (disc)
                      </span>
                    )}
                  </button>
                  {(() => {
                    const totalQty = items.reduce((sum, i) => sum + (Number(i.qty) || 1), 0);
                    return (
                      <span
                        className="cart-total-item-count"
                        style={{ fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 6, background: 'color-mix(in srgb, var(--accent, #2563eb) 14%, transparent)', color: 'var(--accent-text, #1d4ed8)' }}
                      >
                        {totalQty} {totalQty === 1 ? 'item' : 'items'}
                      </span>
                    );
                  })()}
                </div>

                {isComplimentary ? (
                  <div
                    onClick={() => setShowTotalsBreakdown(!showTotalsBreakdown)}
                    style={{ textAlign: 'right', cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 6 }}
                    title="Click to toggle breakdown"
                  >
                    <span style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', textDecoration: 'line-through', opacity: 0.65 }}>
                      {formatCurrency(subtotal, currency)}
                    </span>
                    <span style={{ fontWeight: 800, fontSize: 19, letterSpacing: '-0.02em', color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(0, currency)}
                    </span>
                  </div>
                ) : settledTotal > 0 ? (
                  <div
                    onClick={() => setShowTotalsBreakdown(!showTotalsBreakdown)}
                    style={{ cursor: 'pointer', textAlign: 'right', display: 'flex', alignItems: 'baseline', gap: 6 }}
                    title="Click to toggle tax breakdown details"
                  >
                    <span style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', textDecoration: 'line-through', opacity: 0.65 }}>
                      {formatCurrency(total, currency)}
                    </span>
                    <span className="cart-remaining-due" style={{ fontWeight: 800, fontSize: 18, fontVariantNumeric: 'tabular-nums' }}>
                      Due {formatCurrency(remainingTotal, currency)}
                    </span>
                  </div>
                ) : (
                  <span
                    onClick={() => setShowTotalsBreakdown(!showTotalsBreakdown)}
                    style={{ cursor: 'pointer', fontVariantNumeric: 'tabular-nums', fontWeight: 800, fontSize: 19, letterSpacing: '-0.02em', color: 'var(--color-label-primary)' }}
                    title="Click to toggle tax breakdown details"
                  >
                    {formatCurrency(total, currency)}
                  </span>
                )}
              </div>
              {/* Inline 1-Tap Payment Mode Strip (Zero Modal for Cash / Card / UPI / Split) */}
              {!isFloorStaff && !isComplimentary && (
                <div ref={quickPayBarRef} className="cart-quick-pay-bar has-sliding-pill" role="radiogroup" aria-label="Payment Method">
                  <SlidingTabPill
                    containerRef={quickPayBarRef}
                    activeKey={quickPayMethod}
                    className={`sliding-tab-pill sliding-tab-pill--quick-pay is-${quickPayMethod}`}
                  />
                  {[
                    { key: 'cash', label: 'Cash' },
                    { key: 'card', label: 'Card' },
                    { key: 'upi', label: 'UPI' },
                    { key: 'split', label: 'Split' },
                  ].map(pm => (
                    <button
                      key={pm.key}
                      type="button"
                      role="radio"
                      data-tab-key={pm.key}
                      aria-checked={quickPayMethod === pm.key}
                      className={`cart-quick-pay-btn is-${pm.key} ${quickPayMethod === pm.key ? 'is-active' : ''}`}
                      onClick={() => {
                        hapticTap('light');
                        setQuickPayMethod(pm.key);
                        if (pm.key === 'split') {
                          setActiveAddon(prev => (prev === 'split' && quickPayMethod === 'split' ? null : 'split'));
                        } else if (activeAddon === 'split') {
                          setActiveAddon(null);
                        }
                      }}
                    >
                      {pm.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Action Buttons (Unified Plain-English Dock Across All 3 Modes) */}
          {isKitchenActive ? (
            <div
              className={`cart-action-buttons${isFloorStaff ? ' is-floor-staff' : ''}`}
              style={{
                display: 'grid',
                gridTemplateColumns: isFloorStaff
                  ? (editingOrderId ? 'minmax(0, 1fr) minmax(0, 1.75fr)' : 'minmax(0, 1fr)')
                  : (isComplimentary
                    ? 'auto auto minmax(0, 1.35fr)'
                    : (editingOrderId
                      ? 'minmax(0, 0.78fr) minmax(0, 1.02fr) minmax(0, 0.78fr) minmax(0, 1.22fr)'
                      : 'minmax(0, 0.78fr) minmax(0, 1.22fr) minmax(0, 0.78fr) minmax(0, 1.22fr)')),
                gap: isFloorStaff ? 10 : 2,
                padding: isFloorStaff ? '10px 12px calc(12px + env(safe-area-inset-bottom, 0px))' : 0,
                boxSizing: 'border-box',
                width: '100%'
              }}
            >
              {editingOrderId && (
                <button
                  className={`btn btn-secondary btn-sm cart-hold-action-btn ${billPrinted ? 'is-printed' : ''}`}
                  id="print-prebill-btn"
                  onClick={handlePrintPreBill}
                  disabled={!items.length}
                  type="button"
                  style={{
                    minWidth: 0,
                    height: isFloorStaff ? 48 : 58,
                    padding: isFloorStaff ? '0 14px' : '0 10px',
                    borderRadius: isFloorStaff ? 12 : 0,
                    position: 'relative',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: isFloorStaff ? 6 : 0,
                    fontWeight: isFloorStaff ? 700 : undefined,
                  }}
                  title={billPrinted ? 'Pre-bill already printed. Tap to reprint.' : 'Print Customer Bill / Pre-Bill Check (F8)'}
                  aria-label="Print Customer Bill"
                >
                  {isFloorStaff && <Printer size={15} />}
                  <span className="pos-footer-icon-label" style={{ marginLeft: 0 }}>{billPrinted ? 'Bill ✓' : (isFloorStaff ? 'Pre-Bill' : 'Bill')}</span>
                </button>
              )}
              <button
                className={isFloorStaff ? 'btn btn-primary cart-action-btn-kitchen' : 'cart-action-btn-kitchen'}
                id="send-to-kitchen-btn"
                onClick={() => handleSendToKitchen()}
                disabled={!items.length}
                type="button"
                aria-label={kitchenMode === 'printer_only' ? 'Print KOT' : 'Send Order to Kitchen (KOT)'}
                style={{
                  minWidth: 0,
                  height: isFloorStaff ? 48 : 58,
                  borderRadius: isFloorStaff ? 12 : 0,
                  background: isFloorStaff ? 'var(--color-accent, #2563eb)' : undefined,
                  color: isFloorStaff ? '#ffffff' : undefined,
                  border: isFloorStaff ? 'none' : undefined,
                  opacity: items.length ? 1 : 0.4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0 10px'
                }}
                title={orderType === 'takeaway' ? 'Send to kitchen (no customer bill)' : (kitchenMode === 'printer_only' ? 'Print 3-inch Kitchen Ticket (KOT)' : 'Send order to Kitchen (KOT)')}
              >
                <span style={{ fontSize: isFloorStaff ? 14 : 'clamp(11.5px, 2.7vw, 13px)', fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {(() => {
                    const newRoundQty = editingOrderId
                      ? items.filter(i => !i.sentToKitchen).reduce((sum, i) => sum + (Number(i.qty) || 1), 0)
                      : 0;
                    const baseLabel = (kitchenMode === 'printer_only' || !editingOrderId) ? (isFloorStaff ? 'Send to Kitchen' : 'KOT') : 'Send KOT';
                    return newRoundQty > 0 ? (isFloorStaff ? `Send KOT (${newRoundQty})` : `KOT (${newRoundQty})`) : baseLabel;
                  })()}
                </span>
              </button>
              {!isFloorStaff && !editingOrderId && (
                <button
                  className="btn btn-secondary btn-sm cart-kot-print-btn"
                  id="send-kot-print-btn"
                  onClick={() => handleSendToKitchen({ printBill: true })}
                  disabled={!items.length}
                  type="button"
                  aria-label="Send KOT and Print Customer Bill"
                  style={{
                    minWidth: 0,
                    height: 58,
                    borderRadius: 0,
                    opacity: items.length ? 1 : 0.4,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 6px',
                    fontSize: 'clamp(11.5px, 2.7vw, 13px)',
                    fontWeight: 750,
                    whiteSpace: 'nowrap'
                  }}
                  title="Send to kitchen (with station KOT if printer enabled) & print Customer Bill"
                >
                  KOT &amp; Print
                </button>
              )}
              {!isFloorStaff && (
                isComplimentary ? (
                  <button
                    className="cart-action-btn-checkout"
                    id="checkout-btn"
                    onClick={() => handleCheckout({ skipDeliveryCheck: true })}
                    disabled={!items.length}
                    type="button"
                    style={{
                      minWidth: 0,
                      height: 58,
                      borderRadius: 0,
                      opacity: items.length ? 1 : 0.4,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '0 10px',
                      background: 'var(--pay)'
                    }}
                    title="Settle Free / Complimentary order"
                  >
                    <span style={{ fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>Settle Free</span>
                  </button>
                ) : isAggregatorDelivery ? (
                  renderAggregatorSettleButtons()
                ) : (
                  <>
                    <button
                      type="button"
                      id="checkout-btn"
                      className="cart-pay-only-btn"
                      onClick={() => {
                        if (settledTotal > 0) {
                          handleCheckout();
                        } else {
                          handleQuickSettleWithMethod(quickPayMethod, { shouldPrintReceipt: false });
                        }
                      }}
                      disabled={!items.length}
                      style={{
                        minWidth: 0,
                        height: 48,
                        borderRadius: 10,
                        opacity: items.length ? 1 : 0.4,
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        lineHeight: 1.1,
                        padding: '0 8px',
                        cursor: items.length ? 'pointer' : 'not-allowed',
                        fontSize: 'clamp(11.5px, 2.7vw, 13px)',
                        fontWeight: 800,
                        whiteSpace: 'nowrap',
                        touchAction: 'manipulation'
                      }}
                      title={`Settle with ${quickPayMethod.toUpperCase()} (No Receipt)`}
                    >
                      <span>Pay</span>
                      <span className="cart-pay-method-sub" style={{ fontSize: 10, fontWeight: 750, letterSpacing: '0.03em' }}>
                        {quickPayMethod.toUpperCase()}
                      </span>
                    </button>
                    <button
                      className="cart-action-btn-checkout"
                      id="checkout-print-btn"
                      onClick={() => {
                        if (settledTotal > 0) {
                          handleCheckout();
                        } else {
                          handleQuickSettleWithMethod(quickPayMethod, { shouldPrintReceipt: true });
                        }
                      }}
                      disabled={!items.length}
                      type="button"
                      style={{
                        minWidth: 0,
                        height: 58,
                        borderRadius: 0,
                        opacity: items.length ? 1 : 0.4,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 6px',
                        color: '#ffffff'
                      }}
                      title={`Settle with ${quickPayMethod.toUpperCase()} & Print Receipt`}
                    >
                      <span style={{ fontSize: 'clamp(11.5px, 2.7vw, 13px)', fontWeight: 800, whiteSpace: 'nowrap' }}>
                        Pay &amp; Print
                      </span>
                    </button>
                  </>
                )
              )}
            </div>
          ) : (
            <div
              className="cart-action-buttons cart-action-buttons--simple"
              style={{
                display: 'grid',
                gridTemplateColumns: isComplimentary ? 'minmax(70px, 0.7fr) 1fr' : 'minmax(0, 0.78fr) minmax(0, 0.78fr) minmax(0, 1.22fr)',
                gap: 2,
                padding: 0,
                boxSizing: 'border-box',
                width: '100%'
              }}
            >
              {editingOrderId ? (
                <button
                  className={`btn btn-secondary ${billPrinted ? 'is-printed' : ''}`}
                  id="print-prebill-btn"
                  onClick={handlePrintPreBill}
                  disabled={!items.length}
                  type="button"
                  style={{
                    minWidth: 0,
                    height: 58,
                    padding: '0 8px',
                    borderRadius: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    fontSize: 12.5,
                    fontWeight: 750,
                  }}
                  title={billPrinted ? 'Pre-bill already printed. Tap to reprint.' : 'Print Customer Bill / Pre-Bill Check (F8)'}
                  aria-label="Print Customer Bill"
                >
                  <Printer size={16} style={{ flexShrink: 0 }} />
                  <span>{billPrinted ? 'Bill ✓' : 'Bill'}</span>
                </button>
              ) : (
                <button
                  className="btn btn-secondary"
                  id="hold-order-btn"
                  onClick={handleHoldOrder}
                  disabled={!items.length}
                  type="button"
                  style={{
                    minWidth: 0,
                    height: 58,
                    padding: '0 8px',
                    borderRadius: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    fontSize: 12.5,
                    fontWeight: 750,
                  }}
                  title="Hold / Park Order (Resume anytime)"
                  aria-label="Hold Order"
                >
                  <PauseCircle size={16} style={{ flexShrink: 0 }} />
                  <span>Hold</span>
                </button>
              )}
              {isComplimentary ? (
                <button
                  className="cart-checkout-btn"
                  id="checkout-btn"
                  onClick={() => handleQuickSettleWithMethod(quickPayMethod)}
                  disabled={!items.length}
                  type="button"
                  style={{
                    minWidth: 0,
                    height: 58,
                    borderRadius: 0,
                    opacity: items.length ? 1 : 0.4,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 8px',
                    background: 'var(--pay)'
                  }}
                >
                  <span className="cart-checkout-title" style={{ fontSize: 13.5, fontWeight: 800, whiteSpace: 'nowrap' }}>Settle Free</span>
                </button>
              ) : isAggregatorDelivery ? (
                renderAggregatorSettleButtons()
              ) : (
                <>
                  <button
                    type="button"
                    id="checkout-btn"
                    className="cart-pay-only-btn"
                    onClick={() => handleQuickSettleWithMethod(quickPayMethod, { shouldPrintReceipt: false })}
                    disabled={!items.length}
                    style={{
                      minWidth: 0,
                      height: 58,
                      borderRadius: 0,
                      opacity: items.length ? 1 : 0.4,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      lineHeight: 1.05,
                      padding: '0 8px',
                      cursor: items.length ? 'pointer' : 'not-allowed',
                      fontSize: 13,
                      fontWeight: 800,
                      whiteSpace: 'nowrap',
                      touchAction: 'manipulation'
                    }}
                    title={`Settle with ${quickPayMethod.toUpperCase()} (No Receipt)`}
                  >
                    <span>Pay</span>
                    <span className="cart-pay-method-sub" style={{ fontSize: 10, fontWeight: 750, letterSpacing: '0.03em' }}>
                      {quickPayMethod.toUpperCase()}
                    </span>
                  </button>
                  <button
                    className="cart-checkout-btn"
                    id="checkout-print-btn"
                    onClick={() => handleQuickSettleWithMethod(quickPayMethod, { shouldPrintReceipt: true })}
                    disabled={!items.length}
                    type="button"
                    style={{
                      minWidth: 0,
                      height: 58,
                      borderRadius: 0,
                      opacity: items.length ? 1 : 0.4,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '0 6px',
                      color: '#ffffff'
                    }}
                    title={`Settle with ${quickPayMethod.toUpperCase()} & Print Receipt`}
                  >
                    <span className="cart-checkout-title" style={{ fontSize: 'clamp(11.5px, 2.7vw, 13px)', fontWeight: 800, whiteSpace: 'nowrap' }}>
                      Pay &amp; Print
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      {showTableSel && (
        <TableSelectModal
          restaurantId={restaurant?.id}
          currency={currency}
          tableOrders={tableOrders}
          selectedTableName={!editingOrderId ? tableName : null}
          pendingItemCount={!editingOrderId ? items.reduce((s, i) => s + (Number(i.qty) || 1), 0) : 0}
          pendingTotal={!editingOrderId ? total : 0}
          confirmActionLabel={
            tableSelAction === 'kitchen-print'
              ? 'Add & Print Bill'
              : tableSelAction === 'kitchen'
                ? 'Add & Send KOT'
                : null
          }
          onClearTable={() => {
            hapticTap('light');
            setTable(null, null);
            setShowTableSel(false);
          }}
          onOpenFloorMap={() => {
            setShowTableSel(false);
            navigate('/tables');
          }}
          onSelect={async (id, name, activeOrder) => {
            setShowTableSel(false);
            if (orderActionLockRef.current) return;

            const freshActiveOrder = activeOrder?.id
              ? ((useOrderStore.getState().activeOrders || []).find(o => o.id === activeOrder.id) || activeOrder)
              : activeOrder;

            // Case 1: Table is occupied and has an active order
            if (freshActiveOrder) {
              if (items.length === 0) {
                // Empty cart: Load running order directly (cart header updates immediately)
                hapticTap('light');
                loadOrderToCart(freshActiveOrder);
                originalOrderItemsRef.current = freshActiveOrder.items ?? [];
                return;
              } else {
                // Cart already has items: keep existing sent items untouched and append new items as an add-on round
                const currentCartItems = [...items];
                const hasKitchenCartItems = currentCartItems.some(ci => !ci.skipKitchen);
                loadOrderToCart(freshActiveOrder);
                currentCartItems.forEach(cartItem => {
                  addItem({
                    ...cartItem,
                    prepState: cartItem.skipKitchen ? 'served' : 'fired',
                    status: cartItem.skipKitchen ? 'served' : 'pending'
                  });
                });
                // Cache the ORIGINAL (server-side) items for void checks
                originalOrderItemsRef.current = freshActiveOrder.items ?? [];

                const isKitchenAction = tableSelAction === 'kitchen' || tableSelAction === 'kitchen-print';
                const shouldAlsoPrintBill = tableSelAction === 'kitchen-print';
                if (isKitchenAction) {
                  orderActionLockRef.current = true;
                  try {
                    const mergedState = useOrderStore.getState();
                    const mergedItems = [...(mergedState.items || [])];
                    const mergedTaxInfo = mergedState.getTaxInfo(restaurant);
                    const mergedSubtotal = mergedState.getSubtotal();
                    const mergedDiscountAmount = mergedState.getDiscountAmount();
                    const mergedPackagingAmount = mergedState.getPackagingAmount ? mergedState.getPackagingAmount(restaurant) : 0;
                    const mergedRoundOffAmount = mergedState.getRoundOffAmount ? mergedState.getRoundOffAmount(restaurant) : 0;
                    const mergedTotal = mergedState.getTotal(restaurant);
                    const snapBillOrder = shouldAlsoPrintBill ? {
                      id: freshActiveOrder.id,
                      type: 'dine-in',
                      tableName: name,
                      token: modes.includes('token') ? (freshActiveOrder.token || mergedState.tokenNumber) : null,
                      customerName: mergedState.customerName || (mergedState.customer?.name ?? ''),
                      customerPhone: mergedState.customerPhone,
                      customerGstin: mergedState.customerGstin || mergedState.customer?.gstin || '',
                      subtotal: mergedSubtotal,
                      discount: mergedState.discount,
                      discountType: mergedState.discountType,
                      discountAmount: mergedDiscountAmount,
                      appliedOffer: mergedState.appliedOffer ?? null,
                      promoDiscount: mergedState.getPromoDiscountAmount ? mergedState.getPromoDiscountAmount() : 0,
                      pointsDiscount: mergedState.getPointsDiscountAmount ? mergedState.getPointsDiscountAmount() : 0,
                      serviceChargeAmount: mergedState.getServiceChargeAmount ? mergedState.getServiceChargeAmount(restaurant) : 0,
                      packagingAmount: mergedPackagingAmount,
                      roundOffAmount: mergedRoundOffAmount,
                      total: mergedTotal,
                      paymentMethod: 'UNPAID',
                      currency,
                      note: mergedState.note,
                    } : null;
                    const snapTaxInfo = mergedTaxInfo;
                    if (modes.includes('token') && !mergedState.tokenNumber && !freshActiveOrder.token) {
                      const issued = await issueToken(restaurant.id);
                      setToken(issued);
                    }
                    setPaymentMethod('unpaid');
                    const res = await submitOrder(restaurant, staffDoc?.id, { optimistic: true, billPrinted: shouldAlsoPrintBill });
                    if (!res.ok) { toast.error(res.error); return; }
                    toast.success(
                      shouldAlsoPrintBill
                        ? `Added & bill printed · Table ${name}`
                        : (isKitchenActive && hasKitchenCartItems
                          ? `Added & sent to kitchen · Table ${name}`
                          : (hasKitchenCartItems ? `Added to Table ${name}` : `Added to Table ${name} (Counter · No KOT)`)),
                      { id: 'pos-action' }
                    );
                    if (hasKitchenCartItems && kitchenMode !== 'display_only' && kitchenMode !== 'disabled' && kitchenConfig?.autoPrintOnDineIn !== false) {
                      printKitchenTickets({
                        restaurant,
                        order: {
                          id: freshActiveOrder.id,
                          tableName: name,
                          tableId: id,
                          type: 'dine-in',
                          token: modes.includes('token') ? (freshActiveOrder.token || mergedState.tokenNumber || null) : null,
                          customerName: mergedState.customerName || (mergedState.customer?.name ?? ''),
                          note: mergedState.note || '',
                          isOffline: Boolean(res.isOffline),
                        },
                        items: currentCartItems,
                        staffName: staffDoc?.name || 'Waiter',
                        ticketTitle: 'ADD-ON KOT',
                      });
                    }
                    if (shouldAlsoPrintBill && snapBillOrder) {
                      markBillPrinted(restaurant.id, freshActiveOrder.id, staffDoc?.name || 'Cashier');
                      printReceipt({
                        restaurant,
                        order: snapBillOrder,
                        items: mergedItems,
                        taxInfo: snapTaxInfo,
                        staffName: staffDoc?.name || 'Cashier',
                        isManual: true,
                      });
                    }
                  } finally {
                    orderActionLockRef.current = false;
                  }
                } else {
                  toast.success(`Merged into Table ${name}`, { id: 'pos-action' });
                }
                return;
              }
            }

            // Case 2: Table is free
            setTable(id, name);
            const isKitchenFreeAction = tableSelAction === 'kitchen' || tableSelAction === 'kitchen-print';
            const shouldAlsoPrintBillFree = tableSelAction === 'kitchen-print';
            if (items.length && isKitchenFreeAction) {
              await handleSendToKitchen({ printBill: shouldAlsoPrintBillFree, tableId: id, tableName: name });
            } else {
              hapticTap('light');
            }
          }}
          onClose={() => setShowTableSel(false)}
        />
      )}
      {showPayment && (
        <PaymentModal
          total={total}
          currency={currency}
          onConfirm={handlePaymentConfirm}
          onClose={handleClosePaymentModal}
          isExistingOrder={Boolean(editingOrderId)}
          kitchenEnabled={kitchenMode !== 'disabled' && !hasNoKitchen}
          onOpenSplitManager={() => {
            setShowPayment(false);
            setShowSplitBillModal(true);
          }}
        />
      )}
      {showSplitBillModal && (
        <Suspense fallback={null}>
          <SplitBillModal
          isOpen={showSplitBillModal}
          onClose={() => setShowSplitBillModal(false)}
          items={items}
          tableName={tableName}
          tableId={tableId}
          restaurant={restaurant}
          currency={currency}
          orderDiscount={discount}
          orderDiscountType={discountType}
          editingOrderId={editingOrderId}
          settledChecks={settledChecks}
          onSettleCheck={async (check, method, details) => {
            await settleSubCheck(restaurant, check, method, details);
          }}
          onSettleMixedPayment={async (splitLegs) => {
            useOrderStore.setState({
              paymentMethod: 'split',
              splitPayments: splitLegs,
            });
            setShowSplitBillModal(false);
            await handlePaymentConfirm({ shouldPrintReceipt: true });
          }}
          onCompleteOrder={async () => {
            setShowSplitBillModal(false);
            if (tableId) {
              useTableStore.getState().setTableStatus(restaurant?.id, tableId, 'free', null);
            }
            clearCart();
          }}
          />
        </Suspense>
      )}
      {activeModifierItem && (
        <ModifierModal
          item={activeModifierItem}
          currency={currency}
          initialModifiers={editingModifierCartItem?.selectedModifiers ?? null}
          initialQty={editingModifierCartItem?.qty ?? 1}
          submitLabel={editingModifierCartItem ? 'Update' : 'Add'}
          onClose={() => {
            setActiveModifierItem(null);
            setEditingModifierCartItem(null);
          }}
          onConfirm={(selectedModifiers, flatPrice, qty = 1) => {
            // Check if multiple portions were selected (bulk array)
            if (Array.isArray(selectedModifiers) && selectedModifiers.length > 0 && selectedModifiers[0].selectedModifiers) {
              selectedModifiers.forEach((entry, idx) => {
                const entryMods = entry.selectedModifiers || [];
                const entryPrice = entry.flatPrice;
                const entryQty = Math.max(1, parseInt(entry.qty, 10) || 1);
                const customId = activeModifierItem.id + '-' + entryMods.map(m => `${m.modifierGroupId ? m.modifierGroupId + ':' : ''}${m.qty > 1 ? `${m.id}x${m.qty}` : m.id}`).sort().join('-');
                const cartItem = {
                  ...activeModifierItem,
                  id: customId,
                  menuItemId: activeModifierItem.id,
                  name: activeModifierItem.name,
                  selectedModifiers: entryMods,
                  modifierTotal: entryPrice,
                  price: entryPrice,
                  qty: entryQty
                };
                if (editingModifierCartItem && idx === 0) {
                  replaceCartItem(editingModifierCartItem, cartItem);
                } else {
                  addItem(cartItem);
                }
              });
              setActiveModifierItem(null);
              setEditingModifierCartItem(null);
              return;
            }

            // Single item flow
            const isVariant = flatPrice !== undefined && flatPrice !== null;
            const modifierTotal = isVariant
              ? 0
              : selectedModifiers.reduce((sum, m) => sum + m.priceAdd, 0);
            const unitPrice = isVariant
              ? flatPrice
              : (activeModifierItem.price + modifierTotal);
            const customId = activeModifierItem.id + '-' + selectedModifiers.map(m => (m.qty > 1 ? `${m.id}x${m.qty}` : m.id)).sort().join('-');
            const itemQty = Math.max(1, parseInt(qty, 10) || 1);
            const cartItem = {
              ...activeModifierItem,
              id: customId,
              menuItemId: activeModifierItem.id,
              name: activeModifierItem.name,
              selectedModifiers,
              modifierTotal: isVariant ? flatPrice : modifierTotal,
              price: unitPrice,
              qty: itemQty
            };
            if (editingModifierCartItem) {
              replaceCartItem(editingModifierCartItem, cartItem);
            } else {
              addItem(cartItem);
            }
            setActiveModifierItem(null);
            setEditingModifierCartItem(null);
          }}
        />
      )}


      {/* Open / Custom Item Modal */}
      <Suspense fallback={null}>
        {showOpenItemModal && (
          <OpenItemModal
            isOpen={showOpenItemModal}
            onClose={() => setShowOpenItemModal(false)}
            onAdd={(customItem) => addItem(customItem)}
            currency={currency}
          />
        )}

        {/* Digital Receipt Modal (QR & WhatsApp sharing) */}
        {digitalReceiptOrder && (
          <DigitalReceiptModal
            order={digitalReceiptOrder}
            restaurant={restaurant}
            currency={currency}
            onClose={() => setDigitalReceiptOrder(null)}
            onPrint={() => {
              printReceiptSingle({
                restaurant,
                order: digitalReceiptOrder,
                items: digitalReceiptOrder.items || [],
                staffName: staffDoc?.name || 'Cashier'
              });
            }}
            onPrintA4={() => {
              printInvoiceA4({
                restaurant,
                order: digitalReceiptOrder,
                items: digitalReceiptOrder.items || [],
                staffName: staffDoc?.name || 'Cashier'
              });
            }}
          />
        )}

        {/* Offers & BOGO Drawer Modal */}
        {showOffersDrawer && (
          <OffersDrawerModal
            isOpen={showOffersDrawer}
            onClose={() => setShowOffersDrawer(false)}
            items={items}
            subtotal={subtotal}
            currency={currency}
            restaurant={restaurant}
            appliedOffer={appliedOffer}
            onApplyOffer={(offer) => setAppliedOffer(offer)}
            onRemoveOffer={() => clearAppliedOffer()}
            onQuickAddItem={(item) => addItem(item)}
          />
        )}

        {/* Held / Parked Orders Modal */}
        {showHeldOrdersModal && (
          <HeldOrdersModal
            isOpen={showHeldOrdersModal}
            onClose={() => setShowHeldOrdersModal(false)}
            heldOrders={heldOrders}
            onResume={(heldId) => handleResumeHeldOrder(heldId)}
            onDiscard={(heldId) => discardHeldOrder(heldId)}
            onClearAll={() => clearAllHeldOrders()}
            currency={currency}
          />
        )}

        {/* Cashier Device-Local Terminal Printers Modal */}
        {showTerminalPrinterModal && (
          <TerminalPrinterModal
            isOpen={showTerminalPrinterModal}
            onClose={() => setShowTerminalPrinterModal(false)}
            restaurant={restaurant}
            staffName={staffDoc?.name || 'Cashier'}
          />
        )}

        {/* Instant All Categories Grid Modal (Desktop Template 1 + Mobile Popup for all templates) */}
        {showCategoryModal && (
          <CategoryGridModal
            isOpen={showCategoryModal}
            onClose={() => setShowCategoryModal(false)}
            categories={categories}
            activeCat={activeCat}
            onSelectCategory={(catId) => {
              setActiveCat(catId);
              setCatFirstOverview(false);
              setSearch('');
            }}
            onOpenCustomItem={() => setShowOpenItemModal(true)}
          />
        )}
      </Suspense>

      {/* Till Drawer Modal */}
      {showTillModal && activeShift && (() => {
        const drops = activeShift?.cashDrops ?? [];
        const paidOuts = activeShift?.paidOuts ?? [];
        const cashIns = activeShift?.cashIns ?? [];
        const dropsAmt = drops.reduce((sum, d) => sum + (d.amount || 0), 0);
        const paidOutsAmt = paidOuts.reduce((sum, p) => sum + (p.amount || 0), 0);
        const cashInsAmt = cashIns.reduce((sum, c) => sum + (c.amount || 0), 0);
        const reconciled = dayEndOverview.reconciled;
        const shiftCashAmt = reconciled ? reconciled.cashSalesAmount : (activeShift?.cashSalesAmount || 0);
        const shiftCashCount = reconciled ? reconciled.cashSalesCount : (activeShift?.cashSalesCount || 0);
        const shiftCardAmt = reconciled ? reconciled.cardSalesAmount : (activeShift?.cardSalesAmount || 0);
        const shiftCardCount = reconciled ? reconciled.cardSalesCount : (activeShift?.cardSalesCount || 0);
        const shiftUpiAmt = reconciled ? reconciled.upiSalesAmount : (activeShift?.upiSalesAmount || 0);
        const shiftUpiCount = reconciled ? reconciled.upiSalesCount : (activeShift?.upiSalesCount || 0);
        const totalSalesAmt = reconciled ? reconciled.totalSalesAmount : (shiftCashAmt + shiftCardAmt + shiftUpiAmt);
        const totalOrdersCount = reconciled ? reconciled.totalOrdersCount : (shiftCashCount + shiftCardCount + shiftUpiCount);
        const shiftDiscountTotal = reconciled ? (reconciled.discountTotal || 0) : (activeShift?.discountTotal || 0);
        const shiftPromoDiscount = reconciled ? (reconciled.promoDiscountTotal || 0) : (activeShift?.promoDiscountTotal || 0);
        const shiftManualDiscount = reconciled ? (reconciled.manualDiscountTotal || 0) : (activeShift?.manualDiscountTotal || 0);
        const shiftPointsDiscount = reconciled ? (reconciled.pointsDiscountTotal || 0) : (activeShift?.pointsDiscountTotal || 0);
        const shiftCompTotal = reconciled ? (reconciled.compTotal || 0) : (activeShift?.compTotal || 0);
        const shiftCompCount = reconciled ? (reconciled.compCount || 0) : (activeShift?.compCount || 0);
        const shiftDiscountedOrders = reconciled ? (reconciled.discountedOrderCount || 0) : (activeShift?.discountedOrderCount || 0);
        const shiftDiscountData = {
          discountTotal: shiftDiscountTotal,
          promoDiscountTotal: shiftPromoDiscount,
          manualDiscountTotal: shiftManualDiscount,
          pointsDiscountTotal: shiftPointsDiscount,
          compTotal: shiftCompTotal,
          compCount: shiftCompCount,
          discountedOrderCount: shiftDiscountedOrders,
        };
        const derivedExpected = activeShift ? Math.round(((Number(activeShift.startCash) || 0) + shiftCashAmt + cashInsAmt - dropsAmt - paidOutsAmt) * 100) / 100 : 0;
        const expectedCash = isNaN(derivedExpected) ? (activeShift?.expectedCash ?? activeShift?.startCash ?? 0) : derivedExpected;

        const hasCountedInput = closeCountedCash.toString().trim() !== '';
        const countedNum = hasCountedInput ? parseFloat(closeCountedCash) || 0 : null;
        const variance = countedNum !== null ? Math.round((countedNum - expectedCash) * 100) / 100 : null;
        const isManagerOrAdmin = ['admin', 'owner', 'super_admin', 'manager'].includes(staffDoc?.role || '');
        const blindCloseActive = Boolean((restaurant?.blindCloseShift ?? restaurant?.settings?.blindCloseShift) && !isManagerOrAdmin);
        const keptInputNum = closeKeptFloat.toString().trim() !== '' ? (parseFloat(closeKeptFloat) || 0) : 0;
        const depositInputNum = closeDepositCash.toString().trim() !== '' ? (parseFloat(closeDepositCash) || 0) : Math.max(0, Math.round(((countedNum || 0) - keptInputNum) * 100) / 100);
        const closeSplitInvalid = countedNum !== null && (keptInputNum < 0 || depositInputNum < 0 || keptInputNum > countedNum + 0.01 || depositInputNum > countedNum + 0.01);

        const applyCountedCash = (rawVal) => {
          setCloseCountedCash(rawVal);
          const trimmed = String(rawVal ?? '').trim();
          if (!trimmed) {
            setCloseKeptFloat('');
            setCloseDepositCash('');
            setCloseSplitTouched(false);
            return;
          }
          const c = Math.max(0, parseFloat(trimmed) || 0);
          if (!closeSplitTouched) {
            const startFloat = Math.max(0, Number(activeShift?.startCash) || 0);
            const defaultKeep = dropsAmt > 0
              ? c
              : (startFloat > 0 ? Math.min(c, startFloat) : 0);
            const roundedKeep = Math.round(defaultKeep * 100) / 100;
            const roundedDep = Math.max(0, Math.round((c - roundedKeep) * 100) / 100);
            setCloseKeptFloat(String(roundedKeep));
            setCloseDepositCash(String(roundedDep));
          } else {
            const k = Math.min(c, Math.max(0, parseFloat(closeKeptFloat) || 0));
            const roundedKeep = Math.round(k * 100) / 100;
            const roundedDep = Math.max(0, Math.round((c - roundedKeep) * 100) / 100);
            setCloseKeptFloat(String(roundedKeep));
            setCloseDepositCash(String(roundedDep));
          }
        };

        const handleKeptFloatChange = (rawVal) => {
          setCloseSplitTouched(true);
          setCloseKeptFloat(rawVal);
          const c = Math.max(0, countedNum || 0);
          const k = Math.max(0, parseFloat(rawVal) || 0);
          setCloseDepositCash(String(Math.max(0, Math.round((c - k) * 100) / 100)));
        };

        const handleDepositCashChange = (rawVal) => {
          setCloseSplitTouched(true);
          setCloseDepositCash(rawVal);
          const c = Math.max(0, countedNum || 0);
          const d = Math.max(0, parseFloat(rawVal) || 0);
          setCloseKeptFloat(String(Math.max(0, Math.round((c - d) * 100) / 100)));
        };

        const updateDenom = (denom, val) => {
          const next = { ...denominations, [denom]: val };
          setDenominations(next);
          let sum = 0;
          let hasAnyEntry = false;
          [500, 200, 100, 50, 20, 10].forEach(d => {
            if (String(next[d] ?? '').trim() !== '') hasAnyEntry = true;
            const qty = parseInt(next[d], 10);
            if (!isNaN(qty) && qty > 0) sum += qty * d;
          });
          if (String(next.coins ?? '').trim() !== '') hasAnyEntry = true;
          const coins = parseFloat(next.coins);
          if (!isNaN(coins) && coins > 0) sum += coins;
          applyCountedCash(hasAnyEntry ? sum.toString() : '');
        };

        const printXReport = () => {
          const openedDate = activeShift.openedAt ? new Date(activeShift.openedAt.seconds ? activeShift.openedAt.seconds * 1000 : activeShift.openedAt).toLocaleString() : '';
          const formatMonospace = (label, value) => {
            const paddingLen = 38 - label.length - value.length;
            const pad = paddingLen > 0 ? '.'.repeat(paddingLen) : ' ';
            return `${label}${pad}${value}\n`;
          };
          let report = `======================================\n`;
          report += `          ${restaurant?.name?.toUpperCase() || 'POS RESTAURANT'}\n`;
          report += `          X-REPORT: MID-SHIFT AUDIT    \n`;
          report += `======================================\n`;
          report += `Shift ID: ${activeShift.id?.substring(0, 8) || 'N/A'}\n`;
          report += `Opened By: ${activeShift.openedBy || 'N/A'}\n`;
          report += `Opened At: ${openedDate}\n`;
          report += `Printed At: ${new Date().toLocaleString()}\n`;
          report += `--------------------------------------\n`;
          report += formatMonospace('STARTING FLOAT', formatCurrency(activeShift.startCash || 0, currency));
          report += `--------------------------------------\n`;
          report += formatMonospace(`CASH SALES (${shiftCashCount})`, formatCurrency(shiftCashAmt, currency));
          report += formatMonospace(`CARD SALES (${shiftCardCount})`, formatCurrency(shiftCardAmt, currency));
          report += formatMonospace(`UPI SALES (${shiftUpiCount})`, formatCurrency(shiftUpiAmt, currency));
          report += `--------------------------------------\n`;
          report += formatMonospace('TOTAL SALES', formatCurrency(totalSalesAmt, currency));
          report += formatShiftDiscountLines(shiftDiscountData, currency);
          report += `--------------------------------------\n`;
          report += formatMonospace('CASH ADDED (IN)', `+${formatCurrency(cashInsAmt, currency)}`);
          report += formatMonospace('TOTAL CASH DROPS', `-${formatCurrency(dropsAmt, currency)}`);
          report += formatMonospace('TOTAL PAID-OUTS', `-${formatCurrency(paidOutsAmt, currency)}`);
          report += `--------------------------------------\n`;
          report += formatMonospace('EXPECTED CASH', formatCurrency(expectedCash, currency));
          report += `======================================\n\n`;
          report += `Audited By: __________________________\n`;

          printTextReport('X-Report (Mid-Shift)', report);
        };

        const movementsList = [
          ...cashIns.map(c => ({ ...c, kind: 'cash_in', kindLabel: 'Cash Added' })),
          ...drops.map(d => ({ ...d, kind: 'drop', kindLabel: 'Safe Drop' })),
          ...paidOuts.map(p => ({ ...p, kind: 'paidout', kindLabel: 'Expense Paid-Out' }))
        ].sort((a, b) => {
          const tA = a.timestamp?.seconds ? a.timestamp.seconds * 1000 : new Date(a.timestamp || 0).getTime();
          const tB = b.timestamp?.seconds ? b.timestamp.seconds * 1000 : new Date(b.timestamp || 0).getTime();
          return tB - tA;
        });

        const cutoffHour = restaurant?.businessDayCutoffHour ?? restaurant?.settings?.businessDayCutoffHour ?? 4;
        const currentBusinessDayStartMs = getBusinessDayRange(cutoffHour, 0).startMs;
        const activeShiftOpenedMs = activeShift.openedAt?.seconds
          ? activeShift.openedAt.seconds * 1000
          : (activeShift.openedAt ? new Date(activeShift.openedAt).getTime() : null);
        const isPriorBusinessDayShift = Boolean(activeShiftOpenedMs && activeShiftOpenedMs < currentBusinessDayStartMs);

        return (
          <div
            onClick={e => e.target === e.currentTarget && setShowTillModal(false)}
            className="modal-overlay"
            style={{ zIndex: 1000 }}
          >
            <div
              className="modal till-modal-card"
            >
              {/* Header */}
              <div className="till-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div className="till-header-icon-pill">
                    <Wallet size={18} />
                  </div>
                  <div>
                    <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0, color: 'var(--color-label)', letterSpacing: '-0.01em' }}>
                      Cash Drawer
                    </h2>
                    <span style={{ fontSize: 12, color: 'var(--color-label-tertiary)', marginTop: 1, display: 'block' }}>
                      Opened by <strong style={{ color: 'var(--color-label-secondary)' }}>{activeShift?.openedBy || 'Staff'}</strong>
                      {activeShift?.openedAt && (
                        <span> · {new Date(activeShift.openedAt.seconds ? activeShift.openedAt.seconds * 1000 : activeShift.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      )}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {!blindCloseActive && (
                    <>
                      <button
                        type="button"
                        onClick={handlePrintDaySummary}
                        className="btn btn-secondary btn-sm"
                        style={{ height: 38, padding: '0 10px', borderRadius: 10, fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                        title="Print combined Business Day sales summary (all shifts)"
                      >
                        <Receipt size={14} />
                        <span>Day Sales</span>
                      </button>
                      <button
                        type="button"
                        onClick={printXReport}
                        className="btn btn-secondary btn-sm"
                        style={{ height: 38, padding: '0 12px', borderRadius: 10, fontSize: 12.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        title="Print current drawer summary"
                      >
                        <Printer size={15} />
                        <span>Print</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowTillModal(false)}
                    className="btn btn-secondary btn-icon"
                    style={{ width: 38, height: 38, borderRadius: 10, padding: 0 }}
                    title="Close"
                    aria-label="Close Cash Drawer"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Segmented Tab Navigation */}
              {/* Tabs — Most Used First */}
              <div className="till-tabs">
                <button
                  type="button"
                  onClick={() => setTillModalTab('summary')}
                  className={`till-tab-btn ${tillModalTab === 'summary' ? 'active' : ''}`}
                  style={{ minHeight: 40 }}
                >
                  <LayoutGrid size={14} />
                  <span>Summary</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTillModalTab('close')}
                  className={`till-tab-btn close-tab ${tillModalTab === 'close' ? 'active' : ''}`}
                  style={{ minHeight: 40 }}
                >
                  <Lock size={14} />
                  <span>Close Drawer</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTillModalTab('movement')}
                  className={`till-tab-btn ${tillModalTab === 'movement' ? 'active' : ''}`}
                  style={{ minHeight: 40 }}
                >
                  <ArrowDownRight size={14} />
                  <span>Cash In / Out</span>
                  {(drops.length > 0 || paidOuts.length > 0 || cashIns.length > 0) && (
                    <span className="till-tab-badge">
                      {drops.length + paidOuts.length + cashIns.length}
                    </span>
                  )}
                </button>
              </div>

              {/* Modal Body Scrollable */}
              <div style={{ padding: '16px 20px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 14 }}>
                {tillModalTab === 'summary' && (
                  <>
                    {isPriorBusinessDayShift && (
                      <div className="dayend-warning-banner" style={{ padding: '10px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <AlertTriangle size={16} style={{ color: '#f59e0b', flexShrink: 0 }} />
                          <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', lineHeight: 1.35 }}>
                            <strong style={{ color: '#f59e0b' }}>Open from previous business day</strong>
                            {' '}({new Date(activeShiftOpenedMs).toLocaleDateString([], { month: 'short', day: 'numeric' })} {new Date(activeShiftOpenedMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}) — close this drawer to start a fresh shift for today.
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Cash in Drawer Hero Banner */}
                    <div className="till-hero-banner">
                      <div className="till-hero-top">
                        <div>
                          <div className="till-hero-title">
                            <Coins size={14} />
                            <span>{blindCloseActive ? 'Blind Closeout Active' : 'Cash in This Drawer'}</span>
                          </div>
                          <div className="till-hero-value">
                            {blindCloseActive ? 'Hidden until close' : formatCurrency(expectedCash, currency)}
                          </div>
                        </div>
                      </div>

                      {/* Plain-English Formula */}
                      <div className="till-hero-stats" style={cashInsAmt > 0 ? { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' } : undefined}>
                        <div className="till-stat-item">
                          <span className="till-stat-label">Opening Cash</span>
                          <span className="till-stat-val">
                            {formatCurrency(activeShift?.startCash || 0, currency)}
                          </span>
                        </div>
                        <div className="till-stat-item">
                          <span className="till-stat-label">Cash Paid</span>
                          <span className="till-stat-val positive">
                            {blindCloseActive ? '••••' : `+${formatCurrency(shiftCashAmt, currency)}`}
                          </span>
                        </div>
                        {cashInsAmt > 0 && (
                          <div className="till-stat-item">
                            <span className="till-stat-label">Cash Added</span>
                            <span className="till-stat-val positive">
                              +{formatCurrency(cashInsAmt, currency)}
                            </span>
                          </div>
                        )}
                        <div className="till-stat-item">
                          <span className="till-stat-label">Taken Out</span>
                          <span className={`till-stat-val ${dropsAmt + paidOutsAmt > 0 ? 'negative' : ''}`}>
                            {dropsAmt + paidOutsAmt > 0 ? `-${formatCurrency(dropsAmt + paidOutsAmt, currency)}` : formatCurrency(0, currency)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Single Clean Sales Breakdown for This Shift */}
                    <div className="till-card">
                      <div className="till-card-header">
                        <span>This Shift Sales</span>
                        <span style={{ fontSize: 11, opacity: 0.8 }}>
                          {blindCloseActive ? `${totalOrdersCount} ${totalOrdersCount === 1 ? 'Order' : 'Orders'}` : `${totalOrdersCount} ${totalOrdersCount === 1 ? 'Order' : 'Orders'} · ${formatCurrency(totalSalesAmt, currency)}`}
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="till-data-row">
                          <span style={{ color: 'var(--color-label-secondary)' }}>Cash · goes in drawer ({shiftCashCount})</span>
                          <strong style={{ color: 'var(--color-green)' }}>{blindCloseActive ? 'Hidden (Blind Mode)' : formatCurrency(shiftCashAmt, currency)}</strong>
                        </div>
                        <div className="till-data-row">
                          <span style={{ color: 'var(--color-label-secondary)' }}>Card · goes to bank ({shiftCardCount})</span>
                          <span style={{ color: 'var(--color-label)' }}>{formatCurrency(shiftCardAmt, currency)}</span>
                        </div>
                        <div className="till-data-row">
                          <span style={{ color: 'var(--color-label-secondary)' }}>UPI / QR · goes to bank ({shiftUpiCount})</span>
                          <span style={{ color: 'var(--color-label)' }}>{formatCurrency(shiftUpiAmt, currency)}</span>
                        </div>
                        <div className="till-data-divider" />
                        <div className="till-data-row">
                          <span style={{ color: 'var(--color-label-secondary)' }}>
                            Discounts &amp; Comps ({dayEndOverview.loading && !reconciled ? '…' : shiftDiscountedOrders})
                          </span>
                          {blindCloseActive ? (
                            <span style={{ color: 'var(--color-label-tertiary)' }}>Hidden (Blind Mode)</span>
                          ) : dayEndOverview.loading && !reconciled ? (
                            <span style={{ color: 'var(--color-label-tertiary)' }}>…</span>
                          ) : (
                            <strong style={{ color: shiftDiscountTotal > 0 ? 'var(--color-red)' : 'var(--color-label-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                              {shiftDiscountTotal > 0 ? `-${formatCurrency(shiftDiscountTotal, currency)}` : formatCurrency(0, currency)}
                            </strong>
                          )}
                        </div>
                        {!blindCloseActive && shiftDiscountTotal > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 12, fontSize: 12, color: 'var(--color-label-secondary)' }}>
                            {shiftPromoDiscount > 0 && (
                              <div className="till-data-row">
                                <span>Promo / Offers</span>
                                <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(shiftPromoDiscount, currency)}</span>
                              </div>
                            )}
                            {shiftManualDiscount > 0 && (
                              <div className="till-data-row">
                                <span>Manual Discount</span>
                                <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(shiftManualDiscount, currency)}</span>
                              </div>
                            )}
                            {shiftPointsDiscount > 0 && (
                              <div className="till-data-row">
                                <span>Loyalty Points</span>
                                <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(shiftPointsDiscount, currency)}</span>
                              </div>
                            )}
                            {shiftCompTotal > 0 && (
                              <div className="till-data-row">
                                <span>Comps ({shiftCompCount})</span>
                                <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(shiftCompTotal, currency)}</span>
                              </div>
                            )}
                          </div>
                        )}
                        {(cashIns.length > 0 || drops.length > 0 || paidOuts.length > 0) && (
                          <>
                            <div className="till-data-divider" />
                            {cashIns.length > 0 && (
                              <div className="till-data-row">
                                <span style={{ color: 'var(--color-label-secondary)' }}>
                                  Cash Added ({cashIns.length} {cashIns.length === 1 ? 'entry' : 'entries'})
                                </span>
                                <strong style={{ color: 'var(--color-green)' }}>
                                  +{formatCurrency(cashInsAmt, currency)}
                                </strong>
                              </div>
                            )}
                            {(drops.length > 0 || paidOuts.length > 0) && (
                              <div className="till-data-row">
                                <span style={{ color: 'var(--color-label-secondary)' }}>
                                  Cash Taken Out ({drops.length + paidOuts.length} {drops.length + paidOuts.length === 1 ? 'entry' : 'entries'})
                                </span>
                                <strong style={{ color: 'var(--color-red)' }}>
                                  -{formatCurrency(dropsAmt + paidOutsAmt, currency)}
                                </strong>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {!blindCloseActive && (dayEndOverview.dayAllShifts?.shiftCount > 1 || (dayEndOverview.earlierBeforeShift?.count || 0) > 0) && (() => {
                      const extraCount = dayEndOverview.earlierBeforeShift?.count || 0;
                      const extraTotal = dayEndOverview.earlierBeforeShift?.total || 0;
                      return (
                        <div style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                          padding: '9px 12px', borderRadius: 10,
                          background: 'var(--color-bg-secondary)', border: '1px solid var(--color-separator)',
                          fontSize: 12, color: 'var(--color-label-secondary)'
                        }}>
                          <span>
                            {dayEndOverview.dayAllShifts.shiftCount > 1
                              ? `${dayEndOverview.dayAllShifts.shiftCount} shifts ran today · Full day: ${formatCurrency(dayEndOverview.dayAllShifts.total, currency)}`
                              : `${extraCount} earlier ${extraCount === 1 ? 'order' : 'orders'} (${formatCurrency(extraTotal, currency)}) before this drawer opened`}
                          </span>
                          <button
                            type="button"
                            onClick={handlePrintDaySummary}
                            style={{
                              background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                              color: 'var(--accent, #3b82f6)', fontSize: 12, fontWeight: 700, flexShrink: 0
                            }}
                          >
                            Day Report →
                          </button>
                        </div>
                      );
                    })()}

                  </>
                )}

                {tillModalTab === 'movement' && (
                  <>
                    {/* Clean Cash In / Out Form */}
                    <div style={{
                      background: 'var(--color-bg-secondary)',
                      borderRadius: 16, padding: '16px 18px',
                      border: '1px solid var(--color-separator)',
                      display: 'flex', flexDirection: 'column', gap: 14
                    }}>
                      {/* Simple 3-Pill Switch */}
                      <div style={{
                        display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6,
                        padding: 4, borderRadius: 12, background: 'var(--color-card)',
                        border: '1px solid var(--color-separator)'
                      }}>
                        {[
                          { id: 'paidout', label: 'Pay Out' },
                          { id: 'cash_in', label: 'Add Cash' },
                          { id: 'drop', label: 'Safe Drop' },
                        ].map(opt => {
                          const active = tillTxType === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setTillTxType(opt.id)}
                              style={{
                                height: 36, borderRadius: 9, border: 'none', cursor: 'pointer',
                                fontSize: 13, fontWeight: active ? 700 : 600,
                                background: active ? (opt.id === 'cash_in' ? 'var(--color-green, #16a34a)' : 'var(--accent, #2563eb)') : 'transparent',
                                color: active ? '#ffffff' : 'var(--color-label-secondary)',
                                transition: 'all 0.15s ease'
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>

                      {/* Amount Input with Compact Presets */}
                      <div>
                        <label style={{
                          display: 'block', fontSize: 11.5, fontWeight: 700,
                          color: 'var(--color-label-secondary)', marginBottom: 6,
                          textTransform: 'uppercase', letterSpacing: '0.04em'
                        }}>
                          Amount ({currency})
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="0.00"
                          value={tillTxAmount}
                          onChange={e => setTillTxAmount(e.target.value)}
                          style={{
                            width: '100%', height: 44, padding: '0 14px',
                            borderRadius: 10, border: '1px solid var(--color-separator)',
                            background: 'var(--color-card)', fontSize: 17, fontWeight: 700,
                            color: 'var(--color-label)', boxSizing: 'border-box'
                          }}
                        />
                        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          {[100, 500, 1000, 2000].map(amt => (
                            <button
                              key={amt}
                              type="button"
                              onClick={() => {
                                const current = parseFloat(tillTxAmount) || 0;
                                setTillTxAmount((current + amt).toString());
                              }}
                              style={{
                                padding: '4px 10px', borderRadius: 8, fontSize: 11.5, fontWeight: 600,
                                background: 'var(--color-card)', border: '1px solid var(--color-separator)',
                                cursor: 'pointer', color: 'var(--color-label-secondary)'
                              }}
                            >
                              +₹{amt}
                            </button>
                          ))}
                          {tillTxAmount && (
                            <button
                              type="button"
                              onClick={() => setTillTxAmount('')}
                              style={{
                                padding: '4px 8px', borderRadius: 8, fontSize: 11, fontWeight: 600,
                                background: 'transparent', border: 'none',
                                cursor: 'pointer', color: 'var(--color-red)'
                              }}
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Reason Input with Top 3 Chips */}
                      <div>
                        <label style={{
                          display: 'block', fontSize: 11.5, fontWeight: 700,
                          color: 'var(--color-label-secondary)', marginBottom: 6,
                          textTransform: 'uppercase', letterSpacing: '0.04em'
                        }}>
                          Reason
                        </label>
                        <input
                          type="text"
                          placeholder={
                            tillTxType === 'cash_in'
                              ? 'e.g., Small change added'
                              : (tillTxType === 'drop' ? 'e.g., Safe drop' : 'e.g., Milk, veggies, courier')
                          }
                          value={tillTxReason}
                          onChange={e => setTillTxReason(e.target.value)}
                          style={{
                            width: '100%', height: 40, padding: '0 14px',
                            borderRadius: 10, border: '1px solid var(--color-separator)',
                            background: 'var(--color-card)', fontSize: 13,
                            color: 'var(--color-label)', boxSizing: 'border-box'
                          }}
                        />
                        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          {(tillTxType === 'cash_in'
                            ? ['Small Change', 'Extra Float', 'Owner Cash']
                            : (tillTxType === 'drop'
                              ? ['Safe Drop', 'Bank Deposit']
                              : ['Milk / Grocery', 'Courier / Gas', 'Staff Tea'])
                          ).map(tag => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => setTillTxReason(tag)}
                              style={{
                                padding: '4px 10px', borderRadius: 8, fontSize: 11, fontWeight: 500,
                                background: tillTxReason === tag ? 'var(--color-card)' : 'transparent',
                                border: `1px solid ${tillTxReason === tag ? 'var(--color-primary)' : 'var(--color-separator)'}`,
                                cursor: 'pointer', color: tillTxReason === tag ? 'var(--color-primary)' : 'var(--color-label-secondary)'
                              }}
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Submit Button */}
                      <button
                        type="button"
                        onClick={handleTillTxSubmit}
                        className="btn btn-primary"
                        style={{
                          width: '100%', height: 44, borderRadius: 12,
                          fontSize: 14, fontWeight: 700,
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8
                        }}
                      >
                        <span>✓</span> {tillTxType === 'cash_in' ? 'Add Cash' : (tillTxType === 'drop' ? 'Save Safe Drop' : 'Save Pay Out')}
                      </button>
                    </div>

                    {/* Shift Movements History List */}
                    <div style={{
                      background: 'var(--color-bg-secondary)',
                      borderRadius: 16, padding: '14px 16px',
                      border: '1px solid var(--color-separator)'
                    }}>
                      <div style={{
                        fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase',
                        color: 'var(--color-label-secondary)', letterSpacing: '0.05em',
                        marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between'
                      }}>
                        <span>Today's Logged Movements ({movementsList.length})</span>
                      </div>
                      {movementsList.length === 0 ? (
                        <p style={{ fontSize: 12, color: 'var(--color-label-tertiary)', textAlign: 'center', margin: '14px 0' }}>
                          No cash movements logged during this shift yet.
                        </p>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 180, overflowY: 'auto' }}>
                          {movementsList.map((m, idx) => (
                            <div
                              key={idx}
                              style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                padding: '8px 12px', borderRadius: 10,
                                background: 'var(--color-card)', border: '1px solid var(--color-separator)'
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <span style={{
                                  fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 6,
                                  background: m.kind === 'cash_in' ? 'rgba(22,163,74,0.12)' : (m.kind === 'drop' ? 'rgba(0,122,255,0.1)' : 'rgba(255,149,0,0.1)'),
                                  color: m.kind === 'cash_in' ? 'var(--color-green, #16a34a)' : (m.kind === 'drop' ? 'var(--color-primary)' : '#e68a00')
                                }}>
                                  {m.kindLabel}
                                </span>
                                <div>
                                  <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--color-label)' }}>
                                    {m.reason || 'No description'}
                                  </div>
                                  <div style={{ fontSize: 10.5, color: 'var(--color-label-tertiary)' }}>
                                    {m.timestamp?.seconds
                                      ? new Date(m.timestamp.seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                                      : 'Recently'}
                                  </div>
                                </div>
                              </div>
                              <div style={{ fontSize: 13, fontWeight: 700, color: m.kind === 'cash_in' ? 'var(--color-green, #16a34a)' : 'var(--color-red)' }}>
                                {m.kind === 'cash_in' ? '+' : '-'}{formatCurrency(m.amount || 0, currency)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {tillModalTab === 'close' && (() => {
                  const openTabsList = (activeOrders || []).filter(o => {
                    if (['billed', 'cancelled', 'void', 'completed'].includes(o.status)) return false;
                    const isPaid = o.paid === true || (o.paymentMethod && o.paymentMethod !== 'unpaid');
                    return !isPaid;
                  });
                  const openTabsTotal = openTabsList.reduce((s, o) => s + (Number(o.total) || 0), 0);

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {openTabsList.length > 0 && (
                        <div className="dayend-warning-banner">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <AlertTriangle size={18} style={{ color: '#f59e0b', flexShrink: 0 }} />
                            <div>
                              <div style={{ fontSize: 12.5, fontWeight: 700, color: '#f59e0b' }}>
                                {openTabsList.length} Open Unpaid Tab{openTabsList.length > 1 ? 's' : ''} ({formatCurrency(openTabsTotal, currency)})
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                                Settle open tables before closing if needed.
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() => {
                              setShowTillModal(false);
                              openActiveOrdersModal('all');
                            }}
                            style={{ flexShrink: 0, height: 28, fontSize: 11, fontWeight: 700 }}
                          >
                            View Orders
                          </button>
                        </div>
                      )}

                      <>
                          {/* Step 1: Should be in drawer (Hidden during Blind Closeout for cashiers) */}
                          {!blindCloseActive ? (
                            <div style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                              background: 'var(--color-bg-secondary)', padding: '12px 16px',
                              borderRadius: 12, border: '1px solid var(--color-separator)'
                            }}>
                              <div>
                                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-label)' }}>
                                  Should be in drawer
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--color-label-tertiary)', marginTop: 1 }}>
                                  Opening + Cash Paid + Added − Taken Out
                                </div>
                              </div>
                              <div style={{ fontSize: 19, fontWeight: 800, color: 'var(--color-label)' }}>
                                {formatCurrency(expectedCash, currency)}
                              </div>
                            </div>
                          ) : (
                            <div style={{
                              display: 'flex', alignItems: 'center', gap: 10,
                              background: 'var(--color-bg-secondary)', padding: '10px 14px',
                              borderRadius: 12, border: '1px solid var(--color-separator)',
                              fontSize: 12, color: 'var(--color-label-secondary)'
                            }}>
                              <Lock size={15} style={{ color: 'var(--accent-text, #3b82f6)', flexShrink: 0 }} />
                              <span><strong style={{ color: 'var(--color-label)' }}>Blind Closeout:</strong> Count the physical cash in your drawer. Over/short variance appears on the printed Z-Report.</span>
                            </div>
                          )}

                          {/* Step 2: Count cash & instant match */}
                          <div style={{
                            background: 'var(--color-bg-secondary)', padding: '14px 16px',
                            borderRadius: 14, border: '1px solid var(--color-separator)',
                            display: 'flex', flexDirection: 'column', gap: 10
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                              <div>
                                <div style={{ fontSize: 12.5, fontWeight: 750, color: 'var(--color-label)' }}>
                                  1. Count cash in drawer
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                                  Type total cash you counted
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setShowDenomCounter(!showDenomCounter)}
                                style={{
                                  padding: '5px 10px', borderRadius: 8, fontSize: 11.5, fontWeight: 600,
                                  background: showDenomCounter ? 'rgba(0,122,255,0.1)' : 'var(--color-card)',
                                  color: showDenomCounter ? 'var(--color-primary)' : 'var(--color-label-secondary)',
                                  border: '1px solid var(--color-separator)', cursor: 'pointer'
                                }}
                              >
                                {showDenomCounter ? 'Hide Notes' : 'Count Notes'}
                              </button>
                            </div>

                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="0.00"
                              value={closeCountedCash}
                              onChange={e => applyCountedCash(e.target.value)}
                              style={{
                                width: '100%', height: 48, borderRadius: 12,
                                border: '1.5px solid var(--color-separator)', background: 'var(--color-card)',
                                fontSize: 21, fontWeight: 800, textAlign: 'center',
                                color: 'var(--color-label)', boxSizing: 'border-box'
                              }}
                            />

                            {/* Instant 1-line Match Check right under the input (hidden in Blind Closeout) */}
                            {hasCountedInput && !blindCloseActive && (
                              variance === 0 ? (
                                <div style={{
                                  padding: '8px 12px', borderRadius: 10,
                                  background: 'rgba(52,199,89,0.12)', color: 'var(--color-green)',
                                  fontSize: 12.5, fontWeight: 750, display: 'flex', alignItems: 'center', gap: 8
                                }}>
                                  <Check size={16} strokeWidth={3} />
                                  <span>Exact Match — drawer cash is spot on!</span>
                                </div>
                              ) : variance < 0 ? (
                                <div style={{
                                  padding: '8px 12px', borderRadius: 10,
                                  background: 'rgba(255,59,48,0.12)', color: 'var(--color-red)',
                                  fontSize: 12.5, fontWeight: 750, display: 'flex', alignItems: 'center', gap: 8
                                }}>
                                  <AlertTriangle size={16} />
                                  <span>Short by {formatCurrency(Math.abs(variance), currency)} (less than expected)</span>
                                </div>
                              ) : (
                                <div style={{
                                  padding: '8px 12px', borderRadius: 10,
                                  background: 'rgba(255,149,0,0.12)', color: '#e68a00',
                                  fontSize: 12.5, fontWeight: 750, display: 'flex', alignItems: 'center', gap: 8
                                }}>
                                  <Clock size={16} />
                                  <span>Extra {formatCurrency(variance, currency)} (more than expected)</span>
                                </div>
                              )
                            )}

                            {/* Interactive Denomination Calculator Grid */}
                            {showDenomCounter && (
                              <div style={{
                                marginTop: 4, paddingTop: 12,
                                borderTop: '1px solid var(--color-separator)'
                              }}>
                                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', marginBottom: 8 }}>
                                  Count notes &amp; coins (auto-totals above):
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8 }}>
                                  {[500, 200, 100, 50, 20, 10].map(d => (
                                    <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <span style={{ fontSize: 11.5, fontWeight: 700, width: 44, color: 'var(--color-label)' }}>₹{d}</span>
                                      <input
                                        type="number"
                                        min="0"
                                        placeholder="qty"
                                        value={denominations[d] || ''}
                                        onChange={e => updateDenom(d, e.target.value)}
                                        style={{
                                          width: '100%', height: 32, padding: '0 8px', borderRadius: 6,
                                          border: '1px solid var(--color-separator)', background: 'var(--color-card)',
                                          fontSize: 12, textAlign: 'center'
                                        }}
                                      />
                                    </div>
                                  ))}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                    <span style={{ fontSize: 11.5, fontWeight: 700, width: 44, color: 'var(--color-label)' }}>Coins</span>
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.5"
                                      placeholder="₹ total"
                                      value={denominations.coins || ''}
                                      onChange={e => updateDenom('coins', e.target.value)}
                                      style={{
                                        width: '100%', height: 32, padding: '0 8px', borderRadius: 6,
                                        border: '1px solid var(--color-separator)', background: 'var(--color-card)',
                                        fontSize: 12, textAlign: 'center'
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Step 3: Split cash kept vs safe/bank */}
                          {hasCountedInput && (
                            <div style={{
                              background: 'var(--color-bg-secondary)', padding: '12px 15px',
                              borderRadius: 12, border: `1px solid ${closeSplitInvalid ? 'var(--color-red, #ef4444)' : 'var(--color-separator)'}`,
                              display: 'flex', flexDirection: 'column', gap: 10
                            }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 12.5, fontWeight: 750, color: 'var(--color-label)' }}>
                                  2. What happens to {formatCurrency(countedNum || 0, currency)}?
                                </span>
                                {dropsAmt > 0 && (
                                  <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-primary)' }}>
                                    Already in Safe: {formatCurrency(dropsAmt, currency)}
                                  </span>
                                )}
                              </div>

                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                <div>
                                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--color-label-secondary)', marginBottom: 4 }}>
                                    Leave in Drawer (Next Shift)
                                  </label>
                                  <input
                                    type="number"
                                    min="0"
                                    max={countedNum || 0}
                                    step="0.01"
                                    placeholder="0"
                                    value={closeKeptFloat}
                                    onChange={e => handleKeptFloatChange(e.target.value)}
                                    style={{
                                      width: '100%', height: 38, padding: '0 10px', borderRadius: 8,
                                      border: '1px solid var(--color-separator)', background: 'var(--color-card)',
                                      fontSize: 14, fontWeight: 700, textAlign: 'right', color: 'var(--color-label)', boxSizing: 'border-box'
                                    }}
                                  />
                                </div>
                                <div>
                                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--color-label-secondary)', marginBottom: 4 }}>
                                    Take Out (Safe / Bank)
                                  </label>
                                  <input
                                    type="number"
                                    min="0"
                                    max={countedNum || 0}
                                    step="0.01"
                                    placeholder="0"
                                    value={closeDepositCash}
                                    onChange={e => handleDepositCashChange(e.target.value)}
                                    style={{
                                      width: '100%', height: 38, padding: '0 10px', borderRadius: 8,
                                      border: '1px solid var(--color-separator)', background: 'var(--color-card)',
                                      fontSize: 14, fontWeight: 700, textAlign: 'right', color: 'var(--color-label)', boxSizing: 'border-box'
                                    }}
                                  />
                                </div>
                              </div>

                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                {[0, 1000, 2000, 5000].map(amt => {
                                  const disabled = amt > (countedNum || 0);
                                  const isSelected = !disabled && closeKeptFloat.toString().trim() !== '' && Math.abs((parseFloat(closeKeptFloat) || 0) - amt) < 0.01;
                                  return (
                                    <button
                                      key={amt}
                                      type="button"
                                      disabled={disabled}
                                      onClick={() => handleKeptFloatChange(String(amt))}
                                      style={{
                                        padding: '4px 9px', borderRadius: 7, fontSize: 11, fontWeight: 600,
                                        background: isSelected ? 'rgba(22,163,74,0.12)' : 'var(--color-card)',
                                        border: `1px solid ${isSelected ? 'var(--color-green, #16a34a)' : 'var(--color-separator)'}`,
                                        color: isSelected ? 'var(--color-green, #16a34a)' : 'var(--color-label-secondary)',
                                        opacity: disabled ? 0.4 : 1,
                                        cursor: disabled ? 'not-allowed' : 'pointer'
                                      }}
                                    >
                                      {amt === 0 ? 'Take All (Leave ₹0)' : `Leave ${formatCurrency(amt, currency)}`}
                                    </button>
                                  );
                                })}
                              </div>

                              {closeSplitInvalid && (
                                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--color-red, #ef4444)' }}>
                                  Amount cannot be more than Counted Cash ({formatCurrency(countedNum || 0, currency)}).
                                </div>
                              )}
                            </div>
                          )}

                          {/* Destructive Shift Close Button */}
                          <div style={{ marginTop: 2 }}>
                            <button
                              type="button"
                              onClick={handleCloseShiftSubmit}
                              disabled={closingShift || !hasCountedInput || closeSplitInvalid}
                              style={{
                                width: '100%', height: 48, borderRadius: 14,
                                background: (!hasCountedInput || closingShift || closeSplitInvalid) ? 'rgba(148, 163, 184, 0.16)' : 'var(--color-red, #ef4444)',
                                color: (!hasCountedInput || closingShift || closeSplitInvalid) ? 'var(--color-label-secondary)' : '#fff',
                                border: (!hasCountedInput || closingShift || closeSplitInvalid) ? '1px solid var(--border-default)' : 'none',
                                cursor: (!hasCountedInput || closingShift || closeSplitInvalid) ? 'not-allowed' : 'pointer',
                                fontSize: 14, fontWeight: 800, letterSpacing: '-0.01em',
                                boxShadow: (!hasCountedInput || closingShift) ? 'none' : '0 4px 12px rgba(255,59,48,0.35)',
                                transition: 'all 0.2s ease',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8
                              }}
                            >
                              <Lock size={15} />
                              <span>{closingShift ? 'Closing & Printing...' : 'Close Drawer & Print Report'}</span>
                            </button>
                            <p style={{ fontSize: 11, color: 'var(--color-label-tertiary)', textAlign: 'center', margin: '8px 0 0' }}>
                              {!hasCountedInput
                                ? 'Step 1: Enter counted cash above to unlock closing.'
                                : 'Saves your Z-Report and resets the drawer for the next shift.'}
                            </p>
                          </div>
                        </>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Z-Report Modal */}

      {zReportToShow && (() => {
        const formatMonospace = (label, value) => {
          const paddingLen = 38 - label.length - value.length;
          const pad = paddingLen > 0 ? '.'.repeat(paddingLen) : ' ';
          return `${label}${pad}${value}\n`;
        };
        const openedDate = zReportToShow.openedAt ? new Date(zReportToShow.openedAt.seconds ? zReportToShow.openedAt.seconds * 1000 : zReportToShow.openedAt).toLocaleString() : '';
        const closedDate = zReportToShow.closedAt ? new Date(zReportToShow.closedAt.seconds ? zReportToShow.closedAt.seconds * 1000 : zReportToShow.closedAt).toLocaleString() : '';
        const cashInsAmt = (zReportToShow.cashIns ?? []).reduce((sum, c) => sum + c.amount, 0);
        const dropsAmt = (zReportToShow.cashDrops ?? []).reduce((sum, d) => sum + d.amount, 0);
        const paidOutsAmt = (zReportToShow.paidOuts ?? []).reduce((sum, p) => sum + p.amount, 0);

        let zReportText = `======================================\n`;
        zReportText += `          ${restaurant?.name?.toUpperCase() || 'POS RESTAURANT'}\n`;
        zReportText += `          Z-REPORT: SHIFT CLOSURE     \n`;
        zReportText += `======================================\n`;
        zReportText += `Shift ID: ${zReportToShow.id?.substring(0, 8) || 'N/A'}\n`;
        zReportText += `Opened By: ${zReportToShow.openedBy || 'N/A'}\n`;
        zReportText += `Opened At: ${openedDate}\n`;
        zReportText += `Closed By: ${zReportToShow.closedBy || 'N/A'}\n`;
        zReportText += `Closed At: ${closedDate}\n`;
        zReportText += `--------------------------------------\n`;
        zReportText += formatMonospace('STARTING FLOAT', formatCurrency(zReportToShow.startCash || 0, currency));
        zReportText += `--------------------------------------\n`;
        zReportText += formatMonospace(`CASH SALES (${zReportToShow.cashSalesCount || 0})`, formatCurrency(zReportToShow.cashSalesAmount || 0, currency));
        zReportText += formatMonospace(`CARD SALES (${zReportToShow.cardSalesCount || 0})`, formatCurrency(zReportToShow.cardSalesAmount || 0, currency));
        zReportText += formatMonospace(`UPI SALES (${zReportToShow.upiSalesCount || 0})`, formatCurrency(zReportToShow.upiSalesAmount || 0, currency));
        zReportText += `--------------------------------------\n`;
        zReportText += formatMonospace('TOTAL SALES', formatCurrency(zReportToShow.totalSalesAmount || 0, currency));
        zReportText += formatShiftDiscountLines(zReportToShow, currency);
        zReportText += `--------------------------------------\n`;
        zReportText += formatMonospace('CASH ADDED (IN)', `+${formatCurrency(cashInsAmt, currency)}`);
        zReportText += formatMonospace('TOTAL CASH DROPS', `-${formatCurrency(dropsAmt, currency)}`);
        zReportText += formatMonospace('TOTAL PAID-OUTS', `-${formatCurrency(paidOutsAmt, currency)}`);
        zReportText += `--------------------------------------\n`;
        zReportText += formatMonospace('EXPECTED CASH', formatCurrency(zReportToShow.expectedCash || 0, currency));
        zReportText += formatMonospace('COUNTED CASH', formatCurrency(zReportToShow.actualCash || 0, currency));
        zReportText += formatMonospace('DRAWER VARIANCE', formatCurrency(zReportToShow.variance || 0, currency));
        if (zReportToShow.keptFloat != null || zReportToShow.removedForDeposit != null) {
          const totalMovedSafeBank = Math.round((dropsAmt + (Number(zReportToShow.removedForDeposit) || 0)) * 100) / 100;
          zReportText += `--------------------------------------\n`;
          zReportText += formatMonospace('KEPT IN DRAWER', formatCurrency(zReportToShow.keptFloat || 0, currency));
          zReportText += formatMonospace('MOVED AT CLOSE', formatCurrency(zReportToShow.removedForDeposit || 0, currency));
          if (dropsAmt > 0) {
            zReportText += formatMonospace('TOTAL TO SAFE/BANK', formatCurrency(totalMovedSafeBank, currency));
          }
        }
        zReportText += `======================================\n\n`;
        zReportText += `Cashier Sign: ________________________\n\n`;
        zReportText += `Manager Sign: ________________________\n`;

        return (
        <div className="modal-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1001, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}>
          <div className="modal-content" style={{ maxWidth: '420px', width: '100%', padding: '24px', borderRadius: '20px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '1.25rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
                <Receipt size={20} /> Z-Report
              </h3>
              <button className="btn btn-ghost btn-icon" onClick={() => setZReportToShow(null)} style={{ borderRadius: '50%', width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--color-bg-secondary)' }}>
                <X size={18} />
              </button>
            </div>

            <div style={{
              background: 'var(--color-bg-elevated)',
              color: 'var(--color-label)',
              padding: '28px 24px',
              fontFamily: '"SF Mono", "Courier New", Courier, monospace',
              fontSize: '13px',
              lineHeight: '1.5',
              whiteSpace: 'pre',
              borderRadius: '2px',
              border: '1px solid var(--color-separator-opaque)',
              borderTop: '2px dashed var(--color-separator-opaque)',
              borderBottom: '2px dashed var(--color-separator-opaque)',
              boxShadow: 'inset 0 0 20px rgba(0,0,0,0.02), 0 4px 10px rgba(0,0,0,0.05)',
              maxHeight: '50vh',
              overflowY: 'auto',
              marginBottom: '24px',
              display: 'flex',
              justifyContent: 'center',
              fontWeight: '500',
            }}>
              {zReportText}
            </div>

            <div style={{ display: 'flex', gap: '12px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1, height: '48px', borderRadius: '12px', fontWeight: '600', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                onClick={() => printTextReport('Z-Report', zReportText)}
              >
                <Printer size={16} /> Print Receipt
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1, height: '48px', borderRadius: '12px', fontWeight: '600' }}
                onClick={() => setZReportToShow(null)}
              >
                Close Report
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Authorize Void Modal */}
      {showVoidModal && voidAction && (
        <div className="modal-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1002 }}>
          <div className="modal-content" style={{ maxWidth: '400px', width: '100%', padding: 'var(--space-4)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-3)', borderBottom: '1px solid var(--color-separator)', paddingBottom: '8px' }}>
              <h3 style={{ fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-bold)', color: 'var(--color-red)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Lock size={15} /> Authorize Void / Comp
              </h3>
              <button className="btn btn-ghost btn-sm" onClick={() => { setShowVoidModal(false); setVoidAction(null); }}>
                <X size={16} />
              </button>
            </div>

            <div style={{ marginBottom: 'var(--space-3)', fontSize: 'var(--text-footnote)' }}>
              <p style={{ color: 'var(--color-label-secondary)' }}>
                You are reducing or removing a fired item from a saved order. This action requires manager authorization.
              </p>
              <div style={{ padding: '8px', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-sm)', marginTop: '8px', borderLeft: '3px solid var(--color-red)' }}>
                <strong>Item:</strong> {voidAction.item.name} <br />
                <strong>Change:</strong> {voidAction.currentQty} → {voidAction.targetQty} (Reduced: {voidAction.type === 'remove' ? voidAction.item.qty : 1})
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
              <div>
                <label style={{ display: 'block', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-bold)', color: 'var(--color-label-secondary)', marginBottom: '4px' }}>
                  Reason Code
                </label>
                <select
                  className="form-select"
                  value={voidReason}
                  onChange={e => setVoidReason(e.target.value)}
                >
                  <option value="Burnt/Kitchen Error">Burnt/Kitchen Error</option>
                  <option value="Customer Rejected">Customer Rejected</option>
                  <option value="Input Error">Input Error</option>
                  <option value="Promotion Comp">Promotion Comp</option>
                  <option value="Spillage">Spillage</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-bold)', color: 'var(--color-label-secondary)', marginBottom: '4px' }}>
                  Manager PIN
                </label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="Enter PIN"
                  maxLength={6}
                  value={managerPin}
                  onChange={e => setManagerPin(e.target.value)}
                  style={{ textAlign: 'center', fontSize: 'var(--text-title3)', letterSpacing: '8px', fontWeight: 'var(--weight-bold)' }}
                  autoFocus
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      handleVoidAuthorizeSubmit();
                    }
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1 }}
                onClick={() => { setShowVoidModal(false); setVoidAction(null); }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                style={{ flex: 1 }}
                onClick={handleVoidAuthorizeSubmit}
              >
                Authorize Void
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POS Cart Item Customization Modal (Tap any cart card to edit qty, note, hold/course/seat) */}
      <Suspense fallback={null}>
        {editingCartItem && (
          <CartItemEditModal
            item={editingCartItem}
            currency={currency}
            orderType={orderType}
            onSave={handleSaveCartItemEdit}
            onEditModifiers={resolveModifierMenuItem(editingCartItem) ? handleEditCartModifiers : null}
            onRemove={() => {
              if (editingCartItem) {
                handleCartRemove(editingCartItem);
              }
              setEditingCartItem(null);
            }}
            onClose={() => setEditingCartItem(null)}
          />
        )}

        {/* Pre-add popup — opened by long-pressing a menu card (non-modifier items only) */}
        {preAddItem && (
          <CartItemEditModal
            item={preAddItem}
            currency={currency}
            orderType={orderType}
            mode="pre-add"
            onSave={({ qty, itemNote, prepState, course, seatNumber, isTakeaway }) => {
              if (!preAddItem) return;
              hapticTap('medium');
              addItem({ ...preAddItem, qty, itemNote, prepState, course, seatNumber, isTakeaway });
              setPreAddItem(null);
            }}
            onRemove={() => setPreAddItem(null)}
            onClose={() => setPreAddItem(null)}
          />
        )}

        {/* POS Touch Quantity Pad Modal */}
        {touchKeypadTarget && (
          <TouchQuantityPadModal
            isOpen={!!touchKeypadTarget}
            itemName={touchKeypadTarget?.name}
            initialQty={touchKeypadTarget?.qty || 1}
            unitPrice={touchKeypadTarget?.unitPrice}
            currency={currency}
            onConfirm={(newQ) => touchKeypadTarget?.onConfirm?.(newQ)}
            onClose={() => setTouchKeypadTarget(null)}
          />
        )}

        {/* POS Spotlight Search & Most Ordered Popup */}
        {searchModalOpen && (
          <PosSearchModal
            isOpen={searchModalOpen}
            onClose={() => setSearchModalOpen(false)}
            categories={categories}
            dietaryFilter={dietaryFilter}
            onChangeDietaryFilter={setDietaryFilter}
            itemSalesMap={itemSalesMap}
            currency={currency}
            waiterLang={waiterLang}
            transliterateFn={transliterateFood}
            onSelectItem={(selectedItem, hasMods) => {
              handleActivateCard(selectedItem, hasMods);
              if (!hasMods) {
                const addedQty = selectedItem.qty || 1;
                toast.success(addedQty > 1 ? `Added ${addedQty} × ${selectedItem.name}` : `Added ${selectedItem.name}`, {
                  id: 'pos-spotlight-add',
                  duration: 1200,
                });
              }
            }}
          />
        )}
      </Suspense>
    </>
  );
}
