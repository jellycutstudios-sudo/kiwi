import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { 
  Search, X, Plus, Minus, Flame, 
  ChevronUp, ChevronDown, Printer, CreditCard, 
  Split, ArrowLeft, Trash2, SlidersHorizontal, FileText,
  Languages, LayoutGrid, List, Check, ShoppingCart, LogOut, RefreshCw
} from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { useAuthStore } from '../../stores/authStore';
import { useOrderStore } from '../../stores/orderStore';
import { useTableStore } from '../../stores/tableStore';
import { useUpdateStore } from '../../stores/updateStore';
import { hapticTap, playNotificationTone, vibrateDevice } from '../../utils/soundNotifications';
import { localSyncChannel } from '../../utils/localSyncChannel';
import { useSandboxStore } from '../../stores/sandboxStore';
import { transliterateFood, SUPPORTED_WAITER_LANGUAGES } from '../../utils/foodTransliteration';
import { getCategoryChromaticColors } from '../../utils/categoryColors';
import { splitItemModifiersForBill } from '../../utils/taxUtils';
import toast from 'react-hot-toast';
import ModifierModal from './ModifierModal';
import TouchQuantityPadModal from './TouchQuantityPadModal';
import OffersDrawerModal from './OffersDrawerModal';
import { evaluateBogo, DEFAULT_OFFERS } from '../../utils/promoEngine';

const COMMON_ALLERGIES = [
  { id: 'nut_free', label: '🥜 Nut Allergy' },
  { id: 'gluten_free', label: '🌾 Gluten-Free' },
  { id: 'dairy_free', label: '🥛 Dairy-Free' },
  { id: 'no_onion_garlic', label: '🧅 No Onion/Garlic' },
  { id: 'extra_spicy', label: '🌶️ Extra Spicy' },
  { id: 'mild', label: '🍃 Mild / Non-Spicy' },
  { id: 'less_oil', label: '🥗 Less Oil' },
  { id: 'kids_meal', label: '👶 Kids Meal' },
];

const COMMON_COOKING_NOTES = [
  'Extra Spicy 🌶️',
  'Mild / Non-Spicy 🍃',
  'Less Oil / Low Salt',
  'Dressing on Side',
  'No Ice 🧊',
  'Extra Crispy',
  'Well Done'
];

const ORDER_NOTE_PRESETS = [
  '🔥 Rush Order',
  '⭐ VIP Table',
  '🎂 Birthday / Cake',
  '🪑 High Chair Needed',
  '🌿 Bring All Together',
  '👶 Kids Meal First'
];

const COURSES = [
  { id: 'Drinks', label: '🍸 Drinks', icon: '🍸' },
  { id: 'Starters', label: '🥗 Starters', icon: '🥗' },
  { id: 'Mains', label: '🍲 Mains', icon: '🍲' },
  { id: 'Desserts', label: '🍰 Desserts', icon: '🍰' }
];

