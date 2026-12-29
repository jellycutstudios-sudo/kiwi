// Order Store — cart state, order type, table assignment
import { create } from 'zustand';
import {
  collection, updateDoc, setDoc, doc, getDoc, serverTimestamp, onSnapshot, query, where, limit, increment, writeBatch
} from 'firebase/firestore';
import { db } from '../firebase';
import { computeTax, computePackagingCharge, computeRoundOff, calculateBillSummary } from '../utils/taxUtils';
import { useTableStore } from './tableStore';
import { useMenuStore } from './menuStore';
import { useAuthStore } from './authStore';
import { useShiftStore, buildShiftSaleIncrement } from './shiftStore';
import { useGiftCardStore } from './giftCardStore';
import { playNotificationTone, vibrateDevice, isKdsSoundMuted } from '../utils/soundNotifications';
import { useOfflineQueueStore } from './offlineQueueStore';
import { useSandboxStore } from './sandboxStore';
import toast from 'react-hot-toast';
import { localSyncChannel } from '../utils/localSyncChannel';
import { evaluateSingleOffer } from '../utils/promoEngine';
import { aggregateRecipeUsage } from '../utils/inventoryUnits';
import { isAfterTransactionReset } from '../utils/timezoneUtils';

let activeOrdersUnsub = null;
let subscribedOrdersRestId = null;
let ordersSubCount = 0;
let latestCloudOrdersSnapshot = { activeOrders: [], onlineOrders: [] };
const localCancelledOrderIds = new Set();
const localCreatedOrderIds = new Set();

export const markLocalCreatedOrder = (orderId) => {
  if (!orderId) return;
  localCreatedOrderIds.add(orderId);
  // Auto-expire after 60s so the set never grows unbounded
  setTimeout(() => localCreatedOrderIds.delete(orderId), 60000);
};

export const isLocalCreatedOrder = (orderId) => localCreatedOrderIds.has(orderId);

export function recalculateAppliedOffer(offer, items) {
  if (!offer) return null;
  const subtotal = items.reduce((sum, i) => sum + (Number(i.price) || 0) * (Number(i.qty) || 0), 0);
  const reEval = evaluateSingleOffer(offer, items, subtotal);
  if (reEval.isEligible && reEval.discountAmount > 0) {
    return {
      ...offer,
      discountAmount: reEval.discountAmount,
      itemDiscounts: reEval.itemDiscounts || {}
    };
  }
  return null;
}

const isWaiterReadyCapsuleActive = (notifConfig) => {
  if (notifConfig?.waiterSlidePopupEnabled === false) return false;
  if (useOrderStore?.getState?.()?.isActiveOrdersModalOpen) return false;
  if (typeof window === 'undefined') return false;
  const path = window.location?.pathname || '';
  return path === '/pos' || path === '/tables';
};

const shouldAlertStaffForReadyOrder = (orderData, staffDoc, notifConfig) => {
  const role = staffDoc?.role ?? 'admin';
  if (role === 'kitchen') return false;
  const staffId = staffDoc?.id ?? null;
  const audienceMode = notifConfig?.slidePopupAudienceMode || 'smart_hybrid';
  const isFloorStaff = ['waiter', 'server', 'runner', 'captain'].includes(role);
  const assignedWaiterId = orderData?.assignedWaiterId || orderData?.waiterId || null;

  if (audienceMode === 'waiter_only') {
    if (!isFloorStaff) return false;
    return !assignedWaiterId || assignedWaiterId === staffId || orderData?.staffId === staffId;
  }
  if (audienceMode === 'all_staff') return true;

  // smart_hybrid:
  // - Floor staff get assigned/created/unassigned dine-in tables
  // - Cashiers get Takeaway/Delivery, cashier-created, or unassigned counter/table orders (never waiter-owned dine-in)
  const isTakeaway = orderData?.type === 'takeaway' || orderData?.type === 'delivery' || orderData?.type === 'pickup';
  if (isFloorStaff) {
    if (assignedWaiterId && assignedWaiterId === staffId) return true;
    if (orderData?.staffId && orderData.staffId === staffId) return true;
    return !assignedWaiterId && !isTakeaway;
  }
  if (role === 'cashier') {
    if (!notifConfig?.cashierReadyBannerEnabled) return false;
    if (isTakeaway) return true;
    if (orderData?.staffId && orderData.staffId === staffId) return true;
    return !assignedWaiterId;
  }
  if (!assignedWaiterId || assignedWaiterId === staffId || orderData?.staffId === staffId) return true;
  return false;
};

const triggerReadySoundAndVibration = (notifConfig, currentRole, fallbackTone = 'kitchen-bell') => {
  const isCashier = ['cashier', 'admin', 'manager', 'owner', 'super_admin'].includes(currentRole);
  const isWaiter = ['waiter', 'server', 'runner', 'captain', 'admin', 'manager', 'owner', 'super_admin'].includes(currentRole);
  const allowSound = (isCashier && notifConfig?.cashierFoodReadyChime !== false)
    || (isWaiter && notifConfig?.waiterFoodReadyChime !== false);

  if (allowSound) {
    const tone = notifConfig?.readySoundTone || fallbackTone;
    const effectiveVolume = notifConfig?.soundVolume === 'soft' ? 0.6 : notifConfig?.soundVolume === 'normal' ? 0.8 : 1.0;
    try {
      playNotificationTone(tone, effectiveVolume);
    } catch (e) {
      console.warn('Audio ring alert failed:', e);
    }
  }
  if (notifConfig?.vibrateOnReady !== false) {
    vibrateDevice([200, 100, 200]);
  }
};

const isKdsActiveTab = () => {
  const role = useAuthStore.getState().staffDoc?.role;
  if (role === 'kitchen') return true;
  return typeof window !== 'undefined' && window.location?.pathname === '/kds';
};

const CART_STORAGE_KEY = 'dineos_active_cart';
const HELD_ORDERS_STORAGE_KEY = 'dineos_held_orders';
const SETTLED_ORDERS_STORAGE_KEY = 'dineos_settled_orders_cache';
const SETTLED_OVERRIDE_TTL_MS = 48 * 60 * 60 * 1000;

const isOrderSettledPaid = (order) => {
  if (!order) return false;
  if (order.paid === true || order.isComplimentary === true || order.isPrivateSale === true) return true;
  if (order.paid === false) return false;
  const pm = String(order.paymentMethod || '').toLowerCase().trim();
  return Boolean(pm && pm !== 'unpaid' && !pm.includes('unpaid'));
};

const stripUndefinedPlain = (val) => {
  if (Array.isArray(val)) return val.map(stripUndefinedPlain);
  if (val && typeof val === 'object' && Object.getPrototypeOf(val) === Object.prototype) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = stripUndefinedPlain(v);
    }
    return out;
  }
  return val;
};

const applyAddonEditMetadata = ({
  oldData = {},
  newItems = [],
  hasOldOrder = false,
  isPaid = false,
  isKhata = false,
  skipKitchen = false,
  orderType = 'dine-in',
  nowIso = new Date().toISOString(),
  fallbackStatus = 'pending',
}) => {
  const oldItems = Array.isArray(oldData?.items) ? oldData.items : [];
  const totalOldQty = oldItems.reduce((sum, i) => sum + (Number(i?.qty) || 1), 0);
  const totalNewQty = newItems.reduce((sum, i) => sum + (Number(i?.qty) || 1), 0);
  const hasNewItemsAdded = hasOldOrder && (totalNewQty > totalOldQty || newItems.length > oldItems.length);
  const hasNewKitchenItemsAdded = hasNewItemsAdded && newItems.some((item, idx) => {
    if (item.skipKitchen) return false;
    const oldAtIdx = oldItems[idx];
    return idx >= oldItems.length || !oldAtIdx || oldAtIdx.id !== item.id || (Number(item.qty) || 1) > (Number(oldAtIdx.qty) || 1);
  });

  let taggedItems = newItems;
  let lastAddonAt = null;
  if (hasNewItemsAdded && !(isPaid && skipKitchen)) {
    const oldOrderWasDone = ['ready', 'served', 'completed'].includes(oldData?.status);
    const fallbackDoneStatus = oldData?.status === 'served' ? 'served' : 'ready';
    taggedItems = newItems.map((item, idx) => {
      const oldAtIdx = oldItems[idx];
      const isNewLine = idx >= oldItems.length || !oldAtIdx || oldAtIdx.id !== item.id;
      const isQtyIncreased = Boolean(oldAtIdx && oldAtIdx.id === item.id && (Number(item.qty) || 1) > (Number(oldAtIdx.qty) || 1));
      if ((isNewLine || isQtyIncreased) && !item.skipKitchen) {
        if (!item.status || item.status === 'pending') {
          return { ...item, isAddon: true, addedAt: item.addedAt || nowIso };
        }
        if (isQtyIncreased) {
          const wasDone = item.status === 'ready' || item.status === 'served';
          return {
            ...item,
            status: wasDone ? 'pending' : item.status,
            ...(wasDone ? { readyAt: null } : {}),
            isAddon: true,
            addedAt: nowIso,
          };
        }
      }
      if (!isNewLine && !isQtyIncreased && oldOrderWasDone && (!item.status || item.status === 'pending' || item.status === 'preparing')) {
        return { ...item, status: fallbackDoneStatus };
      }
      return item;
    });
    if (hasNewKitchenItemsAdded) {
      lastAddonAt = nowIso;
    }
  }

  let status = fallbackStatus;
  if ((isPaid || isKhata) && (skipKitchen || (!hasNewKitchenItemsAdded && ['ready', 'served', 'completed'].includes(oldData?.status)) || (orderType === 'dine-in' && (!hasOldOrder || totalNewQty <= totalOldQty)))) {
    status = 'billed';
  } else if (hasNewKitchenItemsAdded && ['ready', 'served', 'completed'].includes(oldData?.status)) {
    status = 'preparing';
  } else if (oldData?.status && oldData.status !== 'billed' && oldData.status !== 'completed') {
    status = oldData.status;
  }

  return {
    items: taggedItems,
    status,
    lastAddonAt,
    hasNewItemsAdded,
    hasNewKitchenItemsAdded,
    totalOldQty,
    totalNewQty,
  };
};

const syncSettledOverrideIfPresent = (overrides, orderId, patch) => {
  if (!overrides || !overrides[orderId] || !patch) return overrides;
  const updated = {
    ...overrides,
    [orderId]: {
      ...overrides[orderId],
      ...patch,
      _cachedAt: Date.now()
    }
  };
  savePersistedSettledOverrides(updated);
  return updated;
};

const loadPersistedSettledOverrides = () => {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SETTLED_ORDERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const now = Date.now();
    const cleaned = {};
    Object.entries(parsed || {}).forEach(([id, entry]) => {
      if (entry && (!entry._cachedAt || (now - entry._cachedAt) < SETTLED_OVERRIDE_TTL_MS)) {
        cleaned[id] = entry;
      }
    });
    return cleaned;
  } catch {
    return {};
  }
};

const savePersistedSettledOverrides = (map) => {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SETTLED_ORDERS_STORAGE_KEY, JSON.stringify(map));
  } catch {}
};

const loadPersistedHeldOrders = () => {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(HELD_ORDERS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const loadPersistedCart = () => {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const savePersistedCart = (state) => {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!state.items || state.items.length === 0) {
      localStorage.removeItem(CART_STORAGE_KEY);
      return;
    }
    const cartSnapshot = {
      items: state.items,
      activeSeat: state.activeSeat,
      orderType: state.orderType,
      tableId: state.tableId,
      tableName: state.tableName,
      deliveryChannel: state.deliveryChannel || 'own',
      externalOrderId: state.externalOrderId || '',
      tokenNumber: state.tokenNumber,
      customerName: state.customerName,
      customerPhone: state.customerPhone,
      note: state.note,
      discount: state.discount,
      discountType: state.discountType,
      tipAmount: state.tipAmount,
      editingOrderId: state.editingOrderId,
      billPrinted: Boolean(state.billPrinted),
      isComplimentary: Boolean(state.isComplimentary),
      complimentaryReason: state.complimentaryReason || '',
      packagingWaived: Boolean(state.packagingWaived),
      customerGstin: state.customerGstin || ''
    };
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cartSnapshot));
  } catch {}
};

const clearPersistedCart = () => {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(CART_STORAGE_KEY);
  } catch {}
};

const initialCart = loadPersistedCart();

let cartLineSeq = 0;
function createCartLineId() {
  cartLineSeq += 1;
  return `ln_${Date.now().toString(36)}_${cartLineSeq}`;
}

