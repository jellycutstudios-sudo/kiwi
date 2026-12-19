import { useEffect, useState, useMemo, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { collection, onSnapshot, serverTimestamp, getDoc, doc, writeBatch, query, where, getDocs } from 'firebase/firestore';
import { db, functions } from '../firebase';
import { httpsCallable } from 'firebase/functions';
import { formatCurrency } from '../utils/formatCurrency';
import { computeTax, splitItemModifiersForBill } from '../utils/taxUtils';
import { 
  Plus, Minus, Check, Clock, ChefHat, CheckSquare, Search, X, AlertCircle, 
  Sparkles, Star, ChevronDown, ChevronUp, Share2, Truck, ShoppingBag, ListFilter, ArrowLeft, ArrowRight 
} from 'lucide-react';
import ModifierModal from '../components/pos/ModifierModal';
import SlidingTabPill from '../components/shared/SlidingTabPill';
import toast from 'react-hot-toast';
import LoadingScreen from '../components/shared/LoadingScreen';
import { triggerHaptic, triggerHapticSuccess } from '../utils/haptics';
import { getItemVisuals } from '../utils/itemVisuals';
import { safeStorage } from '../utils/safeStorage';
import { getAvailableOffers, evaluateSingleOffer } from '../utils/promoEngine';

// Helper to determine dietary category (Veg vs Non-Veg)
const isVegetarianItem = (item) => {
  if (item.isVeg === true || item.veg === true || item.dietary === 'veg') return true;
  if (item.isVeg === false || item.veg === false || item.dietary === 'non-veg') return false;
  const text = `${item.name || ''} ${item.description || ''} ${item.category || ''}`.toLowerCase();
  if (/\b(chicken|mutton|beef|pork|fish|prawn|shrimp|crab|egg|meat|bacon|ham|duck|shawarma|keema|tikka|kabab|kebab)\b/.test(text) && !/\b(paneer|veg|soya|mushroom)\b/.test(text)) {
    return false;
  }
  return true;
};

export default function OnlineOrderPage() {
  const { restaurantId } = useParams();
  const [searchParams] = useSearchParams();
  const tableId = searchParams.get('tableId');
  const tableName = searchParams.get('tableName');
  const orderIdParam = searchParams.get('orderId');

  const [restaurant, setRestaurant] = useState(null);
  const [categories, setCategories] = useState([]);
  const [cart, setCart] = useState([]);
  const [orderType, setOrderType] = useState(() => {
    return tableId ? 'dine-in' : 'delivery';
  });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [step, setStep] = useState('menu'); // 'menu' | 'checkout' | 'done'
  const [activeModifierItem, setActiveModifierItem] = useState(null);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [nonVegOnly, setNonVegOnly] = useState(false);
  const [bestsellerOnly, setBestsellerOnly] = useState(false);
  const [collapsedCats, setCollapsedCats] = useState({});
  const [expandedDescriptions, setExpandedDescriptions] = useState({});
  const [showMenuDrawer, setShowMenuDrawer] = useState(false);
  const [showPromoBox, setShowPromoBox] = useState(false);
  const modeSegmentedRef = useRef(null);

  // Active order tracking states
  const [activeOrderId, setActiveOrderId] = useState(() => {
    return orderIdParam || safeStorage.getItem(`dineOS_${restaurantId}_active_order`) || null;
  });
  const [activeOrder, setActiveOrder] = useState(null);
  const [viewMode, setViewMode] = useState('tracker'); // 'tracker' | 'menu'

  useEffect(() => {
    if (orderIdParam && orderIdParam !== activeOrderId) {
      setActiveOrderId(orderIdParam);
      setViewMode('tracker');
    }
  }, [orderIdParam, activeOrderId]);

  const [prevTableId, setPrevTableId] = useState(tableId);
  if (tableId !== prevTableId) {
    setPrevTableId(tableId);
    if (tableId) {
      setOrderType('dine-in');
    }
  }

  const [prevActiveOrderId, setPrevActiveOrderId] = useState(activeOrderId);
  if (activeOrderId !== prevActiveOrderId) {
    setPrevActiveOrderId(activeOrderId);
    if (!activeOrderId) {
      setActiveOrder(null);
    }
  }

  // Fetch restaurant details and menu items
  useEffect(() => {
    if (!restaurantId) return;
    
    let unsubMenu = null;
    let active = true;

    const resolveRestaurant = async () => {
      try {
        // Fast path: try direct doc ID first (handles 99% of QR code & link visits without an extra index query)
        const docSnap = await getDoc(doc(db, 'restaurants', restaurantId));
        if (docSnap.exists() && active) {
          const resolved = { id: docSnap.id, ...docSnap.data() };
          setRestaurant(resolved);
          unsubMenu = onSnapshot(collection(db, 'restaurants', resolved.id, 'menu'), snap => {
            const cats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setCategories(cats);
          });
          return;
        }

        // Fallback: lookup by custom restaurant slug if ID didn't match
        const q = query(collection(db, 'restaurants'), where('slug', '==', restaurantId));
        const snap = await getDocs(q);
        
        if (!active) return;

        if (!snap.empty) {
          const resolved = { id: snap.docs[0].id, ...snap.docs[0].data() };
          setRestaurant(resolved);
          unsubMenu = onSnapshot(collection(db, 'restaurants', resolved.id, 'menu'), snap => {
            const cats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            setCategories(cats);
          });
        }
      } catch (err) {
        console.error("Error resolving restaurant:", err);
      }
    };

    resolveRestaurant();

    return () => {
      active = false;
      if (unsubMenu) unsubMenu();
    };
  }, [restaurantId]);

  // Real-time listener for customer active order details
  useEffect(() => {
    if (!restaurant?.id || !activeOrderId) {
      return;
    }
    let projectionRequested = false;
    const unsub = onSnapshot(doc(db, 'restaurants', restaurant.id, 'order_tracking', activeOrderId), d => {
      if (d.exists()) {
        const data = d.data();
        const type = data.orderType || data.type;
        if (data.status === 'cancelled' || data.status === 'voided') {
          safeStorage.removeItem(`dineOS_${restaurantId}_active_order`);
          setActiveOrderId(null);
          setActiveOrder(null);
          toast.error('Your order has been cancelled.');
        } else if (type === 'dine-in' && data.status === 'billed') {
          safeStorage.removeItem(`dineOS_${restaurantId}_active_order`);
          setActiveOrderId(null);
          setActiveOrder(null);
          toast.success('Your table bill has been settled. Thank you!');
        } else {
          setActiveOrder({ id: d.id, ...data });
        }
      } else {
        // The projection is created asynchronously by Cloud Functions after order
        // creation. Also ask the server to backfill an older order link once.
        setActiveOrder(null);
        if (!projectionRequested && functions) {
          projectionRequested = true;
          httpsCallable(functions, 'ensurePublicOrderTracking')({
            restaurantId: restaurant.id,
            orderId: activeOrderId
          }).catch(err => console.warn('Could not initialize order tracking:', err?.message));
        }
      }
    }, err => console.log('Tracker fetch err:', err));
    return unsub;
  }, [restaurant?.id, activeOrderId, restaurantId]);

  const currency = restaurant?.currency ?? 'INR';
  const groupedCategories = useMemo(() => {
    const excludedIds = Array.isArray(restaurant?.onlineExcludedItemIds) ? restaurant.onlineExcludedItemIds : [];
    const q = searchQuery.toLowerCase().trim();

    return categories.map(cat => {
      const filteredItems = (cat.items || []).filter(item => {
        if (item.available === false) return false;
        if (excludedIds.includes(item.id)) return false;
        
        if (q) {
          const match = item.name?.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q);
          if (!match) return false;
        }

        const isVeg = isVegetarianItem(item);
        if (vegOnly && !isVeg) return false;
        if (nonVegOnly && isVeg) return false;

        if (bestsellerOnly) {
          const isBestseller = item.isBestseller || 
            item.bestseller || 
            item.featured || 
            item.recommended || 
            item.isSpecial ||
            (Array.isArray(restaurant?.manualBestsellerItemIds) && restaurant.manualBestsellerItemIds.includes(item.id)) ||
            (restaurant?.autoDetectBestsellers !== false && Array.isArray(restaurant?.autoBestsellerItemIds) && restaurant.autoBestsellerItemIds.includes(item.id));
          if (!isBestseller) return false;
        }

        return true;
      });

      return {
        ...cat,
        items: filteredItems,
      };
    }).filter(cat => cat.items.length > 0);
  }, [categories, searchQuery, vegOnly, nonVegOnly, bestsellerOnly, restaurant?.onlineExcludedItemIds, restaurant?.manualBestsellerItemIds, restaurant?.autoDetectBestsellers, restaurant?.autoBestsellerItemIds]);

  const scrollToCategory = (catId) => {
    setShowMenuDrawer(false);
    const el = document.getElementById(`swiggy-cat-section-${catId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleShareStore = () => {
    const url = window.location.href;
    if (navigator.share) {
      navigator.share({
        title: restaurant?.name || 'Order Food Online',
        text: `Order fresh food from ${restaurant?.name || 'our restaurant'}!`,
        url: url
      }).catch(() => {});
    } else {
      navigator.clipboard?.writeText(url);
      toast.success('Restaurant link copied to clipboard!');
    }
  };

  const trackerHeroStyle = {
    background: restaurant?.onlineCover 
      ? `linear-gradient(rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.75)), url(${restaurant.onlineCover}) center/cover no-repeat` 
      : 'var(--color-bg-elevated)',
    borderBottom: restaurant?.onlineCover ? 'none' : '1px solid var(--color-separator-opaque)',
    color: restaurant?.onlineCover ? 'var(--color-on-dark)' : 'var(--color-label)',
    padding: 'var(--space-6) var(--space-4)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
  };

  const addToCart = (item, selectedModifiers = [], flatPrice = null, qty = 1) => {
    triggerHapticSuccess();
    // Check if bulk multi-portion array
    if (Array.isArray(selectedModifiers) && selectedModifiers.length > 0 && selectedModifiers[0].selectedModifiers) {
      setCart(c => {
        let updated = [...c];
        selectedModifiers.forEach(entry => {
          const entryMods = entry.selectedModifiers || [];
          const entryPrice = entry.flatPrice;
          const entryQty = Math.max(1, parseInt(entry.qty, 10) || 1);
          const customId = item.id + '-' + entryMods.map(m => m.id).sort().join('-');
          const ex = updated.find(i => i.id === customId);
          if (ex) {
            updated = updated.map(i => i.id === customId ? { ...i, qty: i.qty + entryQty } : i);
          } else {
            updated.push({
              ...item,
              id: customId,
              menuItemId: item.id,
              selectedModifiers: entryMods,
              modifierTotal: entryPrice,
              price: entryPrice,
              qty: entryQty
            });
          }
        });
        return updated;
      });
      return;
    }

    const addedQty = Math.max(1, parseInt(qty, 10) || 1);
    setCart(c => {
      const isVariant = flatPrice !== null && flatPrice !== undefined;
      const modifierTotal = isVariant ? 0 : selectedModifiers.reduce((sum, m) => sum + m.priceAdd, 0);
      const unitPrice = isVariant ? flatPrice : (item.price + modifierTotal);
      const customId = selectedModifiers.length > 0
        ? item.id + '-' + selectedModifiers.map(m => m.id).sort().join('-')
        : item.id;

      const ex = c.find(i => i.id === customId);
      if (ex) {
        return c.map(i => i.id === customId ? { ...i, qty: i.qty + addedQty } : i);
      } else {
        return [...c, {
          ...item,
          id: customId,
          menuItemId: item.id,
          selectedModifiers,
          modifierTotal: isVariant ? flatPrice : modifierTotal,
          price: unitPrice,
          qty: addedQty
        }];
      }
    });
  };

  const allMenuItems = useMemo(() => {
    return categories.flatMap(c => c.items || []);
  }, [categories]);

  const hasAnyBestsellers = useMemo(() => {
    return allMenuItems.some(item =>
      item.available !== false && (
        item.isBestseller ||
        item.bestseller ||
        item.featured ||
        item.recommended ||
        item.isSpecial ||
        (Array.isArray(restaurant?.manualBestsellerItemIds) && restaurant.manualBestsellerItemIds.includes(item.id)) ||
        (restaurant?.autoDetectBestsellers !== false && Array.isArray(restaurant?.autoBestsellerItemIds) && restaurant.autoBestsellerItemIds.includes(item.id))
      )
    );
  }, [allMenuItems, restaurant?.manualBestsellerItemIds, restaurant?.autoDetectBestsellers, restaurant?.autoBestsellerItemIds]);

  // Evict sold-out items from cart if restaurant marks them unavailable
  useEffect(() => {
    if (!allMenuItems.length || !cart.length) return;
    const soldOutInCart = cart.filter(ci => {
      const orig = allMenuItems.find(m => m.id === (ci.menuItemId || ci.id));
      return orig && orig.available === false;
    });
    if (soldOutInCart.length > 0) {
      toast.error(`Removed unavailable items: ${soldOutInCart.map(i => i.name).join(', ')}`);
      setCart(c => c.filter(ci => {
        const orig = allMenuItems.find(m => m.id === (ci.menuItemId || ci.id));
        return !orig || orig.available !== false;
      }));
    }
  }, [allMenuItems, cart]);

  const updateQty = (id, qty) => {
    triggerHaptic(10);
    if (qty <= 0) setCart(c => c.filter(i => i.id !== id));
    else setCart(c => c.map(i => i.id === id ? { ...i, qty } : i));
  };

  const subtotal = useMemo(() => {
    return cart.reduce((s, i) => s + i.price * i.qty, 0);
  }, [cart]);

  const [appliedOffer, setAppliedOffer] = useState(null);
  const [promoCodeInput, setPromoCodeInput] = useState('');

  // Re-evaluate promo discount deterministically without state-update loops
  const evaluatedOffer = useMemo(() => {
    if (!appliedOffer || cart.length === 0) return null;
    const reEval = evaluateSingleOffer(appliedOffer, cart, subtotal);
    if (!reEval?.isEligible || !(reEval.discountAmount > 0)) return null;
    return {
      ...appliedOffer,
      discountAmount: reEval.discountAmount,
      itemDiscounts: reEval.itemDiscounts || {},
    };
  }, [appliedOffer, cart, subtotal]);

  const promoDiscount = evaluatedOffer?.discountAmount || 0;
  const effectiveSubtotal = Math.max(0, subtotal - promoDiscount);

  const deliveryFee = useMemo(() => {
    if (orderType !== 'delivery') return 0;
    const baseFee = parseFloat(restaurant?.deliveryFee) || 0;
    const freeThreshold = parseFloat(restaurant?.freeDeliveryAbove) || 0;
    if (freeThreshold > 0 && effectiveSubtotal >= freeThreshold) return 0;
    return baseFee;
  }, [orderType, restaurant?.deliveryFee, restaurant?.freeDeliveryAbove, effectiveSubtotal]);

  const taxResult = useMemo(() => {
    return computeTax(effectiveSubtotal, restaurant?.taxConfig ?? { type: 'none', rate: 0 }, {
      items: cart,
      orderType
    });
  }, [effectiveSubtotal, restaurant?.taxConfig, cart, orderType]);

  const total = useMemo(() => {
    return Math.max(0, taxResult.total + deliveryFee);
  }, [taxResult.total, deliveryFee]);

  const cartCount = useMemo(() => {
    return cart.reduce((sum, i) => sum + i.qty, 0);
  }, [cart]);

  const sanitizeInput = (text, maxLength = 300) => {
    return String(text || '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '') // Strip ESC/POS control characters
      .trim()
      .slice(0, maxLength);
  };

  const submitOrder = async () => {
    if (restaurant?.onlineOrderingPaused) {
      toast.error('Online ordering is temporarily paused. Please check back shortly.');
      return;
    }

    const cleanName = sanitizeInput(name, 100);
    const cleanPhone = phone.trim().replace(/[^\d+]/g, '').slice(0, 20);
    const cleanAddress = sanitizeInput(address, 300);
    const cleanNote = sanitizeInput(note, 500);

    if (!cleanName) {
      toast.error('Please enter your name');
      return;
    }
    if (!cleanPhone || cleanPhone.length < 5) {
      toast.error('Please enter a valid mobile number');
      return;
    }
    if (orderType === 'delivery') {
      if (!cleanAddress) {
        toast.error('Please enter your delivery address');
        return;
      }
      const minOrder = parseFloat(restaurant?.minDeliveryOrder) || 0;
      if (minOrder > 0 && effectiveSubtotal < minOrder) {
        toast.error(`Minimum order amount for delivery is ${formatCurrency(minOrder, currency)}`);
        return;
      }
    }
    if (!cart || cart.length === 0) {
      toast.error('Your cart is empty');
      return;
    }

    // Verify no sold-out items remain in cart
    const soldOutNow = cart.filter(ci => {
      const orig = allMenuItems.find(m => m.id === (ci.menuItemId || ci.id));
      return orig && orig.available === false;
    });
    if (soldOutNow.length > 0) {
      toast.error(`Cannot place order. Items sold out: ${soldOutNow.map(i => i.name).join(', ')}`);
      return;
    }

    setLoading(true);
    try {
      const orderPayload = {
        type: tableId ? 'dine-in' : 'online',
        orderType: tableId ? 'dine-in' : orderType,
        status: 'pending',
        items: cart.map(i => ({
          id: i.id,
          name: sanitizeInput(i.name, 100),
          price: Math.max(0, Number(i.price) || 0),
          qty: Math.max(1, Number(i.qty) || 1),
          selectedModifiers: i.selectedModifiers ?? [],
          modifierTotal: Math.max(0, Number(i.modifierTotal) || 0),
          recipe: i.recipe ?? [],
          station: i.station ?? 'Kitchen',
          status: 'pending'
        })),
        subtotal: Math.max(0, Number(subtotal) || 0),
        discountAmount: promoDiscount,
        promoDiscount,
        appliedOffer: evaluatedOffer ? { id: evaluatedOffer.id, name: evaluatedOffer.name, discountAmount: promoDiscount } : null,
        deliveryFee: Math.max(0, Number(deliveryFee) || 0),
        taxAmount: Math.max(0, Number(taxResult.taxTotal) || 0),
        taxTotal: Math.max(0, Number(taxResult.taxTotal) || 0),
        taxLines: taxResult.lines,
        taxMode: taxResult.mode || 'exclusive',
        total: Math.max(0, Number(total) || 0),
        inventoryDepleted: false,
        customerName: cleanName,
        customerPhone: cleanPhone,
        note: cleanNote,
        createdAt: serverTimestamp(),
        currency,
        paymentMethod: 'unpaid',
        paid: false,
      };

      if (tableId) {
        orderPayload.tableId = tableId;
        orderPayload.tableName = tableName || tableId;
      } else if (orderType === 'delivery') {
        orderPayload.deliveryAddress = cleanAddress;
      }

      // Prepare batch write for atomic operations
      const batch = writeBatch(db);
      
      // Auto-generate order document ID
      const orderDocRef = doc(collection(db, 'restaurants', restaurant.id, 'orders'));
      batch.set(orderDocRef, orderPayload);

      // If dine-in table ordering, update matching table status to occupied and link activeOrderId
      if (tableId) {
        const tableRef = doc(db, 'restaurants', restaurant.id, 'tables', tableId);
        batch.update(tableRef, {
          status: 'occupied',
          currentOrderId: orderDocRef.id,
          activeOrderId: orderDocRef.id
        });
      }

      // Execute batch write atomically (stock is depleted safely when restaurant staff moves order to 'preparing')
      await batch.commit();

      safeStorage.setItem(`dineOS_${restaurantId}_active_order`, orderDocRef.id);
      setActiveOrderId(orderDocRef.id);
      setViewMode('tracker');
      setStep('menu');
      setAppliedOffer(null);
      toast.success('Order placed successfully!');
      setCart([]);
    } catch (e) {
      toast.error('Order submission failed: ' + e.message);
    } finally {
      setLoading(false);
    }
  };

  const getProgressDetails = (status, type) => {
    if (type === 'delivery') {
      switch (status) {
        case 'pending':
          return { percent: '15%', activeStep: 0, text: 'Order Received', desc: 'The restaurant has received your order and will start preparing it shortly.' };
        case 'accepted':
        case 'preparing':
          return { percent: '50%', activeStep: 1, text: 'Preparing Food', desc: 'Our chefs are actively cooking and preparing your items.' };
        case 'ready':
          return { percent: '83%', activeStep: 2, text: 'Out for Delivery', desc: 'Your food is ready and our delivery partner is on the way to your address!' };
        case 'served':
        case 'completed':
        case 'billed':
          return { percent: '100%', activeStep: 3, text: 'Delivered', desc: 'Enjoy your meal! Your order has been delivered.' };
        default:
          return { percent: '15%', activeStep: 0, text: 'Order Sent', desc: 'Your order has been sent.' };
      }
    } else if (type === 'takeaway') {
      switch (status) {
        case 'pending':
          return { percent: '15%', activeStep: 0, text: 'Order Received', desc: 'The restaurant has received your order and will start preparing it shortly.' };
        case 'accepted':
        case 'preparing':
          return { percent: '50%', activeStep: 1, text: 'Preparing Food', desc: 'Our chefs are actively cooking and preparing your items.' };
        case 'ready':
          return { percent: '83%', activeStep: 2, text: 'Ready for Pickup', desc: 'Your food is ready! Please proceed to the counter to collect it.' };
        case 'served':
        case 'completed':
        case 'billed':
          return { percent: '100%', activeStep: 3, text: 'Completed', desc: 'Your order is picked up. Thank you for dining with us!' };
        default:
          return { percent: '15%', activeStep: 0, text: 'Order Sent', desc: 'Your order has been sent.' };
      }
    } else {
      // Dine-in
      switch (status) {
        case 'pending':
          return { percent: '15%', activeStep: 0, text: 'Sent to Kitchen', desc: 'The kitchen has received your order and will start preparing it shortly.' };
        case 'accepted':
        case 'preparing':
          return { percent: '50%', activeStep: 1, text: 'Preparing Food', desc: 'Our chefs are actively cooking and preparing your items.' };
        case 'ready':
          return { percent: '83%', activeStep: 2, text: 'Ready for Service', desc: 'Your food is ready and a server is bringing it to your table!' };
        case 'served':
        case 'completed':
        case 'billed':
          return { percent: '100%', activeStep: 3, text: 'Served', desc: 'Enjoy your meal! Let staff know if you need anything else.' };
        default:
          return { percent: '15%', activeStep: 0, text: 'Order Sent', desc: 'Your order has been sent to kitchen.' };
      }
    }
  };

  if (!restaurant) return (
    <LoadingScreen message="Loading menu…" />
  );

  // Check if online mode is enabled for this restaurant
  const isOnlineModeActive = !restaurant.modes || restaurant.modes.includes('online');
  if (!isOnlineModeActive) {
    return (
      <div style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'var(--font-family)', background:'var(--color-bg-secondary)', padding:'var(--space-4)' }}>
        <div className="card card-padded" style={{ textAlign:'center', maxWidth:'400px', width:'100%', border:'1px solid var(--color-separator)' }}>
          <div style={{fontSize:52, marginBottom:'var(--space-3)'}}>📱</div>
          <h2 className="text-title2" style={{marginBottom:'var(--space-2)', color:'var(--color-label-primary)'}}>Online Ordering Disabled</h2>
          <p className="text-secondary text-subhead" style={{marginBottom:0, color:'var(--color-label-secondary)'}}>
            Online ordering is currently turned off for this restaurant. Please contact staff or visit us in person.
          </p>
        </div>
      </div>
    );
  }

  // ── Render Order Tracker ─────────────────────────────────
  if (activeOrderId && activeOrder && viewMode === 'tracker') {
    const orderTypeVal = activeOrder.orderType || activeOrder.type || 'dine-in';
    const { percent, activeStep, text, desc } = getProgressDetails(activeOrder.status, orderTypeVal);
    const steps = orderTypeVal === 'delivery' 
      ? [
          { label: 'Received', icon: Clock },
          { label: 'Preparing', icon: ChefHat },
          { label: 'On The Way', icon: CheckSquare },
          { label: 'Delivered', icon: Check }
        ]
      : orderTypeVal === 'takeaway'
      ? [
          { label: 'Received', icon: Clock },
          { label: 'Preparing', icon: ChefHat },
          { label: 'Ready for Pickup', icon: CheckSquare },
          { label: 'Collected', icon: Check }
        ]
      : [
          { label: 'Received', icon: Clock },
          { label: 'Preparing', icon: ChefHat },
          { label: 'Ready', icon: CheckSquare },
          { label: 'Served', icon: Check }
        ];

    return (
      <div className="online-order-page" style={{ paddingBottom: 'var(--space-8)' }}>
        <style>{`
          .tracker-container {
            display: flex;
            flex-direction: column;
            gap: var(--space-4);
            max-width: 480px;
            margin: 0 auto;
            padding: var(--space-4);
            font-family: var(--font-family);
          }
          .progress-stepper {
            display: flex;
            justify-content: space-between;
            position: relative;
            margin: 30px 0;
            padding: 0 10px;
          }
          .progress-line-bg {
            position: absolute;
            top: 16px;
            left: 0;
            right: 0;
            height: 4px;
            background: var(--color-separator);
            z-index: 1;
          }
          .progress-line-fill {
            position: absolute;
            top: 16px;
            left: 0;
            height: 4px;
            background: var(--color-accent);
            z-index: 2;
            transition: width var(--duration-normal) var(--ease-out);
          }
          .step-node {
            display: flex;
            flex-direction: column;
            align-items: center;
            position: relative;
            z-index: 3;
            width: 70px;
          }
          .step-circle {
            width: 34px;
            height: 34px;
            border-radius: 50%;
            background: var(--color-bg-secondary);
            border: 3px solid var(--color-separator);
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all var(--duration-fast);
            color: var(--color-label-tertiary);
          }
          .step-node.active .step-circle {
            border-color: var(--color-accent);
            background: var(--color-accent-light);
            color: var(--color-accent);
            box-shadow: 0 0 0 4px var(--color-accent-opaque);
            animation: pulse-ring 1.5s infinite;
          }
          .step-node.completed .step-circle {
            border-color: var(--color-green);
            background: var(--color-green-light);
            color: var(--color-green);
          }
          .step-label {
            margin-top: 8px;
            font-size: 11px;
            font-weight: var(--weight-semibold);
            color: var(--color-label-secondary);
            text-align: center;
          }
          .step-node.active .step-label {
            color: var(--color-accent);
            font-weight: var(--weight-bold);
          }
          .step-node.completed .step-label {
            color: var(--color-green);
          }
          @keyframes pulse-ring {
            0% { transform: scale(1); }
            50% { transform: scale(1.08); }
            100% { transform: scale(1); }
          }
          @keyframes pulse-glow {
            0% { box-shadow: 0 0 0 0 rgba(0, 122, 255, 0.4); }
            70% { box-shadow: 0 0 0 10px rgba(0, 122, 255, 0); }
            100% { box-shadow: 0 0 0 0 rgba(0, 122, 255, 0); }
          }
        `}</style>
        
        <div className="online-order-hero" style={trackerHeroStyle}>
          {restaurant?.onlineLogo && (
            <img 
              src={restaurant.onlineLogo} 
              alt={`${restaurant.name} Logo`} 
              style={{
                width: 55,
                height: 55,
                borderRadius: '50%',
                objectFit: 'cover',
                border: '2px solid var(--color-bg)',
                backgroundColor: 'var(--color-bg-secondary)',
                marginBottom: 'var(--space-2)'
              }}
            />
          )}
          <h1 style={{ fontSize: 'var(--text-title2)', margin: 0, fontWeight: 'var(--weight-bold)', color: restaurant?.onlineCover ? 'var(--color-on-dark)' : 'var(--color-label)' }}>
            {activeOrder.orderType === 'delivery' ? 'Delivery Order' : (activeOrder.orderType === 'takeaway' ? 'Takeaway Pickup' : `Table ${activeOrder.tableName || 'Service'}`)}
          </h1>
          <p style={{ color: restaurant?.onlineCover ? 'rgba(255,255,255,0.85)' : 'var(--color-label-secondary)', fontSize: 'var(--text-footnote)', margin: '4px 0 0 0' }}>
            {restaurant?.name} · Order #{activeOrder.id.slice(-6).toUpperCase()}
          </p>
        </div>

        <div className="tracker-container">
          <div className="card card-padded" style={{ textAlign: 'center', padding: 'var(--space-5)' }}>
            <span className={`badge ${
              activeOrder.status === 'ready' ? (activeOrder.orderType === 'delivery' ? 'badge-blue' : 'badge-teal') : 
              ['served', 'completed', 'billed'].includes(activeOrder.status) ? 'badge-green' : 
              ['preparing', 'accepted'].includes(activeOrder.status) ? 'badge-orange' : 'badge-gray'
            }`} style={{ textTransform: 'uppercase', padding: '4px 12px', fontSize: 11 }}>
              {text}
            </span>
            <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-subhead)', color: 'var(--color-label-secondary)', lineHeight: 1.4 }}>
              {desc}
            </div>

            {/* Visual Stepper */}
            <div className="progress-stepper">
              <div className="progress-line-bg" />
              <div className="progress-line-fill" style={{ width: percent }} />
              {steps.map((st, idx) => {
                const isActive = activeStep === idx;
                const isCompleted = activeStep > idx;
                return (
                  <div key={idx} className={`step-node ${isActive ? 'active' : ''} ${isCompleted ? 'completed' : ''}`}>
                    <div className="step-circle">
                      <st.icon size={16} />
                    </div>
                    <div className="step-label">{st.label}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Items card */}
          <div className="card">
            <div className="card-header">
              <span className="card-title">Order Summary</span>
              <span className="badge badge-gray">{activeOrder.items?.length ?? 0} Items</span>
            </div>
            <div style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              {activeOrder.items?.map((it, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-subhead)' }}>
                  <div>
                    <strong>×{it.qty}</strong> {it.name}
                    {it.selectedModifiers?.length > 0 && (() => {
                      const { variants, addons } = splitItemModifiersForBill(it);
                      const modLabels = [...variants, ...addons.map(a => a.name)];
                      if (modLabels.length === 0) return null;
                      return (
                        <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', paddingLeft: 12, marginTop: 1 }}>
                          + {modLabels.join(', ')}
                        </div>
                      );
                    })()}
                  </div>
                  <span style={{ fontWeight: 'var(--weight-semibold)' }}>
                    {formatCurrency((Number(it.price) || 0) * (Number(it.qty) || 1), currency)}
                  </span>
                </div>
              ))}
              <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-3)', marginTop: 'var(--space-2)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-footnote)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-label-secondary)' }}>
                  <span>Subtotal</span>
                  <span>{formatCurrency(activeOrder.subtotal ?? 0, currency)}</span>
                </div>
                {Number(activeOrder.deliveryFee) > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-label-secondary)' }}>
                    <span>Delivery Fee</span>
                    <span>{formatCurrency(activeOrder.deliveryFee, currency)}</span>
                  </div>
                )}
                {Number(activeOrder.discountAmount) > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--success)' }}>
                    <span>Discount</span>
                    <span>-{formatCurrency(activeOrder.discountAmount, currency)}</span>
                  </div>
                )}
                {Number(activeOrder.taxTotal) > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-label-secondary)' }}>
                    <span>Tax</span>
                    <span>{formatCurrency(activeOrder.taxTotal, currency)}</span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid var(--color-separator)', fontWeight: 'var(--weight-bold)', fontSize: 'var(--text-subhead)', color: 'var(--color-label)' }}>
                  <span>Total</span>
                  <span>{formatCurrency(activeOrder.total ?? activeOrder.subtotal ?? 0, currency)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
            {['billed', 'completed'].includes(activeOrder.status) ? (
              <button 
                className="btn btn-primary" 
                onClick={() => {
                  safeStorage.removeItem(`dineOS_${restaurantId}_active_order`);
                  setActiveOrderId(null);
                  setActiveOrder(null);
                  setCart([]);
                  setStep('menu');
                  setViewMode('menu');
                }}
                style={{ width: '100%', height: 46, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
              >
                Place New Order
              </button>
            ) : (
              <>
                <button 
                  className="btn btn-primary" 
                  onClick={() => {
                    setStep('menu');
                    setViewMode('menu');
                  }}
                  style={{ width: '100%', height: 46, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                >
                  <Plus size={16} /> Order More Items
                </button>
                <div style={{ textAlign: 'center', fontSize: 11, color: 'var(--color-label-tertiary)', marginTop: 4 }}>
                  {activeOrder.orderType === 'dine-in' 
                    ? 'Payment will be collected at checkout. Tell staff your table number when paying.' 
                    : (activeOrder.orderType === 'delivery' 
                      ? 'Payment will be collected at your doorstep upon delivery.' 
                      : 'Payment will be collected at the counter when you pick up.')}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (step === 'done') return (
    <div className="online-order-page">
      <div className="online-order-hero" style={trackerHeroStyle}>
        {restaurant?.onlineLogo && (
          <img 
            src={restaurant.onlineLogo} 
            alt={`${restaurant.name} Logo`} 
            style={{
              width: 60,
              height: 60,
              borderRadius: '50%',
              objectFit: 'cover',
              border: '2px solid var(--color-bg)',
              backgroundColor: 'var(--color-bg-secondary)',
              marginBottom: 'var(--space-2)'
            }}
          />
        )}
        <div style={{ fontSize: 48, marginBottom: 'var(--space-2)' }}>🎉</div>
        <h1 style={{ fontSize: 'var(--text-title1)', margin: 0, fontWeight: 'var(--weight-bold)', color: restaurant?.onlineCover ? 'var(--color-on-dark)' : 'var(--color-label)' }}>Order Placed!</h1>
        <p style={{ color: restaurant?.onlineCover ? 'rgba(255,255,255,0.85)' : 'var(--color-label-secondary)', fontSize: 'var(--text-subhead)', margin: 'var(--space-2) 0 0 0' }}>
          We'll have it ready for you. Thank you, {name}!
        </p>
      </div>
      <div className="online-order-content" style={{ textAlign:'center', marginTop:'var(--space-8)' }}>
        <div className="card card-padded" style={{ display:'inline-block', padding:'var(--space-8)' }}>
          <div style={{ fontSize:'var(--text-headline)', color:'var(--color-label-secondary)', marginBottom:'var(--space-2)' }}>
            {orderType === 'dine-in' ? 'Dine In' : (orderType === 'delivery' ? 'Delivery' : 'Pickup')}
          </div>
          <div style={{ fontSize:'var(--text-title1)', fontWeight:'var(--weight-bold)' }}>
            {formatCurrency(total, currency)}
          </div>
          <div style={{ marginTop:'var(--space-3)', color:'var(--color-label-secondary)', fontSize:'var(--text-subhead)' }}>
            Staff will confirm your order shortly
          </div>
        </div>
        <div style={{ marginTop:'var(--space-6)' }}>
          <button className="btn btn-primary" onClick={() => { setCart([]); setStep('menu'); setName(''); setPhone(''); setAddress(''); }}>
            Place Another Order
          </button>
        </div>
      </div>
    </div>
  );

  if (step === 'checkout') {
    const minDeliveryAmount = parseFloat(restaurant?.minDeliveryOrder) || 0;
    const freeDeliveryThreshold = parseFloat(restaurant?.freeDeliveryAbove) || 0;
    const belowMinDelivery = orderType === 'delivery' && minDeliveryAmount > 0 && effectiveSubtotal < minDeliveryAmount;

    return (
      <div className="online-order-page" style={{ background: 'var(--bg)', paddingBottom: 'var(--space-8)' }}>
        <div className="swiggy-app-bar">
          <div className="swiggy-app-bar-inner">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setStep('menu')}
              style={{ minHeight: 38, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <ArrowLeft size={15} /> Menu
            </button>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>
              Checkout
            </div>
            <span style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--accent-text)',
              background: 'var(--accent-primary-tint)',
              padding: '5px 10px',
              borderRadius: 999
            }}>
              {orderType === 'dine-in' ? `Table ${tableName || tableId}` : (orderType === 'delivery' ? 'Delivery' : 'Takeaway')}
            </span>
          </div>
        </div>

        <div className="online-order-content" style={{ maxWidth: 600, margin: '0 auto', padding: '16px' }}>
          {/* Cart Summary */}
          <div className="card" style={{ borderRadius: 14, border: '1px solid var(--border)' }}>
            <div className="card-header" style={{ padding: '14px 16px' }}>
              <span className="card-title" style={{ fontSize: 15 }}>Your Order ({cartCount})</span>
              <button
                type="button"
                onClick={() => setStep('menu')}
                style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--accent-text)', background: 'none', border: 'none', cursor: 'pointer' }}
              >
                + Add items
              </button>
            </div>

            <div style={{ padding: '14px 16px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 16, borderBottom: '1px solid var(--border)', paddingBottom: 14 }}>
                {cart.map(cartItem => (
                  <div key={cartItem.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ color: 'var(--text)', fontWeight: 600, fontSize: 14 }}>
                        {cartItem.name}
                      </div>
                      {cartItem.selectedModifiers?.length > 0 && (() => {
                        const { variants, addons } = splitItemModifiersForBill(cartItem);
                        const modLabels = [...variants, ...addons.map(a => a.name)];
                        if (modLabels.length === 0) return null;
                        return (
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>
                            {modLabels.join(', ')}
                          </div>
                        );
                      })()}
                      <div style={{ color: 'var(--text-2)', fontSize: 12.5, marginTop: 2 }}>
                        {formatCurrency(cartItem.price, currency)}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <button className="qty-btn" aria-label="Decrease quantity" onClick={() => updateQty(cartItem.id, cartItem.qty - 1)}><Minus size={14} /></button>
                        <span style={{ fontWeight: 700, minWidth: 20, textAlign: 'center', fontSize: 14 }}>{cartItem.qty}</span>
                        <button className="qty-btn" aria-label="Increase quantity" onClick={() => updateQty(cartItem.id, cartItem.qty + 1)}><Plus size={14} /></button>
                      </div>
                      <span style={{ fontWeight: 700, color: 'var(--text)', minWidth: 62, textAlign: 'right', fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>
                        {formatCurrency(cartItem.price * cartItem.qty, currency)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Minimal Promo Toggle / Applied Tag */}
              {evaluatedOffer ? (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  marginBottom: 16,
                  background: 'var(--status-success-tint)',
                  borderRadius: 10,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--success)', fontSize: 13, fontWeight: 600 }}>
                    <Sparkles size={14} /> {evaluatedOffer.name} (-{formatCurrency(evaluatedOffer.discountAmount, currency)})
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAppliedOffer(null);
                      setShowPromoBox(false);
                    }}
                    style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600, padding: '4px 8px', background: 'none', border: 'none', cursor: 'pointer' }}
                  >
                    Remove
                  </button>
                </div>
              ) : showPromoBox ? (
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Enter promo code"
                    value={promoCodeInput}
                    onChange={e => setPromoCodeInput(e.target.value.toUpperCase())}
                    style={{ flex: 1, minHeight: 42, fontSize: 13, padding: '8px 12px' }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ minHeight: 42, padding: '0 14px' }}
                    onClick={() => {
                      const clean = promoCodeInput.trim().toUpperCase();
                      if (!clean) return;
                      const available = getAvailableOffers(restaurant, cart, subtotal);
                      const matched = available.find(o => o.id.toUpperCase() === clean || o.tag.toUpperCase() === clean || o.name.toUpperCase().includes(clean));
                      if (matched) {
                        if (matched.isEligible) {
                          setAppliedOffer(matched);
                          toast.success(`Coupon applied: ${matched.name}`);
                          setPromoCodeInput('');
                          setShowPromoBox(false);
                        } else {
                          toast.error(matched.statusText || 'Order does not qualify for this coupon');
                        }
                      } else {
                        toast.error('Invalid promo code');
                      }
                    }}
                  >
                    Apply
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPromoBox(true)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: 'var(--accent-text)',
                    background: 'none',
                    border: 'none',
                    padding: '4px 0',
                    marginBottom: 14,
                    cursor: 'pointer'
                  }}
                >
                  <Sparkles size={13} /> Have a promo code?
                </button>
              )}

              {/* Customer Details Form */}
              <div className="form-group" style={{ marginBottom: 12 }}>
                <label className="form-label" htmlFor="online-name-input">Your Name *</label>
                <input
                  id="online-name-input"
                  className="form-input"
                  placeholder="Full name"
                  value={name}
                  autoComplete="name"
                  enterKeyHint="next"
                  onChange={e => setName(e.target.value)}
                  style={{ minHeight: 44 }}
                />
              </div>

              <div className="form-group" style={{ marginBottom: 12 }}>
                <label className="form-label" htmlFor="online-phone-input">Mobile Number *</label>
                <input
                  id="online-phone-input"
                  className="form-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  enterKeyHint="next"
                  placeholder="Phone number"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  style={{ minHeight: 44 }}
                />
              </div>

              {orderType === 'delivery' && (
                <div className="form-group" style={{ marginBottom: 12 }}>
                  <label className="form-label" htmlFor="online-address-input">Delivery Address *</label>
                  <textarea
                    id="online-address-input"
                    className="form-input"
                    placeholder="House / Flat no., building, street, landmark"
                    value={address}
                    onChange={e => setAddress(e.target.value)}
                    style={{ minHeight: 74, resize: 'vertical' }}
                  />
                </div>
              )}

              <div className="form-group" style={{ marginBottom: 16 }}>
                <label className="form-label" htmlFor="online-note-input">Note (optional)</label>
                <input
                  id="online-note-input"
                  className="form-input"
                  placeholder="Allergies, gate code, cutlery..."
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  style={{ minHeight: 44 }}
                />
              </div>

              {/* Clean Bill Summary */}
              <div style={{
                background: 'var(--surface-2)',
                borderRadius: 12,
                padding: '12px 14px',
                marginBottom: 14,
                fontSize: 13.5
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, color: 'var(--text-2)' }}>
                  <span>Subtotal</span>
                  <span>{formatCurrency(subtotal, currency)}</span>
                </div>
                {orderType === 'delivery' && (parseFloat(restaurant?.deliveryFee) > 0 || freeDeliveryThreshold > 0) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, color: 'var(--text-2)' }}>
                    <span>Delivery Fee</span>
                    <span>
                      {deliveryFee === 0 ? (
                        <span style={{ color: 'var(--success)', fontWeight: 700 }}>FREE</span>
                      ) : (
                        formatCurrency(deliveryFee, currency)
                      )}
                    </span>
                  </div>
                )}
                {evaluatedOffer && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, color: 'var(--success)', fontWeight: 600 }}>
                    <span>Promo ({evaluatedOffer.name})</span>
                    <span>-{formatCurrency(evaluatedOffer.discountAmount, currency)}</span>
                  </div>
                )}
                {taxResult.lines.map((line, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, color: 'var(--text-2)' }}>
                    <span>{line.label} {taxResult.mode === 'inclusive' ? '(incl.)' : ''}</span>
                    <span>{formatCurrency(line.amount, currency)}</span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)', fontWeight: 700, fontSize: 15.5, color: 'var(--text)' }}>
                  <span>Total</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(total, currency)}</span>
                </div>
              </div>

              {orderType === 'delivery' && freeDeliveryThreshold > 0 && effectiveSubtotal < freeDeliveryThreshold && (
                <div style={{
                  fontSize: 12,
                  color: 'var(--accent-text)',
                  background: 'var(--accent-primary-tint)',
                  borderRadius: 10,
                  padding: '8px 12px',
                  marginBottom: 12,
                  textAlign: 'center',
                  fontWeight: 600
                }}>
                  Add {formatCurrency(freeDeliveryThreshold - effectiveSubtotal, currency)} more for free delivery
                </div>
              )}

              {belowMinDelivery && (
                <div style={{
                  fontSize: 12,
                  color: 'var(--danger)',
                  background: 'var(--status-danger-tint)',
                  borderRadius: 10,
                  padding: '8px 12px',
                  marginBottom: 12,
                  textAlign: 'center',
                  fontWeight: 600
                }}>
                  Minimum delivery order is {formatCurrency(minDeliveryAmount, currency)}. Add {formatCurrency(minDeliveryAmount - effectiveSubtotal, currency)} more.
                </div>
              )}

              <button
                id="online-place-order-btn"
                className="btn btn-primary btn-lg"
                style={{ width: '100%', minHeight: 48, fontSize: 15, fontWeight: 700, borderRadius: 12 }}
                onClick={submitOrder}
                disabled={
                  loading ||
                  restaurant?.onlineOrderingPaused ||
                  !name.trim() ||
                  !phone.trim() ||
                  (orderType === 'delivery' && (!address.trim() || belowMinDelivery))
                }
              >
                {loading ? 'Placing order…' : (restaurant?.onlineOrderingPaused ? 'Ordering Paused' : `Place Order · ${formatCurrency(total, currency)}`)}
              </button>

              <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-3)', marginTop: 8 }}>
                Pay on {orderType === 'dine-in' ? 'table' : (orderType === 'delivery' ? 'delivery' : 'pickup')}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="online-order-page" style={{ background: 'var(--bg)', paddingBottom: cart.length > 0 ? 96 : 'var(--space-8)' }}>
      {/* ── Single Compact Sticky Storefront Bar ── */}
      <header className="swiggy-app-bar">
        <div className="swiggy-app-bar-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            {restaurant?.onlineLogo ? (
              <img
                src={restaurant.onlineLogo}
                alt={restaurant.name}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 10,
                  objectFit: 'cover',
                  border: '1px solid var(--border)',
                  flexShrink: 0
                }}
              />
            ) : (
              <div style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: 15,
                color: 'var(--text)',
                flexShrink: 0
              }}>
                {(restaurant?.name || 'R').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <h1 style={{
                  fontSize: 16,
                  fontWeight: 700,
                  color: 'var(--text)',
                  margin: 0,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}>
                  {restaurant?.name || 'Menu'}
                </h1>
                {!restaurant?.onlineOrderingPaused && (
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--success)',
                    flexShrink: 0
                  }}>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)' }} />
                    Open
                  </span>
                )}
              </div>
              <div style={{
                fontSize: 12,
                color: 'var(--text-3)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis'
              }}>
                <span>{orderType === 'takeaway' ? 'Pickup 15–20 mins' : (restaurant?.estimatedDeliveryTime || '30–40 mins')}</span>
                {restaurant?.address && (
                  <>
                    <span>·</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{restaurant.address}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleShareStore}
            aria-label="Share Store"
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text-2)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
              touchAction: 'manipulation'
            }}
          >
            <Share2 size={16} />
          </button>
        </div>
      </header>

      {/* ── Main Centered Column ── */}
      <div style={{ maxWidth: 680, margin: '0 auto', padding: '14px 16px 0' }}>
        {/* Custom restaurant cover only when actually uploaded */}
        {restaurant?.onlineCover && (
          <div style={{
            height: 120,
            borderRadius: 14,
            overflow: 'hidden',
            marginBottom: 14,
            border: '1px solid var(--border)'
          }}>
            <img
              src={restaurant.onlineCover}
              alt={`${restaurant.name} cover`}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </div>
        )}

        {/* Single Concise Mode + Delivery Info Strip */}
        <div style={{ marginBottom: 14 }}>
          {tableId ? (
            <div style={{
              background: 'var(--status-success-tint)',
              color: 'var(--success)',
              padding: '10px 14px',
              borderRadius: 12,
              textAlign: 'center',
              fontWeight: 700,
              fontSize: 13.5
            }}>
              Table {tableName || tableId} · Dine-In Order
            </div>
          ) : (
            <div ref={modeSegmentedRef} className="oo-mode-segmented">
              <SlidingTabPill containerRef={modeSegmentedRef} activeKey={orderType} />
              <button
                type="button"
                id="online-type-delivery"
                data-tab-key="delivery"
                data-tab-active={orderType === 'delivery'}
                onClick={() => setOrderType('delivery')}
                className={`oo-mode-tab ${orderType === 'delivery' ? 'active' : ''}`}
              >
                <Truck size={15} />
                <span>Delivery</span>
              </button>
              <button
                type="button"
                id="online-type-takeaway"
                data-tab-key="takeaway"
                data-tab-active={orderType === 'takeaway'}
                onClick={() => setOrderType('takeaway')}
                className={`oo-mode-tab ${orderType === 'takeaway' ? 'active' : ''}`}
              >
                <ShoppingBag size={15} />
                <span>Takeaway</span>
              </button>
            </div>
          )}

          {/* Concise 1-line delivery / promo notice */}
          {(orderType === 'delivery' || restaurant?.onlineOfferActive || restaurant?.onlineOrderingPaused) && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {orderType === 'delivery' && (
                <div style={{ fontSize: 12.5, color: 'var(--text-3)', paddingLeft: 2 }}>
                  {parseFloat(deliveryFee) === 0
                    ? 'Free delivery on this order'
                    : `${formatCurrency(deliveryFee, currency)} delivery fee${parseFloat(restaurant?.freeDeliveryAbove) > 0 ? ` · Free over ${formatCurrency(restaurant.freeDeliveryAbove, currency)}` : ''}`}
                </div>
              )}
              {restaurant?.onlineOfferActive && restaurant?.onlineOfferText && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  color: 'var(--accent-text)',
                  background: 'var(--accent-primary-tint)',
                  borderRadius: 10,
                  padding: '8px 12px',
                  fontSize: 12.5,
                  fontWeight: 600
                }}>
                  <Sparkles size={14} style={{ flexShrink: 0 }} />
                  <span>{restaurant.onlineOfferText}</span>
                </div>
              )}
              {restaurant?.onlineOrderingPaused && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  color: 'var(--danger)',
                  background: 'var(--status-danger-tint)',
                  borderRadius: 10,
                  padding: '8px 12px',
                  fontSize: 12.5,
                  fontWeight: 600
                }}>
                  <AlertCircle size={15} style={{ flexShrink: 0 }} />
                  <span>Ordering is currently paused. You can browse the menu.</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Sticky Search + Single Horizontal Filter Strip ── */}
        <div style={{
          position: 'sticky',
          top: 59,
          zIndex: 35,
          background: 'var(--bg)',
          paddingTop: 8,
          paddingBottom: 10,
          marginBottom: 8
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <div className="swiggy-search-pill">
              <Search size={16} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              <input
                type="text"
                className="oo-bare-input"
                placeholder="Search dishes..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  style={{
                    background: 'var(--surface-2)',
                    border: 'none',
                    borderRadius: '50%',
                    width: 24,
                    height: 24,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--text-2)',
                    cursor: 'pointer',
                    flexShrink: 0
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {categories.length > 1 && (
              <button
                type="button"
                aria-label="Browse categories"
                onClick={() => setShowMenuDrawer(true)}
                style={{
                  height: 44,
                  padding: '0 14px',
                  borderRadius: 12,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  fontSize: 13,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer',
                  flexShrink: 0,
                  touchAction: 'manipulation'
                }}
              >
                <ListFilter size={15} />
                <span>Menu</span>
              </button>
            )}
          </div>

          {/* Single Clean Horizontal Touch Filter + Category Strip */}
          <div
            className="no-scrollbar touch-scroll-x"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              overflowX: 'auto',
              touchAction: 'pan-x pan-y',
              scrollbarWidth: 'none',
              WebkitOverflowScrolling: 'touch',
              paddingBottom: 2
            }}
          >
            <button
              type="button"
              className={`swiggy-filter-btn ${vegOnly ? 'active' : ''}`}
              onClick={() => {
                setVegOnly(v => !v);
                if (!vegOnly) setNonVegOnly(false);
              }}
            >
              <span className="food-badge-veg" style={{ width: 11, height: 11 }} />
              <span>Veg</span>
            </button>

            <button
              type="button"
              className={`swiggy-filter-btn ${nonVegOnly ? 'active' : ''}`}
              onClick={() => {
                setNonVegOnly(v => !v);
                if (!nonVegOnly) setVegOnly(false);
              }}
            >
              <span className="food-badge-nonveg" style={{ width: 11, height: 11 }} />
              <span>Non-Veg</span>
            </button>

            {hasAnyBestsellers && (
              <button
                type="button"
                className={`swiggy-filter-btn ${bestsellerOnly ? 'active' : ''}`}
                onClick={() => setBestsellerOnly(b => !b)}
              >
                <Star size={12} fill={bestsellerOnly ? 'currentColor' : '#f59e0b'} stroke="#f59e0b" />
                <span>Bestseller</span>
              </button>
            )}

            {!searchQuery && categories.length > 1 && (
              <span style={{ width: 1, height: 20, background: 'var(--border)', flexShrink: 0 }} />
            )}

            {!searchQuery && categories.length > 1 && categories.map(c => (
              <button
                key={c.id}
                type="button"
                className="swiggy-filter-btn"
                onClick={() => scrollToCategory(c.id)}
              >
                {c.name}
              </button>
            ))}

            {(vegOnly || nonVegOnly || bestsellerOnly || searchQuery) && (
              <button
                type="button"
                onClick={() => {
                  setVegOnly(false);
                  setNonVegOnly(false);
                  setBestsellerOnly(false);
                  setSearchQuery('');
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--accent-text)',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: '0 8px',
                  minHeight: 38,
                  whiteSpace: 'nowrap',
                  flexShrink: 0
                }}
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* ── Flat Clean Menu Sections ── */}
        {groupedCategories.length === 0 ? (
          <div style={{
            textAlign: 'center',
            padding: '44px 16px',
            background: 'var(--surface)',
            borderRadius: 14,
            border: '1px solid var(--border)',
            marginTop: 8
          }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>No dishes found</div>
            <p style={{ fontSize: 13.5, color: 'var(--text-2)', margin: '6px 0 16px 0' }}>
              {searchQuery ? `No menu items match "${searchQuery}".` : 'Try clearing filters to see more dishes.'}
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ minHeight: 40, padding: '0 16px' }}
              onClick={() => {
                setSearchQuery('');
                setVegOnly(false);
                setNonVegOnly(false);
                setBestsellerOnly(false);
              }}
            >
              Reset Filters
            </button>
          </div>
        ) : (
          groupedCategories.map(cat => {
            const isCollapsed = Boolean(collapsedCats[cat.id]);
            return (
              <section
                key={cat.id}
                id={`swiggy-cat-section-${cat.id}`}
                style={{
                  marginBottom: 20,
                  paddingTop: 4,
                  scrollMarginTop: 158
                }}
              >
                <button
                  type="button"
                  onClick={() => setCollapsedCats(prev => ({ ...prev, [cat.id]: !prev[cat.id] }))}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: 'none',
                    border: 'none',
                    borderBottom: '1px solid var(--border)',
                    padding: '10px 2px',
                    cursor: 'pointer',
                    textAlign: 'left'
                  }}
                >
                  <h2 style={{
                    fontSize: 16,
                    fontWeight: 700,
                    color: 'var(--text)',
                    margin: 0
                  }}>
                    {cat.name} <span style={{ color: 'var(--text-3)', fontWeight: 500, fontSize: 14 }}>({cat.items.length})</span>
                  </h2>
                  <span style={{ color: 'var(--text-3)', display: 'inline-flex', alignItems: 'center' }}>
                    {isCollapsed ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
                  </span>
                </button>

                {!isCollapsed && (
                  <div>
                    {cat.items.map(item => {
                      const isVeg = isVegetarianItem(item);
                      const isBestseller = Boolean(
                        item.isBestseller ||
                        item.bestseller ||
                        item.featured ||
                        item.recommended ||
                        item.isSpecial ||
                        (Array.isArray(restaurant?.manualBestsellerItemIds) && restaurant.manualBestsellerItemIds.includes(item.id)) ||
                        (restaurant?.autoDetectBestsellers !== false && Array.isArray(restaurant?.autoBestsellerItemIds) && restaurant.autoBestsellerItemIds.includes(item.id))
                      );
                      const matchingCartItems = cart.filter(c => (c.menuItemId || c.id) === item.id);
                      const totalItemQty = matchingCartItems.reduce((sum, c) => sum + c.qty, 0);
                      const isExpanded = Boolean(expandedDescriptions[item.id]);
                      const hasDesc = Boolean(item.description?.trim());
                      const isLongDesc = hasDesc && item.description.length > 80;
                      const hasModifiers = Boolean(item.modifierGroups && item.modifierGroups.length > 0);

                      const handleItemTap = () => {
                        if (hasModifiers) {
                          setActiveModifierItem(item);
                        } else {
                          addToCart(item);
                        }
                      };

                      const handleIncrement = () => {
                        if (hasModifiers) {
                          setActiveModifierItem(item);
                        } else if (matchingCartItems[0]) {
                          updateQty(matchingCartItems[0].id, matchingCartItems[0].qty + 1);
                        }
                      };

                      const handleDecrement = () => {
                        const target = matchingCartItems[matchingCartItems.length - 1];
                        if (target) {
                          updateQty(target.id, target.qty - 1);
                        }
                      };

                      return (
                        <div key={item.id} className="swiggy-dish-row">
                          {/* Left Details */}
                          <div style={{ flex: 1, minWidth: 0, paddingRight: 4 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                              <span className={isVeg ? 'food-badge-veg' : 'food-badge-nonveg'} />
                              {isBestseller && (
                                <span style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: 'var(--warning)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3
                                }}>
                                  <Star size={10} fill="currentColor" stroke="currentColor" /> Bestseller
                                </span>
                              )}
                            </div>

                            <div style={{
                              fontWeight: 600,
                              fontSize: 15.5,
                              color: 'var(--text)',
                              lineHeight: 1.3
                            }}>
                              {item.name}
                            </div>

                            <div style={{
                              marginTop: 4,
                              fontWeight: 700,
                              fontSize: 14.5,
                              color: 'var(--text)',
                              fontVariantNumeric: 'tabular-nums'
                            }}>
                              {hasModifiers && parseFloat(item.price) === 0 ? (
                                (() => {
                                  const allPrices = item.modifierGroups.flatMap(g => g.options?.map(o => o.priceAdd) || []).filter(p => p > 0);
                                  const minPrice = allPrices.length > 0 ? Math.min(...allPrices) : 0;
                                  return `From ${formatCurrency(minPrice, currency)}`;
                                })()
                              ) : (
                                formatCurrency(item.price, currency)
                              )}
                            </div>

                            {hasDesc && (
                              <div style={{
                                fontSize: 12.5,
                                color: 'var(--text-3)',
                                marginTop: 6,
                                lineHeight: 1.45
                              }}>
                                <span>
                                  {isLongDesc && !isExpanded
                                    ? `${item.description.slice(0, 80)}...`
                                    : item.description}
                                </span>
                                {isLongDesc && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedDescriptions(prev => ({ ...prev, [item.id]: !prev[item.id] }));
                                    }}
                                    style={{
                                      background: 'none',
                                      border: 'none',
                                      padding: '0 0 0 4px',
                                      color: 'var(--text-2)',
                                      fontWeight: 600,
                                      fontSize: 12,
                                      cursor: 'pointer'
                                    }}
                                  >
                                    {isExpanded ? 'less' : 'more'}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Right Photo + Touch Action Control */}
                          <div style={{
                            width: 112,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            flexShrink: 0,
                            position: 'relative',
                            paddingBottom: 18
                          }}>
                            {(item.imageUrl || item.image) ? (
                              <img
                                src={item.imageUrl || item.image}
                                alt={item.name}
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                  if (e.currentTarget.nextElementSibling) {
                                    e.currentTarget.nextElementSibling.style.display = 'flex';
                                  }
                                }}
                                style={{
                                  width: 112,
                                  height: 92,
                                  objectFit: 'cover',
                                  borderRadius: 12,
                                  border: '1px solid var(--border)'
                                }}
                              />
                            ) : null}

                            {(() => {
                              const visuals = getItemVisuals(item);
                              return (
                                <div
                                  className="dish-monogram-badge"
                                  data-palette={visuals.palette}
                                  style={{
                                    width: 112,
                                    height: 92,
                                    borderRadius: 12,
                                    background: visuals.bg,
                                    border: `1px solid ${visuals.border}`,
                                    display: (item.imageUrl || item.image) ? 'none' : 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center'
                                  }}
                                >
                                  <span
                                    className="dish-monogram-text"
                                    style={{
                                      color: visuals.color,
                                      fontSize: 24,
                                      fontWeight: 700,
                                      letterSpacing: '-0.02em',
                                      lineHeight: 1
                                    }}
                                  >
                                    {visuals.monogram}
                                  </span>
                                </div>
                              );
                            })()}

                            <div style={{
                              position: 'absolute',
                              bottom: 0,
                              left: '50%',
                              transform: 'translateX(-50%)',
                              zIndex: 10
                            }}>
                              {totalItemQty > 0 ? (
                                <div className="swiggy-stepper">
                                  <button
                                    type="button"
                                    aria-label="Decrease quantity"
                                    onClick={handleDecrement}
                                  >
                                    <Minus size={14} strokeWidth={2.5} />
                                  </button>
                                  <span style={{ fontSize: 14, fontWeight: 700, minWidth: 18, textAlign: 'center' }}>
                                    {totalItemQty}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label="Increase quantity"
                                    onClick={handleIncrement}
                                  >
                                    <Plus size={14} strokeWidth={2.5} />
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  id={`online-add-${item.id}`}
                                  className="swiggy-add-btn"
                                  onClick={handleItemTap}
                                >
                                  <Plus size={14} strokeWidth={2.5} /> Add
                                </button>
                              )}
                            </div>

                            {hasModifiers && (
                              <div style={{
                                fontSize: 10.5,
                                color: 'var(--text-3)',
                                marginTop: 14,
                                fontWeight: 500,
                                textAlign: 'center'
                              }}>
                                Customisable
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>

      {/* ── Category Quick-Jump Bottom Sheet ── */}
      {showMenuDrawer && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'var(--scrim)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center'
          }}
          onClick={() => setShowMenuDrawer(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 520,
              background: 'var(--surface)',
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              borderTop: '1px solid var(--border)',
              padding: '18px 16px max(20px, env(safe-area-inset-bottom, 20px))',
              maxHeight: '72vh',
              overflowY: 'auto'
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>
                Menu Categories
              </div>
              <button
                type="button"
                aria-label="Close categories"
                onClick={() => setShowMenuDrawer(false)}
                style={{
                  background: 'var(--surface-2)',
                  border: 'none',
                  borderRadius: '50%',
                  width: 36,
                  height: 36,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text)',
                  cursor: 'pointer'
                }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {categories.map(c => {
                const count = (c.items || []).filter(i => i.available !== false).length;
                if (count === 0) return null;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => scrollToCategory(c.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      minHeight: 44,
                      padding: '10px 14px',
                      borderRadius: 12,
                      border: '1px solid var(--border)',
                      background: 'var(--bg)',
                      color: 'var(--text)',
                      fontSize: 14,
                      fontWeight: 600,
                      cursor: 'pointer',
                      textAlign: 'left',
                      touchAction: 'manipulation'
                    }}
                  >
                    <span>{c.name}</span>
                    <span style={{ fontSize: 12.5, color: 'var(--text-3)', fontWeight: 600 }}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Docked Cart Checkout Bar */}
      {cart.length > 0 && step === 'menu' && (
        <div
          style={{
            position: 'fixed',
            bottom: 'max(14px, env(safe-area-inset-bottom, 14px))',
            left: 0,
            right: 0,
            padding: '0 16px',
            display: 'flex',
            justifyContent: 'center',
            pointerEvents: 'none',
            zIndex: 990
          }}
        >
          <button
            type="button"
            id="online-checkout-bar-btn"
            onClick={() => setStep('checkout')}
            style={{
              pointerEvents: 'auto',
              width: '100%',
              maxWidth: 648,
              background: 'var(--accent)',
              color: 'var(--on-accent)',
              padding: '0 18px',
              minHeight: 52,
              borderRadius: 14,
              border: 'none',
              boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: 14.5,
              touchAction: 'manipulation'
            }}
          >
            <span>{cartCount} {cartCount === 1 ? 'item' : 'items'} · {formatCurrency(subtotal, currency)}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Checkout <ArrowRight size={16} />
            </span>
          </button>
        </div>
      )}

      {/* Floating tracker pill when returning to menu while an order is active */}
      {activeOrderId && activeOrder && viewMode === 'menu' && (
        <div
          style={{
            position: 'fixed',
            bottom: cart.length > 0 ? 78 : 'max(16px, env(safe-area-inset-bottom, 16px))',
            left: 0,
            right: 0,
            padding: '0 16px',
            display: 'flex',
            justifyContent: 'center',
            pointerEvents: 'none',
            zIndex: 995
          }}
        >
          <button
            type="button"
            onClick={() => setViewMode('tracker')}
            style={{
              pointerEvents: 'auto',
              background: 'var(--surface)',
              color: 'var(--text)',
              border: '1px solid var(--border-strong)',
              padding: '0 18px',
              minHeight: 42,
              borderRadius: 999,
              boxShadow: '0 4px 16px rgba(0,0,0,0.16)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: 13,
              whiteSpace: 'nowrap',
              touchAction: 'manipulation'
            }}
          >
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)' }} />
            <span>Track Order ({activeOrder.status})</span>
          </button>
        </div>
      )}

      {activeModifierItem && (
        <ModifierModal
          item={activeModifierItem}
          currency={currency}
          onClose={() => setActiveModifierItem(null)}
          onConfirm={(selectedModifiers, flatPrice, qty = 1) => {
            addToCart(activeModifierItem, selectedModifiers, flatPrice ?? null, qty);
            setActiveModifierItem(null);
          }}
        />
      )}
    </div>
  );
}