export default function MobileWaiterHandheld({
  restaurant,
  currency,
  menuItems = [],
  categories = [],
  tableOrders = {},
  staffName = 'Server',
  isFloorStaff = false,
  isKitchenActive: isKitchenActiveProp,
  onCloseHandheld,
  onSendToKitchen,
  onPrintPreBill,
  onOpenSplitModal,
  onOpenPayment
}) {
  const { tables, subscribe } = useTableStore();
  const { 
    items, addItem, updateQty, removeItem,
    tableId, tableName, setTable, setOrderType, orderType,
    loadOrderToCart, setItemDetails, fireHeldItems,
    note, setNote,
    appliedOffer, setAppliedOffer, clearAppliedOffer, getSubtotal
  } = useOrderStore();

  const [showOffersModal, setShowOffersModal] = useState(false);

  const activeOffers = useMemo(() => {
    if (restaurant?.offersEnabled === false) return [];
    return (restaurant?.offers || DEFAULT_OFFERS).filter(o => o.isActive !== false);
  }, [restaurant?.offers, restaurant?.offersEnabled]);

  const bogoEvaluation = useMemo(() => {
    const activeBogo = activeOffers.find(o => o.type === 'bogo');
    if (!activeBogo) return { isEligible: false, discountAmount: 0, nudge: null };
    return evaluateBogo(items, activeBogo);
  }, [items, activeOffers]);

  const isKitchenActive = useMemo(() => {
    if (typeof isKitchenActiveProp === 'boolean') return isKitchenActiveProp;
    const modes = Array.isArray(restaurant?.modes) ? restaurant.modes : [];
    const hasKdsMode = modes.length > 0 ? modes.includes('kds') : (restaurant?.features?.enableKds ?? true);
    const isKitchenDisabled = restaurant?.kitchenConfig?.mode === 'disabled';
    return Boolean(hasKdsMode && !isKitchenDisabled);
  }, [isKitchenActiveProp, restaurant?.modes, restaurant?.features?.enableKds, restaurant?.kitchenConfig?.mode]);

  const [activeCategory, setActiveCategory] = useState('all');
  const [activeSubCategory, setActiveSubCategory] = useState('all');

  useEffect(() => {
    setActiveSubCategory('all');
  }, [activeCategory]);
  const [searchQuery, setSearchQuery] = useState('');
  const [dietaryFilter, setDietaryFilter] = useState('all'); // 'all' | 'veg' | 'non-veg' | 'bestseller'
  
  // Waiter Language & Script Preference ('en' | 'ml' | 'hi')
  const [waiterLang, setWaiterLang] = useState(() => {
    try {
      return localStorage.getItem('kiwi_waiter_lang') || 'en';
    } catch {
      return 'en';
    }
  });
  const [showLangSheet, setShowLangSheet] = useState(false);

  // Layout View Mode ('grid' = 2-Column Touch Tiles | 'list' = Compact List)
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('kiwi_waiter_view_mode') || 'grid';
    } catch {
      return 'grid';
    }
  });

  const handleSelectLang = (code) => {
    setWaiterLang(code);
    setShowLangSheet(false);
    hapticTap('success');
    try {
      localStorage.setItem('kiwi_waiter_lang', code);
    } catch {}
    const langObj = SUPPORTED_WAITER_LANGUAGES.find(l => l.code === code);
    toast.success(`Language: ${langObj?.native || code}`, { icon: '🌐' });
  };

  const handleToggleViewMode = () => {
    const next = viewMode === 'grid' ? 'list' : 'grid';
    setViewMode(next);
    hapticTap('light');
    try {
      localStorage.setItem('kiwi_waiter_view_mode', next);
    } catch {}
  };

  // Sheet States
  const [showTableSheet, setShowTableSheet] = useState(false);
  const [tableSearch, setTableSearch] = useState('');
  const [tableFilter, setTableFilter] = useState('all'); // 'all' | 'free' | 'occupied'
  const [tableFloorFilter, setTableFloorFilter] = useState('all');

  const getTableFloor = useCallback((tbl) => {
    if (tbl.floor && tbl.floor.trim()) return tbl.floor.trim();
    if (tbl.section && tbl.section.trim()) return tbl.section.trim();
    const prefix = tbl.name ? tbl.name.match(/^[A-Za-z]+/)?.[0]?.toUpperCase() : null;
    if (prefix) {
      if (prefix === 'G') return 'Garden';
      if (prefix === 'R') return 'Rooftop';
      if (prefix === 'B') return 'Bar';
      if (prefix === 'T') return 'Main Dining';
      return `${prefix}-Section`;
    }
    return 'Ground Floor';
  }, []);

  const allFloors = useMemo(() => {
    const set = new Set();
    if (restaurant?.floors && Array.isArray(restaurant.floors)) {
      restaurant.floors.forEach(f => f && set.add(f.trim()));
    }
    tables.forEach(t => {
      const fl = getTableFloor(t);
      if (fl) set.add(fl);
    });
    const list = Array.from(set);
    if (list.length === 0) list.push('Ground Floor');
    return list;
  }, [tables, restaurant?.floors, getTableFloor]);

  const tableCounts = useMemo(() => {
    let free = 0;
    let occupied = 0;
    tables.forEach(t => {
      const isOcc = Boolean(tableOrders[t.id]) || t.status === 'occupied';
      if (isOcc) occupied++;
      else free++;
    });
    return { all: tables.length, free, occupied };
  }, [tables, tableOrders]);

  const currentFloor = useMemo(() => {
    if (!tableId) return null;
    const tbl = tables.find(t => t.id === tableId || t.name === tableName);
    if (!tbl) return null;
    return getTableFloor(tbl);
  }, [tableId, tableName, tables, getTableFloor]);

  const filteredTables = useMemo(() => {
    return tables.filter(tbl => {
      const activeOrder = tableOrders[tbl.id];
      const isOccupied = Boolean(activeOrder) || tbl.status === 'occupied';
      if (tableFilter === 'free' && isOccupied) return false;
      if (tableFilter === 'occupied' && !isOccupied) return false;
      const tblFloor = getTableFloor(tbl);
      if (tableFloorFilter !== 'all' && tblFloor !== tableFloorFilter) return false;
      if (tableSearch.trim()) {
        const q = tableSearch.toLowerCase().trim();
        const rawName = (tbl.name || '').toLowerCase();
        const cleanName = rawName.replace(/^table\s+/i, '');
        const floorMatch = tblFloor.toLowerCase().includes(q);
        return rawName.includes(q) || cleanName.includes(q) || floorMatch;
      }
      return true;
    });
  }, [tables, tableOrders, tableFilter, tableFloorFilter, tableSearch, getTableFloor]);

  const tablesGroupedByFloor = useMemo(() => {
    if (tableFloorFilter !== 'all' || allFloors.length <= 1) return null;
    const map = new Map();
    allFloors.forEach(f => {
      map.set(f, []);
    });
    filteredTables.forEach(tbl => {
      const fl = getTableFloor(tbl);
      if (!map.has(fl)) map.set(fl, []);
      map.get(fl).push(tbl);
    });
    return Array.from(map.entries())
      .map(([floor, tbls]) => ({ floor, tables: tbls }))
      .filter(g => g.tables.length > 0);
  }, [filteredTables, tableFloorFilter, allFloors, getTableFloor]);
  const [showCartSheet, setShowCartSheet] = useState(false);
  const [activeModifierItem, setActiveModifierItem] = useState(null);
  const [keypadItem, setKeypadItem] = useState(null);
  const [customizingItem, setCustomizingItem] = useState(null); // item being customized with course/allergy
  const [itemCustomForm, setItemCustomForm] = useState({
    course: 'Mains',
    prepState: 'fired',
    seatNumber: null,
    allergies: [],
    itemNote: ''
  });

  const handleConfirmModifier = (selectedModifiers, flatPrice, qty = 1) => {
    if (!activeModifierItem) return;

    // Check if multiple portions were selected (bulk array)
    if (Array.isArray(selectedModifiers) && selectedModifiers.length > 0 && selectedModifiers[0].selectedModifiers) {
      selectedModifiers.forEach(entry => {
        const entryMods = entry.selectedModifiers || [];
        const entryPrice = entry.flatPrice;
        const entryQty = Math.max(1, parseInt(entry.qty, 10) || 1);
        const customId = activeModifierItem.id + '-' + entryMods.map(m => m.id).sort().join('-');
        const cartItem = {
          ...activeModifierItem,
          id: customId,
          menuItemId: activeModifierItem.id,
          name: activeModifierItem.name,
          selectedModifiers: entryMods,
          modifierTotal: 0,
          price: entryPrice,
          qty: entryQty
        };
        addItem(cartItem);
      });
      hapticTap('medium');
      setActiveModifierItem(null);
      return;
    }

    const isVariant = flatPrice !== undefined && flatPrice !== null;
    const modifierTotal = isVariant
      ? 0
      : selectedModifiers.reduce((sum, m) => sum + m.priceAdd, 0);
    const unitPrice = isVariant
      ? flatPrice
      : (activeModifierItem.price + modifierTotal);
    const customId = activeModifierItem.id + '-' + selectedModifiers.map(m => m.id).sort().join('-');
    const itemQty = Math.max(1, parseInt(qty, 10) || 1);
    const cartItem = {
      ...activeModifierItem,
      id: customId,
      menuItemId: activeModifierItem.id,
      name: activeModifierItem.name,
      selectedModifiers,
      modifierTotal: isVariant ? 0 : modifierTotal,
      price: unitPrice,
      qty: itemQty
    };
    hapticTap('medium');
    addItem(cartItem);
    setActiveModifierItem(null);
  };

  // Subscribe to real-time table statuses
  useEffect(() => {
    if (!restaurant?.id) return;
    const unsub = subscribe(restaurant.id);
    return unsub;
  }, [restaurant?.id, subscribe]);

  const staffDoc = useAuthStore(s => s.staffDoc);
  const [foodReadyAlert, setFoodReadyAlert] = useState(null);
  const hasUpdate = useUpdateStore(s => s.hasUpdate);
  const isUpdating = useUpdateStore(s => s.isUpdating);
  const applyUpdate = useUpdateStore(s => s.applyUpdate);
  const [isReadyAlertOpen, setIsReadyAlertOpen] = useState(false);
  const [isReadyAlertPulsing, setIsReadyAlertPulsing] = useState(false);
  const readyAlertContainerRef = useRef(null);
  const markOrderOrItemsServed = useOrderStore(s => s.markOrderOrItemsServed);
  const dismissedAlertsRef = useRef(new Set());

  const isAlertForCurrentWaiter = useCallback((targetWaiterId, targetStaffId, targetOrderType) => {
    const notifConfig = restaurant?.notifications;
    if (notifConfig?.waiterSlidePopupEnabled === false) return false;
    const myId = staffDoc?.id;
    const role = staffDoc?.role ?? 'waiter';
    if (role === 'kitchen') return false;
    const audienceMode = notifConfig?.slidePopupAudienceMode || 'smart_hybrid';
    if (audienceMode === 'all_staff') return true;
    if (role === 'cashier') {
      if (!notifConfig?.cashierReadyBannerEnabled) return false;
      if (targetWaiterId && targetWaiterId !== myId) return false;
      return true;
    }
    if (!myId) return true;
    if (targetWaiterId) return targetWaiterId === myId;
    if (targetStaffId && targetStaffId === myId) return true;
    if (audienceMode === 'waiter_only') return true;
    const isTakeaway = targetOrderType === 'takeaway' || targetOrderType === 'delivery' || targetOrderType === 'pickup';
    return !isTakeaway;
  }, [restaurant?.notifications, staffDoc?.id, staffDoc?.role]);

  // Real-time kitchen food ready alerts via local sync channel
  useEffect(() => {
    const unsub = localSyncChannel.subscribe((msg) => {
      const payload = msg?.payload;
      if (!payload) return;
      if (Boolean(payload.isSandbox) !== Boolean(useSandboxStore.getState().enabled)) return;
      if (payload.restaurantId && restaurant?.id && payload.restaurantId !== restaurant.id) return;
      if (msg.type === 'FOOD_READY_ALERT') {
        const alertKey = `${payload.orderId}_${payload.timestamp || ''}`;
        if (dismissedAlertsRef.current.has(alertKey)) {
          return;
        }
        if (!isAlertForCurrentWaiter(payload.waiterId, null, null)) {
          return;
        }

        // Avoid double chime/vibration when global WaiterReadySlidePopup handles /pos & /tables
        const notifConfig = restaurant?.notifications;
        const globalCapsuleHandlesAudio = notifConfig?.waiterSlidePopupEnabled !== false;
        if (!globalCapsuleHandlesAudio) {
          if (notifConfig?.waiterFoodReadyChime !== false) {
            try {
              const tone = notifConfig?.readySoundTone || 'kitchen-bell';
              const vol = notifConfig?.soundVolume === 'soft' ? 0.6 : notifConfig?.soundVolume === 'normal' ? 0.8 : 1.0;
              playNotificationTone(tone, vol);
            } catch {}
          }
          if (notifConfig?.vibrateOnReady !== false) {
            try {
              vibrateDevice([250, 150, 250]);
            } catch {}
          }
        }

        setFoodReadyAlert({
          tableName: payload.tableName || 'Table',
          itemName: payload.itemName || 'Food Plated at Pass',
          waiterName: payload.waiterName || null,
          orderId: payload.orderId,
          timestamp: payload.timestamp || Date.now()
        });
      } else if (msg.type === 'LOCAL_FOOD_SERVED' && msg.payload) {
        setFoodReadyAlert(prev => prev?.orderId === msg.payload.orderId ? null : prev);
      }
    });

    return () => unsub();
  }, [isAlertForCurrentWaiter, restaurant?.id, restaurant?.notifications]);

  // Listen to active orders in tableOrders for any recent ready dishes
  useEffect(() => {
    if (!tableOrders) return;
    const now = Date.now();
    for (const order of Object.values(tableOrders)) {
      if (order?.lastFoodReadyAlert?.timestamp) {
        const alertKey = `${order.id}_${order.lastFoodReadyAlert.timestamp}`;
        if (dismissedAlertsRef.current.has(alertKey)) {
          continue;
        }
        const assignedId = order.assignedWaiterId || order.lastFoodReadyAlert.waiterId || null;
        if (!isAlertForCurrentWaiter(assignedId, order.staffId, order.type)) {
          continue;
        }

        const ageMs = now - order.lastFoodReadyAlert.timestamp;
        if (ageMs < 300000 && (!foodReadyAlert || foodReadyAlert.timestamp < order.lastFoodReadyAlert.timestamp)) {
          setFoodReadyAlert({
            tableName: order.lastFoodReadyAlert.tableName,
            itemName: order.lastFoodReadyAlert.itemName,
            waiterName: order.assignedWaiterName || order.lastFoodReadyAlert.waiterName || null,
            orderId: order.id,
            timestamp: order.lastFoodReadyAlert.timestamp
          });
          break;
        }
      }
    }
  }, [tableOrders, foodReadyAlert, isAlertForCurrentWaiter]);

  useEffect(() => {
    if (!foodReadyAlert) {
      setIsReadyAlertOpen(false);
      setIsReadyAlertPulsing(false);
      return undefined;
    }
    setIsReadyAlertPulsing(true);
    const timer = setTimeout(() => {
      setIsReadyAlertPulsing(false);
    }, 5000);
    return () => clearTimeout(timer);
  }, [foodReadyAlert]);

  useEffect(() => {
    if (!isReadyAlertOpen) return undefined;
    const handleOutside = (e) => {
      if (readyAlertContainerRef.current && !readyAlertContainerRef.current.contains(e.target)) {
        setIsReadyAlertOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [isReadyAlertOpen]);

  const handleDismissAlert = (e) => {
    e?.stopPropagation?.();
    hapticTap('light');
    if (foodReadyAlert) {
      dismissedAlertsRef.current.add(`${foodReadyAlert.orderId}_${foodReadyAlert.timestamp}`);
    }
    setIsReadyAlertOpen(false);
    setFoodReadyAlert(null);
  };

  const handleAcknowledgePickedUp = async (orderId) => {
    hapticTap('medium');
    const targetItemName = foodReadyAlert?.itemName;
    if (foodReadyAlert) {
      dismissedAlertsRef.current.add(`${foodReadyAlert.orderId}_${foodReadyAlert.timestamp}`);
    }
    setFoodReadyAlert(null);
    if (orderId && restaurant?.id) {
      await markOrderOrItemsServed(restaurant.id, orderId, null, targetItemName);
      toast.success('Food marked as Picked Up & Served! ✓');
    }
  };

  // Count held items
  const heldItems = useMemo(() => {
    return items.filter(i => i.prepState === 'hold');
  }, [items]);

  // Subtotal & Item Count (cartItem.price already includes modifiers & variant price — match orderStore.getSubtotal)
  const cartSummary = useMemo(() => {
    const count = items.reduce((sum, i) => sum + (Number(i.qty) || 1), 0);
    const subtotal = items.reduce((sum, i) => sum + ((Number(i.price) || 0) * (Number(i.qty) || 1)), 0);
    return { count, subtotal };
  }, [items]);

  // Available subcategories for current active category
  const availableSubCategories = useMemo(() => {
    const candidateItems = activeCategory !== 'all'
      ? menuItems.filter(i => i.categoryId === activeCategory)
      : menuItems;
    const counts = {};
    candidateItems.forEach(i => {
      const sub = typeof i.subCategory === 'string' ? i.subCategory.trim() : '';
      if (sub) {
        counts[sub] = (counts[sub] || 0) + 1;
      }
    });
    return Object.entries(counts).map(([name, count]) => ({ name, count }));
  }, [menuItems, activeCategory]);

  // Filter menu items
  const filteredItems = useMemo(() => {
    return menuItems.filter(item => {
      // Category filter
      if (activeCategory !== 'all' && item.categoryId !== activeCategory) {
        return false;
      }
      // Subcategory filter
      if (activeSubCategory !== 'all') {
        const itemSub = (item.subCategory || '').trim().toLowerCase();
        if (itemSub !== activeSubCategory.toLowerCase()) return false;
      }
      // Dietary filter
      if (dietaryFilter === 'veg' && !item.isVeg) return false;
      if (dietaryFilter === 'non-veg' && item.isVeg) return false;
      if (dietaryFilter === 'bestseller' && !item.isBestseller && !item.bestseller && !item.popular) return false;
      
      // Search across English and phonetic native scripts
      if (searchQuery.trim()) {
        // Search across English and phonetic native scripts (including custom translations)
        const query = searchQuery.toLowerCase().trim();
        const matchesName = item.name?.toLowerCase().includes(query);
        const matchesDesc = item.description?.toLowerCase().includes(query);
        const mlText = (item.mlName || item.name_ml || transliterateFood(item.name, 'ml')).toLowerCase();
        const hiText = (item.hiName || item.name_hi || transliterateFood(item.name, 'hi')).toLowerCase();
        const matchesNative = mlText.includes(query) || hiText.includes(query);
        if (!matchesName && !matchesDesc && !matchesNative) return false;
      }
      return true;
    });
  }, [menuItems, activeCategory, activeSubCategory, dietaryFilter, searchQuery]);

  // Handle table switch from bottom sheet
  const handleSelectTable = (tbl) => {
    hapticTap('medium');
    setShowTableSheet(false);
    const activeOrder = tableOrders[tbl.id];
    if (activeOrder) {
      if (items.length === 0) {
        loadOrderToCart(activeOrder);
      } else {
        const currentCartItems = [...items];
        loadOrderToCart(activeOrder);
        currentCartItems.forEach(cartItem => {
          addItem({
            ...cartItem,
            prepState: cartItem.skipKitchen ? 'served' : 'fired',
            status: cartItem.skipKitchen ? 'served' : 'pending'
          });
        });
        toast.success(`Added to Table ${tbl.name}`, { id: 'pos-action', icon: '🍽️' });
      }
    } else {
      setTable(tbl.id, tbl.name);
      setOrderType('dine-in');
    }
  };

  const handleSendKitchenClick = async () => {
    hapticTap('success');
    if (!items.length) {
      toast.error('Add items to cart first');
      return;
    }
    if (orderType === 'dine-in' && !tableId) {
      setShowTableSheet(true);
      toast(isKitchenActive ? 'Please select a table to send order to kitchen' : 'Please select a table to save order', { icon: '🪑' });
      return;
    }
    const res = await onSendToKitchen();
    if (res?.needsTable) {
      setShowTableSheet(true);
    } else if (res?.ok !== false && !res?.error) {
      setShowCartSheet(false);
    }
  };

  // Open item customization drawer
  const openItemCustomizer = (item, e) => {
    if (e) e.stopPropagation();
    hapticTap('light');
    setCustomizingItem(item);
    setItemCustomForm({
      course: item.course || 'Mains',
      prepState: item.prepState || 'fired',
      seatNumber: item.seatNumber ?? null,
      allergies: Array.isArray(item.allergies) ? [...item.allergies] : [],
      itemNote: item.itemNote || item.notes || ''
    });
  };

  const saveItemCustomization = () => {
    if (!customizingItem) return;
    hapticTap('success');
    setItemDetails(customizingItem.id, itemCustomForm, customizingItem.selectedModifiers);
    setCustomizingItem(null);
  };

  const handleFireHeld = async (course = 'all') => {
    hapticTap('heavy');
    const res = await fireHeldItems(restaurant, course);
    if (res.firedCount > 0) {
      toast.success(`Fired ${res.firedCount} held item(s) to kitchen!`, { icon: '🔥' });
    } else {
      toast('No held items to fire', { icon: 'ℹ️' });
    }
  };

  return (
    <div className="mobile-waiter-handheld" id="mobile-waiter-handheld">
      {/* ── Top App Bar ────────────────────────────────────────────── */}
      <header className="handheld-topbar">
        <div className="handheld-topbar-left">
          <button 
            type="button" 
            className={`handheld-table-badge ${tableId ? 'active' : 'unassigned'}`}
            onClick={() => { hapticTap('light'); setShowTableSheet(true); }}
            title="Switch Table"
          >
            <span className="handheld-table-icon">🪑</span>
            <span className="handheld-table-name">
              {tableId ? (currentFloor ? `${tableName} (${currentFloor})` : `Table ${tableName}`) : 'Select Table'}
            </span>
            <ChevronDown size={12} className="handheld-table-caret" />
          </button>

          <span className="handheld-staff-chip">
            👤 {staffName}
          </span>
        </div>

        <div className="handheld-topbar-right">
          {hasUpdate && (
            <button
              type="button"
              onClick={applyUpdate}
              title="A new version of DineOS is ready — tap to update"
              aria-label="Update App"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                height: 28,
                padding: '0 8px',
                borderRadius: 7,
                border: 'none',
                background: 'linear-gradient(135deg, #f97316, #ef4444)',
                color: '#ffffff',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <RefreshCw size={12} className={isUpdating ? 'animate-spin' : ''} />
              <span>{isUpdating ? '...' : 'Update'}</span>
            </button>
          )}
          {heldItems.length > 0 && (
            <button
              type="button"
              className="handheld-fire-held-btn"
              onClick={() => handleFireHeld('all')}
              title="Fire all held items to kitchen"
            >
              <Flame size={13} />
              <span>Fire ({heldItems.length})</span>
            </button>
          )}

          {/* Language Switcher Pill */}
          <button
            type="button"
            className={`handheld-lang-btn ${waiterLang !== 'en' ? 'active-lang' : ''}`}
            onClick={() => { hapticTap('light'); setShowLangSheet(true); }}
            title="Switch Waiter Language (Phonetic Malayalam / Hindi / English)"
            aria-label="Switch Language"
          >
            <Languages size={13} />
            <span>{SUPPORTED_WAITER_LANGUAGES.find(l => l.code === waiterLang)?.native || 'EN'}</span>
          </button>

          {/* Grid / List View Toggle */}
          <button
            type="button"
            className="handheld-view-toggle-btn"
            onClick={handleToggleViewMode}
            title={viewMode === 'grid' ? "Switch to List View" : "Switch to 2-Column Grid View"}
            aria-label="Toggle View Mode"
          >
            {viewMode === 'grid' ? <List size={14} /> : <LayoutGrid size={14} />}
          </button>

          <button
            type="button"
            className="handheld-exit-btn"
            onClick={() => { hapticTap('light'); onCloseHandheld(); }}
            title={isFloorStaff ? "Return to Floor Plan" : "Switch back to Standard POS Register"}
          >
            <ArrowLeft size={13} />
            <span>{isFloorStaff ? "Tables" : "POS"}</span>
          </button>

          <button
            type="button"
            className="handheld-view-toggle-btn"
            onClick={() => {
              hapticTap('light');
              useAuthStore.getState().signOut();
            }}
            title="Sign Out"
            aria-label="Sign Out"
          >
            <LogOut size={14} />
          </button>
        </div>
      </header>

      {/* ── Compact Food Ready Pill & Popover (replaces blocking banner) ── */}
      {foodReadyAlert && (
        <div
          ref={readyAlertContainerRef}
          style={{
            position: 'fixed',
            top: 'calc(56px + env(safe-area-inset-top, 0px))',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            width: 'fit-content',
            maxWidth: 'calc(100vw - 24px)',
          }}
        >
          <button
            type="button"
            id="handheld-ready-pill-btn"
            aria-expanded={isReadyAlertOpen}
            onClick={() => setIsReadyAlertOpen(prev => !prev)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 34,
              padding: '0 13px',
              borderRadius: 9999,
              border: '1px solid rgba(255, 255, 255, 0.25)',
              background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
              color: '#ffffff',
              fontSize: 12.5,
              fontWeight: 800,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              touchAction: 'manipulation',
              boxShadow: isReadyAlertOpen || !isReadyAlertPulsing
                ? '0 3px 10px -3px rgba(0, 0, 0, 0.35)'
                : undefined,
              animation: (!isReadyAlertOpen && isReadyAlertPulsing)
                ? 'handheldReadyPulse 1.8s ease-in-out infinite'
                : 'none',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: '#ffffff',
                opacity: isReadyAlertPulsing ? 1 : 0.9,
                animation: isReadyAlertPulsing ? 'handheldReadyDot 1.2s ease-in-out infinite' : 'none',
              }}
            />
            <span>Ready · {foodReadyAlert.tableName}</span>
            {isReadyAlertOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          {isReadyAlertOpen && (
            <div
              role="region"
              aria-label="Food ready details"
              style={{
                marginTop: 6,
                width: 'min(340px, calc(100vw - 24px))',
                background: 'rgba(16, 19, 26, 0.96)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                border: '1px solid rgba(16, 185, 129, 0.45)',
                borderRadius: 12,
                padding: '10px 12px',
                boxShadow: '0 14px 30px -8px rgba(0, 0, 0, 0.6)',
                color: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 800, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>{foodReadyAlert.tableName}</span>
                    <span className="handheld-ready-tag">FOOD READY</span>
                    {foodReadyAlert.waiterName && (
                      <span style={{ fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: 'rgba(59, 130, 246, 0.24)', color: '#bfdbfe' }}>
                        {foodReadyAlert.waiterName}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {foodReadyAlert.itemName}
                  </div>
                </div>
                <button
                  type="button"
                  className="handheld-ready-dismiss-btn"
                  onClick={handleDismissAlert}
                  title="Dismiss alert"
                  aria-label="Dismiss alert"
                >
                  <X size={16} />
                </button>
              </div>
              <button
                type="button"
                className="handheld-ready-pickup-btn"
                style={{ width: '100%', justifyContent: 'center', height: 36 }}
                onClick={() => {
                  setIsReadyAlertOpen(false);
                  handleAcknowledgePickedUp(foodReadyAlert.orderId);
                }}
              >
                ✓ Picked Up
              </button>
            </div>
          )}

          <style>{`
            @keyframes handheldReadyPulse {
              0%, 100% {
                box-shadow: 0 4px 14px -4px rgba(5, 150, 105, 0.6), 0 0 0 0 rgba(16, 185, 129, 0.55);
              }
              50% {
                box-shadow: 0 4px 18px -2px rgba(5, 150, 105, 0.75), 0 0 0 7px rgba(16, 185, 129, 0);
              }
            }
            @keyframes handheldReadyDot {
              0%, 100% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.45; transform: scale(0.85); }
            }
          `}</style>
        </div>
      )}

      {/* ── Compact Search & Dietary Filter Strip (Single Row) ─────── */}
      <div className="handheld-filter-strip">
        <div className="handheld-search-box">
          <Search size={14} className="handheld-search-icon" />
          <input
            type="text"
            className="handheld-search-input"
            placeholder="Quick search dishes..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button 
              type="button" 
              className="handheld-search-clear"
              onClick={() => setSearchQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="handheld-dietary-compact">
          <button
            type="button"
            className={`handheld-dietary-chip ${dietaryFilter === 'all' ? 'active' : ''}`}
            onClick={() => setDietaryFilter('all')}
          >
            All
          </button>
          <button
            type="button"
            className={`handheld-dietary-chip veg ${dietaryFilter === 'veg' ? 'active' : ''}`}
            onClick={() => setDietaryFilter(f => f === 'veg' ? 'all' : 'veg')}
            title="Filter Veg dishes"
          >
            🌱 Veg
          </button>
          <button
            type="button"
            className={`handheld-dietary-chip nonveg ${dietaryFilter === 'non-veg' ? 'active' : ''}`}
            onClick={() => setDietaryFilter(f => f === 'non-veg' ? 'all' : 'non-veg')}
            title="Filter Non-Veg dishes"
          >
            🥩 Non-Veg
          </button>
        </div>
      </div>

      {/* ── Top Chromatic Category Rail / Carousel (Toast POS Standard) ─ */}
      <nav className="handheld-top-categories" aria-label="Menu Categories">
        <button
          type="button"
          className={`handheld-cat-tab ${activeCategory === 'all' ? 'active' : ''}`}
          onClick={() => { hapticTap('light'); setActiveCategory('all'); }}
          style={activeCategory === 'all' ? {
            background: '#334155',
            color: '#f8fafc',
            borderColor: '#64748b'
          } : undefined}
        >
          <span className="handheld-cat-tab-stripe" style={{ background: '#94a3b8' }} />
          <span>All Items</span>
        </button>

        {categories.map((cat, idx) => {
          const colors = getCategoryChromaticColors(cat, idx);
          const isActive = activeCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              className={`handheld-cat-tab ${isActive ? 'active' : ''}`}
              onClick={() => { hapticTap('light'); setActiveCategory(cat.id); }}
              style={isActive ? {
                background: colors.activeBg,
                color: colors.activeText,
                borderColor: colors.stripe
              } : undefined}
            >
              <span className="handheld-cat-tab-stripe" style={{ background: colors.stripe }} />
              <span>{cat.name}</span>
            </button>
          );
        })}
      </nav>

      {/* ── Contextual Subcategory Pill Bar (When category selected) ──── */}
      {availableSubCategories.length > 0 && activeCategory !== 'all' && (
        <div className="pos-subcategory-bar" style={{ padding: '4px 10px', minHeight: 34 }}>
          <button
            type="button"
            className={`pos-subcat-pill ${activeSubCategory === 'all' ? 'active' : ''}`}
            onClick={() => { hapticTap('light'); setActiveSubCategory('all'); }}
          >
            <span>All</span>
          </button>
          {availableSubCategories.map(sub => (
            <button
              key={sub.name}
              type="button"
              className={`pos-subcat-pill ${activeSubCategory.toLowerCase() === sub.name.toLowerCase() ? 'active' : ''}`}
              onClick={() => { hapticTap('light'); setActiveSubCategory(sub.name); }}
            >
              <span>{sub.name}</span>
            </button>
          ))}
        </div>
      )}

      {/* ── Menu Grid / List (Thumb-Target Optimized) ─────────────────── */}
      <main className={`handheld-menu-scroll ${viewMode === 'grid' ? 'grid-view' : 'list-view'}`}>
        <div className={`handheld-menu-layout ${viewMode === 'grid' ? 'handheld-grid' : 'handheld-list'}`}>
          {filteredItems.map(item => {
            const hasModifiers = Boolean(item.modifierGroups && item.modifierGroups.length > 0);
            const cartItemsForItem = items.filter(i => i.id === item.id || i.menuItemId === item.id);
            const cartQty = cartItemsForItem.reduce((sum, i) => sum + i.qty, 0);
            const singleCartItem = cartItemsForItem.length === 1 ? cartItemsForItem[0] : null;

            // Formatted price label for modifier items with base price 0
            let priceLabel = formatCurrency(item.price, currency);
            if (hasModifiers && parseFloat(item.price) === 0) {
              const allPrices = item.modifierGroups.flatMap(g => g.options?.map(o => o.priceAdd) || []).filter(p => p > 0);
              const minPrice = allPrices.length > 0 ? Math.min(...allPrices) : 0;
              if (minPrice > 0) {
                priceLabel = `From ${formatCurrency(minPrice, currency)}`;
              }
            }

            // Phonetic Script Resolution:
            // Custom item translations (mlName / hiName) take top precedence, followed by smart phonetic transliteration
            const customNative = item[`${waiterLang}Name`] || item[`name_${waiterLang}`] || item[`name${waiterLang.toUpperCase()}`];
            const nativeScript = waiterLang === 'en'
              ? null
              : (customNative || transliterateFood(item.name, waiterLang));
            const primaryTitle = nativeScript || item.name;
            const subtitleText = nativeScript ? item.name : null;

            const handleCardTap = () => {
              if (item.available === false) return;
              if (hasModifiers) {
                hapticTap('light');
                setActiveModifierItem(item);
              } else {
                hapticTap('light');
                addItem(item);
              }
            };

            const handleIncrement = (e) => {
              if (e) e.stopPropagation();
              hapticTap('light');
              if (hasModifiers) {
                setActiveModifierItem(item);
              } else {
                addItem(item);
              }
            };

            const handleDecrement = (e) => {
              if (e) e.stopPropagation();
              hapticTap('light');
              if (hasModifiers) {
                if (singleCartItem) {
                  updateQty(singleCartItem.id, singleCartItem.qty - 1, singleCartItem.selectedModifiers, Boolean(singleCartItem.sentToKitchen), singleCartItem._lineId);
                } else {
                  setShowCartSheet(true);
                }
              } else {
                const matchingLines = items.filter(ci => ci.id === item.id);
                const unsentLine = matchingLines.find(ci => !ci.sentToKitchen);
                const targetLine = unsentLine || (matchingLines.length === 1 ? matchingLines[0] : null);
                if (targetLine) {
                  updateQty(targetLine.id, targetLine.qty - 1, targetLine.selectedModifiers, Boolean(targetLine.sentToKitchen), targetLine._lineId);
                } else {
                  setShowCartSheet(true);
                }
              }
            };

            return (
              <div 
                key={item.id} 
                className={`handheld-item-card ${viewMode === 'grid' ? 'grid-card' : 'list-card'} ${cartQty > 0 ? 'selected' : ''}`}
                onClick={handleCardTap}
              >
                {/* Visual badge for current cart quantity on card */}
                {cartQty > 0 && (
                  <div 
                    className="handheld-card-badge"
                    onClick={(e) => {
                      e.stopPropagation();
                      hapticTap('light');
                      setKeypadItem({
                        name: item.name,
                        qty: cartQty,
                        unitPrice: item.price,
                        onConfirm: (newQ) => {
                          if (hasModifiers) {
                            if (singleCartItem) {
                              updateQty(singleCartItem.id, newQ, singleCartItem.selectedModifiers);
                            }
                          } else {
                            updateQty(item.id, newQ);
                          }
                        }
                      });
                    }}
                    title="Tap to set quantity"
                    style={{ cursor: 'pointer' }}
                  >
                    <span>{cartQty}</span>
                  </div>
                )}

                <div className="handheld-item-header">
                  <div className="handheld-dietary-price">
                    <span className={item.isVeg ? "food-badge-veg" : "food-badge-nonveg"} />
                    <span className="handheld-item-price">{priceLabel}</span>
                  </div>

                  <div className="handheld-badge-tags">
                    {hasModifiers && (
                      <span className="handheld-item-pill options">
                        Options
                      </span>
                    )}
                    {item.isBestseller && (
                      <span className="handheld-item-pill bestseller">Popular</span>
                    )}
                    {item.subCategory && (
                      <span className="handheld-item-pill" style={{ background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa' }}>
                        {item.subCategory}
                      </span>
                    )}
                  </div>
                </div>

                <div className="handheld-item-info">
                  <div className="handheld-item-name-wrap">
                    <span className={`handheld-item-name ${waiterLang !== 'en' ? 'native-font' : ''}`}>
                      {primaryTitle}
                    </span>
                    {subtitleText && (
                      <span className="handheld-item-subname">
                        {subtitleText}
                      </span>
                    )}
                  </div>
                </div>

                {/* Inline Rapid Quantity Stepper & Details */}
                <div className="handheld-item-actions">
                  {cartQty > 0 ? (
                    <div className="handheld-stepper-wrap" onClick={e => e.stopPropagation()}>
                      <button
                        type="button"
                        className="handheld-step-btn minus"
                        onClick={handleDecrement}
                        aria-label="Decrease quantity"
                      >
                        <Minus size={15} strokeWidth={2.8} />
                      </button>
                      <span 
                        className="handheld-step-qty"
                        onClick={(e) => {
                          e.stopPropagation();
                          hapticTap('light');
                          setKeypadItem({
                            name: item.name,
                            qty: cartQty,
                            unitPrice: item.price,
                            onConfirm: (newQ) => {
                              if (hasModifiers) {
                                if (singleCartItem) {
                                  updateQty(singleCartItem.id, newQ, singleCartItem.selectedModifiers);
                                }
                              } else {
                                updateQty(item.id, newQ);
                              }
                            }
                          });
                        }}
                        title="Tap to set quantity directly"
                        style={{ cursor: 'pointer' }}
                      >
                        {cartQty}
                      </span>
                      <button
                        type="button"
                        className="handheld-step-btn plus"
                        onClick={handleIncrement}
                        aria-label={hasModifiers ? "Choose options to add" : "Increase quantity"}
                      >
                        <Plus size={15} strokeWidth={2.8} />
                      </button>

                      <button
                        type="button"
                        className={`handheld-item-mod-btn ${singleCartItem?.prepState === 'hold' ? 'held' : ''}`}
                        onClick={(e) => {
                          if (hasModifiers) {
                            hapticTap('light');
                            setActiveModifierItem(item);
                          } else {
                            openItemCustomizer(singleCartItem, e);
                          }
                        }}
                        title={hasModifiers ? "View/select options" : "Edit course, prep hold, or allergy notes"}
                      >
                        {hasModifiers ? 'Options' : (singleCartItem?.prepState === 'hold' ? '⏸️ Hold' : (singleCartItem?.course || 'Tag'))}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="handheld-add-btn"
                      onClick={handleIncrement}
                      aria-label={`Add ${item.name}`}
                    >
                      <Plus size={16} strokeWidth={3} />
                      {viewMode === 'grid' && <span className="handheld-add-label">Add</span>}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </main>

      {/* ── High-Speed Bottom Action Bar (Toast Go 2 Standard) ──────── */}
      <footer className="handheld-bottom-action-bar">
        <div 
          className="handheld-cart-summary-trigger"
          onClick={() => { hapticTap('light'); setShowCartSheet(!showCartSheet); }}
          role="button"
          tabIndex={0}
          title="View Cart & Actions"
        >
          <div className="handheld-cart-count-badge">
            <ShoppingCart size={13} style={{ marginRight: 3 }} />
            <span>{cartSummary.count}</span>
          </div>
          <div className="handheld-cart-text">
            <span className="handheld-cart-total-label">
              {tableId ? `Table ${tableName}` : 'Current Order'}
            </span>
            <span className="handheld-cart-total-value">
              {formatCurrency(cartSummary.subtotal, currency)}
            </span>
          </div>
          <ChevronUp size={14} className={`handheld-cart-caret ${showCartSheet ? 'open' : ''}`} />
        </div>

        <div className="handheld-cart-main-actions">
          {items.length > 0 ? (
            <button
              type="button"
              className="handheld-speed-fire-btn"
              onClick={handleSendKitchenClick}
              title={isKitchenActive ? "Send Order to Kitchen (KOT)" : "Save Order to Table"}
            >
              {isKitchenActive ? (
                <>
                  <Flame size={15} />
                  <span>Send Kitchen</span>
                </>
              ) : (
                <>
                  <Check size={15} strokeWidth={2.8} />
                  <span>Save Order</span>
                </>
              )}
            </button>
          ) : (
            <div className="handheld-empty-cart-hint">
              Tap dishes to add
            </div>
          )}
        </div>
      </footer>

      {/* ── Mobile Cart Bottom Sheet ────────────────────────────────── */}
      {showCartSheet && (
        <div className="handheld-sheet-overlay" onClick={() => setShowCartSheet(false)}>
          <div className="handheld-sheet animate-slide-up" onClick={e => e.stopPropagation()}>
            <div className="handheld-sheet-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18 }}>🛒</span>
                <span style={{ fontWeight: 800, fontSize: 16 }}>Table Order Details</span>
                {tableName && (
                  <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 6, background: '#10b98122', color: '#10b981', fontWeight: 800 }}>
                    Table {tableName}
                  </span>
                )}
              </div>
              <button 
                type="button" 
                className="handheld-sheet-close"
                onClick={() => setShowCartSheet(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="handheld-sheet-body">
              {items.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--color-label-secondary)' }}>
                  Cart is empty. Tap dishes above to build the table order.
                </div>
              ) : (
                <div className="handheld-cart-item-list">
                  {items.map((cartItem, idx) => (
                    <div key={`${cartItem.id}-${idx}`} className="handheld-cart-row">
                      <div className="handheld-cart-row-main">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 800, fontSize: 14 }}>{cartItem.name}</span>
                          {cartItem.skipKitchen && (
                            <span style={{ fontSize: 10, background: 'rgba(14, 165, 233, 0.16)', color: '#0284c7', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>
                              Counter
                            </span>
                          )}
                          {cartItem.prepState === 'hold' && (
                            <span style={{ fontSize: 10, background: '#f59e0b22', color: '#f59e0b', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>
                              ⏸️ HOLD
                            </span>
                          )}
                          {cartItem.seatNumber && (
                            <span style={{ fontSize: 10, background: '#3b82f622', color: '#3b82f6', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>
                              🪑 S{cartItem.seatNumber}
                            </span>
                          )}
                        </div>

                        {cartItem.selectedModifiers && cartItem.selectedModifiers.length > 0 && (() => {
                          const { variants, addons } = splitItemModifiersForBill(cartItem);
                          const modLabels = [...variants, ...addons.map(a => a.name)];
                          if (modLabels.length === 0) return null;
                          return (
                            <div style={{ fontSize: 11, color: 'var(--color-accent, #3b82f6)', fontWeight: 600, marginTop: 2 }}>
                              {modLabels.join(' · ')}
                            </div>
                          );
                        })()}

                        <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                          {cartItem.course || 'Mains'} · {formatCurrency(cartItem.price, currency)} each
                        </div>

                        {cartItem.allergies && cartItem.allergies.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                            {cartItem.allergies.map(al => (
                              <span key={al} style={{ fontSize: 9.5, background: '#ef444422', color: '#ef4444', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>
                                ⚠️ {al}
                              </span>
                            ))}
                          </div>
                        )}

                        {cartItem.itemNote && (
                          <div style={{ fontSize: 11, color: '#f59e0b', fontStyle: 'italic', marginTop: 2 }}>
                            Note: "{cartItem.itemNote}"
                          </div>
                        )}
                      </div>

                      <div className="handheld-cart-row-stepper">
                        <button
                          type="button"
                          className="handheld-step-btn minus"
                          onClick={() => updateQty(cartItem.id, cartItem.qty - 1, cartItem.selectedModifiers, Boolean(cartItem.sentToKitchen), cartItem._lineId)}
                        >
                          <Minus size={12} />
                        </button>
                        <span 
                          style={{ fontWeight: 800, fontSize: 13, minWidth: 28, textAlign: 'center', cursor: 'pointer', padding: '3px 6px', background: 'var(--color-bg-tertiary)', borderRadius: 6 }}
                          onClick={() => {
                            hapticTap('light');
                            setKeypadItem({
                              name: cartItem.name,
                              qty: cartItem.qty,
                              unitPrice: cartItem.price,
                              onConfirm: (newQ) => {
                                updateQty(cartItem.id, newQ, cartItem.selectedModifiers, Boolean(cartItem.sentToKitchen), cartItem._lineId);
                              }
                            });
                          }}
                          title="Tap to set quantity directly"
                        >
                          {cartItem.qty}
                        </span>
                        <button
                          type="button"
                          className="handheld-step-btn plus"
                          onClick={() => updateQty(cartItem.id, cartItem.qty + 1, cartItem.selectedModifiers, Boolean(cartItem.sentToKitchen), cartItem._lineId)}
                        >
                          <Plus size={12} />
                        </button>

                        <button
                          type="button"
                          className="handheld-cart-row-del"
                          onClick={() => removeItem(cartItem.id, cartItem.selectedModifiers, Boolean(cartItem.sentToKitchen), cartItem._lineId)}
                          title="Remove item"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* BOGO Upsell Nudge Banner */}
              {bogoEvaluation.nudge && !appliedOffer && (
                <div style={{
                  marginTop: 10,
                  padding: '8px 10px',
                  background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.12), rgba(249, 115, 22, 0.08))',
                  border: '1px dashed rgba(239, 68, 68, 0.4)',
                  borderRadius: '8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                    <span style={{ fontSize: 13 }}>🔥</span>
                    <span>Add 1 more <strong>{bogoEvaluation.nudge.itemName}</strong> for <strong>FREE</strong>!</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const target = items.find(i => i.id === bogoEvaluation.nudge.itemId);
                      if (target) {
                        addItem(target);
                        const activeBogo = activeOffers.find(o => o.type === 'bogo');
                        setAppliedOffer({
                          id: activeBogo?.id || 'bogo_pizza',
                          name: activeBogo?.name || 'BOGO - Buy 1 Get 1 Free',
                          tag: activeBogo?.tag || 'BOGO',
                          type: 'bogo',
                          discountAmount: bogoEvaluation.nudge.potentialSavings,
                          itemDiscounts: { [target.id]: bogoEvaluation.nudge.potentialSavings }
                        });
                        toast.success(`BOGO applied! 1 Free ${target.name}`, { icon: '🎁' });
                      }
                    }}
                    style={{
                      background: '#ef4444',
                      color: '#fff',
                      border: 'none',
                      borderRadius: 6,
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '4px 8px',
                      cursor: 'pointer'
                    }}
                  >
                    + Add Free 1
                  </button>
                </div>
              )}

              {/* Active Offer Chip or Offers Drawer Trigger */}
              {items.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  {appliedOffer ? (
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      background: 'rgba(239, 68, 68, 0.12)',
                      border: '1px solid rgba(239, 68, 68, 0.3)',
                      borderRadius: 8
                    }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#ef4444', display: 'flex', alignItems: 'center', gap: 4 }}>
                        🔥 {appliedOffer.name} (-{formatCurrency(appliedOffer.discountAmount, currency)})
                      </span>
                      <button
                        type="button"
                        onClick={() => clearAppliedOffer()}
                        style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 2 }}
                        title="Remove offer"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : activeOffers.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setShowOffersModal(true)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        width: '100%',
                        padding: '7px',
                        background: 'rgba(239, 68, 68, 0.08)',
                        border: '1px solid rgba(239, 68, 68, 0.25)',
                        borderRadius: 8,
                        color: '#ef4444',
                        fontWeight: 700,
                        fontSize: 11.5,
                        cursor: 'pointer'
                      }}
                    >
                      🎁 Apply Offer / Deals
                    </button>
                  ) : null}
                </div>
              )}

              {/* Overall Table / Kitchen Order Note */}
              {items.length > 0 && (
                <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--color-bg-secondary)', borderRadius: 10, border: '1px solid var(--color-separator)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--color-label-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <FileText size={12} /> {isKitchenActive ? 'Table / Kitchen Instructions:' : 'Table Order Notes:'}
                    </span>
                    {note && (
                      <button 
                        type="button" 
                        onClick={() => setNote('')} 
                        style={{ fontSize: 10, color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700 }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  
                  {/* Quick Presets */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                    {ORDER_NOTE_PRESETS.map(preset => {
                      const isActive = (note || '').includes(preset);
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            hapticTap('light');
                            if (isActive) {
                              setNote((note || '').replace(preset, '').replace(/^,\s*|,\s*$/g, '').trim());
                            } else {
                              setNote(note ? `${note}, ${preset}` : preset);
                            }
                          }}
                          style={{
                            fontSize: 10.5,
                            padding: '3px 8px',
                            borderRadius: 6,
                            background: isActive ? 'rgba(56, 189, 248, 0.15)' : 'var(--color-bg)',
                            border: isActive ? '1px solid #38bdf8' : '1px solid var(--color-separator)',
                            color: isActive ? '#38bdf8' : 'var(--color-label)',
                            cursor: 'pointer',
                            fontWeight: 600
                          }}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="text"
                    className="form-input"
                    placeholder={isKitchenActive ? "Add special instructions for kitchen/bar..." : "Add order notes or guest preferences..."}
                    value={note || ''}
                    onChange={e => setNote(e.target.value)}
                    style={{ height: 34, fontSize: 12, borderRadius: 6 }}
                  />
                </div>
              )}

              {/* Primary Fire / Save Button Inside Sheet */}
              {items.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    height: 44,
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    borderRadius: 10,
                    marginTop: 10,
                    fontSize: 14,
                    boxShadow: isKitchenActive ? '0 4px 12px rgba(239, 68, 68, 0.3)' : '0 4px 12px rgba(16, 185, 129, 0.25)'
                  }}
                  onClick={handleSendKitchenClick}
                >
                  {isKitchenActive ? (
                    <>
                      <Flame size={17} />
                      <span>Send Order to Kitchen</span>
                    </>
                  ) : (
                    <>
                      <Check size={17} strokeWidth={2.5} />
                      <span>Save Order to Table</span>
                    </>
                  )}
                </button>
              )}

              {/* Tableside Quick Actions */}
              {items.length > 0 && (
                <div className="handheld-sheet-quick-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setShowCartSheet(false);
                      onPrintPreBill();
                    }}
                  >
                    <Printer size={13} />
                    <span>Print Pre-Bill</span>
                  </button>

                  {!isFloorStaff && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setShowCartSheet(false);
                          onOpenSplitModal();
                        }}
                      >
                        <Split size={13} />
                        <span>Split Check</span>
                      </button>

                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setShowCartSheet(false);
                          onOpenPayment();
                        }}
                      >
                        <CreditCard size={13} />
                        <span>Pay at Table</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Mobile Table Selector Bottom Sheet (Maximum Space & Minimal Info) ─────────── */}
      {showTableSheet && (
        <div className="handheld-sheet-overlay" onClick={() => setShowTableSheet(false)}>
          <div className="handheld-sheet handheld-sheet--table-selector animate-slide-up" onClick={e => e.stopPropagation()}>
            {/* Touch Drag Handle Pill */}
            <div className="handheld-sheet-drag-pill" />

            <div className="handheld-sheet-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18 }}>🪑</span>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 16 }}>Floor Tables</div>
                  <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                    {tableCounts.free} Free · {tableCounts.occupied} Occupied
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {tableId && (
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap('light');
                      setTable(null, null);
                      setOrderType('takeaway');
                      setShowTableSheet(false);
                    }}
                    className="handheld-table-clear-btn"
                    title="Switch to Takeaway (No table)"
                  >
                    Clear Table
                  </button>
                )}
                <button 
                  type="button" 
                  className="handheld-sheet-close"
                  onClick={() => setShowTableSheet(false)}
                  aria-label="Close table sheet"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Quick Filter Bar (Search + Floor / Zone filter + Free / Occupied filter) */}
            <div className="handheld-table-filter-bar">
              <div className="handheld-table-search-box">
                <Search size={14} className="handheld-table-search-icon" />
                <input
                  type="text"
                  className="handheld-table-search-input"
                  placeholder="Search table or area (e.g. T3, Garden)..."
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                />
                {tableSearch && (
                  <button
                    type="button"
                    className="handheld-table-search-clear"
                    onClick={() => setTableSearch('')}
                    aria-label="Clear table search"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              {/* Floor / Dining Area Pills (Tier 1 Floor Navigation) */}
              {allFloors.length > 1 && (
                <div className="handheld-table-floor-pills">
                  <button
                    type="button"
                    className={`handheld-floor-pill ${tableFloorFilter === 'all' ? 'active' : ''}`}
                    onClick={() => { hapticTap('light'); setTableFloorFilter('all'); }}
                  >
                    🏢 All Areas ({tableCounts.all})
                  </button>
                  {allFloors.map(floor => {
                    const floorCount = tables.filter(t => getTableFloor(t) === floor).length;
                    const floorIcon = floor.toLowerCase().includes('garden') || floor.toLowerCase().includes('outdoor') ? '🌿'
                      : floor.toLowerCase().includes('roof') || floor.toLowerCase().includes('terrace') ? '🌅'
                      : floor.toLowerCase().includes('bar') ? '🍸'
                      : '📍';
                    return (
                      <button
                        key={floor}
                        type="button"
                        className={`handheld-floor-pill ${tableFloorFilter === floor ? 'active' : ''}`}
                        onClick={() => { hapticTap('light'); setTableFloorFilter(floor); }}
                      >
                        {floorIcon} {floor} ({floorCount})
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Status Pills (All / Free / Occupied) */}
              <div className="handheld-table-status-pills">
                <button
                  type="button"
                  className={`handheld-table-pill ${tableFilter === 'all' ? 'active' : ''}`}
                  onClick={() => { hapticTap('light'); setTableFilter('all'); }}
                >
                  All Status
                </button>
                <button
                  type="button"
                  className={`handheld-table-pill handheld-table-pill--free ${tableFilter === 'free' ? 'active' : ''}`}
                  onClick={() => { hapticTap('light'); setTableFilter('free'); }}
                >
                  <span className="handheld-status-dot-mini free" /> Free ({tableCounts.free})
                </button>
                <button
                  type="button"
                  className={`handheld-table-pill handheld-table-pill--occupied ${tableFilter === 'occupied' ? 'active' : ''}`}
                  onClick={() => { hapticTap('light'); setTableFilter('occupied'); }}
                >
                  <span className="handheld-status-dot-mini occupied" /> Occupied ({tableCounts.occupied})
                </button>
              </div>
            </div>

            <div className="handheld-sheet-body handheld-sheet-body--tables">
              {filteredTables.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', color: 'var(--color-label-secondary)' }}>
                  <p style={{ fontWeight: 700, fontSize: 14 }}>No tables found</p>
                  <p style={{ fontSize: 12, marginTop: 4 }}>Try clearing search or changing floor filter</p>
                </div>
              ) : (() => {
                const renderTableCard = (tbl) => {
                  const activeOrder = tableOrders[tbl.id];
                  const isOccupied = Boolean(activeOrder) || tbl.status === 'occupied';
                  const isCurrent = tbl.id === tableId;
                  const readyItems = (activeOrder?.items || []).filter(i => i.status === 'ready');
                  const hasFoodReady = activeOrder && (activeOrder.status === 'ready' || readyItems.length > 0);
                  const cleanName = (tbl.name || '').replace(/^table\s+/i, '') || tbl.name;
                  const floorName = getTableFloor(tbl);

                  return (
                    <button
                      key={tbl.id}
                      type="button"
                      className={`handheld-table-card ${hasFoodReady ? 'ready' : (isOccupied ? 'occupied' : 'free')} ${isCurrent ? 'current' : ''}`}
                      onClick={() => handleSelectTable(tbl)}
                    >
                      <div className="handheld-table-card-top">
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <span className="handheld-table-card-title">{cleanName}</span>
                          {allFloors.length > 1 && (
                            <span className="handheld-table-card-floor">{floorName}</span>
                          )}
                        </div>
                        <span className="handheld-table-capacity-pill">{tbl.capacity || 2}p</span>
                      </div>
                      
                      <div className="handheld-table-card-meta">
                        {hasFoodReady ? (
                          <span className="handheld-table-ready-badge">
                            🔔 READY
                          </span>
                        ) : isOccupied ? (
                          <span className="handheld-table-occupied-info">
                            <span className="handheld-table-status-dot occupied" />
                            <span className="handheld-table-price">
                              {activeOrder?.total ? formatCurrency(activeOrder.total, currency) : 'Occupied'}
                            </span>
                          </span>
                        ) : (
                          <span className="handheld-table-free-info">
                            <span className="handheld-table-status-dot free" />
                            <span>Free</span>
                          </span>
                        )}
                        {isCurrent && (
                          <span className="handheld-table-selected-badge">✓ Selected</span>
                        )}
                      </div>
                    </button>
                  );
                };

                if (tablesGroupedByFloor && tablesGroupedByFloor.length > 1) {
                  return (
                    <div className="handheld-table-grouped-container">
                      {tablesGroupedByFloor.map(group => {
                        const groupFreeCount = group.tables.filter(t => !tableOrders[t.id] && t.status !== 'occupied').length;
                        const floorIcon = group.floor.toLowerCase().includes('garden') || group.floor.toLowerCase().includes('outdoor') ? '🌿'
                          : group.floor.toLowerCase().includes('roof') || group.floor.toLowerCase().includes('terrace') ? '🌅'
                          : group.floor.toLowerCase().includes('bar') ? '🍸'
                          : '📍';
                        return (
                          <div key={group.floor} className="handheld-table-floor-group">
                            <div className="handheld-table-floor-header">
                              <span className="handheld-table-floor-title">
                                {floorIcon} {group.floor}
                              </span>
                              <span className="handheld-table-floor-counts">
                                {groupFreeCount} Free · {group.tables.length - groupFreeCount} Occ
                              </span>
                            </div>
                            <div className="handheld-table-grid">
                              {group.tables.map(tbl => renderTableCard(tbl))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                }

                return (
                  <div className="handheld-table-grid">
                    {filteredTables.map(tbl => renderTableCard(tbl))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ── Item Course & Allergy Customization Bottom Sheet ───────── */}
      {customizingItem && (
        <div className="handheld-sheet-overlay" onClick={() => setCustomizingItem(null)}>
          <div className="handheld-sheet animate-slide-up" onClick={e => e.stopPropagation()}>
            <div className="handheld-sheet-header">
              <div>
                <div style={{ fontWeight: 800, fontSize: 16 }}>{customizingItem.name}</div>
                <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>Kitchen Course &amp; Special Instructions</div>
              </div>
              <button 
                type="button" 
                className="handheld-sheet-close"
                onClick={() => setCustomizingItem(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="handheld-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Course Selection */}
              <div>
                <div className="handheld-form-label">Kitchen Course:</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  {COURSES.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      className={`handheld-choice-chip ${itemCustomForm.course === c.id ? 'active' : ''}`}
                      onClick={() => setItemCustomForm(prev => ({ ...prev, course: c.id }))}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Hold vs Fire */}
              <div>
                <div className="handheld-form-label">Kitchen Timing:</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <button
                    type="button"
                    className={`handheld-choice-chip ${itemCustomForm.prepState === 'fired' ? 'active' : ''}`}
                    onClick={() => setItemCustomForm(prev => ({ ...prev, prepState: 'fired' }))}
                  >
                    🔥 Fire with Order
                  </button>
                  <button
                    type="button"
                    className={`handheld-choice-chip hold ${itemCustomForm.prepState === 'hold' ? 'active' : ''}`}
                    onClick={() => setItemCustomForm(prev => ({ ...prev, prepState: 'hold' }))}
                  >
                    ⏸️ Hold for Later
                  </button>
                </div>
              </div>

              {/* Seat Selection */}
              <div>
                <div className="handheld-form-label">Assign Guest Seat:</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                  {[null, 1, 2, 3, 4].map(s => (
                    <button
                      key={String(s)}
                      type="button"
                      className={`handheld-choice-chip ${itemCustomForm.seatNumber === s ? 'active' : ''}`}
                      onClick={() => setItemCustomForm(prev => ({ ...prev, seatNumber: s }))}
                    >
                      {s === null ? 'Table' : `Seat ${s}`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Allergy Quick Tags */}
              <div>
                <div className="handheld-form-label">Quick Allergy Tags:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {COMMON_ALLERGIES.map(al => {
                    const isSelected = itemCustomForm.allergies.includes(al.label);
                    return (
                      <button
                        key={al.id}
                        type="button"
                        className={`handheld-allergy-chip ${isSelected ? 'active' : ''}`}
                        onClick={() => {
                          setItemCustomForm(prev => ({
                            ...prev,
                            allergies: isSelected 
                              ? prev.allergies.filter(a => a !== al.label)
                              : [...prev.allergies, al.label]
                          }));
                        }}
                      >
                        {al.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Note */}
              <div>
                <div className="handheld-form-label">Custom Cooking Note:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                  {COMMON_COOKING_NOTES.map(preset => {
                    const isSelected = (itemCustomForm.itemNote || '').includes(preset);
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          hapticTap('light');
                          if (isSelected) {
                            setItemCustomForm(prev => ({
                              ...prev,
                              itemNote: (prev.itemNote || '').replace(preset, '').replace(/^,\s*|,\s*$/g, '').trim()
                            }));
                          } else {
                            setItemCustomForm(prev => ({
                              ...prev,
                              itemNote: prev.itemNote ? `${prev.itemNote}, ${preset}` : preset
                            }));
                          }
                        }}
                        style={{
                          fontSize: 10.5,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: isSelected ? 'rgba(245, 158, 11, 0.15)' : 'var(--color-bg-secondary)',
                          border: isSelected ? '1px solid #f59e0b' : '1px solid var(--color-separator)',
                          color: isSelected ? '#f59e0b' : 'var(--color-label)',
                          cursor: 'pointer',
                          fontWeight: 600
                        }}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. Extra dressing on side, well done"
                  value={itemCustomForm.itemNote}
                  onChange={e => setItemCustomForm(prev => ({ ...prev, itemNote: e.target.value }))}
                  style={{ height: 38, fontSize: 13, borderRadius: 8 }}
                />
              </div>

              <button
                type="button"
                className="btn btn-primary"
                onClick={saveItemCustomization}
                style={{ height: 42, fontWeight: 800, marginTop: 4 }}
              >
                Save Course &amp; Tags
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Waiter Dish Language & Script Switcher Sheet ───────────── */}
      {showLangSheet && (
        <div className="handheld-sheet-backdrop animate-fade-in" onClick={() => setShowLangSheet(false)}>
          <div className="handheld-sheet animate-slide-up" onClick={e => e.stopPropagation()} style={{ maxHeight: '60vh' }}>
            <div className="handheld-sheet-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Languages size={18} style={{ color: 'var(--color-accent, #38bdf8)' }} />
                <div>
                  <h3 className="handheld-sheet-title" style={{ margin: 0, fontSize: 15 }}>Waiter Dish Script</h3>
                  <p style={{ margin: '2px 0 0', fontSize: 11, color: 'var(--color-label-secondary, #94a3b8)' }}>
                    Dishes written phonetically in native script for instant table reading
                  </p>
                </div>
              </div>
              <button 
                type="button" 
                className="handheld-sheet-close"
                onClick={() => setShowLangSheet(false)}
                aria-label="Close language selector"
              >
                ✕
              </button>
            </div>

            <div className="handheld-lang-options-list">
              {SUPPORTED_WAITER_LANGUAGES.map(lang => {
                const isSelected = waiterLang === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    className={`handheld-lang-option-row ${isSelected ? 'active' : ''}`}
                    onClick={() => handleSelectLang(lang.code)}
                  >
                    <div className="handheld-lang-option-left">
                      <span className="handheld-lang-flag">{lang.flag}</span>
                      <div className="handheld-lang-option-text">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="handheld-lang-native">{lang.native}</span>
                          <span className="handheld-lang-code">({lang.label})</span>
                        </div>
                        <span className="handheld-lang-sub">
                          {lang.code === 'ml' && 'Phonetic Malayalam — e.g. ഗാർലിക് ചിക്കൻ'}
                          {lang.code === 'hi' && 'Phonetic Hindi — e.g. गार्लिक चिकन'}
                          {lang.code === 'en' && 'Standard English Menu Names'}
                        </span>
                      </div>
                    </div>
                    {isSelected && (
                      <div className="handheld-lang-check">
                        <Check size={16} strokeWidth={3} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── Modifier & Style/Portion Options Modal ── */}
      {activeModifierItem && (
        <ModifierModal
          item={activeModifierItem}
          currency={currency}
          onClose={() => setActiveModifierItem(null)}
          onConfirm={handleConfirmModifier}
        />
      )}

      {/* ── Touch-Friendly Fast Quantity Keypad Modal ── */}
      <TouchQuantityPadModal
        isOpen={!!keypadItem}
        itemName={keypadItem?.name}
        initialQty={keypadItem?.qty || 1}
        unitPrice={keypadItem?.unitPrice}
        currency={currency}
        onConfirm={(newQ) => keypadItem?.onConfirm?.(newQ)}
        onClose={() => setKeypadItem(null)}
      />

      {/* ── Offers & BOGO Drawer Modal ── */}
      {showOffersModal && (
        <OffersDrawerModal
          isOpen={showOffersModal}
          onClose={() => setShowOffersModal(false)}
          items={items}
          subtotal={getSubtotal ? getSubtotal() : 0}
          currency={currency}
          restaurant={restaurant}
          appliedOffer={appliedOffer}
          onApplyOffer={(offer) => setAppliedOffer(offer)}
          onRemoveOffer={() => clearAppliedOffer()}
          onQuickAddItem={(item) => addItem(item)}
        />
      )}
    </div>
  );
}