export const useOrderStore = create((set, get) => ({
  // Cart
  items: initialCart?.items || [],
  activeSeat: initialCart?.activeSeat || null,
  settledChecks: [],
  settledOrderOverrides: loadPersistedSettledOverrides(),

  recordSettledOrderOverride: (orderId, patch) => {
    if (!orderId || !patch) return;
    const entry = { ...patch, _cachedAt: Date.now() };
    set(s => {
      const next = { ...(s.settledOrderOverrides || {}), [orderId]: entry };
      savePersistedSettledOverrides(next);
      return { settledOrderOverrides: next };
    });
  },
  orderType: initialCart?.orderType || 'dine-in',   // 'dine-in' | 'takeaway' | 'online'
  tableId: initialCart?.tableId || null,
  tableName: initialCart?.tableName || null,
  tokenNumber: initialCart?.tokenNumber || null,
  deliveryChannel: initialCart?.deliveryChannel || 'own',
  externalOrderId: initialCart?.externalOrderId || '',
  customerName: initialCart?.customerName || '',
  customerPhone: initialCart?.customerPhone || '',
  note: initialCart?.note || '',
  customer: null,
  redeemingPoints: false,
  editingOrderId: initialCart?.editingOrderId || null,
  billPrinted: Boolean(initialCart?.billPrinted),
  assignedWaiterId: null,
  assignedWaiterName: null,
  assignedRiderName: null,
  isComplimentary: Boolean(initialCart?.isComplimentary),
  complimentaryReason: initialCart?.complimentaryReason || '',
  packagingWaived: Boolean(initialCart?.packagingWaived),
  customerGstin: initialCart?.customerGstin || '',
  heldOrders: loadPersistedHeldOrders(),

  // Active orders list (realtime)
  activeOrders: [],
  onlineOrders: [],
  unreadOnlineCount: 0,
  readOnlineOrderIds: [], // array of read online order IDs
  notifiedReadyOrders: [], // array of order IDs already notified
  isActiveOrdersModalOpen: false,
  setActiveOrdersModalOpen: (isOpen) => set({ isActiveOrdersModalOpen: Boolean(isOpen) }),

  // Payment
  paymentMethod: 'cash',  // 'cash' | 'card' | 'upi' | 'split' | 'terminal'
  splitPayments: [],
  upiRef: '',
  terminalTx: null, // { transactionId, status, rrn, authCode, provider, terminalId, paymentMethodUsed }

  // Discount & Offers
  discount: 0,
  discountType: 'fixed', // 'fixed' | 'percent'
  appliedOffer: null, // { id, name, type, discountAmount, itemDiscounts, ... }

  // Tips
  tipAmount: 0,

  // ── Cart Operations ──────────────────────────────────────
  setActiveSeat: (seatNumber) => set({ activeSeat: seatNumber ? Number(seatNumber) : null }),

  addItem: (item) => {
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    const items = get().items;
    const activeSeat = get().activeSeat;
    const itemSeat = item.seatNumber !== undefined ? item.seatNumber : (activeSeat ?? null);
    const menuCats = useMenuStore.getState().categories || [];
    const matchedCat = menuCats.find(c =>
      (item.categoryId && c.id === item.categoryId) ||
      (Array.isArray(c.items) && c.items.some(ci => ci.id === item.id || ci.id === item.menuItemId))
    );
    const resolvedSkipKitchen = Boolean(item.skipKitchen || matchedCat?.skipKitchen);
    const isEditingOrder = Boolean(get().editingOrderId);
    const existing = items.find(i =>
      i.id === item.id &&
      JSON.stringify(i.selectedModifiers ?? []) === JSON.stringify(item.selectedModifiers ?? []) &&
      (i.seatNumber ?? null) === (itemSeat ?? null) &&
      Boolean(i.isTakeaway) === Boolean(item.isTakeaway) &&
      (i.itemNote || '') === (item.itemNote || '') &&
      (i.prepState ?? 'fired') === (item.prepState ?? 'fired') &&
      (i.course ?? 'Mains') === (item.course ?? 'Mains') &&
      (!isEditingOrder || !i.sentToKitchen)
    );
    const addedQty = Math.max(1, parseInt(item.qty, 10) || 1);
    let nextItems;
    if (existing) {
      nextItems = items.map(i =>
        i === existing
          ? { ...i, qty: i.qty + addedQty, ...(resolvedSkipKitchen ? { skipKitchen: true } : {}) }
          : i
      );
    } else {
      nextItems = [...items, {
        ...item,
        _lineId: item._lineId || createCartLineId(),
        ...(resolvedSkipKitchen ? { skipKitchen: true } : {}),
        qty: addedQty,
        course: item.course ?? 'Mains',
        prepState: item.prepState ?? 'fired',
        seatNumber: itemSeat,
        ...(isEditingOrder ? { sentToKitchen: false, isAddon: true } : {}),
      }];
    }
    const nextOffer = recalculateAppliedOffer(get().appliedOffer, nextItems);
    set({ items: nextItems, appliedOffer: nextOffer, billPrinted: false });
  },

  removeItem: (id, selectedModifiers, matchSent, lineId) => {
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    let nextItems;
    if (lineId) {
      nextItems = get().items.filter(i => i._lineId !== lineId);
    } else if (selectedModifiers !== undefined) {
      const modKey = JSON.stringify(selectedModifiers ?? []);
      nextItems = get().items.filter(i => !(
        i.id === id &&
        JSON.stringify(i.selectedModifiers ?? []) === modKey &&
        (matchSent === undefined || Boolean(i.sentToKitchen) === Boolean(matchSent))
      ));
    } else {
      nextItems = get().items.filter(i => i.id !== id);
    }
    const nextOffer = recalculateAppliedOffer(get().appliedOffer, nextItems);
    set({ items: nextItems, appliedOffer: nextOffer, billPrinted: false });
  },

  updateQty: (id, qty, selectedModifiers, matchSent, lineId) => {
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    if (qty <= 0) { get().removeItem(id, selectedModifiers, matchSent, lineId); return; }
    let nextItems;
    if (lineId) {
      nextItems = get().items.map(i => i._lineId === lineId ? { ...i, qty } : i);
    } else if (selectedModifiers !== undefined) {
      const modKey = JSON.stringify(selectedModifiers ?? []);
      nextItems = get().items.map(i =>
        (i.id === id &&
         JSON.stringify(i.selectedModifiers ?? []) === modKey &&
         (matchSent === undefined || Boolean(i.sentToKitchen) === Boolean(matchSent)))
          ? { ...i, qty }
          : i
      );
    } else {
      nextItems = get().items.map(i => i.id === id ? { ...i, qty } : i);
    }
    const nextOffer = recalculateAppliedOffer(get().appliedOffer, nextItems);
    set({ items: nextItems, appliedOffer: nextOffer, billPrinted: false });
  },

  replaceCartItem: (oldItem, newItem) => {
    if (!oldItem || !newItem) return;
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    const items = get().items;
    const oldModKey = JSON.stringify(oldItem.selectedModifiers ?? []);
    const newModKey = JSON.stringify(newItem.selectedModifiers ?? []);
    const oldSeat = oldItem.seatNumber ?? null;
    const oldTakeaway = Boolean(oldItem.isTakeaway);
    const oldSent = Boolean(oldItem.sentToKitchen);

    const isOldMatch = (i) =>
      i.id === oldItem.id &&
      JSON.stringify(i.selectedModifiers ?? []) === oldModKey &&
      (i.seatNumber ?? null) === oldSeat &&
      Boolean(i.isTakeaway) === oldTakeaway &&
      Boolean(i.sentToKitchen) === oldSent;

    const oldIdx = oldItem._lineId
      ? items.findIndex(i => i._lineId === oldItem._lineId)
      : items.findIndex(isOldMatch);
    if (oldIdx === -1) {
      get().addItem(newItem);
      return;
    }

    const updatedEntry = {
      ...items[oldIdx],
      ...newItem,
      _lineId: items[oldIdx]._lineId || createCartLineId(),
      qty: Math.max(1, parseInt(newItem.qty, 10) || 1),
      course: newItem.course ?? items[oldIdx].course ?? 'Mains',
      prepState: newItem.prepState ?? items[oldIdx].prepState ?? 'fired',
      seatNumber: newItem.seatNumber !== undefined ? newItem.seatNumber : (items[oldIdx].seatNumber ?? null),
      isTakeaway: newItem.isTakeaway !== undefined ? Boolean(newItem.isTakeaway) : Boolean(items[oldIdx].isTakeaway),
    };

    const dupIdx = updatedEntry.sentToKitchen
      ? -1
      : items.findIndex((i, idx) =>
        idx !== oldIdx &&
        i.id === updatedEntry.id &&
        JSON.stringify(i.selectedModifiers ?? []) === newModKey &&
        (i.seatNumber ?? null) === (updatedEntry.seatNumber ?? null) &&
        Boolean(i.isTakeaway) === Boolean(updatedEntry.isTakeaway) &&
        Boolean(i.sentToKitchen) === Boolean(updatedEntry.sentToKitchen) &&
        String(i.itemNote ?? '') === String(updatedEntry.itemNote ?? '')
      );

    let nextItems;
    if (dupIdx !== -1) {
      nextItems = items
        .map((i, idx) => (idx === dupIdx ? { ...i, qty: i.qty + updatedEntry.qty } : i))
        .filter((_, idx) => idx !== oldIdx);
    } else {
      nextItems = items.map((i, idx) => (idx === oldIdx ? updatedEntry : i));
    }

    const nextOffer = recalculateAppliedOffer(get().appliedOffer, nextItems);
    set({ items: nextItems, appliedOffer: nextOffer, billPrinted: false });
  },

  loadOrderToCart: (order) => {
    if (!order) return;
    const rawItems = Array.isArray(order.items) ? order.items : [];
    const normalizedOrderType = order.type === 'pickup'
      ? 'takeaway'
      : order.type === 'online'
        ? ((order.orderType === 'takeaway' || order.orderType === 'pickup') ? 'takeaway' : 'delivery')
        : (order.type || 'dine-in');
    set({
      items: rawItems.map(i => ({
        id: i.id,
        _lineId: i._lineId || createCartLineId(),
        name: i.name,
        price: Number(i.price) || 0,
        qty: Number(i.qty) || 1,
        selectedModifiers: i.selectedModifiers ?? [],
        modifierTotal: Number(i.modifierTotal) || 0,
        recipe: i.recipe ?? [],
        ...(i.costPrice != null ? { costPrice: Number(i.costPrice) || 0 } : {}),
        course: i.course ?? 'Mains',
        prepState: i.prepState ?? 'fired',
        station: i.station ?? 'Kitchen',
        status: i.status ?? 'pending',
        seatNumber: i.seatNumber ?? null,
        allergies: Array.isArray(i.allergies) ? i.allergies : [],
        itemNote: i.itemNote ?? (i.notes ?? ''),
        isTakeaway: Boolean(i.isTakeaway),
        skipKitchen: Boolean(i.skipKitchen),
        sentToKitchen: true,
        ...(i.isAddon ? { isAddon: true } : {}),
        ...(i.addedAt ? { addedAt: i.addedAt } : {})
      })).map(stripUndefinedPlain),
      activeSeat: null,
      customer: null,
      redeemingPoints: false,
      tipAmount: 0,
      terminalTx: null,
      orderType: normalizedOrderType,
      deliveryChannel: order.type === 'online' && order.source && order.source !== 'native' ? order.source : 'own',
      externalOrderId: order.externalOrderId ?? '',
      tableId: order.tableId,
      tableName: order.tableName,
      customerName: order.customerName || '',
      customerPhone: order.customerPhone || '',
      note: order.note || '',
      paymentMethod: (!order.paymentMethod || String(order.paymentMethod).toLowerCase().includes('unpaid'))
        ? 'cash'
        : order.paymentMethod,
      editingOrderId: order.id,
      billPrinted: Boolean(order.billPrinted),
      discount: Number(order.discount) || 0,
      discountType: order.discountType ?? 'fixed',
      appliedOffer: order.appliedOffer ?? null,
      splitPayments: order.splitPayments ?? [],
      settledChecks: Array.isArray(order.settledChecks) ? order.settledChecks : [],
      upiRef: order.upiRef ?? '',
      tokenNumber: order.token ?? null,
      assignedWaiterId: order.assignedWaiterId ?? null,
      assignedWaiterName: order.assignedWaiterName ?? null,
      assignedRiderName: order.assignedRiderName ?? null,
      isComplimentary: Boolean(order.isComplimentary),
      complimentaryReason: order.complimentaryReason || '',
      packagingWaived: Boolean(order.packagingWaived),
      customerGstin: order.customerGstin || order.customer?.gstin || ''
    });
  },

  clearCart: () => {
    clearPersistedCart();
    set({
      items: [], activeSeat: null, settledChecks: [], orderType: 'dine-in', deliveryChannel: 'own', externalOrderId: '', paymentMethod: 'cash', tokenNumber: null, tableId: null, tableName: null,
      customerName: '', customerPhone: '', note: '', editingOrderId: null, billPrinted: false,
      discount: 0, discountType: 'fixed', appliedOffer: null, splitPayments: [],
      customer: null, redeemingPoints: false,
      tipAmount: 0, upiRef: '', terminalTx: null,
      assignedWaiterId: null, assignedWaiterName: null, assignedRiderName: null,
      isComplimentary: false, complimentaryReason: '',
      packagingWaived: false, customerGstin: ''
    });
    useGiftCardStore.getState().clearGiftCard();
  },

  setAssignedWaiter: (waiterId, waiterName) => {
    set({
      assignedWaiterId: waiterId || null,
      assignedWaiterName: waiterName || null
    });
  },

  setItemSeat: (id, seatNumber, selectedModifiers, lineId) => {
    const modKey = selectedModifiers !== undefined ? JSON.stringify(selectedModifiers ?? []) : null;
    const seatVal = (seatNumber !== undefined && seatNumber !== null && Number(seatNumber) > 0) ? Number(seatNumber) : null;
    set({
      items: get().items.map(i => {
        if (lineId) {
          return i._lineId === lineId ? { ...i, seatNumber: seatVal } : i;
        }
        if (i.id === id && (modKey === null || JSON.stringify(i.selectedModifiers ?? []) === modKey)) {
          return { ...i, seatNumber: seatVal };
        }
        return i;
      })
    });
  },

  splitItemQty: (id, moveQty, targetSeat, selectedModifiers, lineId) => {
    const items = get().items;
    const modKey = selectedModifiers !== undefined ? JSON.stringify(selectedModifiers ?? []) : null;
    const targetIdx = lineId
      ? items.findIndex(i => i._lineId === lineId)
      : items.findIndex(i => i.id === id && (modKey === null || JSON.stringify(i.selectedModifiers ?? []) === modKey));
    if (targetIdx === -1) return;

    const currentItem = items[targetIdx];
    const totalQty = currentItem.qty || 1;
    const qtyToMove = Math.max(1, Math.min(totalQty - 1, Number(moveQty) || 1));
    if (qtyToMove <= 0 || totalQty <= 1) return;

    const targetSeatVal = (targetSeat !== undefined && targetSeat !== null && Number(targetSeat) > 0) ? Number(targetSeat) : null;
    const updatedRemaining = { ...currentItem, qty: totalQty - qtyToMove };
    const newItem = {
      ...currentItem,
      _lineId: createCartLineId(),
      qty: qtyToMove,
      seatNumber: targetSeatVal
    };

    const newItems = [...items];
    newItems.splice(targetIdx, 1, updatedRemaining, newItem);
    set({ items: newItems });
  },

  setItemDetails: (id, updates = {}, selectedModifiers, matchSent, lineId) => {
    const modKey = selectedModifiers !== undefined ? JSON.stringify(selectedModifiers ?? []) : null;
    set({
      items: get().items.map(i => {
        const matches = lineId
          ? i._lineId === lineId
          : (i.id === id &&
            (modKey === null || JSON.stringify(i.selectedModifiers ?? []) === modKey) &&
            (matchSent === undefined || Boolean(i.sentToKitchen) === Boolean(matchSent)));
        if (matches) {
          return {
            ...i,
            course: updates.course !== undefined ? updates.course : i.course,
            prepState: updates.prepState !== undefined ? updates.prepState : i.prepState,
            seatNumber: updates.seatNumber !== undefined ? updates.seatNumber : i.seatNumber,
            allergies: updates.allergies !== undefined ? updates.allergies : i.allergies,
            itemNote: updates.itemNote !== undefined ? updates.itemNote : (updates.notes !== undefined ? updates.notes : i.itemNote),
            isTakeaway: updates.isTakeaway !== undefined ? Boolean(updates.isTakeaway) : Boolean(i.isTakeaway)
          };
        }
        return i;
      })
    });
  },

  fireHeldItems: async (restaurant, course = 'all') => {
    const state = get();
    let updatedCount = 0;
    const newItems = state.items.map(item => {
      const matchCourse = course === 'all' || (item.course && item.course.toLowerCase() === course.toLowerCase());
      if (item.prepState === 'hold' && matchCourse) {
        updatedCount++;
        return { ...item, prepState: 'fired' };
      }
      return item;
    });

    if (updatedCount === 0) return { firedCount: 0 };

    set({ items: newItems });

    // If an existing order is active in Firestore, sync the updated prepState
    const isSandbox = useSandboxStore.getState().enabled || String(state.editingOrderId || '').startsWith('sandbox_');
    const isLocalOnly = Boolean(restaurant?.localStorageOnly);
    if (isSandbox) {
      if (state.editingOrderId && restaurant?.id) {
        useSandboxStore.getState().updateOrder(restaurant.id, state.editingOrderId, { items: newItems, updatedAt: new Date().toISOString() });
      }
      return { firedCount: updatedCount, course, isSandbox: true };
    }
    if (!isLocalOnly && state.editingOrderId && restaurant?.id) {
      try {
        const orderRef = doc(db, 'restaurants', restaurant.id, 'orders', state.editingOrderId);
        await updateDoc(orderRef, {
          items: newItems,
          updatedAt: serverTimestamp(),
          lastFiredAt: serverTimestamp(),
          lastFiredCourse: course
        });
      } catch (err) {
        console.warn('Failed to update fired course in Firestore:', err);
      }
    }

    return { firedCount: updatedCount, course };
  },

  settleSubCheck: async (restaurant, check, paymentMethod, paymentDetails = {}) => {
    const state = get();
    const orderId = state.editingOrderId;
    const restaurantId = restaurant?.id;
    const staffDoc = useAuthStore.getState().staffDoc;

    const settledEntry = {
      checkId: check.id,
      checkNumber: check.checkNumber,
      title: check.title,
      seatNumber: check.seatNumber ?? null,
      items: (check.items || []).map(i => ({
        id: i.id,
        name: i.name,
        price: i.price,
        qty: i.qty,
        selectedModifiers: i.selectedModifiers ?? [],
        seatNumber: i.seatNumber ?? null
      })),
      subtotal: check.subtotal,
      taxTotal: check.taxTotal || 0,
      serviceChargeAmount: check.serviceChargeAmount || 0,
      discountAmount: check.discountAmount || 0,
      total: check.total,
      paymentMethod,
      paidAt: new Date().toISOString(),
      staffId: staffDoc?.id || null,
      staffName: staffDoc?.name || 'Staff',
      shiftId: useShiftStore.getState().activeShift?.id || null,
      ...paymentDetails
    };

    const updatedSettled = [...(state.settledChecks || []), settledEntry];
    set({ settledChecks: updatedSettled });

    const isSandbox = useSandboxStore.getState().enabled || String(orderId || '').startsWith('sandbox_');
    const isLocalOnly = Boolean(restaurant?.localStorageOnly);
    const isPrivateSales = Boolean(restaurant?.privateSalesMode);
    if (isSandbox) {
      if (orderId && restaurantId) {
        useSandboxStore.getState().updateOrder(restaurantId, orderId, {
          settledChecks: updatedSettled,
          updatedAt: new Date().toISOString()
        });
      }
      set(s => ({
        activeOrders: (s.activeOrders || []).map(o => o.id === orderId ? { ...o, settledChecks: updatedSettled } : o)
      }));
      return { ok: true, settledEntry, settledChecks: updatedSettled, isSandbox: true };
    }

    const activeShiftForSubCheck = useShiftStore.getState().activeShift;
    if (paymentMethod !== 'unpaid') {
      useShiftStore.getState().applySaleToActiveShift({
        total: check.total,
        method: paymentMethod
      });
    }

    if (orderId && restaurantId && !isLocalOnly && !isPrivateSales) {
      try {
        await useAuthStore.getState().ensureAnonymousAuth();
        const orderRef = doc(db, 'restaurants', restaurantId, 'orders', orderId);
        await updateDoc(orderRef, {
          settledChecks: updatedSettled,
          updatedAt: serverTimestamp()
        });

        const subShiftUpdate = activeShiftForSubCheck?.id && paymentMethod !== 'unpaid'
          ? buildShiftSaleIncrement({ total: check.total, method: paymentMethod })
          : null;
        if (subShiftUpdate) {
          const shiftRef = doc(db, 'restaurants', restaurantId, 'shifts', activeShiftForSubCheck.id);
          updateDoc(shiftRef, subShiftUpdate).catch(e => console.warn('[settleSubCheck] Shift sync deferred:', e?.message));
        }

        set(s => ({
          activeOrders: (s.activeOrders || []).map(o => o.id === orderId ? { ...o, settledChecks: updatedSettled } : o)
        }));

        localSyncChannel.broadcast('LOCAL_ORDER_UPDATED', {
          orderId,
          partial: { settledChecks: updatedSettled },
          restaurantId,
          isSandbox: false
        });
      } catch (e) {
        console.warn('[settleSubCheck] Remote sync deferred:', e?.message);
      }
    }

    return { ok: true, settledEntry, settledChecks: updatedSettled };
  },

  setOrderType:    (t) => set(t === 'delivery' ? { orderType: t } : { orderType: t, deliveryChannel: 'own', externalOrderId: '' }),
  setDeliveryChannel: (channel) => set({ deliveryChannel: channel || 'own', billPrinted: false }),
  setExternalOrderId: (externalOrderId) => set({ externalOrderId: String(externalOrderId || '') }),
  setTable:        (id, name) => set({ tableId: id, tableName: name }),
  setToken:        (n) => set({ tokenNumber: n }),
  setCustomer:     (name, phone) => set({ customerName: name, customerPhone: phone }),
  setNote:         (note) => set({ note }),
  setPaymentMethod:(m) => set({ paymentMethod: m }),
  setSplitPayments:(splits) => set({ splitPayments: splits }),
  setDiscount:     (discount, discountType = 'fixed') => {
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    set({ discount, discountType, billPrinted: false });
  },
  setAppliedOffer: (offer) => {
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    set({ appliedOffer: offer, billPrinted: false });
  },
  clearAppliedOffer: () => set({ appliedOffer: null, billPrinted: false }),
  getPromoDiscountAmount: () => Number(get().appliedOffer?.discountAmount) || 0,
  setCustomerProfile:(c) => set({ customer: c }),
  setRedeemingPoints:(r) => set({ redeemingPoints: r, billPrinted: false }),
  setTip: (amt) => {
    // Changing the tip changes the total, which makes any applied gift card deduction stale
    if (useGiftCardStore.getState().giftCardCode) {
      useGiftCardStore.getState().clearGiftCard();
    }
    set({ tipAmount: Math.max(0, Math.round(amt * 100) / 100), billPrinted: false });
  },
  setUpiRef: (upiRef) => set({ upiRef }),
  setTerminalTx: (tx) => set({ terminalTx: tx }),
  setRider: (riderName) => set({ assignedRiderName: riderName }),
  setPackagingWaived: (waived) => set({ packagingWaived: Boolean(waived), billPrinted: false }),
  togglePackagingWaived: () => set(s => ({ packagingWaived: !s.packagingWaived, billPrinted: false })),
  setCustomerGstin: (gstin) => set({ customerGstin: String(gstin || '').toUpperCase().trim() }),

  setComplimentary: (isComp, reason = 'Manager Comp') => {
    const isComplimentary = Boolean(isComp);
    if (isComplimentary) {
      if (useGiftCardStore.getState().giftCardCode) {
        useGiftCardStore.getState().clearGiftCard();
      }
    }
    set({
      isComplimentary,
      complimentaryReason: isComplimentary ? reason : '',
      discount: isComplimentary ? 100 : 0,
      discountType: 'percent',
      billPrinted: false
    });
  },

  // ── Held / Parked Orders ─────────────────────────────────
  holdCurrentOrder: (customNote = '') => {
    const state = get();
    if (!state.items || state.items.length === 0) return null;

    const holdId = 'hold_' + Date.now().toString(36);
    const holdNumber = (state.heldOrders?.length || 0) + 1;
    const subtotal = state.getSubtotal();
    const total = state.getTotal ? state.getTotal(useAuthStore.getState().restaurant) : subtotal;

    const heldOrder = {
      id: holdId,
      holdNumber,
      heldAt: Date.now(),
      items: [...state.items],
      activeSeat: state.activeSeat,
      orderType: state.orderType,
      tableId: state.tableId,
      tableName: state.tableName,
      deliveryChannel: state.deliveryChannel || 'own',
      externalOrderId: state.externalOrderId || '',
      tokenNumber: state.tokenNumber,
      customerName: state.customerName,
      customerPhone: state.customerPhone,
      customer: state.customer,
      note: customNote || state.note,
      discount: state.discount,
      discountType: state.discountType,
      appliedOffer: state.appliedOffer,
      isComplimentary: Boolean(state.isComplimentary),
      complimentaryReason: state.complimentaryReason || '',
      packagingWaived: Boolean(state.packagingWaived),
      customerGstin: state.customerGstin || '',
      subtotal,
      total
    };

    const nextHeld = [heldOrder, ...(state.heldOrders || [])];
    try {
      localStorage.setItem(HELD_ORDERS_STORAGE_KEY, JSON.stringify(nextHeld));
    } catch {}

    state.clearCart();
    set({ heldOrders: nextHeld });
    return heldOrder;
  },

  resumeHeldOrder: (heldId) => {
    const state = get();
    const target = (state.heldOrders || []).find(h => h.id === heldId);
    if (!target) return false;

    set({
      items: target.items || [],
      activeSeat: target.activeSeat || null,
      orderType: target.orderType || 'takeaway',
      deliveryChannel: target.deliveryChannel || 'own',
      externalOrderId: target.externalOrderId || '',
      tableId: target.tableId || null,
      tableName: target.tableName || null,
      tokenNumber: target.tokenNumber || null,
      customerName: target.customerName || '',
      customerPhone: target.customerPhone || '',
      customer: target.customer || null,
      note: target.note || '',
      discount: target.discount || 0,
      discountType: target.discountType || 'fixed',
      appliedOffer: target.appliedOffer || null,
      isComplimentary: Boolean(target.isComplimentary),
      complimentaryReason: target.complimentaryReason || '',
      packagingWaived: Boolean(target.packagingWaived),
      customerGstin: target.customerGstin || target.customer?.gstin || '',
      editingOrderId: null
    });

    const nextHeld = (state.heldOrders || []).filter(h => h.id !== heldId);
    try {
      localStorage.setItem(HELD_ORDERS_STORAGE_KEY, JSON.stringify(nextHeld));
    } catch {}
    set({ heldOrders: nextHeld });
    return true;
  },

  discardHeldOrder: (heldId) => {
    const state = get();
    const nextHeld = (state.heldOrders || []).filter(h => h.id !== heldId);
    try {
      localStorage.setItem(HELD_ORDERS_STORAGE_KEY, JSON.stringify(nextHeld));
    } catch {}
    set({ heldOrders: nextHeld });
  },

  clearAllHeldOrders: () => {
    try {
      localStorage.removeItem(HELD_ORDERS_STORAGE_KEY);
    } catch {}
    set({ heldOrders: [] });
  },



  setItemCourse: (id, course) => set({
    items: get().items.map(i => i.id === id ? { ...i, course } : i)
  }),

  toggleItemHold: (id, lineId) => set({
    items: get().items.map(i => (lineId ? i._lineId === lineId : i.id === id) ? { ...i, prepState: i.prepState === 'hold' ? 'fired' : 'hold' } : i)
  }),

  fireCourse: async (restaurantId, orderId, courseName) => {
    try {
      const isSandbox = useSandboxStore.getState().enabled || String(orderId || '').startsWith('sandbox_');
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (isSandbox) {
        const order = useSandboxStore.getState().getOrders(restaurantId).find(o => o.id === orderId);
        if (!order) return { ok: false, error: 'Order not found' };
        const updatedItems = (order.items || []).map(i => (i.course === courseName && i.prepState === 'hold' ? { ...i, prepState: 'fired' } : i));
        useSandboxStore.getState().updateOrder(restaurantId, orderId, { items: updatedItems });
        if (get().editingOrderId === orderId) set({ items: updatedItems });
        return { ok: true, isSandbox: true };
      }
      if (isLocalOnly) {
        return { ok: false, error: 'Course firing is local-only in offline mode' };
      }
      await useAuthStore.getState().ensureAnonymousAuth();
      const docRef = doc(db, 'restaurants', restaurantId, 'orders', orderId);
      const snap = await getDoc(docRef);
      if (!snap.exists()) return { ok: false, error: 'Order not found' };
      const order = snap.data();
      const updatedItems = order.items.map(i => {
        if (i.course === courseName && i.prepState === 'hold') {
          return { ...i, prepState: 'fired' };
        }
        return i;
      });
      await updateDoc(docRef, { items: updatedItems });
      
      const activeEditingId = get().editingOrderId;
      if (activeEditingId === orderId) {
        set({
          items: get().items.map(i => {
            if (i.course === courseName && i.prepState === 'hold') {
              return { ...i, prepState: 'fired' };
            }
            return i;
          })
        });
      }
      return { ok: true };
    } catch (e) {
      console.error(e);
      return { ok: false, error: e.message };
    }
  },

  transferTable: async (restaurantId, sourceTableId, targetTableId, orderId, targetTableName) => {
    try {
      if (!sourceTableId || !targetTableId || sourceTableId === targetTableId) {
        return { ok: false, error: 'Source and target tables must be different' };
      }
      // Prevent overwriting an already-occupied target table
      const targetTable = (useTableStore.getState().tables || []).find(t => t.id === targetTableId);
      const targetOccupiedOrderId = targetTable?.currentOrderId || targetTable?.activeOrderId || null;
      if (targetTable?.status === 'occupied' && targetOccupiedOrderId && targetOccupiedOrderId !== orderId) {
        return { ok: false, error: 'Target table is already occupied. Use Merge instead.' };
      }
      const isSandbox = useSandboxStore.getState().enabled || String(orderId).startsWith('sandbox_');
      const isOffline = typeof orderId === 'string' && orderId.startsWith('offline_');
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      const isNetworkOffline = typeof navigator !== 'undefined' && !navigator.onLine;

      if (isSandbox) {
        useSandboxStore.getState().updateOrder(restaurantId, orderId, {
          tableId: targetTableId,
          tableName: targetTableName
        });
      } else if (!isOffline && !isLocalOnly) {
        if (isNetworkOffline) {
          return { ok: false, error: 'Device is offline. Connect to internet to move this table.' };
        }
        await useAuthStore.getState().ensureAnonymousAuth();
        const orderRef = doc(db, 'restaurants', restaurantId, 'orders', orderId);
        await updateDoc(orderRef, {
          tableId: targetTableId,
          tableName: targetTableName
        });
      }

      // Update in offline queue only for non-sandbox orders
      if (!isSandbox) {
        const queue = useOfflineQueueStore.getState().queue || [];
        if (queue.some(o => o.id === orderId)) {
          const updatedQueue = queue.map(o => o.id === orderId ? {
            ...o,
            tableId: targetTableId,
            tableName: targetTableName
          } : o);
          useOfflineQueueStore.setState({ queue: updatedQueue });
          try {
            localStorage.setItem('dineos_offline_order_queue', JSON.stringify(updatedQueue));
          } catch {}
        }
      }

      // Update in activeOrders & active POS cart locally, then broadcast to other tabs
      set(s => ({
        activeOrders: (s.activeOrders || []).map(o => o.id === orderId ? {
          ...o,
          tableId: targetTableId,
          tableName: targetTableName
        } : o),
        ...(s.editingOrderId === orderId
          ? { tableId: targetTableId, tableName: targetTableName }
          : {})
      }));
      if (!isSandbox) {
        localSyncChannel.broadcast('LOCAL_ORDER_UPDATED', {
          orderId,
          partial: { tableId: targetTableId, tableName: targetTableName },
          restaurantId,
          isSandbox: false
        });
      }

      await useTableStore.getState().setTableStatus(restaurantId, targetTableId, 'occupied', orderId);
      await useTableStore.getState().freeTable(restaurantId, sourceTableId, orderId);

      return { ok: true };
    } catch (e) {
      console.error(e);
      return { ok: false, error: e.message };
    }
  },

  mergeOrders: async (restaurantId, primaryOrderId, secondaryOrderId, options = {}) => {
    try {
      if (!restaurantId || !primaryOrderId || !secondaryOrderId || primaryOrderId === secondaryOrderId) {
        return { ok: false, error: 'Select two different orders to merge' };
      }

      const isSandbox = useSandboxStore.getState().enabled ||
                        String(primaryOrderId).startsWith('sandbox_') ||
                        String(secondaryOrderId).startsWith('sandbox_');
      const isOffline = (typeof primaryOrderId === 'string' && primaryOrderId.startsWith('offline_')) ||
                        (typeof secondaryOrderId === 'string' && secondaryOrderId.startsWith('offline_'));
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      const isNetworkOffline = typeof navigator !== 'undefined' && !navigator.onLine;

      let primaryOrder = null;
      let secondaryOrder = null;

      // 1. Try Sandbox store first if active
      if (isSandbox) {
        const sbOrders = useSandboxStore.getState().getOrders(restaurantId);
        primaryOrder = sbOrders.find(o => o.id === primaryOrderId) || null;
        secondaryOrder = sbOrders.find(o => o.id === secondaryOrderId) || null;
      }

      // 2. Try active orders in memory
      const active = get().activeOrders || [];
      if (!primaryOrder) primaryOrder = active.find(o => o.id === primaryOrderId) || null;
      if (!secondaryOrder) secondaryOrder = active.find(o => o.id === secondaryOrderId) || null;

      // 3. Always refresh from Firestore when online so concurrent merges/edits from other tabs are never overwritten
      if (!isSandbox && !isOffline && !isLocalOnly && !isNetworkOffline) {
        try {
          await useAuthStore.getState().ensureAnonymousAuth();
          const primaryOrderRef = doc(db, 'restaurants', restaurantId, 'orders', primaryOrderId);
          const secondaryOrderRef = doc(db, 'restaurants', restaurantId, 'orders', secondaryOrderId);

          const [primarySnap, secondarySnap] = await Promise.all([
            getDoc(primaryOrderRef),
            getDoc(secondaryOrderRef)
          ]);

          if (primarySnap.exists()) primaryOrder = { id: primarySnap.id, ...primarySnap.data() };
          if (secondarySnap.exists()) secondaryOrder = { id: secondarySnap.id, ...secondarySnap.data() };
        } catch (cloudErr) {
          console.warn('[mergeOrders] Cloud fetch deferred, using local memory:', cloudErr?.message);
        }
      }

      // 4. Fallback: check offline queue
      if (!primaryOrder || !secondaryOrder) {
        const queue = useOfflineQueueStore.getState().queue || [];
        if (!primaryOrder) primaryOrder = queue.find(o => o.id === primaryOrderId) || null;
        if (!secondaryOrder) secondaryOrder = queue.find(o => o.id === secondaryOrderId) || null;
      }

      if (!primaryOrder || !secondaryOrder) {
        return { ok: false, error: 'One or both orders not found' };
      }

      const isClosedOrSettled = (o) =>
        !o || ['cancelled', 'void', 'merged', 'billed'].includes(o.status) || isOrderSettledPaid(o);
      if (isClosedOrSettled(primaryOrder) || isClosedOrSettled(secondaryOrder)) {
        return { ok: false, error: 'Only open unpaid orders can be merged' };
      }

      const nowIso = new Date().toISOString();
      const canonicalizeModifiers = (mods) => {
        if (!mods) return '';
        if (Array.isArray(mods)) {
          return JSON.stringify(
            mods.map(m => (m && typeof m === 'object'
              ? Object.keys(m).sort().reduce((acc, k) => { acc[k] = m[k]; return acc; }, {})
              : m))
          );
        }
        if (typeof mods === 'object') {
          return JSON.stringify(
            Object.keys(mods).sort().reduce((acc, k) => { acc[k] = mods[k]; return acc; }, {})
          );
        }
        return String(mods);
      };
      const isItemActiveKitchen = (item) =>
        Boolean(item) &&
        !item.skipKitchen &&
        item.prepState !== 'hold' &&
        !['ready', 'served', 'cancelled', 'void'].includes(item.status);

      const secondaryIsParcel = ['takeaway', 'pickup', 'delivery', 'online'].includes(secondaryOrder.type);
      const secondaryChannelTag = secondaryOrder.type === 'delivery'
        ? 'Delivery'
        : secondaryOrder.type === 'online'
          ? (secondaryOrder.source ? String(secondaryOrder.source).toUpperCase() : 'Online')
          : (secondaryOrder.type === 'takeaway' || secondaryOrder.type === 'pickup')
            ? 'Takeaway'
            : (secondaryOrder.tableName ? `Table ${secondaryOrder.tableName}` : '');

      const secondaryAlreadyDone = ['ready', 'served', 'completed'].includes(String(secondaryOrder.status || '').toLowerCase());
      const mergedItems = (primaryOrder.items || []).map(i => ({ ...i }));
      let hasPendingMergedKitchenItems = false;

      (secondaryOrder.items || []).forEach(secItem => {
        const effectiveTakeaway = Boolean(secItem.isTakeaway || secondaryIsParcel);
        const secActiveKitchen = !secondaryAlreadyDone && isItemActiveKitchen(secItem);
        const normalizedStatus = (
          secondaryAlreadyDone &&
          !secItem.skipKitchen &&
          secItem.prepState !== 'hold' &&
          !['ready', 'served', 'cancelled', 'void'].includes(secItem.status)
        )
          ? (secondaryOrder.status === 'served' ? 'served' : 'ready')
          : secItem.status;
        const normalizedSecItem = {
          ...secItem,
          ...(normalizedStatus ? { status: normalizedStatus } : {}),
          isTakeaway: effectiveTakeaway,
          ...(secondaryChannelTag && !secItem.mergedFromLabel ? { mergedFromLabel: secondaryChannelTag } : {}),
          ...(secActiveKitchen ? { isAddon: true, addedAt: secItem.addedAt || nowIso } : {})
        };
        if (secActiveKitchen) hasPendingMergedKitchenItems = true;

        const secModKey = canonicalizeModifiers(normalizedSecItem.selectedModifiers);
        const secStatus = normalizedSecItem.status || 'pending';
        const secPrepState = normalizedSecItem.prepState || '';
        const secStation = normalizedSecItem.station || '';
        const secSkipKitchen = Boolean(normalizedSecItem.skipKitchen);
        const secMergedLabel = normalizedSecItem.mergedFromLabel || '';

        const existing = mergedItems.find(pItem =>
          pItem.id === normalizedSecItem.id &&
          (pItem.selectedVariant || '') === (normalizedSecItem.selectedVariant || '') &&
          (pItem.itemNote || '') === (normalizedSecItem.itemNote || '') &&
          Boolean(pItem.isTakeaway) === Boolean(normalizedSecItem.isTakeaway) &&
          (pItem.status || 'pending') === secStatus &&
          (pItem.prepState || '') === secPrepState &&
          (pItem.station || '') === secStation &&
          Boolean(pItem.skipKitchen) === secSkipKitchen &&
          (pItem.mergedFromLabel || '') === secMergedLabel &&
          canonicalizeModifiers(pItem.selectedModifiers) === secModKey
        );
        if (existing) {
          existing.qty = (Number(existing.qty) || 1) + (Number(normalizedSecItem.qty) || 1);
          if (secActiveKitchen) {
            existing.isAddon = true;
            existing.addedAt = existing.addedAt || nowIso;
          }
        } else {
          mergedItems.push(normalizedSecItem);
        }
      });

      const rest = useAuthStore.getState().restaurant;
      const categories = useMenuStore.getState().categories || [];
      const categoriesMap = Object.fromEntries(categories.map(c => [c.id, c]));

      // Preserve percent discount from primary, or convert secondary percent discount to fixed equivalent so no discount is dropped
      const primaryDiscType = primaryOrder.discountType || 'fixed';
      const primaryDiscVal = Number(primaryOrder.discount) || 0;
      const secondarySubtotal = (secondaryOrder.items || []).reduce(
        (s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 1),
        0
      );
      const secondaryDiscRaw = Number(secondaryOrder.discount) || 0;
      const secondaryDiscAmt = (secondaryOrder.discountType === 'percent' && secondaryDiscRaw > 0)
        ? Math.round(((secondarySubtotal * Math.min(100, secondaryDiscRaw)) / 100) * 100) / 100
        : secondaryDiscRaw;
      const primarySubtotal = (primaryOrder.items || []).reduce(
        (s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 1),
        0
      );
      const combinedDiscountType = (primaryDiscType === 'percent' && secondaryDiscAmt > 0)
        ? 'fixed'
        : primaryDiscType;
      const combinedDiscount = combinedDiscountType === 'fixed'
        ? Math.round((
            (primaryDiscType === 'percent'
              ? Math.round(((primarySubtotal * Math.min(100, primaryDiscVal)) / 100) * 100) / 100
              : primaryDiscVal) + secondaryDiscAmt
          ) * 100) / 100
        : primaryDiscVal;
      const combinedPromoDiscount = Math.round(
        ((Number(primaryOrder.promoDiscount ?? primaryOrder.appliedOffer?.discountAmount) || 0) +
         (Number(secondaryOrder.promoDiscount ?? secondaryOrder.appliedOffer?.discountAmount) || 0)) * 100
      ) / 100;
      const combinedPointsDiscount = Math.round(
        ((Number(primaryOrder.pointsDiscount) || 0) + (Number(secondaryOrder.pointsDiscount) || 0)) * 100
      ) / 100;
      const combinedTip = Math.round(
        ((Number(primaryOrder.tipAmount) || 0) + (Number(secondaryOrder.tipAmount) || 0)) * 100
      ) / 100;
      const combinedSettledChecks = [
        ...(Array.isArray(primaryOrder.settledChecks) ? primaryOrder.settledChecks : []),
        ...(Array.isArray(secondaryOrder.settledChecks) ? secondaryOrder.settledChecks : [])
      ];

      const bill = calculateBillSummary({
        items: mergedItems,
        categoriesMap,
        restaurant: rest,
        orderType: primaryOrder.type || 'dine-in',
        discount: combinedDiscount,
        discountType: combinedDiscountType,
        promoDiscount: combinedPromoDiscount,
        pointsDiscount: combinedPointsDiscount,
        isComplimentary: Boolean(primaryOrder.isComplimentary),
        packagingWaived: (primaryOrder.type || 'dine-in') === 'dine-in' && secondaryOrder.packagingWaived
          ? true
          : Boolean(primaryOrder.packagingWaived && secondaryOrder.packagingWaived),
        tipAmount: combinedTip,
        giftCardDeduction: Number(primaryOrder.giftCardDeduction) || 0,
      });

      const mergedFromIds = Array.from(new Set([
        ...(Array.isArray(primaryOrder.mergedFromOrderIds) ? primaryOrder.mergedFromOrderIds : []),
        secondaryOrderId
      ]));
      const shouldReopenPrimaryForKitchen =
        hasPendingMergedKitchenItems &&
        ['ready', 'served', 'completed'].includes(primaryOrder.status);

      const mergedUpdates = {
        items: mergedItems,
        subtotal: bill.subtotal,
        discount: combinedDiscount,
        discountType: combinedDiscountType,
        discountAmount: bill.discountAmount,
        promoDiscount: bill.promoDiscountAmount,
        pointsDiscount: combinedPointsDiscount,
        tipAmount: combinedTip,
        ...(combinedSettledChecks.length > 0 ? { settledChecks: combinedSettledChecks } : {}),
        ...(primaryOrder.appliedOffer || secondaryOrder.appliedOffer
          ? { appliedOffer: primaryOrder.appliedOffer || secondaryOrder.appliedOffer }
          : {}),
        ...(!primaryOrder.customerName && secondaryOrder.customerName ? { customerName: secondaryOrder.customerName } : {}),
        ...(!primaryOrder.customerPhone && secondaryOrder.customerPhone ? { customerPhone: secondaryOrder.customerPhone } : {}),
        serviceChargeRate: rest?.serviceChargeRate ?? 0,
        serviceChargeAmount: bill.serviceChargeAmount,
        packagingAmount: bill.packagingAmount,
        taxInfo: bill.taxInfo,
        taxTotal: bill.taxTotal,
        rawTotal: bill.rawTotal,
        roundOffAmount: bill.roundOffAmount,
        total: bill.total,
        mergedFromOrderIds: mergedFromIds,
        billPrinted: false,
        ...(shouldReopenPrimaryForKitchen ? { status: 'preparing' } : {}),
        ...(hasPendingMergedKitchenItems ? { lastAddonAt: nowIso } : {}),
        updatedAt: nowIso
      };

      const secondaryMergePatch = {
        status: 'merged',
        mergedIntoOrderId: primaryOrderId,
        updatedAt: nowIso
      };

      if (isSandbox) {
        useSandboxStore.getState().updateOrder(restaurantId, primaryOrderId, mergedUpdates);
        useSandboxStore.getState().updateOrder(restaurantId, secondaryOrderId, secondaryMergePatch);
      } else if (!isOffline && !isLocalOnly && isNetworkOffline) {
        return { ok: false, error: 'Device is offline. Connect to internet to merge orders.' };
      } else if (!isOffline && !isLocalOnly) {
        const primaryOrderRef = doc(db, 'restaurants', restaurantId, 'orders', primaryOrderId);
        const secondaryOrderRef = doc(db, 'restaurants', restaurantId, 'orders', secondaryOrderId);
        const batch = writeBatch(db);
        batch.update(primaryOrderRef, { ...mergedUpdates, updatedAt: serverTimestamp() });
        batch.update(secondaryOrderRef, { ...secondaryMergePatch, updatedAt: serverTimestamp() });
        await batch.commit();
      }

      // Update in activeOrders locally (remove merged secondary order immediately) & broadcast to other tabs
      set(s => ({
        activeOrders: (s.activeOrders || [])
          .filter(o => o.id !== secondaryOrderId)
          .map(o => (o.id === primaryOrderId ? { ...o, ...mergedUpdates } : o))
      }));

      if (!isSandbox) {
        localSyncChannel.broadcast('LOCAL_ORDER_UPDATED', {
          orderId: primaryOrderId,
          partial: mergedUpdates,
          restaurantId
        });
        localSyncChannel.broadcast('LOCAL_ORDER_STATUS_CHANGED', {
          orderId: secondaryOrderId,
          status: 'merged',
          restaurantId
        });
      }

      // Update in offline queue if present
      const queue = useOfflineQueueStore.getState().queue || [];
      if (queue.some(o => o.id === primaryOrderId || o.id === secondaryOrderId)) {
        const updatedQueue = queue.map(o => {
          if (o.id === primaryOrderId) return { ...o, ...mergedUpdates };
          if (o.id === secondaryOrderId) return { ...o, ...secondaryMergePatch };
          return o;
        });
        useOfflineQueueStore.setState({ queue: updatedQueue });
        try {
          localStorage.setItem('dineos_offline_order_queue', JSON.stringify(updatedQueue));
        } catch {}
      }

      // Free the secondary order's table only if it actually occupied a different table
      const secondaryTableId = options?.secondaryTableId ?? secondaryOrder.tableId;
      if (secondaryTableId && secondaryTableId !== primaryOrder.tableId) {
        await useTableStore.getState().freeTable(restaurantId, secondaryTableId, secondaryOrderId);
      }

      const currentEditingId = get().editingOrderId;
      if (currentEditingId === primaryOrderId || currentEditingId === secondaryOrderId) {
        get().clearCart();
      }

      return { ok: true, mergedOrder: { ...primaryOrder, ...mergedUpdates } };
    } catch (e) {
      console.error(e);
      return { ok: false, error: e.message };
    }
  },

  mergeTables: async (restaurantId, primaryTableId, secondaryTableId, primaryOrderId, secondaryOrderId) => {
    return get().mergeOrders(restaurantId, primaryOrderId, secondaryOrderId, { secondaryTableId });
  },

  // ── Totals ───────────────────────────────────────────────
  getSubtotal: () => get().items.reduce((sum, i) => sum + (Number(i.price) || 0) * (Number(i.qty) || 0), 0),

  getManualDiscountAmount: () => {
    const { discount, discountType } = get();
    if (!discount || discount <= 0) return 0;
    const subtotal = get().getSubtotal();
    if (discountType === 'percent') {
      const effectiveRate = Math.min(Math.max(0, discount), 100);
      return Math.round(((subtotal * effectiveRate) / 100) * 100) / 100;
    }
    return Math.min(Math.max(0, discount), subtotal);
  },

  getDiscountAmount: () => {
    if (get().isComplimentary) {
      return get().getSubtotal();
    }
    const manual = get().getManualDiscountAmount ? get().getManualDiscountAmount() : 0;
    const promo = Number(get().appliedOffer?.discountAmount) || 0;
    const subtotal = get().getSubtotal();
    return Math.min(subtotal, Math.round((manual + promo) * 100) / 100);
  },

  getPointsDiscountAmount: () => {
    const { customer, redeemingPoints } = get();
    if (!redeemingPoints || !customer?.points) return 0;
    const subtotal = get().getSubtotal();
    const discountAmt = get().getDiscountAmount();
    const taxableBeforePoints = Math.max(0, subtotal - discountAmt);
    const maxRedeemValue = customer.points / 10;
    return Math.min(maxRedeemValue, taxableBeforePoints);
  },

  getServiceChargeAmount: (restaurant) => {
    const rate = restaurant?.serviceChargeRate ?? 0;
    if (!rate) return 0;
    const subtotal = get().getSubtotal();
    const discountAmt = get().getDiscountAmount();
    const pointsDiscount = get().getPointsDiscountAmount();
    const taxableAmount = Math.max(0, subtotal - discountAmt - pointsDiscount);
    return Math.round(((taxableAmount * rate) / 100) * 100) / 100;
  },

  getPackagingAmount: (restaurant) => {
    if (get().isComplimentary) return 0;
    const { items, orderType, packagingWaived } = get();
    const subtotal = get().getSubtotal();
    const discountAmt = get().getDiscountAmount();
    const pointsDiscount = get().getPointsDiscountAmount();
    const baseTaxable = Math.max(0, subtotal - discountAmt - pointsDiscount);
    return computePackagingCharge({
      items,
      orderType,
      baseSubtotal: baseTaxable,
      packagingConfig: restaurant?.workflowConfig?.packagingConfig,
      waived: Boolean(packagingWaived)
    });
  },

  getTaxInfo: (restaurant) => {
    const subtotal = get().getSubtotal();
    const discountAmt = get().getDiscountAmount();
    const pointsDiscount = get().getPointsDiscountAmount();
    const serviceChargeAmt = get().getServiceChargeAmount(restaurant);
    const serviceChargeTaxable = restaurant?.serviceChargeTaxable === 'yes';
    const packagingAmt = get().getPackagingAmount(restaurant);
    const packagingTaxable = restaurant?.workflowConfig?.packagingConfig?.taxable !== false;

    const items = get().items || [];
    const categories = useMenuStore.getState().categories || [];
    const categoriesMap = Object.fromEntries(categories.map(c => [c.id, c]));

    return computeTax(subtotal, restaurant?.taxConfig ?? { type: 'none', rate: 0 }, {
      items,
      categoriesMap,
      discountAmount: discountAmt,
      pointsDiscount,
      serviceChargeAmount: serviceChargeAmt,
      serviceChargeTaxable,
      packagingAmount: packagingAmt,
      packagingTaxable,
      orderType: get().orderType || 'dine-in'
    });
  },

  getSettledTotal: () => {
    const settled = get().settledChecks || [];
    const sum = settled.reduce((acc, c) => acc + (Number(c.total) || 0), 0);
    return Math.round(sum * 100) / 100;
  },

  getRemainingTotal: (restaurant) => {
    const total = get().getTotal(restaurant);
    const settled = get().getSettledTotal();
    return Math.max(0, Math.round((total - settled) * 100) / 100);
  },

  getRawTotal: (restaurant) => {
    const state = get();
    const categories = useMenuStore.getState().categories || [];
    const categoriesMap = Object.fromEntries(categories.map(c => [c.id, c]));
    return calculateBillSummary({
      items: state.items || [],
      categoriesMap,
      restaurant,
      orderType: state.orderType || 'dine-in',
      discount: state.discount,
      discountType: state.discountType,
      promoDiscount: state.getPromoDiscountAmount ? state.getPromoDiscountAmount() : 0,
      pointsDiscount: state.getPointsDiscountAmount ? state.getPointsDiscountAmount() : 0,
      isComplimentary: Boolean(state.isComplimentary),
      packagingWaived: Boolean(state.packagingWaived),
      tipAmount: Number(state.tipAmount) || 0,
      giftCardDeduction: Number(useGiftCardStore.getState().giftCardDeduction) || 0,
    }).rawTotal;
  },

  getRoundOffAmount: (restaurant) => {
    if (get().isComplimentary) return 0;
    const rawTotal = get().getRawTotal(restaurant);
    const mode = restaurant?.workflowConfig?.cashRounding || 'exact';
    return computeRoundOff(rawTotal, mode).roundOffAmount;
  },

  getTotal: (restaurant) => {
    if (get().isComplimentary) return 0;
    const rawTotal = get().getRawTotal(restaurant);
    const mode = restaurant?.workflowConfig?.cashRounding || 'exact';
    return computeRoundOff(rawTotal, mode).roundedTotal;
  },

  // ── Submit Order ─────────────────────────────────────────
  submitOrder: async (restaurant, staffId, options = {}) => {
    const isOptimistic = Boolean(options?.optimistic);
    const skipKitchen = Boolean(options?.skipKitchen);
    if (!isOptimistic) {
      await useAuthStore.getState().ensureAnonymousAuth();
    }
    const { items, orderType, deliveryChannel, externalOrderId, tableId, tableName, tokenNumber, customerName, customerPhone, customerGstin, note, paymentMethod, splitPayments, discount, discountType, editingOrderId, customer, redeemingPoints, tipAmount, upiRef, packagingWaived } = get();
    const { giftCardCode, giftCardDeduction, giftCardBalance } = useGiftCardStore.getState();
    if (!items.length) return { ok: false, error: 'Cart is empty' };

    const subtotal = get().getSubtotal();
    const discountAmount = get().getDiscountAmount();
    const pointsDiscount = get().getPointsDiscountAmount();
    const serviceChargeAmount = get().getServiceChargeAmount(restaurant);
    const packagingAmount = get().getPackagingAmount(restaurant);
    const taxInfo = get().getTaxInfo(restaurant);
    const taxTotal = Number(taxInfo?.taxTotal) || 0;
    const rawTotal = get().getRawTotal(restaurant);
    const roundOffAmount = get().getRoundOffAmount(restaurant);
    const total    = get().getTotal(restaurant);

    const isComplimentary = Boolean(get().isComplimentary);
    const isKhata = !isComplimentary && paymentMethod === 'khata';
    const isPaid = isComplimentary ? true : (paymentMethod !== 'unpaid' && !isKhata);
    const effectivePaymentMethod = isComplimentary ? 'complimentary' : paymentMethod;
    const currentStaffDoc = useAuthStore.getState().staffDoc;
    const currentStaffRole = currentStaffDoc?.role;
    const isCurrentStaffWaiter = ['waiter', 'server', 'runner', 'captain'].includes(currentStaffRole);
    const cartWaiterId = get().assignedWaiterId;
    const cartWaiterName = get().assignedWaiterName;

    const effectiveWaiterId = isCurrentStaffWaiter
      ? (currentStaffDoc?.id ?? null)
      : (cartWaiterId ?? null);
    const effectiveWaiterName = isCurrentStaffWaiter
      ? (currentStaffDoc?.name ?? null)
      : (cartWaiterName ?? null);

    const shouldSkipKitchen = Boolean(skipKitchen && !editingOrderId && (isPaid || isKhata));
    const menuCatsForSubmit = useMenuStore.getState().categories || [];
    const normalizedSubmitItems = items.map(i => {
      const cat = menuCatsForSubmit.find(c =>
        (i.categoryId && c.id === i.categoryId) ||
        (Array.isArray(c.items) && c.items.some(ci => ci.id === i.id || ci.id === i.menuItemId))
      );
      const isItemSkipKitchen = Boolean(i.skipKitchen || cat?.skipKitchen);
      return { ...i, skipKitchen: isItemSkipKitchen };
    });
    const allItemsDirectCounter = normalizedSubmitItems.length > 0 && normalizedSubmitItems.every(i => i.skipKitchen);
    const isBillPrinted = Boolean(options?.billPrinted || get().billPrinted);
    const isAggregatorDelivery = orderType === 'delivery' && Boolean(deliveryChannel) && deliveryChannel !== 'own';
    const trimmedExternalOrderId = String(externalOrderId || '').trim();
    const configuredCommission = isAggregatorDelivery
      ? Number(restaurant?.deliverySettings?.commissions?.[deliveryChannel])
      : NaN;

    const orderData = {
      type: isAggregatorDelivery ? 'online' : orderType,
      ...(isAggregatorDelivery ? {
        orderType: 'delivery',
        source: deliveryChannel,
        externalOrderId: trimmedExternalOrderId || null,
        platformCommission: Number.isFinite(configuredCommission) ? configuredCommission : 18,
      } : {}),
      status: shouldSkipKitchen ? 'billed' : (allItemsDirectCounter ? 'served' : 'pending'),
      skipKitchen: shouldSkipKitchen,
      paid: isPaid,
      paymentMethod: effectivePaymentMethod,
      isComplimentary,
      complimentaryReason: get().complimentaryReason || null,
      items: normalizedSubmitItems.map(i => ({
        id: i.id,
        name: i.name,
        price: i.price,
        qty: i.qty,
        selectedModifiers: i.selectedModifiers ?? [],
        modifierTotal: i.modifierTotal ?? 0,
        recipe: i.recipe ?? [],
        ...(i.costPrice != null ? { costPrice: Number(i.costPrice) || 0 } : {}),
        station: i.station ?? 'Kitchen',
        status: (shouldSkipKitchen || i.skipKitchen) ? 'served' : (i.status ?? 'pending'),
        course: i.course ?? 'Mains',
        prepState: (shouldSkipKitchen || i.skipKitchen) ? 'served' : (i.prepState ?? 'fired'),
        ...(i.skipKitchen ? { skipKitchen: true } : {}),
        seatNumber: i.seatNumber ?? null,
        allergies: Array.isArray(i.allergies) ? i.allergies : [],
        itemNote: i.itemNote ?? (i.notes ?? ''),
        isTakeaway: Boolean(i.isTakeaway),
        sentToKitchen: true,
        ...(i.isAddon ? { isAddon: true } : {}),
        ...(i.addedAt ? { addedAt: i.addedAt } : {})
      })).map(stripUndefinedPlain),
      settledChecks: get().settledChecks ?? [],
      subtotal,
      discount,
      discountType,
      discountAmount,
      appliedOffer: get().appliedOffer ? { id: get().appliedOffer.id, name: get().appliedOffer.name, discountAmount: get().getPromoDiscountAmount() } : null,
      promoDiscount: get().getPromoDiscountAmount(),
      pointsDiscount,
      serviceChargeRate: restaurant?.serviceChargeRate ?? 0,
      serviceChargeAmount,
      packagingAmount,
      packagingWaived: Boolean(packagingWaived),
      tipAmount: tipAmount ?? 0,
      taxInfo: taxInfo ?? {},
      taxTotal: taxTotal ?? 0,
      rawTotal,
      roundOffAmount,
      total,
      isKhata,
      khataSettled: false,
      tableId: tableId ?? null,
      tableName: tableName ?? null,
      token: tokenNumber ?? null,
      customerName: customerName || (customer?.name ?? ''),
      customerPhone: customerPhone || (customer?.phone ?? ''),
      customerGstin: (customerGstin || customer?.gstin || '').toUpperCase(),
      deliveryAddress: customer?.address || '',
      loyaltyEarned: Math.floor(total / 10),
      loyaltyRedeemed: redeemingPoints && customer ? Math.round(pointsDiscount * 10) : 0,
      note: note ?? '',
      staffId: staffId ?? (currentStaffDoc?.id ?? null),
      staffName: currentStaffDoc?.name ?? null,
      ...(isPaid && useShiftStore.getState().activeShift?.id ? { shiftId: useShiftStore.getState().activeShift.id } : {}),
      ...(isPaid && currentStaffDoc?.id ? { settledById: currentStaffDoc.id } : {}),
      assignedWaiterId: effectiveWaiterId ?? null,
      assignedWaiterName: effectiveWaiterName ?? null,
      assignedRiderName: get().assignedRiderName || null,
      createdAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
      paidAt: isPaid ? serverTimestamp() : null,
      currency: restaurant?.currency ?? 'INR',
      ...(isBillPrinted ? {
        billPrinted: true,
        billPrintedAt: new Date().toISOString(),
        billPrintedBy: currentStaffDoc?.name ?? 'Staff',
      } : (editingOrderId ? { billPrinted: false } : {})),
    };

    if (giftCardCode && giftCardDeduction > 0) {
      orderData.giftCardCode = giftCardCode;
      orderData.giftCardDeduction = giftCardDeduction;
    }

    if (paymentMethod === 'upi') {
      if (upiRef) {
        orderData.upiRef = upiRef;
      }
    } else if (paymentMethod === 'split') {
      orderData.splitPayments = splitPayments ?? [];
    } else if (paymentMethod === 'terminal' || paymentMethod === 'card') {
      const { terminalTx } = get();
      if (terminalTx) {
        orderData.terminalTx = terminalTx;
        if (terminalTx.rrn) orderData.rrn = terminalTx.rrn;
        if (terminalTx.authCode) orderData.authCode = terminalTx.authCode;
        if (terminalTx.paymentMethodUsed) orderData.terminalMethod = terminalTx.paymentMethodUsed;
      }
    }

    // Sandbox Mode: strictly local storage, zero writes to live Firestore, offline queue, shift till, or inventory
    if (useSandboxStore.getState().enabled) {
      const sbNowIso = new Date().toISOString();
      const sbExisting = editingOrderId
        ? (get().activeOrders || []).find(o => o.id === editingOrderId) ||
          useSandboxStore.getState().getOrders(restaurant?.id).find(o => o.id === editingOrderId)
        : null;
      const sbMeta = editingOrderId
        ? applyAddonEditMetadata({
            oldData: sbExisting || {},
            newItems: orderData.items,
            hasOldOrder: Boolean(sbExisting),
            isPaid,
            isKhata,
            skipKitchen,
            orderType,
            nowIso: sbNowIso,
            fallbackStatus: orderData.status || 'pending',
          })
        : { items: orderData.items, status: orderData.status || 'pending', lastAddonAt: null };
      const sbStatus = sbMeta.status;
      const sbId = editingOrderId || `sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const sbOrder = {
        ...orderData,
        items: sbMeta.items,
        ...(sbMeta.lastAddonAt ? { lastAddonAt: sbMeta.lastAddonAt } : (sbExisting?.lastAddonAt ? { lastAddonAt: sbExisting.lastAddonAt } : {})),
        id: sbId,
        restaurantId: restaurant?.id || null,
        isSandbox: true,
        status: sbStatus,
        createdAt: editingOrderId ? (sbExisting?.createdAt || sbNowIso) : sbNowIso,
        updatedAt: sbNowIso,
        paidAt: isPaid ? sbNowIso : null,
      };
      useSandboxStore.getState().upsertOrder(restaurant?.id, sbOrder);

      set(s => ({
        activeOrders: sbStatus === 'billed'
          ? (s.activeOrders || []).filter(o => o.id !== editingOrderId && o.id !== sbId)
          : editingOrderId
            ? (s.activeOrders || []).map(o => o.id === editingOrderId ? sbOrder : o)
            : [sbOrder, ...(s.activeOrders || [])]
      }));

      // Broadcast sandbox updates so multi-tab Demo/Sandbox KDS stays in sync
      if (sbStatus === 'billed') {
        localSyncChannel.broadcast('LOCAL_ORDER_STATUS_CHANGED', {
          orderId: sbId,
          status: 'billed',
          paymentMethod: effectivePaymentMethod,
          paid: isPaid,
          restaurantId: restaurant?.id,
          isSandbox: true,
        });
      } else {
        localSyncChannel.broadcast(editingOrderId ? 'LOCAL_ORDER_UPDATED' : 'LOCAL_ORDER_CREATED', {
          orderId: sbId,
          order: sbOrder,
          partial: sbOrder,
          restaurantId: restaurant?.id,
          isSandbox: true,
        });
      }

      if (orderType === 'dine-in' && tableId) {
        useTableStore.getState().setTableStatus(
          restaurant?.id,
          tableId,
          (isPaid || isKhata) ? 'free' : 'occupied',
          (isPaid || isKhata) ? null : sbId
        );
      }

      get().clearCart();
      return { ok: true, orderId: sbId, isSandbox: true, token: tokenNumber ?? null };
    }

    // Zero-Downtime Fast Path: True network outage, paid sales transaction in Local-Only or Private Sales mode, or editing an existing offline order
    const isBrowser = typeof window !== 'undefined' && typeof navigator !== 'undefined';
    const isLocalOnly = Boolean(restaurant?.localStorageOnly);
    const isPrivateSales = Boolean(restaurant?.privateSalesMode);
    const isTrueNetworkOffline = isBrowser && (navigator.onLine === false || useOfflineQueueStore.getState().isOnline === false);
    const isOfflineEditing = Boolean(editingOrderId && typeof editingOrderId === 'string' && editingOrderId.startsWith('offline_'));

    // In Local-Only Mode or Private Sales Mode, paid sales data stays 100% on device, while kitchen tickets (unpaid) can sync to KDS
    const isLocalOnlySale = (isLocalOnly || isPrivateSales) && isPaid;

    if (isTrueNetworkOffline || isLocalOnlySale || isOfflineEditing) {
      const offlineNowIso = new Date().toISOString();
      const existingEditingOrder = editingOrderId ? (get().activeOrders || []).find(o => o.id === editingOrderId) : null;
      const offMeta = editingOrderId
        ? applyAddonEditMetadata({
            oldData: existingEditingOrder || {},
            newItems: orderData.items,
            hasOldOrder: Boolean(existingEditingOrder),
            isPaid,
            isKhata,
            skipKitchen,
            orderType,
            nowIso: offlineNowIso,
            fallbackStatus: orderData.status || 'pending',
          })
        : { items: orderData.items, status: orderData.status || 'pending', lastAddonAt: null };
      const offlineStatus = offMeta.status;
      const offlineOrderData = {
        ...orderData,
        items: offMeta.items,
        ...(offMeta.lastAddonAt ? { lastAddonAt: offMeta.lastAddonAt } : (existingEditingOrder?.lastAddonAt ? { lastAddonAt: existingEditingOrder.lastAddonAt } : {})),
        status: offlineStatus,
        createdAt: editingOrderId ? (existingEditingOrder?.createdAt || orderData.createdAt || offlineNowIso) : (orderData.createdAt || offlineNowIso),
        updatedAt: offlineNowIso,
        paidAt: isPaid ? offlineNowIso : null,
      };
      if (editingOrderId) {
        offlineOrderData.id = editingOrderId;
      }
      const offlineRes = useOfflineQueueStore.getState().enqueueOrder(offlineOrderData, restaurant);
      markLocalCreatedOrder(offlineRes.orderId);
      const localActiveOrder = {
        ...offlineOrderData,
        id: offlineRes.orderId,
        token: offlineRes.token,
        isOffline: true,
      };
      if (isPaid || offlineStatus === 'billed') {
        get().recordSettledOrderOverride(offlineRes.orderId, {
          paid: isPaid,
          paymentMethod,
          paidAt: isPaid ? offlineNowIso : null,
          updatedAt: offlineNowIso,
          status: offlineStatus,
        });
      }
      set(s => ({
        activeOrders: offlineStatus === 'billed'
          ? (s.activeOrders || []).filter(o => o.id !== editingOrderId && o.id !== offlineRes.orderId)
          : editingOrderId
            ? (s.activeOrders || []).map(o => o.id === editingOrderId ? localActiveOrder : o)
            : [localActiveOrder, ...(s.activeOrders || [])]
      }));
      localSyncChannel.broadcast(editingOrderId ? 'LOCAL_ORDER_UPDATED' : 'LOCAL_ORDER_CREATED', {
        orderId: offlineRes.orderId,
        order: localActiveOrder,
        partial: localActiveOrder,
        restaurantId: restaurant?.id
      });

      // Immediately occupy or free table locally if dine-in
      if (orderType === 'dine-in' && tableId) {
        useTableStore.getState().setTableStatus(
          restaurant?.id,
          tableId,
          (isPaid || isKhata) ? 'free' : 'occupied',
          (isPaid || isKhata) ? null : offlineRes.orderId
        );
      }

      get().clearCart();
      return { ok: true, orderId: offlineRes.orderId, isOffline: true, token: offlineRes.token };
    }

    try {
      let orderId = editingOrderId;
      let commitBatch = null;
      
      // Calculate shift updates (resolve existing order first so editing a paid order never double-counts shift cash)
      const activeShift = useShiftStore.getState().activeShift;
      const isOfflineEditing = Boolean(editingOrderId && typeof editingOrderId === 'string' && editingOrderId.startsWith('offline_'));
      const cachedOldOrder = editingOrderId
        ? ((get().activeOrders || []).find(o => o.id === editingOrderId)
          || (useOfflineQueueStore.getState().queue || []).find(o => o.id === editingOrderId)
          || null)
        : null;
      let oldData = cachedOldOrder || {};
      let hasOldOrder = Boolean(cachedOldOrder);
      if (editingOrderId && !hasOldOrder && !isOfflineEditing) {
        const oldOrderSnap = await getDoc(doc(db, 'restaurants', restaurant.id, 'orders', editingOrderId));
        hasOldOrder = oldOrderSnap.exists();
        oldData = hasOldOrder ? (oldOrderSnap.data() || {}) : {};
      }

      let shiftUpdate = null;
      if (activeShift?.id && paymentMethod !== 'unpaid') {
        const settledTotal = get().getSettledTotal();
        const oldWasPaid = hasOldOrder && (oldData.paid === true || (oldData.paymentMethod && oldData.paymentMethod !== 'unpaid' && oldData.paymentMethod !== 'khata'));
        const prevPaidBaseline = settledTotal > 0 ? settledTotal : (oldWasPaid ? (Number(oldData.total) || 0) : 0);
        const val = prevPaidBaseline > 0 ? Math.max(0, Math.round((total - prevPaidBaseline) * 100) / 100) : total;
        if (val > 0) {
          shiftUpdate = buildShiftSaleIncrement({
            total: val,
            method: paymentMethod,
            splitPayments: splitPayments ?? []
          });

          // Apply immediately to local activeShift for instant X/Z report & till drawer accuracy
          useShiftStore.getState().applySaleToActiveShift({
            total: val,
            method: paymentMethod,
            splitPayments
          });
        }
      }

      if (editingOrderId) {
        const oldOrderRef = doc(db, 'restaurants', restaurant.id, 'orders', editingOrderId);
        const oldItems = oldData.items || [];

        // Preserve original waiter assignment if cashier/admin edits order and had one
        if (!isCurrentStaffWaiter && hasOldOrder) {
          if (oldData.assignedWaiterId && !orderData.assignedWaiterId) {
            orderData.assignedWaiterId = oldData.assignedWaiterId;
            orderData.assignedWaiterName = oldData.assignedWaiterName || null;
          }
        }

        // Preserve original createdAt Firestore Timestamp & mark settled dine-in checks as billed
        const updatePayload = { ...orderData };
        delete updatePayload.createdAt;
        if (oldData.createdAt) {
          orderData.createdAt = oldData.createdAt;
        }
        const editMeta = applyAddonEditMetadata({
          oldData,
          newItems: orderData.items,
          hasOldOrder,
          isPaid,
          isKhata,
          skipKitchen,
          orderType,
          nowIso: new Date().toISOString(),
          fallbackStatus: orderData.status || 'pending',
        });
        if (editMeta.hasNewItemsAdded && !(isPaid && skipKitchen)) {
          orderData.items = editMeta.items;
          updatePayload.items = editMeta.items;
          if (editMeta.lastAddonAt) {
            orderData.lastAddonAt = editMeta.lastAddonAt;
            updatePayload.lastAddonAt = editMeta.lastAddonAt;
          }
        }
        orderData.status = editMeta.status;
        updatePayload.status = editMeta.status;

        if (isOfflineEditing) {
          useOfflineQueueStore.getState().updateQueuedOrder(editingOrderId, {
            ...updatePayload,
            ...(isPaid ? { paidAt: new Date().toISOString() } : {})
          });
        }

        const batch = writeBatch(db);
        if (!isOfflineEditing) {
          batch.update(oldOrderRef, updatePayload);
        }
        if (isPaid || orderData.status === 'billed') {
          const settleNowIso = new Date().toISOString();
          get().recordSettledOrderOverride(editingOrderId, {
            paid: isPaid,
            paymentMethod,
            paidAt: isPaid ? settleNowIso : null,
            updatedAt: settleNowIso,
            status: orderData.status,
          });
        }

        if (!isOfflineEditing && shiftUpdate) {
          const shiftRef = doc(db, 'restaurants', restaurant.id, 'shifts', activeShift.id);
          batch.update(shiftRef, shiftUpdate);
        }

        // Deduct from gift card balance in Firestore (batch write)
        if (!isOfflineEditing && giftCardCode && giftCardDeduction > 0) {
          const newBalance = Math.max(0, giftCardBalance - giftCardDeduction);
          const gcRef = doc(db, 'restaurants', restaurant.id, 'gift_cards', giftCardCode);
          batch.update(gcRef, {
            balance: newBalance,
            status: newBalance <= 0.01 ? 'redeemed' : 'active',
            updatedAt: serverTimestamp()
          });
        }

        // Calculate and apply ingredient stock difference
        if (!isOfflineEditing) {
          const oldUsage = aggregateRecipeUsage(oldItems);
          const newUsage = aggregateRecipeUsage(items);

          // Merge ingredient keys
          const allIngredientIds = new Set([
            ...Object.keys(oldUsage),
            ...Object.keys(newUsage)
          ]);

          for (const ingredientId of allIngredientIds) {
            const oldAmt = oldUsage[ingredientId] ?? 0;
            const newAmt = newUsage[ingredientId] ?? 0;
            const diff = newAmt - oldAmt;
            if (diff !== 0) {
              const ingRef = doc(db, 'restaurants', restaurant.id, 'inventory', ingredientId);
              batch.set(ingRef, {
                qty: increment(-diff)
              }, { merge: true });
            }
          }
        }

        // Update or create customer profile with loyalty points, visit counts, lifetime spends, and Khata credit balance
        const activeCustPhone = (customer?.phone || customerPhone || '').replace(/\D/g, '');
        if (!isOfflineEditing && activeCustPhone && activeCustPhone.length >= 8 && (isPaid || isKhata)) {
          const oldWasPaid = hasOldOrder && (oldData.paid === true || (oldData.paymentMethod && oldData.paymentMethod !== 'unpaid' && oldData.paymentMethod !== 'khata'));
          const oldWasKhata = hasOldOrder && (oldData.isKhata === true || oldData.paymentMethod === 'khata');
          const shouldAwardLoyalty = isPaid && !oldWasPaid;
          const shouldAddKhata = isKhata && !oldWasKhata;
          if (shouldAwardLoyalty || shouldAddKhata) {
            const custDocRef = doc(db, 'restaurants', restaurant.id, 'customers', activeCustPhone);
            const custName = (customerName || customer?.name || '').trim();
            const custPayload = {
              phone: activeCustPhone,
              visitCount: increment(1),
              lastVisit: serverTimestamp(),
              updatedAt: serverTimestamp()
            };
            if (shouldAwardLoyalty) {
              const pointsEarned = orderData.loyaltyEarned ?? Math.floor(total / 10);
              const pointsRedeemed = orderData.loyaltyRedeemed ?? 0;
              custPayload.lifetimeSpend = increment(total);
              custPayload.points = increment(pointsEarned - pointsRedeemed);
            }
            if (shouldAddKhata) {
              custPayload.khataBalance = increment(total);
            }
            if (custName) {
              custPayload.name = custName;
            }
            batch.set(custDocRef, custPayload, { merge: true });
          }
        }

        if (!isOfflineEditing && orderType === 'dine-in' && tableId) {
          const tableRef = doc(db, 'restaurants', restaurant.id, 'tables', tableId);
          batch.set(tableRef, (isPaid || isKhata) ? {
            status: 'free',
            currentOrderId: null
          } : {
            status: 'occupied',
            currentOrderId: orderId
          }, { merge: true });
        }
        // Free previous table if order was moved to a different table during edit
        if (!isOfflineEditing && hasOldOrder && oldData.tableId && oldData.tableId !== tableId) {
          const oldTableRef = doc(db, 'restaurants', restaurant.id, 'tables', oldData.tableId);
          batch.set(oldTableRef, {
            status: 'free',
            currentOrderId: null
          }, { merge: true });
        }

        commitBatch = batch;
      } else {
        orderData.createdAt = serverTimestamp();
        const batch = writeBatch(db);
        
        // Auto-generate doc ID for new order reference
        const orderDocRef = doc(collection(db, 'restaurants', restaurant.id, 'orders'));
        orderId = orderDocRef.id;
        markLocalCreatedOrder(orderId);

        // Add new order write to batch (pending for kitchen orders, billed when skipping kitchen)
        batch.set(orderDocRef, { ...orderData, status: orderData.status, inventoryDepleted: true });

        if (shiftUpdate) {
          const shiftRef = doc(db, 'restaurants', restaurant.id, 'shifts', activeShift.id);
          batch.update(shiftRef, shiftUpdate);
        }
        
        // Deplete aggregated stock levels for each ingredient in the recipes
        const newOrderUsage = aggregateRecipeUsage(items);
        for (const [ingredientId, amt] of Object.entries(newOrderUsage)) {
          if (amt > 0) {
            const ingDocRef = doc(db, 'restaurants', restaurant.id, 'inventory', ingredientId);
            batch.set(ingDocRef, {
              qty: increment(-amt)
            }, { merge: true });
          }
        }

        // Update or create customer profile with loyalty points, visit counts, lifetime spends, GSTIN, and Khata credit balance
        const activeCustPhone = (customer?.phone || customerPhone || '').replace(/\D/g, '');
        if (activeCustPhone && activeCustPhone.length >= 8 && (isPaid || isKhata)) {
          const pointsEarned = isPaid ? (orderData.loyaltyEarned ?? Math.floor(total / 10)) : 0;
          const pointsRedeemed = orderData.loyaltyRedeemed ?? 0;
          const custDocRef = doc(db, 'restaurants', restaurant.id, 'customers', activeCustPhone);
          const custName = (customerName || customer?.name || '').trim();
          const custGstin = (customerGstin || customer?.gstin || '').trim().toUpperCase();
          const custPayload = {
            phone: activeCustPhone,
            lastVisit: serverTimestamp(),
            updatedAt: serverTimestamp()
          };
          if (isPaid) {
            custPayload.visitCount = increment(1);
            custPayload.lifetimeSpend = increment(total);
            custPayload.points = increment(pointsEarned - pointsRedeemed);
          }
          if (isKhata) {
            custPayload.visitCount = increment(1);
            custPayload.khataBalance = increment(total);
          }
          if (custName) {
            custPayload.name = custName;
          }
          if (custGstin) {
            custPayload.gstin = custGstin;
          }
          batch.set(custDocRef, custPayload, { merge: true });
        }

        // Deduct from gift card balance in Firestore (batch write)
        if (giftCardCode && giftCardDeduction > 0) {
          const newBalance = Math.max(0, giftCardBalance - giftCardDeduction);
          const gcRef = doc(db, 'restaurants', restaurant.id, 'gift_cards', giftCardCode);
          batch.update(gcRef, {
            balance: newBalance,
            status: newBalance <= 0.01 ? 'redeemed' : 'active',
            updatedAt: serverTimestamp()
          });
        }

        if (orderType === 'dine-in' && tableId) {
          const tableRef = doc(db, 'restaurants', restaurant.id, 'tables', tableId);
          batch.set(tableRef, (isPaid || isKhata) ? {
            status: 'free',
            currentOrderId: null
          } : {
            status: 'occupied',
            currentOrderId: orderId
          }, { merge: true });
        }

        commitBatch = batch;
      }

      const applyLocalOptimisticState = () => {
        const nowIso = new Date().toISOString();
        const newActiveOrder = {
          ...orderData,
          id: orderId,
          createdAt: editingOrderId ? (orderData.createdAt || nowIso) : nowIso,
          updatedAt: nowIso,
          paidAt: isPaid ? nowIso : null,
        };
        set(s => {
          const existing = s.activeOrders || [];
          if (orderData.status === 'billed') {
            return { activeOrders: existing.filter(o => o.id !== orderId) };
          }
          if (existing.some(o => o.id === orderId)) {
            return {
              activeOrders: existing.map(o => o.id === orderId
                ? { ...o, ...newActiveOrder, createdAt: o.createdAt || newActiveOrder.createdAt }
                : o)
            };
          }
          return { activeOrders: [newActiveOrder, ...existing] };
        });

        if (orderType === 'dine-in' && tableId) {
          useTableStore.getState().setLocalTableStatus?.(
            restaurant?.id,
            tableId,
            (isPaid || isKhata) ? 'free' : 'occupied',
            (isPaid || isKhata) ? null : orderId
          );
        }

        if (orderData.status === 'billed') {
          localSyncChannel.broadcast('LOCAL_ORDER_STATUS_CHANGED', {
            orderId,
            status: 'billed',
            paymentMethod: effectivePaymentMethod,
            paid: isPaid,
            restaurantId: restaurant?.id
          });
        } else {
          localSyncChannel.broadcast(editingOrderId ? 'LOCAL_ORDER_UPDATED' : 'LOCAL_ORDER_CREATED', {
            orderId,
            order: newActiveOrder,
            partial: newActiveOrder,
            restaurantId: restaurant?.id
          });
        }

        get().clearCart();
      };

      if (isOptimistic) {
        // Optimistic zero-lag path: update local POS, Floor Map, local KDS broadcast, and clear cart immediately
        applyLocalOptimisticState();
        (async () => {
          try {
            await useAuthStore.getState().ensureAnonymousAuth?.();
            await commitBatch.commit();
          } catch (err) {
            const errMsg = err?.message || String(err || 'Unknown error');
            console.warn('Background Firestore commit failed, buffering order offline:', errMsg);
            if (err?.code === 'permission-denied' || /missing or insufficient permissions|permission-denied/i.test(errMsg)) {
              toast.error('Order NOT sent to kitchen — permission denied. Please sign out and sign back in.', { id: 'firestore-perm-err', duration: 6000 });
            }
            const offlineNowIso = new Date().toISOString();
            const safeOrderData = {
              ...orderData,
              id: orderId,
              skipLocalShiftUpdate: Boolean(shiftUpdate),
              createdAt: (typeof orderData.createdAt === 'string' && !isNaN(new Date(orderData.createdAt).getTime()))
                ? orderData.createdAt
                : offlineNowIso,
              updatedAt: offlineNowIso,
              paidAt: isPaid ? offlineNowIso : null,
            };
            useOfflineQueueStore.getState().enqueueOrder(safeOrderData, restaurant);
            // Pin failed optimistic edit locally so the next Firestore snapshot won't overwrite it with stale items
            const pinnedOrder = {
              ...safeOrderData,
              restaurantId: restaurant?.id,
              isOffline: true,
            };
            set(s => ({
              activeOrders: pinnedOrder.status === 'billed'
                ? (s.activeOrders || []).filter(o => o.id !== orderId)
                : (s.activeOrders || []).some(o => o.id === orderId)
                  ? (s.activeOrders || []).map(o => o.id === orderId ? { ...o, ...pinnedOrder } : o)
                  : [pinnedOrder, ...(s.activeOrders || [])]
            }));
          }
        })();
        return { ok: true, orderId, optimistic: true };
      }

      await commitBatch.commit();
      applyLocalOptimisticState();
      return { ok: true, orderId };
    } catch (e) {
      console.warn('submitOrder error encountered, evaluating offline recovery:', e);
      // Auto-recover if error was due to network disconnect, timeout, or firestore unavailability
      const isBrowser = typeof window !== 'undefined' && typeof navigator !== 'undefined';
      const isOfflineError = (isBrowser && navigator.onLine === false) ||
        /offline|network|unavailable|failed to fetch|timeout|deadline|failed-precondition/i.test(e.message || '');
      if (isOfflineError) {
        const offlineNowIso = new Date().toISOString();
        const safeOrderData = {
          ...orderData,
          ...(editingOrderId ? { id: editingOrderId } : {}),
          skipLocalShiftUpdate: Boolean(typeof shiftUpdate !== 'undefined' && shiftUpdate),
          createdAt: (typeof orderData.createdAt === 'string' && !isNaN(new Date(orderData.createdAt).getTime()))
            ? orderData.createdAt
            : offlineNowIso,
          updatedAt: offlineNowIso,
          paidAt: isPaid ? offlineNowIso : null,
        };
        const offlineRes = useOfflineQueueStore.getState().enqueueOrder(safeOrderData, restaurant);
        const localActiveOrder = {
          ...safeOrderData,
          id: offlineRes.orderId,
          token: offlineRes.token,
          isOffline: true,
        };
        if (isPaid || safeOrderData.status === 'billed') {
          get().recordSettledOrderOverride(offlineRes.orderId, {
            paid: isPaid,
            paymentMethod: effectivePaymentMethod,
            paidAt: isPaid ? offlineNowIso : null,
            updatedAt: offlineNowIso,
            status: safeOrderData.status,
          });
        }
        set(s => ({
          activeOrders: safeOrderData.status === 'billed'
            ? (s.activeOrders || []).filter(o => o.id !== editingOrderId && o.id !== offlineRes.orderId)
            : editingOrderId
              ? (s.activeOrders || []).map(o => o.id === editingOrderId ? localActiveOrder : o)
              : [localActiveOrder, ...(s.activeOrders || [])]
        }));
        localSyncChannel.broadcast(safeOrderData.status === 'billed' ? 'LOCAL_ORDER_STATUS_CHANGED' : 'LOCAL_ORDER_CREATED', {
          orderId: offlineRes.orderId,
          status: safeOrderData.status,
          paid: isPaid,
          paymentMethod: effectivePaymentMethod,
          order: localActiveOrder,
          restaurantId: restaurant?.id,
          isSandbox: false
        });
        if (orderType === 'dine-in' && tableId) {
          useTableStore.getState().setLocalTableStatus?.(
            restaurant?.id,
            tableId,
            (isPaid || isKhata) ? 'free' : 'occupied',
            (isPaid || isKhata) ? null : offlineRes.orderId
          );
        }
        get().clearCart();
        return { ok: true, orderId: offlineRes.orderId, isOffline: true, token: offlineRes.token };
      }
      return { ok: false, error: e.message };
    }
  },

  // ── Real-time Order Listeners ────────────────────────────
  subscribeActiveOrders: (restaurantId) => {
    if (!restaurantId) return () => {};

    // Reuse existing listener if already subscribed to this restaurant
    if (subscribedOrdersRestId === restaurantId && activeOrdersUnsub) {
      ordersSubCount++;
      return () => {
        ordersSubCount--;
        if (ordersSubCount <= 0 && activeOrdersUnsub) {
          activeOrdersUnsub();
          activeOrdersUnsub = null;
          subscribedOrdersRestId = null;
          ordersSubCount = 0;
        }
      };
    }

    // Clean up previous subscription if switching restaurants
    if (activeOrdersUnsub) {
      activeOrdersUnsub();
      activeOrdersUnsub = null;
      ordersSubCount = 0;
    }

    subscribedOrdersRestId = restaurantId;
    ordersSubCount = 1;

    // If Sandbox is enabled, seed activeOrders from local sandbox store instead of offline queue
    if (useSandboxStore.getState().enabled) {
      set({
        activeOrders: useSandboxStore.getState().getActiveOrders(restaurantId),
        onlineOrders: [],
        unreadOnlineCount: 0,
      });
    } else {
      // In local mode or offline, merge active orders from local offline queue immediately
      const localQueue = useOfflineQueueStore.getState().queue || [];
      const initialOverrides = get().settledOrderOverrides || {};
      const activeLocalOrders = localQueue.filter(o => {
        if (!o.restaurantId || o.restaurantId !== restaurantId) return false;
        const merged = initialOverrides[o.id] ? { ...o, ...initialOverrides[o.id] } : o;
        return ['pending', 'preparing', 'ready'].includes(merged.status || 'pending');
      });
      if (activeLocalOrders.length > 0) {
        set(s => {
          const existing = s.activeOrders || [];
          const merged = [...existing];
          activeLocalOrders.forEach(loc => {
            if (!merged.some(m => m.id === loc.id)) {
              merged.push({
                ...loc,
                createdAt: loc.createdAt || loc.offlineQueuedAt || new Date().toISOString()
              });
            }
          });
          return { activeOrders: merged };
        });
      }
    }

    const q = query(
      collection(db, 'restaurants', restaurantId, 'orders'),
      where('status', 'in', ['pending', 'preparing', 'ready', 'served']),
      limit(100)
    );
    let isInitial = true;
    const unsub = onSnapshot(q, snap => {
      const rawOrders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      
      // Auto-archive orders older than 12 hours (cross-shift / forgotten open tabs)
      const STALE_ORDER_MAX_AGE_MS = 12 * 60 * 60 * 1000;
      const now = Date.now();
      const staleOrders = [];
      const freshOrders = [];

      const currentRest = useAuthStore.getState().restaurant;
      rawOrders.forEach(o => {
        if (!isAfterTransactionReset(o, currentRest)) return;
        let createdMs = 0;
        if (o.createdAt) {
          if (o.createdAt.toDate) createdMs = o.createdAt.toDate().getTime();
          else if (typeof o.createdAt === 'number') createdMs = o.createdAt;
          else {
            const p = new Date(o.createdAt).getTime();
            if (!isNaN(p)) createdMs = p;
          }
        }
        if (createdMs > 0 && (now - createdMs) > STALE_ORDER_MAX_AGE_MS && isOrderSettledPaid(o)) {
          staleOrders.push(o);
        } else {
          freshOrders.push(o);
        }
      });

      // Sort in memory by createdAt descending to avoid composite index requirement
      const orders = freshOrders.sort((a, b) => {
        const timeA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
        const timeB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
        return timeB - timeA;
      });

      // Asynchronously auto-archive stale tickets (>12h old) and release existing tables in Firestore (never while in Sandbox)
      const cloudStaleOrders = useSandboxStore.getState().enabled
        ? []
        : staleOrders.filter(s => s?.id && !String(s.id).startsWith('offline_') && !String(s.id).startsWith('sandbox_'));
      if (cloudStaleOrders.length > 0 && db && restaurantId) {
        (async () => {
          try {
            const uniqueTableIds = Array.from(new Set(cloudStaleOrders.map(s => s.tableId).filter(Boolean)));
            const existingTableIds = new Set();
            if (uniqueTableIds.length > 0) {
              const tSnaps = await Promise.all(
                uniqueTableIds.map(tId => getDoc(doc(db, 'restaurants', restaurantId, 'tables', tId)).catch(() => null))
              );
              tSnaps.forEach((tSnap, idx) => {
                if (tSnap && tSnap.exists()) existingTableIds.add(uniqueTableIds[idx]);
              });
            }

            const batch = writeBatch(db);
            cloudStaleOrders.forEach(stale => {
              const oRef = doc(db, 'restaurants', restaurantId, 'orders', stale.id);
              batch.update(oRef, {
                status: 'completed',
                autoArchived: true,
                archivedReason: 'stale_order_over_12h',
                archivedAt: serverTimestamp(),
              });
              if (stale.tableId && existingTableIds.has(stale.tableId)) {
                const tRef = doc(db, 'restaurants', restaurantId, 'tables', stale.tableId);
                batch.update(tRef, {
                  status: 'free',
                  currentOrderId: null,
                  activeOrderId: null,
                });
              }
            });
            await batch.commit();
          } catch (archErr) {
            console.warn('[orderStore] Could not auto-archive stale orders:', archErr?.message);
          }
        })();
      }
      const online = orders.filter(o => o.type === 'online');

      // Play chime and show toast notifications for order events (skipped while in Sandbox)
      if (!isInitial && !useSandboxStore.getState().enabled) {
        snap.docChanges().forEach(change => {
          const data = change.doc.data();
          const orderId = change.doc.id;

          const playChime = (tone = 'loud-siren') => {
            try {
              const notifConfig = useAuthStore.getState().restaurant?.notifications ?? {};
              const effectiveVolume = notifConfig.soundVolume === 'soft' ? 0.6 : notifConfig.soundVolume === 'normal' ? 0.8 : 1.0;
              playNotificationTone(tone, effectiveVolume);
            } catch (err) {
              console.warn('Failed to play order chime:', err);
            }
          };

          if (change.type === 'added') {
            // Suppress self-echo notifications & sirens for orders placed by this same terminal
            if (localCreatedOrderIds.has(orderId)) {
              localCreatedOrderIds.delete(orderId);
              return;
            }
            // New Online Order (Pending) — distinct energetic chime + deduped toast
            if (data.type === 'online' && data.status === 'pending') {
              if (!isKdsActiveTab() || !isKdsSoundMuted()) {
                playChime('alert');
              }
              toast('🔔 New online order received!', { id: 'online-order-new', duration: 4000 });
            }
            // New POS/Dine-In/Takeaway Order placed by another terminal — alert KDS only when /kds isn't owning the chime
            else if (data.status === 'pending' && isKdsActiveTab() && !isKdsSoundMuted() && window.location?.pathname !== '/kds') {
              playChime('loud-siren');
            }
          }

          if (change.type === 'modified') {
            const currentRest = useAuthStore.getState().restaurant;
            const currentStaff = useAuthStore.getState().staffDoc;
            const currentRole = currentStaff?.role ?? 'admin';
            const notifConfig = currentRest?.notifications ?? {};
            let handledReadyAlertThisChange = false;

            // Reset notified state once order leaves 'ready' (so Add-On rounds & Recalls can alert again)
            if (data.status && data.status !== 'ready') {
              const notified = get().notifiedReadyOrders || [];
              if (notified.includes(orderId)) {
                set({ notifiedReadyOrders: notified.filter(id => id !== orderId) });
              }
            }

            // Kitchen-to-Waiter Food Ready Ring Alert (Cross-Device Firestore Sync)
            if (data.lastFoodReadyAlert && data.lastFoodReadyAlert.timestamp) {
              const alertTime = data.lastFoodReadyAlert.timestamp;
              const now = Date.now();
              const lastSounded = get().lastSoundedAlertTimestamps || {};
              // Trigger if alert created within the last 2 minutes and not already sounded for this exact timestamp
              if ((now - alertTime) < 120000 && lastSounded[orderId] !== alertTime) {
                set({
                  lastSoundedAlertTimestamps: { ...lastSounded, [orderId]: alertTime }
                });
                handledReadyAlertThisChange = true;

                // Ensure the data.status === 'ready' fallback below doesn't fire a second chime/toast on the same snapshot
                if (data.status === 'ready') {
                  const notified = get().notifiedReadyOrders || [];
                  if (!notified.includes(orderId)) {
                    set({ notifiedReadyOrders: [...notified, orderId] });
                  }
                }

                // Only alert front-of-house staff matching waiter assignment & audience preferences
                if (currentRole !== 'kitchen') {
                  // Broadcast locally so active handheld / ready-pass components sync immediately
                  localSyncChannel.broadcast('FOOD_READY_ALERT', data.lastFoodReadyAlert);

                  const normalizedForFilter = {
                    ...data,
                    assignedWaiterId: data.assignedWaiterId || data.lastFoodReadyAlert.waiterId || null
                  };

                  // On /pos and /tables (when Orders modal is closed), WaiterReadySlidePopup handles the capsule + chime.
                  const readyTriggerMode = notifConfig?.foodReadyTriggerMode || 'full_order';
                  const allowToastForTrigger = data.status === 'ready' || readyTriggerMode === 'per_dish';
                  if (allowToastForTrigger && !isWaiterReadyCapsuleActive(notifConfig) && shouldAlertStaffForReadyOrder(normalizedForFilter, currentStaff, notifConfig)) {
                    triggerReadySoundAndVibration(notifConfig, currentRole, 'kitchen-bell');

                    const tblDesc = data.lastFoodReadyAlert.tableName || (data.tableName ? `Table ${data.tableName}` : 'Table');
                    const itemDesc = data.lastFoodReadyAlert.itemName || 'Ready at Pass';
                    toast.success(`🔔 ${tblDesc}: ${itemDesc} is READY!`, {
                      id: `ready-${orderId}`,
                      duration: 3500,
                      icon: '🔔',
                      style: {
                        background: '#0f172a',
                        color: '#ffffff',
                        border: '2px solid #f59e0b',
                        fontWeight: 800
                      }
                    });
                  }
                }
              }
            }

            // Check if status transitioned to 'ready' (prepared by kitchen or POS)
            if (data.status === 'ready' && !handledReadyAlertThisChange) {
              const notified = get().notifiedReadyOrders || [];
              if (!notified.includes(orderId)) {
                set({ notifiedReadyOrders: [...notified, orderId] });

                if (currentRole === 'kitchen') return;
                if (isWaiterReadyCapsuleActive(notifConfig)) return;
                if (!shouldAlertStaffForReadyOrder(data, currentStaff, notifConfig)) return;

                triggerReadySoundAndVibration(notifConfig, currentRole, 'reception-bell');

                const orderDesc = data.tableName ? `Table ${data.tableName}` : `Takeaway #${orderId.slice(-4).toUpperCase()}`;
                const waiterAttribution = data.assignedWaiterName ? ` · ${data.assignedWaiterName}` : '';
                toast.success(`🍳 ${orderDesc} is READY!${waiterAttribution}`, {
                  id: `ready-${orderId}`,
                  duration: 3500,
                  icon: '🔔'
                });
              }
            }
          }

          if (change.type === 'removed') {
            const wasCancelledLocally = localCancelledOrderIds.has(orderId);
            if (wasCancelledLocally) {
              localCancelledOrderIds.delete(orderId);
            } else if (data.status === 'cancelled') {
              const orderDesc = data.tableName ? `Table ${data.tableName}` : `Order #${orderId.slice(-4).toUpperCase()}`;
              toast.error(`${orderDesc} cancelled`, { id: `cancel-${orderId}`, duration: 3500 });
            }
          }
        });
      }
      isInitial = false;

      const readArr = get().readOnlineOrderIds || [];
      set(s => {
        const overrides = s.settledOrderOverrides || {};
        const pendingQueueById = new Map();
        (useOfflineQueueStore.getState().queue || []).forEach(q => {
          if (q?.restaurantId === restaurantId && q?.id && !q.isSandbox && !String(q.id).startsWith('sandbox_')) {
            pendingQueueById.set(q.id, q);
          }
        });
        const mergedRemote = orders
          .map(o => {
            const pendingEdit = pendingQueueById.get(o.id);
            const base = pendingEdit ? { ...o, ...pendingEdit } : o;
            return overrides[o.id] ? { ...base, ...overrides[o.id] } : base;
          })
          .filter(o => !['billed', 'cancelled', 'void', 'merged'].includes(o.status) && !(o.status === 'completed' && isOrderSettledPaid(o)));
        const localBuffered = (s.activeOrders || []).filter(
          o => o.isOffline && o.restaurantId === restaurantId && !orders.some(rem => rem.id === o.id)
        );
        const nextCloudActive = [...localBuffered, ...mergedRemote];
        latestCloudOrdersSnapshot = { activeOrders: nextCloudActive, onlineOrders: online };
        if (useSandboxStore.getState().enabled) {
          return {
            activeOrders: useSandboxStore.getState().getActiveOrders(restaurantId),
            onlineOrders: [],
            unreadOnlineCount: 0,
          };
        }
        return {
          activeOrders: nextCloudActive,
          onlineOrders: online,
          unreadOnlineCount: online.filter(o => o.status === 'pending' && !readArr.includes(o.id)).length,
        };
      });
    }, err => {
      console.error("[Firestore Subscription Error] subscribeActiveOrders:", err);
    });

    activeOrdersUnsub = () => {
      unsub();
      set({ activeOrders: [], onlineOrders: [], unreadOnlineCount: 0 });
    };

    return () => {
      ordersSubCount--;
      if (ordersSubCount <= 0 && activeOrdersUnsub) {
        activeOrdersUnsub();
        activeOrdersUnsub = null;
        subscribedOrdersRestId = null;
        ordersSubCount = 0;
      }
    };
  },

  patchActiveOrder: (orderId, partial) => {
    const isSandbox = useSandboxStore.getState().enabled || String(orderId || '').startsWith('sandbox_');
    const currentRestId = useAuthStore.getState().restaurant?.id;
    const nowIso = new Date().toISOString();
    set(s => ({
      activeOrders: ['billed', 'cancelled', 'void', 'completed'].includes(partial.status)
        ? (s.activeOrders || []).filter(o => o.id !== orderId)
        : (s.activeOrders || []).map(o => o.id === orderId ? { ...o, ...partial } : o),
      ...(isSandbox ? {} : {
        settledOrderOverrides: syncSettledOverrideIfPresent(s.settledOrderOverrides, orderId, {
          ...partial,
          updatedAt: partial?.updatedAt || nowIso
        })
      })
    }));
    if (isSandbox) return;
    localSyncChannel.broadcast('LOCAL_ORDER_UPDATED', {
      orderId,
      partial,
      restaurantId: currentRestId,
      isSandbox: false
    });

    const queue = useOfflineQueueStore.getState().queue || [];
    if (queue.some(o => o.id === orderId)) {
      const updatedQueue = queue.map(o => o.id === orderId ? {
        ...o,
        ...partial,
        updatedAt: new Date().toISOString()
      } : o);
      useOfflineQueueStore.setState({ queue: updatedQueue });
      try {
        localStorage.setItem('dineos_offline_order_queue', JSON.stringify(updatedQueue));
      } catch {}
    }
  },

  refreshSandboxOrdersView: (restaurantId) => {
    get().clearCart();
    if (useSandboxStore.getState().enabled) {
      set({
        activeOrders: useSandboxStore.getState().getActiveOrders(restaurantId),
        onlineOrders: [],
        unreadOnlineCount: 0,
      });
    } else {
      const readArr = get().readOnlineOrderIds || [];
      set({
        activeOrders: latestCloudOrdersSnapshot.activeOrders || [],
        onlineOrders: latestCloudOrdersSnapshot.onlineOrders || [],
        unreadOnlineCount: (latestCloudOrdersSnapshot.onlineOrders || []).filter(o => o.status === 'pending' && !readArr.includes(o.id)).length,
      });
    }
  },

  markBillPrinted: async (restaurantId, orderId, printedBy = null) => {
    if (!orderId) return;
    const nowIso = new Date().toISOString();
    const patch = {
      billPrinted: true,
      billPrintedAt: nowIso,
      billPrintedBy: printedBy || 'Staff'
    };

    // 1. Optimistic in-memory update & broadcast across tabs (0ms latency)
    get().patchActiveOrder(orderId, patch);

    // If currently editing this order in POS cart, update local cart flag too
    if (get().editingOrderId === orderId) {
      set({ billPrinted: true });
    }

    if (useSandboxStore.getState().enabled || String(orderId).startsWith('sandbox_')) {
      useSandboxStore.getState().updateOrder(restaurantId, orderId, { ...patch, updatedAt: nowIso });
      return;
    }

    // 2. Persist to Firestore in background without blocking POS interface
    try {
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (!isLocalOnly && restaurantId && !String(orderId).startsWith('offline_') && typeof navigator !== 'undefined' && navigator.onLine) {
        useAuthStore.getState().ensureAnonymousAuth()
          .then(() => {
            updateDoc(doc(db, 'restaurants', restaurantId, 'orders', orderId), {
              ...patch,
              updatedAt: serverTimestamp()
            }).catch(e => console.warn('[useOrderStore] markBillPrinted cloud sync deferred:', e?.message));
          })
          .catch(e => console.warn('[useOrderStore] markBillPrinted auth deferred:', e?.message));
      }
    } catch (e) {
      console.warn('[useOrderStore] markBillPrinted cloud sync deferred:', e?.message);
    }
  },

  updateOrderStatus: async (restaurantId, orderId, status, extraFields = {}) => {
    // 0. Resolve order and its tableId BEFORE filtering from activeOrders
    const active = get().activeOrders || [];
    const queue = useOfflineQueueStore.getState().queue || [];
    const overrides = get().settledOrderOverrides || {};
    const targetOrder = active.find(o => o.id === orderId) || queue.find(o => o.id === orderId);
    const effectiveOrder = targetOrder
      ? { ...targetOrder, ...(overrides[orderId] || {}) }
      : overrides[orderId];
    const shouldRemoveFromActive =
      ['billed', 'cancelled', 'void'].includes(status) ||
      (status === 'completed' && isOrderSettledPaid(effectiveOrder));
    const nowIso = new Date().toISOString();
    const isCancelOrVoid = status === 'cancelled' || status === 'void';
    const shouldSyncItemStatuses = (status === 'ready' || status === 'served') && Array.isArray(targetOrder?.items) && !extraFields.items;
    const syncedItems = shouldSyncItemStatuses
      ? targetOrder.items.map(i => {
          if (i.status === 'cancelled' || i.status === 'void' || i.prepState === 'hold') return i;
          if (status === 'ready' && i.status === 'served') return i;
          return { ...i, status, ...(status === 'ready' || status === 'served' ? { isAddon: false } : {}) };
        })
      : null;
    const mergedExtra = {
      ...extraFields,
      ...(syncedItems ? { items: syncedItems } : {}),
      ...(status === 'ready' ? {
        readyAt: extraFields.readyAt || nowIso,
        prepCompletedAt: extraFields.prepCompletedAt || effectiveOrder?.prepCompletedAt || nowIso,
      } : {}),
      ...((status === 'pending' || status === 'preparing') ? { readyAt: null } : {}),
    };
    const localExtra = {
      ...mergedExtra,
      ...(isCancelOrVoid && !extraFields.cancelledAt ? { cancelledAt: nowIso } : {})
    };

    const isSandbox = useSandboxStore.getState().enabled || String(orderId || '').startsWith('sandbox_');

    // 1. Immediately update active order status (and any cached settlement override for non-sandbox orders) locally
    set(s => ({
      activeOrders: shouldRemoveFromActive
        ? (s.activeOrders || []).filter(o => o.id !== orderId)
        : (s.activeOrders || []).map(o => o.id === orderId ? { ...o, ...localExtra, status, updatedAt: nowIso } : o),
      ...(isSandbox ? {} : {
        settledOrderOverrides: syncSettledOverrideIfPresent(s.settledOrderOverrides, orderId, {
          ...localExtra,
          status,
          updatedAt: nowIso
        })
      }),
      notifiedReadyOrders: status === 'ready'
        ? ((s.notifiedReadyOrders || []).includes(orderId) ? s.notifiedReadyOrders : [...(s.notifiedReadyOrders || []), orderId])
        : (s.notifiedReadyOrders || []).filter(id => id !== orderId)
    }));

    // Sandbox Mode: update strictly in local sandbox store (never broadcast, affect live Till shift, or free live tables)
    if (isSandbox) {
      useSandboxStore.getState().updateOrder(restaurantId, orderId, {
        ...localExtra,
        status,
        updatedAt: nowIso
      });
      if (['cancelled', 'void', 'billed'].includes(status) && targetOrder?.tableId) {
        try {
          useTableStore.getState().freeTable(restaurantId, targetOrder.tableId, orderId);
        } catch {}
      }
      return;
    }

    localSyncChannel.broadcast('LOCAL_ORDER_STATUS_CHANGED', {
      orderId,
      status,
      restaurantId,
      isSandbox: false
    });

    if (isCancelOrVoid) {
      localCancelledOrderIds.add(orderId);
    }

    // 2. If present in offline queue, update status in offline queue as well
    if (queue.some(o => o.id === orderId)) {
      const updatedQueue = queue.map(o => o.id === orderId ? {
        ...o,
        ...localExtra,
        status,
        updatedAt: new Date().toISOString()
      } : o);
      useOfflineQueueStore.setState({ queue: updatedQueue });
      try {
        localStorage.setItem('dineos_offline_order_queue', JSON.stringify(updatedQueue));
      } catch {}
    }

    // 3. If cancelling, voiding, or completing an order on a table, free the table in tableStore
    const shouldRefundShift = Boolean(isCancelOrVoid && isOrderSettledPaid(effectiveOrder) && !['cancelled', 'void'].includes(effectiveOrder?.status));
    const activeShiftForRefund = shouldRefundShift ? useShiftStore.getState().activeShift : null;
    const refundSalePayload = shouldRefundShift ? {
      total: effectiveOrder?.total || 0,
      method: effectiveOrder?.paymentMethod || 'cash',
      splitPayments: effectiveOrder?.splitPayments || []
    } : null;
    if (['cancelled', 'void', 'billed'].includes(status)) {
      if (targetOrder?.tableId) {
        try {
          useTableStore.getState().freeTable(restaurantId, targetOrder.tableId, orderId);
        } catch (tableErr) {
          console.warn('Failed to free table on status update:', tableErr);
        }
      }
    }

    if (shouldRefundShift) {
      useShiftStore.getState().applyRefundToActiveShift(refundSalePayload);
    }

    try {
      const isOfflineOrder = typeof orderId === 'string' && orderId.startsWith('offline_');
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (!isOfflineOrder && !isLocalOnly && typeof navigator !== 'undefined' && navigator.onLine) {
        await useAuthStore.getState().ensureAnonymousAuth();
        const orderRef = doc(db, 'restaurants', restaurantId, 'orders', orderId);

        // If moving to preparing or ready and order is online (or inventory not yet depleted), deplete stock safely
        if ((status === 'preparing' || status === 'ready') && (!effectiveOrder || effectiveOrder.type === 'online')) {
          try {
            const snap = await getDoc(orderRef);
            if (snap.exists()) {
              const order = snap.data();
              if (order.type === 'online' && !order.inventoryDepleted) {
                const batch = writeBatch(db);
                const onlineUsage = aggregateRecipeUsage(order.items ?? []);
                for (const [ingredientId, amt] of Object.entries(onlineUsage)) {
                  if (amt > 0) {
                    const ingDocRef = doc(db, 'restaurants', restaurantId, 'inventory', ingredientId);
                    batch.update(ingDocRef, {
                      qty: increment(-amt)
                    });
                  }
                }
                batch.update(orderRef, { ...mergedExtra, status, inventoryDepleted: true, updatedAt: serverTimestamp() });
                await batch.commit();
                return;
              }
            }
          } catch (err) {
            console.warn('Inventory depletion on order prepare check failed:', err);
          }
        }

        // If cancelling or voiding an order whose stock was depleted, restore ingredients once
        if (isCancelOrVoid) {
          if (activeShiftForRefund?.id && refundSalePayload) {
            const refundShiftUpdate = buildShiftSaleIncrement(refundSalePayload, -1);
            if (refundShiftUpdate) {
              const shiftRef = doc(db, 'restaurants', restaurantId, 'shifts', activeShiftForRefund.id);
              updateDoc(shiftRef, refundShiftUpdate).catch(e => console.warn('[updateOrderStatus] Shift refund sync deferred:', e?.message));
            }
          }
          const cancelFields = {
            ...mergedExtra,
            ...(extraFields.cancelledAt ? {} : { cancelledAt: serverTimestamp() })
          };
          try {
            const snap = await getDoc(orderRef);
            if (snap.exists()) {
              const order = snap.data();
              const wasDepleted = order.type === 'online' ? Boolean(order.inventoryDepleted) : order.inventoryDepleted !== false;
              if (wasDepleted && !order.inventoryRestored) {
                const restoreUsage = aggregateRecipeUsage(order.items ?? []);
                const batch = writeBatch(db);
                for (const [ingredientId, amt] of Object.entries(restoreUsage)) {
                  if (amt > 0) {
                    const ingDocRef = doc(db, 'restaurants', restaurantId, 'inventory', ingredientId);
                    batch.set(ingDocRef, {
                      qty: increment(amt)
                    }, { merge: true });
                  }
                }
                batch.update(orderRef, { ...cancelFields, status, inventoryRestored: true, updatedAt: serverTimestamp() });
                await batch.commit();
                return;
              }
            }
          } catch (err) {
            console.warn('Inventory restore on cancel/void check failed:', err);
          }
          await updateDoc(orderRef, { ...cancelFields, status, updatedAt: serverTimestamp() });
          return;
        }

        await updateDoc(orderRef, { ...mergedExtra, status, updatedAt: serverTimestamp() });
      }
    } catch (e) {
      console.warn('[useOrderStore] updateOrderStatus cloud sync deferred:', e?.message);
    }
  },

  markOrderOrItemsServed: async (restaurantId, orderId, itemIndex = null, itemName = null) => {
    const active = get().activeOrders || [];
    const target = active.find(o => o.id === orderId);
    if (!target) return;

    const updatedItems = (target.items || []).map((item, idx) => {
      // 1. Explicit item index provided
      if (itemIndex !== null) {
        const matchesIndex = itemIndex === idx || (Array.isArray(itemIndex) && itemIndex.includes(idx));
        if (matchesIndex) {
          return { ...item, status: 'served', servedAt: item.servedAt || new Date().toISOString() };
        }
        return item;
      }

      // 2. Specific itemName provided (e.g. from alert: "Veggie Supreme")
      if (itemName && itemName !== 'Entire Order' && itemName !== 'Food Plated at Pass') {
        const namesList = itemName.split(',').map(s => s.trim().toLowerCase());
        const itemLower = (item.name || '').trim().toLowerCase();
        if (namesList.includes(itemLower) && item.status === 'ready') {
          return { ...item, status: 'served', servedAt: item.servedAt || new Date().toISOString() };
        }
        return item;
      }

      // 3. Fallback: ONLY mark items currently in 'ready' status as served!
      // NEVER mark pending or preparing items as served (they are still being cooked)!
      if (item.status === 'ready') {
        return { ...item, status: 'served', servedAt: item.servedAt || new Date().toISOString() };
      }

      return item;
    });

    const activeItems = updatedItems.filter(i => i.status !== 'cancelled' && i.status !== 'void');
    const allServed = activeItems.length > 0 && activeItems.every(i => i.status === 'served');
    const hasUncooked = activeItems.some(i => ['pending', 'preparing'].includes(i.status));

    // Status resolution:
    // If all items are served -> 'served'
    // If there are still items cooking/pending -> retain 'preparing' (or 'pending')
    // If all uncooked are finished and some are ready -> 'ready'
    let newStatus;
    if (allServed) {
      newStatus = 'served';
    } else if (hasUncooked) {
      newStatus = target.status === 'pending' ? 'pending' : 'preparing';
    } else {
      newStatus = 'ready';
    }

    const nowIso = new Date().toISOString();
    const updates = {
      items: updatedItems,
      status: newStatus,
      lastFoodReadyAlert: null,
      readyAt: newStatus === 'ready' ? (target.readyAt || nowIso) : (newStatus === 'served' ? target.readyAt : null),
      servedAt: allServed ? nowIso : target.servedAt,
      updatedAt: nowIso
    };

    get().patchActiveOrder(orderId, updates);
    if (newStatus !== 'ready') {
      set(s => ({
        notifiedReadyOrders: (s.notifiedReadyOrders || []).filter(id => id !== orderId)
      }));
    }
    if (useSandboxStore.getState().enabled || String(orderId).startsWith('sandbox_')) {
      useSandboxStore.getState().updateOrder(restaurantId, orderId, updates);
      return;
    }
    localSyncChannel.broadcast('LOCAL_FOOD_SERVED', { orderId, restaurantId, isSandbox: false });

    try {
      const isOfflineOrder = typeof orderId === 'string' && orderId.startsWith('offline_');
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (orderId && !isOfflineOrder && !isLocalOnly && typeof navigator !== 'undefined' && navigator.onLine) {
        await useAuthStore.getState().ensureAnonymousAuth();
        await updateDoc(doc(db, 'restaurants', restaurantId, 'orders', orderId), {
          ...updates,
          updatedAt: serverTimestamp()
        });
      }
    } catch (e) {
      console.warn('[useOrderStore] markOrderOrItemsServed cloud sync deferred:', e?.message);
    }
  },

  markOnlineOrdersRead: () => {
    const currentOnline = get().onlineOrders || [];
    const existingRead = get().readOnlineOrderIds || [];
    const existingSet = new Set(existingRead);
    currentOnline.forEach(o => existingSet.add(o.id));
    set({ readOnlineOrderIds: Array.from(existingSet), unreadOnlineCount: 0 });
  },

  settleOrder: async (restaurantId, orderId, method, totalAmount, additionalFields = {}) => {
    try {
      const isSandbox = useSandboxStore.getState().enabled || String(orderId).startsWith('sandbox_');
      const isOfflineOrder = typeof orderId === 'string' && orderId.startsWith('offline_');
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      const isPrivateSales = Boolean(useAuthStore.getState().restaurant?.privateSalesMode);
      const isNetworkOffline = typeof navigator !== 'undefined' && !navigator.onLine;

      // 1. Resolve existing order from sandbox/activeOrders/offline queue
      const active = get().activeOrders || [];
      let existingOrder = isSandbox
        ? (active.find(o => o.id === orderId) || useSandboxStore.getState().getOrders(restaurantId).find(o => o.id === orderId) || null)
        : (active.find(o => o.id === orderId) || null);

      if (!existingOrder && !isSandbox) {
        const queue = useOfflineQueueStore.getState().queue || [];
        existingOrder = queue.find(o => o.id === orderId) || null;
      }

      // Snapshot prior paid state BEFORE recording the optimistic settledOrderOverride
      const existingOverride = get().settledOrderOverrides?.[orderId];
      const wasAlreadyPaid =
        existingOrder?.paid === true ||
        (existingOrder?.paid !== false && Boolean(existingOrder?.paymentMethod) && existingOrder?.paymentMethod !== 'unpaid') ||
        existingOverride?.paid === true ||
        (existingOverride?.paid !== false && Boolean(existingOverride?.paymentMethod) && existingOverride?.paymentMethod !== 'unpaid');

      const settlementTotal = Number(totalAmount ?? existingOrder?.total ?? 0);
      const nowIso = new Date().toISOString();
      // Keep non-dine-in orders in Kitchen/KDS if they are still cooking when counter collects payment early
      const keepInKitchen = Boolean(
        existingOrder &&
        existingOrder.type !== 'dine-in' &&
        ['pending', 'preparing'].includes(existingOrder.status)
      );
      const nextStatus = keepInKitchen ? existingOrder.status : 'billed';

      const activeShiftAtSettle = isSandbox ? null : useShiftStore.getState().activeShift;
      const settleStaffDoc = useAuthStore.getState().staffDoc;
      const settledPatch = {
        status: nextStatus,
        paymentMethod: method,
        paid: true,
        paidAt: nowIso,
        updatedAt: nowIso,
        ...(activeShiftAtSettle?.id ? { shiftId: activeShiftAtSettle.id } : {}),
        ...(settleStaffDoc?.id ? { settledById: settleStaffDoc.id } : {}),
        ...additionalFields
      };

      // Sandbox Mode: strictly local isolation — never touch settledOrderOverrides, BroadcastChannel, live tables, or live shift
      if (isSandbox) {
        useSandboxStore.getState().updateOrder(restaurantId, orderId, settledPatch);
        set(s => ({
          activeOrders: keepInKitchen
            ? (s.activeOrders || []).map(o => o.id === orderId ? { ...o, ...settledPatch } : o)
            : (s.activeOrders || []).filter(o => o.id !== orderId)
        }));
        const sandboxTableId = existingOrder?.tableId || additionalFields?.tableId;
        if (sandboxTableId) {
          try {
            useTableStore.getState().freeTable(restaurantId, sandboxTableId, orderId);
          } catch {}
        }
        return { ok: true, isSandbox: true };
      }

      // 2. OPTIMISTIC INSTANT UPDATE (0ms delay) + durable local settlement override
      get().recordSettledOrderOverride(orderId, settledPatch);
      set(s => ({
        activeOrders: keepInKitchen
          ? (s.activeOrders || []).map(o => o.id === orderId
              ? { ...o, ...settledPatch }
              : o)
          : (s.activeOrders || []).filter(o => o.id !== orderId)
      }));

      localSyncChannel.broadcast('LOCAL_ORDER_STATUS_CHANGED', {
        orderId,
        status: nextStatus,
        paymentMethod: method,
        paid: true,
        restaurantId,
        isSandbox: false
      });

      // 3. Free table in local store immediately (with orderId ownership guard)
      const targetTableId = existingOrder?.tableId || additionalFields?.tableId;
      if (targetTableId) {
        try {
          useTableStore.getState().freeTable(restaurantId, targetTableId, orderId);
        } catch (tableErr) {
          console.warn('Failed to free table on settle:', tableErr);
        }
      }

      // 4. Update offline queue cleanly (writes both persistence keys via store action)
      const offlineQueueState = useOfflineQueueStore.getState();
      if ((offlineQueueState.queue || []).some(o => o.id === orderId)) {
        offlineQueueState.updateQueuedOrder(orderId, {
          ...settledPatch,
          skipShiftUpdate: true
        });
      }

      // 5. Apply immediately to activeShift for instant X/Z report & till drawer accuracy
      const activeShift = useShiftStore.getState().activeShift;
      if (activeShift?.id && !wasAlreadyPaid) {
        useShiftStore.getState().applySaleToActiveShift({
          total: settlementTotal,
          method,
          splitPayments: additionalFields.splitPayments
        });
      }

      // 6. CLOUD PERSISTENCE (awaited so reopened Orders never refetch stale unpaid Firestore docs)
      const enqueueSettlementRetry = (didSyncShiftToCloud = false) => {
        if (!isOfflineOrder && !isLocalOnly && !isPrivateSales) {
          useOfflineQueueStore.getState().enqueueOrder({
            ...(existingOrder || { id: orderId, total: settlementTotal }),
            id: orderId,
            restaurantId,
            syncedFromSettlement: true,
            ...settledPatch,
            ...(didSyncShiftToCloud ? { skipShiftUpdate: true } : {}),
          }, useAuthStore.getState().restaurant);
        }
      };

      if (!isOfflineOrder && !isLocalOnly && !isNetworkOffline) {
        try {
          await useAuthStore.getState().ensureAnonymousAuth();
          const orderRef = doc(db, 'restaurants', restaurantId, 'orders', orderId);

          if (isPrivateSales) {
            // Private Sales Mode: Close order on cloud without sending payment amounts or financials,
            // and keep the settled financial record strictly local so Reports/Transactions retain it.
            useOfflineQueueStore.getState().enqueueOrder({
              ...(existingOrder || { id: orderId, total: settlementTotal }),
              id: orderId,
              restaurantId,
              isPrivateSale: true,
              skipLocalShiftUpdate: true,
              ...settledPatch,
            }, useAuthStore.getState().restaurant);
            await updateDoc(orderRef, {
              status: nextStatus === 'billed' ? 'completed' : nextStatus,
              isPrivateSale: true,
              updatedAt: serverTimestamp()
            });
          } else {
            const cloudShiftFields = {
              ...(settledPatch.shiftId ? { shiftId: settledPatch.shiftId } : {}),
              ...(settledPatch.settledById ? { settledById: settledPatch.settledById } : {}),
            };
            const cloudOrderPromise = updateDoc(orderRef, {
              status: nextStatus,
              paymentMethod: method,
              paid: true,
              paidAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
              ...cloudShiftFields,
              ...additionalFields
            });

            // Cloud update for shift (track success so retry doesn't double-count shift sales)
            let didSyncShiftToCloud = false;
            let cloudShiftPromise = Promise.resolve();
            if (activeShift?.id && !wasAlreadyPaid) {
              const shiftUpdate = buildShiftSaleIncrement({
                total: settlementTotal,
                method,
                splitPayments: additionalFields.splitPayments
              });
              if (shiftUpdate) {
                const shiftRef = doc(db, 'restaurants', restaurantId, 'shifts', activeShift.id);
                cloudShiftPromise = updateDoc(shiftRef, shiftUpdate)
                  .then(() => { didSyncShiftToCloud = true; })
                  .catch(e => {
                    console.warn('[settleOrder] Shift sync deferred:', e?.message);
                  });
              }
            }

            // Cloud update for customer loyalty
            let cloudLoyaltyPromise = Promise.resolve();
            const rawPhone = (existingOrder?.customerPhone || '').replace(/\D/g, '');
            if (rawPhone && rawPhone.length >= 8 && !wasAlreadyPaid && method !== 'khata') {
              const pointsEarned = existingOrder.loyaltyEarned ?? Math.floor(settlementTotal / 10);
              const pointsRedeemed = existingOrder.loyaltyRedeemed ?? 0;
              const custDocRef = doc(db, 'restaurants', restaurantId, 'customers', rawPhone);
              const custPayload = {
                phone: rawPhone,
                visitCount: increment(1),
                lifetimeSpend: increment(settlementTotal),
                points: increment(pointsEarned - pointsRedeemed),
                lastVisit: serverTimestamp(),
                updatedAt: serverTimestamp()
              };
              if (existingOrder.customerName) {
                custPayload.name = existingOrder.customerName;
              }
              cloudLoyaltyPromise = setDoc(custDocRef, custPayload, { merge: true }).catch(e => console.warn('Could not update customer loyalty points at settle:', e));
            }

            const [orderRes] = await Promise.race([
              Promise.allSettled([cloudOrderPromise, cloudShiftPromise, cloudLoyaltyPromise]),
              new Promise(resolve => setTimeout(() => resolve([{ status: 'pending_timeout' }]), 2500))
            ]);
            if (orderRes?.status === 'rejected') {
              enqueueSettlementRetry(didSyncShiftToCloud);
            }
          }
        } catch (cloudErr) {
          console.warn('[settleOrder] Cloud sync deferred to offline queue:', cloudErr?.message);
          enqueueSettlementRetry();
        }
      } else if (isNetworkOffline && !isOfflineOrder && !isLocalOnly && !isPrivateSales) {
        enqueueSettlementRetry();
      }

      return { ok: true };
    } catch (e) {
      console.error(e);
      return { ok: false, error: e.message };
    }
  },
}));

// Automatically persist active cart changes for crash & reload resilience
useOrderStore.subscribe((state) => {
  savePersistedCart(state);
});

// Cross-Tab BroadcastChannel listener: ensures multi-window/multi-screen KDS updates in real time
localSyncChannel.subscribe((msg) => {
  const currentRestId = useAuthStore.getState().restaurant?.id;
  const { type, payload } = msg || {};
  if (!payload) return;
  if (Boolean(payload.isSandbox) !== Boolean(useSandboxStore.getState().enabled)) return;
  if (!payload.restaurantId || !currentRestId || payload.restaurantId !== currentRestId) {
    return;
  }

  if (type === 'LOCAL_ORDER_CREATED' && payload.order) {
    const incomingStatus = payload.order.status;
    if (['billed', 'cancelled', 'void'].includes(incomingStatus) || (incomingStatus === 'completed' && isOrderSettledPaid(payload.order))) {
      return;
    }
    useOrderStore.setState(s => {
      const existing = s.activeOrders || [];
      if (existing.some(o => o.id === payload.order.id)) {
        return s;
      }
      return { activeOrders: [payload.order, ...existing] };
    });
    // Only play new-ticket siren when kitchen role is off /kds and unmuted (/kds owns its own chime)
    if (isKdsActiveTab() && !isKdsSoundMuted() && window.location?.pathname !== '/kds') {
      try {
        playNotificationTone('loud-siren', 1.0);
      } catch {}
    }
  } else if (type === 'LOCAL_ORDER_UPDATED' && payload.orderId) {
    useOrderStore.setState(s => {
      const existingList = s.activeOrders || [];
      const targetOrder = existingList.find(o => o.id === payload.orderId);
      const effectiveOrder = targetOrder ? { ...targetOrder, ...(s.settledOrderOverrides?.[payload.orderId] || {}), ...payload.partial } : (payload.order || payload.partial);
      const shouldRemove =
        ['billed', 'cancelled', 'void', 'merged'].includes(payload.partial?.status) ||
        (payload.partial?.status === 'completed' && isOrderSettledPaid(effectiveOrder));
      let nextActive;
      if (shouldRemove) {
        nextActive = existingList.filter(o => o.id !== payload.orderId);
      } else if (targetOrder) {
        nextActive = existingList.map(o => o.id === payload.orderId ? { ...o, ...payload.partial } : o);
      } else if (payload.order) {
        nextActive = [{ ...payload.order, ...payload.partial }, ...existingList];
      } else {
        nextActive = existingList;
      }
      return {
        activeOrders: nextActive,
        settledOrderOverrides: syncSettledOverrideIfPresent(s.settledOrderOverrides, payload.orderId, payload.partial)
      };
    });
  } else if (type === 'LOCAL_ORDER_STATUS_CHANGED' && payload.orderId) {
    useOrderStore.setState(s => {
      const targetOrder = (s.activeOrders || []).find(o => o.id === payload.orderId);
      const effectiveOrder = targetOrder ? { ...targetOrder, ...(s.settledOrderOverrides?.[payload.orderId] || {}), ...payload } : payload;
      const shouldRemove =
        ['billed', 'cancelled', 'void', 'merged'].includes(payload.status) ||
        (payload.status === 'completed' && isOrderSettledPaid(effectiveOrder));
      const statusPatch = {
        status: payload.status,
        ...(payload.paid !== undefined ? { paid: payload.paid } : {}),
        ...(payload.paymentMethod ? { paymentMethod: payload.paymentMethod } : {}),
      };
      return {
        activeOrders: shouldRemove
          ? (s.activeOrders || []).filter(o => o.id !== payload.orderId)
          : (s.activeOrders || []).map(o => o.id === payload.orderId ? { ...o, ...statusPatch } : o),
        settledOrderOverrides: syncSettledOverrideIfPresent(s.settledOrderOverrides, payload.orderId, statusPatch)
      };
    });
  }
});


