import { useState, useEffect, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useOrderStore } from '../../stores/orderStore';
import { useStaffStore } from '../../stores/staffStore';
import { useGiftCardStore } from '../../stores/giftCardStore';
import { useAuthStore } from '../../stores/authStore';
import { useSandboxStore } from '../../stores/sandboxStore';
import { formatCurrency } from '../../utils/formatCurrency';
import { X, Banknote, CreditCard, Smartphone, Split, Ticket, HeartHandshake, Tag, Check, Loader2, ChevronDown, Coins, Printer, Bike, MapPin, Phone, ChefHat, Delete } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { db, functions } from '../../firebase';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import { getTerminalAdapter, TERMINAL_PROVIDERS } from '../../services/terminal';

const METHODS = [
  { key: 'cash',     label: 'Cash',     icon: Banknote,    color: 'var(--color-label)' },
  { key: 'upi',      label: 'UPI',      icon: Smartphone,  color: 'var(--color-label)' },
  { key: 'card',     label: 'Card',     icon: CreditCard,  color: 'var(--color-label)' },
  { key: 'terminal', label: 'Terminal', icon: CreditCard,  color: 'var(--color-label)' },
  { key: 'split',    label: 'Split',    icon: Split,       color: 'var(--color-label)' },
];

const PAYMENT_COUNTS_KEY = 'kiwi_payment_method_counts';

function getSavedPaymentCounts() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(PAYMENT_COUNTS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function recordPaymentMethodUsage(method, splitLegs = []) {
  try {
    if (typeof localStorage === 'undefined') return;
    const counts = getSavedPaymentCounts();
    if (method === 'split' && Array.isArray(splitLegs) && splitLegs.length > 0) {
      splitLegs.forEach(leg => {
        if (leg?.method) counts[leg.method] = (counts[leg.method] || 0) + 1;
      });
    } else if (method && method !== 'split' && method !== 'khata') {
      counts[method] = (counts[method] || 0) + 1;
    }
    localStorage.setItem(PAYMENT_COUNTS_KEY, JSON.stringify(counts));
  } catch { /* ignore storage errors */ }
}

function getCurrencySymbol(currency) {
  const code = String(currency || 'INR').toUpperCase();
  const known = { INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: 'AED', SAR: 'SAR', QAR: 'QAR', OMR: 'OMR', KWD: 'KWD', BHD: 'BHD' };
  if (known[code]) return known[code];
  try {
    const parts = new Intl.NumberFormat(undefined, { style: 'currency', currency: code }).formatToParts(0);
    return parts.find(p => p.type === 'currency')?.value || code;
  } catch {
    return code;
  }
}

export default function PaymentModal({ total, currency, onConfirm, onClose, onOpenSplitManager, isExistingOrder = false, kitchenEnabled = true }) {
  const { t } = useTranslation();
  const { restaurant } = useAuthStore();
  const hasTerminal = Boolean(
    restaurant?.terminalConfig?.enabled &&
    restaurant?.terminalConfig?.provider &&
    restaurant.terminalConfig.provider !== 'manual'
  ) || Boolean(restaurant?.stripePublishableKey);
  const visibleMethods = useMemo(() => {
    const base = hasTerminal ? METHODS : METHODS.filter(m => m.key !== 'terminal');
    const counts = getSavedPaymentCounts();
    const defaultOrder = (currency === 'INR' || !currency)
      ? ['cash', 'upi', 'card', 'terminal', 'split']
      : ['cash', 'card', 'upi', 'terminal', 'split'];

    return [...base].sort((a, b) => {
      if (a.key === 'split') return 1;
      if (b.key === 'split') return -1;
      const diff = (counts[b.key] || 0) - (counts[a.key] || 0);
      if (diff !== 0) return diff;
      return defaultOrder.indexOf(a.key) - defaultOrder.indexOf(b.key);
    });
  }, [hasTerminal, currency]);
  const modalRef = useRef(null);
  const isMountedRef = useRef(true);
  const confirmSubmittingRef = useRef(false);
  const terminalTimersRef = useRef([]);
  const clearTerminalTimers = () => {
    terminalTimersRef.current.forEach(id => clearTimeout(id));
    terminalTimersRef.current = [];
  };
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearTerminalTimers();
    };
  }, []);
  const { 
    orderType, assignedRiderName, setRider,
    paymentMethod, setPaymentMethod, getSubtotal, getDiscountAmount, 
    discount, discountType, setDiscount,
    setSplitPayments, customer, redeemingPoints, setRedeemingPoints, 
    getPointsDiscountAmount, tipAmount, setTip,
    tableName, tokenNumber, upiRef, setUpiRef,
    setTerminalTx, getSettledTotal, getRemainingTotal,
    billPrinted, customerPhone, setCustomer, customerName, setCustomerProfile
  } = useOrderStore();
  const [shouldPrintReceipt, setShouldPrintReceipt] = useState(!billPrinted);
  const [sendToKitchen, setSendToKitchen] = useState(false);
  const [isCashPadOpen, setIsCashPadOpen] = useState(false);
  const [cashPadDraft, setCashPadDraft] = useState('');
  const [cashPadFresh, setCashPadFresh] = useState(true);

  useFocusTrap(modalRef, !isCashPadOpen);
  const rawStaff = useStaffStore(s => s.staff);
  const riderStaff = useMemo(() => {
    const list = rawStaff || [];
    return list.filter(s => ['delivery', 'rider', 'driver', 'waiter', 'server'].includes(s.role) || s.status === 'active');
  }, [rawStaff]);

  const [editingWaPhone, setEditingWaPhone] = useState(false);
  const [waPhoneInput, setWaPhoneInput] = useState('');
  const [editingDeliveryInfo, setEditingDeliveryInfo] = useState(false);
  const [delivPhone, setDelivPhone] = useState(() => customerPhone || customer?.phone || '');
  const [delivName, setDelivName] = useState(() => customerName || customer?.name || '');
  const [delivAddress, setDelivAddress] = useState(() => customer?.address || customer?.deliveryAddress || '');

  const syncInlineDelivery = (nextPhone, nextName, nextAddr) => {
    const cleanPhone = String(nextPhone || '').replace(/\D/g, '');
    const cleanName = String(nextName || '').trim();
    const cleanAddr = String(nextAddr || '').trim();
    setCustomer(cleanName || (cleanPhone ? 'Customer' : ''), cleanPhone);
    setCustomerProfile({
      ...(customer || {}),
      name: cleanName || customer?.name || (cleanPhone ? 'Customer' : ''),
      phone: cleanPhone,
      address: cleanAddr,
      points: customer?.points || 0
    });
  };

  const handleSaveWaPhone = () => {
    const clean = waPhoneInput.replace(/\D/g, '');
    if (clean.length < 8) {
      toast.error('Enter valid phone number (at least 8 digits)');
      return;
    }
    const name = customerName || customer?.name || 'Customer';
    setCustomer(name, clean);
    setCustomerProfile({ ...(customer || {}), name, phone: clean, points: customer?.points || 0 });
    setEditingWaPhone(false);
    setWaPhoneInput('');
    toast.success(`WhatsApp receipt attached to +${clean}`);
  };

  const openCashPad = () => {
    setCashPadDraft(String(cashTendered || ''));
    setCashPadFresh(true);
    setIsCashPadOpen(true);
  };

  const {
    giftCardCode, giftCardDeduction, applyGiftCard, removeGiftCard
  } = useGiftCardStore();

  const subtotal = getSubtotal();
  const discountAmt = getDiscountAmount();

  // Partial split checks handling
  const settledTotal = getSettledTotal ? getSettledTotal() : 0;
  const effectiveDue = settledTotal > 0 && getRemainingTotal ? getRemainingTotal(restaurant) : total;

  // Tip preset state
  const [tipPreset, setTipPreset] = useState('none'); // 'none' | '15' | '18' | '20' | 'custom'
  const [customTip, setCustomTip] = useState('');
  const [showTipSection, setShowTipSection] = useState(() => Boolean(tipAmount > 0));

  // Collapsible voucher drawer state
  const [isVoucherOpen, setIsVoucherOpen] = useState(() => Boolean(giftCardCode));

  // Simple discount drawer state
  const [showDiscountSection, setShowDiscountSection] = useState(false);
  const [discMode, setDiscMode] = useState(() => discountType || 'percent');
  const [discInput, setDiscInput] = useState(() => (discount > 0 ? String(discount) : ''));

  // Compute subtotal for tip base
  const tipBaseAmount = subtotal - getDiscountAmount() - getPointsDiscountAmount();
  const [cashTendered, setCashTendered] = useState(() => (effectiveDue > 0 ? effectiveDue.toString() : ''));
  const [loading, setLoading] = useState(false);

  // Ensure cashTendered defaults to effectiveDue when entering cash mode or amount changes,
  // and ensure paymentMethod never stays stuck at 'unpaid' when opening PaymentModal.
  useEffect(() => {
    const pm = String(paymentMethod || '').toLowerCase();
    const isValid = visibleMethods.some(m => m.key === pm) || pm === 'khata';
    if (!isValid) {
      setPaymentMethod('cash');
    }
  }, [paymentMethod, setPaymentMethod, visibleMethods]);

  const prevEffectiveDueRef = useRef(effectiveDue);
  useEffect(() => {
    const prevDue = prevEffectiveDueRef.current;
    prevEffectiveDueRef.current = effectiveDue;
    if (paymentMethod === 'cash') {
      setCashTendered(prev => {
        const numPrev = parseFloat(prev);
        if (!prev || numPrev <= 0 || Math.abs(numPrev - prevDue) < 0.01) {
          return effectiveDue > 0 ? effectiveDue.toString() : '';
        }
        return prev;
      });
    }
  }, [paymentMethod, effectiveDue]);

  // Smart quick cash options for 1-tap cashier checkout
  const quickCashOptions = useMemo(() => {
    const dueAmount = effectiveDue;
    if (dueAmount <= 0) return [];
    const exact = Math.round(dueAmount * 100) / 100;
    const result = [
      { amount: exact, label: 'Exact', change: 0 }
    ];

    const candidates = new Set();

    // 1. Next round step of 10, 20, 50 (for small bills < 100)
    if (dueAmount < 100) {
      const next10 = Math.ceil(dueAmount / 10) * 10;
      if (next10 > dueAmount) candidates.add(next10);
      const next20 = Math.ceil(dueAmount / 20) * 20;
      if (next20 > dueAmount) candidates.add(next20);
      const next50 = Math.ceil(dueAmount / 50) * 50;
      if (next50 > dueAmount) candidates.add(next50);
    }

    // 2. Next round step of 50 (if dueAmount < 500)
    if (dueAmount < 500) {
      const next50 = Math.ceil(dueAmount / 50) * 50;
      if (next50 > dueAmount) candidates.add(next50);
    }

    // 3. Next round step of 100
    const next100 = Math.ceil(dueAmount / 100) * 100;
    if (next100 > dueAmount) candidates.add(next100);

    // 4. Next round step of 500
    const next500 = Math.ceil(dueAmount / 500) * 500;
    if (next500 > dueAmount) candidates.add(next500);

    // 5. Next round step of 1000
    const next1000 = Math.ceil(dueAmount / 1000) * 1000;
    if (next1000 > dueAmount) candidates.add(next1000);

    // 6. Next round step of 2000 (INR or high cash)
    if (currency === 'INR' || dueAmount >= 500) {
      const next2000 = Math.ceil(dueAmount / 2000) * 2000;
      if (next2000 > dueAmount) candidates.add(next2000);
    }

    const sorted = Array.from(candidates).sort((a, b) => a - b);
    for (const amt of sorted) {
      if (result.length >= 4) break;
      const changeAmt = Math.round((amt - dueAmount) * 100) / 100;
      const isBanknote = [10, 20, 50, 100, 200, 500, 1000, 2000].includes(amt);
      result.push({
        amount: amt,
        label: isBanknote ? `${formatCurrency(amt, currency)} Note` : `Round`,
        change: changeAmt
      });
    }

    // Fallback if less than 4 options (e.g. large catering bills)
    let mul = 2;
    while (result.length < 4) {
      const nextVal = Math.ceil((dueAmount * mul) / 1000) * 1000;
      if (nextVal > dueAmount && !result.some(r => r.amount === nextVal)) {
        result.push({
          amount: nextVal,
          label: 'Round',
          change: Math.round((nextVal - dueAmount) * 100) / 100
        });
      }
      mul++;
      if (mul > 10) break;
    }

    return result;
  }, [currency, effectiveDue]);

  // Terminal Simulator states
  const [terminalStatus, setTerminalStatus] = useState(null); // null | 'connecting' | 'waiting' | 'processing' | 'success' | 'declined'
  const [terminalDeclineReason, setTerminalDeclineReason] = useState('Insufficient Funds');
  const [terminalSimDecline, setTerminalSimDecline] = useState(false);
  const [terminalInstantMode, setTerminalInstantMode] = useState(false);
  const [terminalIsSimulated, setTerminalIsSimulated] = useState(false);
  const [activeTerminalTxId, setActiveTerminalTxId] = useState(null);
  const activeTerminalAdapterRef = useRef(null);

  const [qrDataUrl, setQrDataUrl] = useState('');

  const buildUpiPaymentUrl = () => {
    if (restaurant?.upiConfig?.enabled === false) return '';
    const vpa = restaurant?.upiConfig?.vpa?.trim();
    if (!vpa) return '';
    const name = (restaurant?.upiConfig?.name || restaurant?.name || 'Merchant').trim();
    const noteBase = tableName ? `Table ${tableName}` : (tokenNumber ? `Token ${tokenNumber}` : 'POS Order');
    const sanitizedNote = noteBase.replace(/[^a-zA-Z0-9]/g, '_');
    const upiCurrency = (!currency || currency === '₹' || currency === 'INR') ? 'INR' : currency;
    const amount = Math.max(0, Number(effectiveDue) || 0).toFixed(2);
    return `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(name)}&am=${amount}&cu=${encodeURIComponent(upiCurrency)}&tn=${sanitizedNote}`;
  };

  // Generate UPI QR Code URL dynamically (only when merchant VPA is configured)
  useEffect(() => {
    if (paymentMethod === 'upi') {
      const upiUrl = buildUpiPaymentUrl();
      if (!upiUrl) {
        setQrDataUrl('');
        return;
      }

      QRCode.toDataURL(upiUrl, { width: 220, margin: 1, color: { dark: '#1f2937', light: '#ffffff' } })
        .then(url => setQrDataUrl(url))
        .catch(err => {
          console.error('[QR Generation Error]', err);
          // Fallback to QRServer API
          setQrDataUrl(`https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(upiUrl)}`);
        });
    }
  }, [paymentMethod, restaurant, effectiveDue, currency, tableName, tokenNumber]);

  // Gift Card states
  const [gcInput, setGcInput] = useState('');
  const [verifyingGc, setVerifyingGc] = useState(false);

  // Split billing states
  const [splitMode, setSplitMode] = useState(() => {
    try {
      const saved = localStorage.getItem('kiwi_pos_last_split_mode');
      if (saved === 'equal' || saved === 'mixed') return saved;
    } catch { /* ignore storage errors */ }
    return orderType !== 'dine-in' ? 'mixed' : 'equal';
  }); // 'equal' | 'mixed'
  const handleSelectSplitMode = (mode) => {
    setSplitMode(mode);
    try {
      localStorage.setItem('kiwi_pos_last_split_mode', mode);
    } catch { /* ignore storage errors */ }
  };
  const [numGuests, setNumGuests] = useState(2);
  const [guestSplits, setGuestSplits] = useState([]);
  
  const [mixedPayments, setMixedPayments] = useState([]);
  const [nextAmount, setNextAmount] = useState('');
  const [nextMethod, setNextMethod] = useState('cash');

  const [prevPaymentMethod, setPrevPaymentMethod] = useState(paymentMethod);
  if (paymentMethod !== prevPaymentMethod) {
    setPrevPaymentMethod(paymentMethod);
    setCashTendered('');
  }

  const [prevSplitParams, setPrevSplitParams] = useState({ numGuests, effectiveDue, paymentMethod, splitMode });
  if (
    prevSplitParams.numGuests !== numGuests ||
    prevSplitParams.effectiveDue !== effectiveDue ||
    prevSplitParams.paymentMethod !== paymentMethod ||
    prevSplitParams.splitMode !== splitMode
  ) {
    setPrevSplitParams({ numGuests, effectiveDue, paymentMethod, splitMode });
    if (paymentMethod === 'split' && splitMode === 'equal') {
      const splitAmt = Math.round((effectiveDue / numGuests) * 100) / 100;
      const splits = Array.from({ length: numGuests }).map((_, idx) => {
        const amt = idx === numGuests - 1 ? effectiveDue - splitAmt * (numGuests - 1) : splitAmt;
        const existing = guestSplits[idx];
        return {
          id: idx + 1,
          amount: Math.round(amt * 100) / 100,
          method: existing?.method || 'cash',
          paid: existing?.paid || false
        };
      });
      setGuestSplits(splits);
    }
  }

  const [prevMixedParams, setPrevMixedParams] = useState({ mixedPayments, effectiveDue, paymentMethod, splitMode });
  if (
    prevMixedParams.mixedPayments !== mixedPayments ||
    prevMixedParams.effectiveDue !== effectiveDue ||
    prevMixedParams.paymentMethod !== paymentMethod ||
    prevMixedParams.splitMode !== splitMode
  ) {
    setPrevMixedParams({ mixedPayments, effectiveDue, paymentMethod, splitMode });
    if (paymentMethod === 'split' && splitMode === 'mixed') {
      const totalPaid = mixedPayments.reduce((sum, p) => sum + p.amount, 0);
      const remaining = Math.max(0, effectiveDue - totalPaid);
      if (remaining > 0) {
        setNextAmount(remaining.toFixed(2));
      } else {
        setNextAmount('');
      }
    }
  }

  const change = paymentMethod === 'cash' && cashTendered
    ? parseFloat(cashTendered) - effectiveDue
    : null;

  const addMixedPayment = (methodOverride) => {
    const methodToAdd = methodOverride || nextMethod;
    const amt = parseFloat(nextAmount);
    const totalPaid = mixedPayments.reduce((sum, p) => sum + p.amount, 0);
    const remaining = Math.max(0, effectiveDue - totalPaid);
    
    if (!amt || amt <= 0 || remaining <= 0) return;
    const addedAmount = Math.round(Math.min(amt, remaining) * 100) / 100;
    const newRemaining = Math.max(0, Math.round((remaining - addedAmount) * 100) / 100);
    
    setMixedPayments(prev => [...prev, { method: methodToAdd, amount: addedAmount }]);
    setNextAmount('');
    if (newRemaining > 0) {
      setNextMethod(methodToAdd === 'cash' ? 'upi' : 'cash');
    }
  };

  const removeMixedPayment = (idx) => {
    setMixedPayments(prev => prev.filter((_, i) => i !== idx));
  };

  // Confirm validations
  const totalPaidMixed = mixedPayments.reduce((sum, p) => sum + p.amount, 0);
  const remainingMixed = Math.max(0, effectiveDue - totalPaidMixed);

  const allEqualPaid = splitMode === 'equal' && guestSplits.every(g => g.paid);
  const allMixedPaid = splitMode === 'mixed' && (totalPaidMixed >= effectiveDue - 0.01);
  const splitPaid = paymentMethod === 'split' && (allEqualPaid || allMixedPaid);

  const canConfirm = paymentMethod !== 'split'
    ? (!loading && (paymentMethod !== 'cash' || !cashTendered || parseFloat(cashTendered) >= effectiveDue - 0.01) && (paymentMethod !== 'khata' || Boolean(customer?.phone || customerPhone)))
    : (!loading && splitPaid);

  const handleVerifyGiftCard = async () => {
    if (!gcInput.trim()) return;
    if (useSandboxStore.getState().enabled || restaurant?.localStorageOnly) {
      toast.error('Gift card verification is disabled in Sandbox / Offline-only mode');
      return;
    }
    setVerifyingGc(true);
    try {
      const code = gcInput.trim().toUpperCase();
      const docRef = doc(db, 'restaurants', restaurant.id, 'gift_cards', code);
      const snap = await getDoc(docRef);
      
      if (snap.exists()) {
        const card = snap.data();
        const now = new Date();
        const expiry = card.expiresAt ? (card.expiresAt.toDate ? card.expiresAt.toDate() : new Date(card.expiresAt)) : null;
        
        if (card.status !== 'active' || card.balance <= 0) {
          toast.error('This gift card has already been redeemed or is inactive');
        } else if (expiry && expiry < now) {
          toast.error('This gift card has expired');
        } else {
          applyGiftCard(code, card.balance, restaurant);
          toast.success(`Applied Gift Card! balance: ${formatCurrency(card.balance, currency)}`);
          setGcInput('');
        }
      } else {
        toast.error('Invalid Gift Card code');
      }
    } catch (e) {
      toast.error('Verification failed: ' + e.message);
    } finally {
      setVerifyingGc(false);
    }
  };

  const startTerminalSimulation = () => {
    clearTerminalTimers();
    setTerminalStatus('connecting');

    const configuredProvider = restaurant?.terminalConfig?.provider;
    const stripeKey = restaurant?.stripePublishableKey;
    const readerId = restaurant?.stripeReaderId;
    const useStripeSdk = configuredProvider === 'stripe' || (!configuredProvider && stripeKey && readerId);

    if (useStripeSdk && stripeKey && readerId) {
      toast.success('Initializing Stripe Terminal SDK...');
      
      const loadStripeSDK = () => {
        return new Promise((resolve, reject) => {
          if (window.StripeTerminal) {
            resolve(window.StripeTerminal);
            return;
          }
          const script = document.createElement('script');
          script.src = 'https://js.stripe.com/v3/terminal-v1.js';
          script.onload = () => resolve(window.StripeTerminal);
          script.onerror = () => reject(new Error('Failed to load Stripe SDK script'));
          document.head.appendChild(script);
        });
      };

      loadStripeSDK()
        .then((StripeTerminal) => {
          try {
            // Token provider retrieves a real Stripe ConnectionToken from the backend Firebase Function
            // See: https://stripe.com/docs/terminal/fleet/sdk-basics#connection-tokens
            const tokenProvider = async () => {
              if (functions && restaurant?.id) {
                try {
                  const createTokenFn = httpsCallable(functions, 'createTerminalConnectionToken');
                  const result = await createTokenFn({ restaurantId: restaurant.id });
                  if (result?.data?.secret) {
                    return result.data.secret;
                  }
                } catch (fnErr) {
                  console.error('[Stripe Terminal] Failed calling createTerminalConnectionToken callable:', fnErr);
                  throw new Error(`Stripe ConnectionToken backend error: ${fnErr.message}`);
                }
              }
              if (restaurant?.terminalConfig?.connectionToken) {
                return restaurant.terminalConfig.connectionToken;
              }
              throw new Error('Stripe ConnectionToken could not be retrieved from backend. Ensure cloud functions are deployed.');
            };

            StripeTerminal.create({
              onConnectionStatusChange: (status) => {
                if (import.meta.env.DEV) console.info('[Stripe] ConnectionStatus:', status.status);
              },
              onPaymentStatusChange: (status) => {
                if (import.meta.env.DEV) console.info('[Stripe] PaymentStatus:', status.status);
              },
              onFetchConnectionToken: tokenProvider
            });

            toast.success(`Connected to Stripe Reader: ${readerId}`);
            setTerminalIsSimulated(Boolean(restaurant?.terminalConfig?.demoMode));
            setTerminalStatus('waiting');
            if (terminalInstantMode && restaurant?.terminalConfig?.demoMode) {
              const tId = setTimeout(() => {
                if (isMountedRef.current) processTerminalTap();
              }, 800);
              terminalTimersRef.current.push(tId);
            }
          } catch (err) {
            console.error('[Stripe SDK Connect Error]', err);
            setTerminalStatus('declined');
            setTerminalDeclineReason(err.message);
          }
        })
        .catch(err => {
          console.error('[Stripe SDK Load Error]', err);
          setTerminalStatus('declined');
          setTerminalDeclineReason('Failed to load payment reader drivers.');
        });
      return;
    }

    const adapter = getTerminalAdapter(restaurant?.terminalConfig);
    activeTerminalAdapterRef.current = adapter;
    const isSimulatedProvider = (restaurant?.terminalConfig?.provider || 'simulator') === 'simulator' || Boolean(restaurant?.terminalConfig?.demoMode);
    setTerminalIsSimulated(isSimulatedProvider);
    const delay = terminalInstantMode ? 200 : 1200;
    const initTimer = setTimeout(async () => {
      if (!isMountedRef.current) return;
      let initRes = null;
      try {
        initRes = await adapter.initiatePayment({
          amount: effectiveDue,
          currency,
          orderId: `pos_${Date.now()}`,
          tokenNumber
        });
      } catch (err) {
        if (!isMountedRef.current) return;
        const msg = err?.message || 'Terminal payment initiation failed';
        console.warn('[Terminal Push Notice]', msg);
        setTerminalDeclineReason(msg);
        setTerminalStatus('declined');
        toast.error(`Terminal Error: ${msg}`);
        return;
      }
      if (!isMountedRef.current) return;
      if (initRes?.transactionId) {
        setActiveTerminalTxId(initRes.transactionId);
      }
      if (initRes?.status === 'DECLINED' || initRes?.success === false) {
        const msg = initRes?.errorMessage || 'Transaction declined by terminal';
        setTerminalDeclineReason(msg);
        setTerminalStatus('declined');
        toast.error(`Terminal Declined: ${msg}`);
        return;
      }
      if (initRes?.status === 'APPROVED') {
        setTerminalTx({
          provider: initRes.provider || restaurant?.terminalConfig?.provider || 'terminal',
          terminalId: initRes.terminalId || restaurant?.terminalConfig?.terminalId || 'COUNTER-01',
          transactionId: initRes.transactionId || null,
          rrn: initRes.rrn || null,
          authCode: initRes.authCode || null,
          cardBrand: initRes.cardBrand || null,
          last4: initRes.last4 || null,
          paymentMethodUsed: initRes.paymentMethodUsed || 'card',
          status: 'APPROVED',
          timestamp: new Date().toISOString()
        });
        setTerminalStatus('success');
        toast.success('Terminal Payment Approved!');
        const confirmTimer = setTimeout(async () => {
          if (!isMountedRef.current) return;
          setSplitPayments([]);
          setTerminalStatus(null);
          await onConfirm({ shouldPrintReceipt, sendToKitchen: isExistingOrder ? true : sendToKitchen });
        }, 800);
        terminalTimersRef.current.push(confirmTimer);
        return;
      }

      const simMode = Boolean(isSimulatedProvider || initRes?.isSimulated);
      setTerminalIsSimulated(simMode);
      setTerminalStatus('waiting');
      if (simMode && terminalInstantMode) {
        const tapTimer = setTimeout(() => {
          if (isMountedRef.current) processTerminalTap();
        }, 600);
        terminalTimersRef.current.push(tapTimer);
      } else if (!simMode && initRes?.transactionId && typeof adapter.checkStatus === 'function') {
        // Real terminal: poll adapter.checkStatus() instead of allowing fake approval
        const pollInterval = setInterval(async () => {
          if (!isMountedRef.current) {
            clearInterval(pollInterval);
            return;
          }
          try {
            const st = await adapter.checkStatus(initRes.transactionId);
            if (!isMountedRef.current) {
              clearInterval(pollInterval);
              return;
            }
            if (st?.status === 'APPROVED') {
              clearInterval(pollInterval);
              setTerminalTx({
                provider: st.provider || restaurant?.terminalConfig?.provider || 'terminal',
                terminalId: initRes.terminalId || restaurant?.terminalConfig?.terminalId || 'COUNTER-01',
                transactionId: initRes.transactionId,
                rrn: st.rrn || null,
                authCode: st.authCode || null,
                paymentMethodUsed: st.paymentMethodUsed || 'card',
                status: 'APPROVED',
                timestamp: new Date().toISOString()
              });
              setTerminalStatus('success');
              toast.success('Terminal Payment Approved!');
              const confirmTimer = setTimeout(async () => {
                if (!isMountedRef.current) return;
                setSplitPayments([]);
                setTerminalStatus(null);
                await onConfirm({ shouldPrintReceipt, sendToKitchen: isExistingOrder ? true : sendToKitchen });
              }, 800);
              terminalTimersRef.current.push(confirmTimer);
            } else if (st?.status === 'DECLINED' || st?.status === 'CANCELLED') {
              clearInterval(pollInterval);
              setTerminalDeclineReason(st.errorMessage || 'Transaction declined or cancelled on terminal');
              setTerminalStatus('declined');
            }
          } catch {}
        }, 2500);
        terminalTimersRef.current.push(pollInterval);
      }
    }, delay);
    terminalTimersRef.current.push(initTimer);
  };

  const processTerminalPayment = (methodUsed = 'card') => {
    setTerminalStatus('processing');
    const delay = terminalInstantMode ? 300 : 1500;

    const procTimer = setTimeout(() => {
      if (!isMountedRef.current) return;
      if (terminalSimDecline) {
        setTerminalStatus('declined');
        toast.error(`Terminal Payment Declined: ${terminalDeclineReason}`);
      } else {
        const rrn = Math.floor(100000000000 + Math.random() * 900000000000).toString();
        const authCode = `A${Math.floor(100000 + Math.random() * 900000)}`;
        const providerName = restaurant?.terminalConfig?.provider || (restaurant?.stripePublishableKey ? 'stripe' : 'simulator');
        const termId = restaurant?.terminalConfig?.terminalId || 'COUNTER-01';

        setTerminalTx({
          provider: providerName,
          terminalId: termId,
          rrn,
          authCode,
          paymentMethodUsed: methodUsed,
          status: 'APPROVED',
          timestamp: new Date().toISOString()
        });

        setTerminalStatus('success');
        toast.success(`Terminal ${methodUsed === 'upi' ? 'UPI' : 'Card'} Payment Approved!`);
        const confirmTimer = setTimeout(async () => {
          if (!isMountedRef.current) return;
          setSplitPayments([]);
          setTerminalStatus(null);
          await onConfirm({ shouldPrintReceipt, sendToKitchen: isExistingOrder ? true : sendToKitchen });
        }, 1000);
        terminalTimersRef.current.push(confirmTimer);
      }
    }, delay);
    terminalTimersRef.current.push(procTimer);
  };

  const processTerminalTap = () => processTerminalPayment('card');

  const handleConfirm = async () => {
    if (confirmSubmittingRef.current || loading) return;
    if (!canConfirm) {
      if (paymentMethod === 'split') {
        toast.error('Full amount must be paid across splits before confirming.');
      } else if (paymentMethod === 'cash' && cashTendered && parseFloat(cashTendered) < effectiveDue - 0.01) {
        toast.error('Cash tendered is less than the total payable.');
      }
      return;
    }

    if (paymentMethod === 'split') {
      const finalSplits = splitMode === 'equal'
        ? guestSplits.map(g => ({ method: g.method, amount: g.amount }))
        : mixedPayments;
      const splitTotal = finalSplits.reduce((s, p) => s + (p.amount || 0), 0);
      if (splitTotal < effectiveDue - 0.01) {
        toast.error(`Split amount (${formatCurrency(splitTotal, currency)}) is less than total (${formatCurrency(effectiveDue, currency)})`);
        return;
      }
      if (splitMode === 'equal' && !guestSplits.every(g => g.paid)) {
        toast.error('All guest splits must be marked as paid before confirming.');
        return;
      }
      setSplitPayments(finalSplits);
    } else {
      setSplitPayments([]); // Clear if single payment
    }

    confirmSubmittingRef.current = true;
    setLoading(true);

    if (paymentMethod === 'terminal') {
      confirmSubmittingRef.current = false;
      setLoading(false);
      startTerminalSimulation();
      return;
    }

    try {
      const splitLegs = paymentMethod === 'split'
        ? (splitMode === 'equal' ? guestSplits.map(g => ({ method: g.method, amount: g.amount })) : mixedPayments)
        : [];
      recordPaymentMethodUsage(paymentMethod, splitLegs);
      await onConfirm({ shouldPrintReceipt, sendToKitchen: isExistingOrder ? true : sendToKitchen });
    } finally {
      confirmSubmittingRef.current = false;
      setLoading(false);
    }
  };

  // Fast keyboard confirm: pressing Enter confirms settlement when valid (skip inside voucher/phone/split-item inputs)
  useEffect(() => {
    if (terminalStatus) return;
    const handleKeyDown = (e) => {
      if (e.key !== 'Enter') return;
      const targetId = e.target?.id || '';
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'textarea' || tag === 'select' || ['gift-card-code-input', 'split-next-amount', 'delivery-phone-input', 'delivery-name-input', 'delivery-address-input'].includes(targetId)) return;
      if (canConfirm && !loading) {
        e.preventDefault();
        handleConfirm();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  if (terminalStatus) {
    return (
      <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
        <div className="modal animate-slide-up" ref={modalRef} style={{ maxWidth: 500, width: 'min(500px, 92vw)', overflow: 'hidden' }}>
          <div style={{
            background: 'var(--color-bg-secondary)',
            borderRadius: 'var(--radius-xl)',
            padding: 'var(--space-6)',
            textAlign: 'center',
            minHeight: '380px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            position: 'relative'
          }}>
            {/* Terminal Top Bar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--color-separator)', paddingBottom: 'var(--space-2)' }}>
              <div style={{ fontSize: '10px', color: 'var(--color-label-secondary)', fontWeight: 'var(--weight-bold)', letterSpacing: '1px' }}>
                {((TERMINAL_PROVIDERS.find(p => p.id === (restaurant?.terminalConfig?.provider || 'simulator'))?.name) || 'TERMINAL').toUpperCase()}
              </div>
              <button 
                type="button" 
                className="btn btn-secondary" 
                onClick={() => {
                  clearTerminalTimers();
                  if (activeTerminalTxId && activeTerminalAdapterRef.current?.cancelPayment) {
                    activeTerminalAdapterRef.current.cancelPayment(activeTerminalTxId).catch(() => {});
                  }
                  setActiveTerminalTxId(null);
                  setTerminalStatus(null);
                }}
                style={{ padding: '2px 8px', height: '24px', fontSize: '11px' }}
              >
                Cancel
              </button>
            </div>

            {/* Screen Box */}
            <div style={{
              background: '#111827',
              color: '#34D399',
              fontFamily: 'monospace',
              padding: 'var(--space-4)',
              borderRadius: 'var(--radius-md)',
              margin: 'var(--space-4) 0',
              textAlign: 'left',
              boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.6)',
              border: '2px solid #374151',
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              minHeight: '140px'
            }}>
              {terminalStatus === 'connecting' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div>&gt; INITIALIZING API...</div>
                  <div style={{ color: '#FBBF24' }}>&gt; CONNECTING READER OVER LAN...</div>
                  <div className="blink" style={{ color: '#60A5FA' }}>[ CONNECTING... ]</div>
                </div>
              )}
              {terminalStatus === 'waiting' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center', textAlign: 'center' }}>
                  {terminalIsSimulated && (
                    <span style={{ fontSize: '10px', background: 'rgba(245, 158, 11, 0.2)', color: '#fbbf24', padding: '2px 8px', borderRadius: '4px', fontWeight: 700, letterSpacing: '0.5px' }}>
                      DEMO / SIMULATION MODE (TESTING ONLY)
                    </span>
                  )}
                  <div style={{ color: '#38BDF8', fontSize: 13, fontWeight: 'bold' }}>AMOUNT: {formatCurrency(effectiveDue, currency)}</div>
                  <div className="blink" style={{ color: '#34D399', margin: '8px 0', fontSize: 14, fontWeight: 'bold' }}>TAP / INSERT CARD OR SCAN UPI</div>
                  {terminalIsSimulated ? (
                    <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                      <button 
                        type="button" 
                        className="btn btn-success btn-sm"
                        onClick={() => processTerminalPayment('card')}
                      >
                        Simulate Card Tap
                      </button>
                      <button 
                        type="button" 
                        className="btn btn-primary btn-sm"
                        onClick={() => processTerminalPayment('upi')}
                      >
                        Simulate UPI Scan
                      </button>
                    </div>
                  ) : (
                    <div style={{ color: '#9CA3AF', fontSize: 11, marginTop: 6 }}>
                      Waiting for confirmation from terminal...
                    </div>
                  )}
                </div>
              )}
              {terminalStatus === 'processing' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div>&gt; CARD DETECTED. READING CHIP...</div>
                  <div>&gt; SENDING AUTH REQUEST...</div>
                  <div className="blink" style={{ color: '#FBBF24' }}>[ PROCESSING... ]</div>
                </div>
              )}
              {terminalStatus === 'success' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center', textAlign: 'center' }}>
                  <div style={{ color: '#34D399', fontSize: 32, fontWeight: 700 }}>✓</div>
                  <div style={{ color: '#34D399', fontWeight: 'bold', fontSize: 14 }}>TRANSACTION APPROVED</div>
                  <div style={{ color: '#9CA3AF', fontSize: 10 }}>PRINTING RECEIPT...</div>
                </div>
              )}
              {terminalStatus === 'declined' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center', textAlign: 'center' }}>
                  <div style={{ color: '#F87171', fontSize: 32, fontWeight: 700 }}>✕</div>
                  <div style={{ color: '#F87171', fontWeight: 'bold', fontSize: 14 }}>PAYMENT DECLINED</div>
                  <div style={{ color: '#E5E7EB', fontSize: 11 }}>Reason: {terminalDeclineReason}</div>
                  <button 
                    type="button" 
                    className="btn btn-primary btn-xs" 
                    onClick={startTerminalSimulation}
                    style={{ marginTop: 8, padding: '4px 12px' }}
                  >
                    Try Again
                  </button>
                </div>
              )}
            </div>

            {/* Sim Control panel (only shown for simulator / explicit demoMode terminals) */}
            {terminalIsSimulated && (
            <div style={{
              background: 'var(--color-bg-tertiary)',
              padding: '10px var(--space-3)',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--color-separator)',
              fontSize: '11px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              textAlign: 'left'
            }}>
              <div style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-label-secondary)', marginBottom: 2 }}>
                SIMULATION CONTROLS
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Instant Approval Mode:</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input 
                    type="checkbox" 
                    checked={terminalInstantMode} 
                    onChange={e => setTerminalInstantMode(e.target.checked)} 
                    style={{ cursor: 'pointer', width: 16, height: 16 }}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Force Decline Transaction:</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
                  <input 
                    type="checkbox" 
                    checked={terminalSimDecline} 
                    onChange={e => setTerminalSimDecline(e.target.checked)}
                    style={{ cursor: 'pointer', width: 16, height: 16 }}
                  />
                </label>
              </div>
              {terminalSimDecline && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                  <span>Decline Reason:</span>
                  <select 
                    className="form-select"
                    value={terminalDeclineReason}
                    onChange={e => setTerminalDeclineReason(e.target.value)}
                    style={{ padding: '2px 4px', fontSize: 11, borderRadius: 'var(--radius-xs)', height: 24, border: '1px solid var(--color-separator)' }}
                  >
                    <option value="Insufficient Funds">Insufficient Funds</option>
                    <option value="Card Expired">Card Expired</option>
                    <option value="Incorrect PIN">Incorrect PIN</option>
                    <option value="Network Timeout">Network Timeout</option>
                  </select>
                </div>
              )}
            </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const formatCleanAmount = (amt) => String(formatCurrency(amt, currency) || '').replace(/\.00$/, '');

  return (
    <div className="modal-overlay payment-modal-overlay" onClick={e => e.target === e.currentTarget && onClose()} style={{ backdropFilter: 'blur(8px)', background: 'rgba(0, 0, 0, 0.68)' }}>
      <div className="modal animate-slide-up payment-modal-mobile" style={{ maxWidth: 560, width: 'min(560px, 95vw)', height: 'auto', maxHeight: '94dvh', borderRadius: 22, overflow: 'hidden', border: 'none', boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.55)', display: 'flex', flexDirection: 'column' }}>
        {/* Unified Calm Header + Hero Amount */}
        <div style={{ padding: '12px 18px 4px', flexShrink: 0, position: 'relative' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{
              fontSize: 12,
              fontWeight: 700,
              color: 'var(--color-label-secondary)',
              background: 'var(--color-bg-secondary)',
              padding: '5px 12px',
              borderRadius: 999,
              border: 'none'
            }}>
              {orderType === 'delivery'
                ? `Delivery · ${customerName || customer?.name || 'Customer'}`
                : (tableName ? `Table ${tableName}` : (tokenNumber ? `Token #${tokenNumber}` : 'Counter Checkout'))}
            </span>
            <button
              type="button"
              className="modal-close-touch"
              onClick={onClose}
              id="payment-modal-close"
              title="Close payment modal"
              aria-label="Close payment modal"
            >
              <X size={20} strokeWidth={2.4} />
            </button>
          </div>

          <div style={{ textAlign: 'center', padding: '0 0 2px' }}>
            <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 2 }}>
              {t('amountDue', { defaultValue: 'Amount Due' })}
            </div>

            {settledTotal > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>Bill: {formatCleanAmount(total)}</span>
                  <span>·</span>
                  <span style={{ color: '#10b981', fontWeight: 700 }}>Paid: {formatCleanAmount(settledTotal)}</span>
                </div>
                <div style={{
                  fontSize: 'clamp(28px, 6.5vw, 36px)',
                  fontWeight: 900,
                  letterSpacing: '-0.03em',
                  color: 'var(--color-label)',
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.08
                }}>
                  {formatCleanAmount(effectiveDue)}
                </div>
              </div>
            ) : (
              <div style={{
                fontSize: 'clamp(28px, 6.5vw, 36px)',
                fontWeight: 900,
                letterSpacing: '-0.03em',
                color: 'var(--color-label)',
                fontVariantNumeric: 'tabular-nums',
                lineHeight: 1.08
              }}>
                {formatCleanAmount(total)}
              </div>
            )}

            {(discountAmt > 0 || getPointsDiscountAmount() > 0 || giftCardDeduction > 0 || tipAmount > 0) && (
              <div style={{
                marginTop: 8,
                fontSize: 11,
                color: 'var(--color-label-secondary)',
                display: 'flex',
                justifyContent: 'center',
                gap: 8,
                flexWrap: 'wrap'
              }}>
                <span>Subtotal {formatCleanAmount(subtotal)}</span>
                {discountAmt > 0 && <span style={{ color: '#10b981', fontWeight: 700 }}>· Disc -{formatCleanAmount(discountAmt)}</span>}
                {getPointsDiscountAmount() > 0 && <span style={{ color: '#f59e0b', fontWeight: 700 }}>· Points -{formatCleanAmount(getPointsDiscountAmount())}</span>}
                {tipAmount > 0 && <span style={{ color: '#38bdf8', fontWeight: 700 }}>· Tip +{formatCleanAmount(tipAmount)}</span>}
                {giftCardDeduction > 0 && <span style={{ color: '#a78bfa', fontWeight: 700 }}>· Card -{formatCleanAmount(giftCardDeduction)}</span>}
              </div>
            )}
          </div>
        </div>

        <div className="modal-body" style={{ flex: 1, overflowY: 'auto', padding: '8px 18px 10px', display: 'flex', flexDirection: 'column', gap: 10 }}>

          {/* Delivery Dispatch Card (Clean header + 2 equal 40px touch controls; inputs expand on tap) */}
          {orderType === 'delivery' && (
            <div
              className="payment-delivery-dispatch-card"
              style={{
                padding: '10px 12px',
                borderRadius: 12,
                background: 'rgba(245, 158, 11, 0.08)',
                border: '1px solid rgba(245, 158, 11, 0.25)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                textAlign: 'left',
                flexShrink: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <Bike size={15} color="#f59e0b" />
                  <span style={{ fontSize: 11.5, fontWeight: 800, color: '#f59e0b', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                    Delivery Dispatch
                  </span>
                </div>
                {(delivPhone || customerPhone || customer?.phone || delivName || customerName) && !editingDeliveryInfo && (
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--color-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {(delivName || customerName) ? `${delivName || customerName} · ` : ''}{delivPhone || customerPhone || customer?.phone}
                  </span>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div style={{
                  height: 40,
                  borderRadius: 10,
                  border: '1px solid var(--color-separator)',
                  background: 'var(--color-bg-elevated)',
                  padding: '0 10px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  minWidth: 0,
                }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Assign Rider:
                  </span>
                  <select
                    value={assignedRiderName || ''}
                    onChange={(e) => setRider(e.target.value)}
                    aria-label="Assign Delivery Rider"
                    className="payment-rider-select"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      height: '100%',
                      fontSize: 12,
                      fontWeight: 700,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--color-label)',
                      padding: 0,
                      outline: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    <option value="">Unassigned</option>
                    {riderStaff.map(s => (
                      <option key={s.id || s.name} value={s.name}>{s.name} (In-House)</option>
                    ))}
                    <option value="Dunzo">Dunzo Delivery</option>
                    <option value="Porter">Porter</option>
                    <option value="Shadowfax">Shadowfax</option>
                    <option value="Own Fleet">Own Fleet / Self Delivery</option>
                  </select>
                </div>

                <button
                  type="button"
                  id="payment-delivery-edit-toggle"
                  onClick={() => setEditingDeliveryInfo(v => !v)}
                  style={{
                    height: 40,
                    padding: '0 12px',
                    borderRadius: 10,
                    background: editingDeliveryInfo
                      ? 'rgba(245, 158, 11, 0.2)'
                      : ((delivPhone || delivAddress) ? 'rgba(16, 185, 129, 0.12)' : 'rgba(255, 255, 255, 0.06)'),
                    border: editingDeliveryInfo
                      ? '1px solid rgba(245, 158, 11, 0.45)'
                      : ((delivPhone || delivAddress) ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(245, 158, 11, 0.35)'),
                    color: editingDeliveryInfo
                      ? '#fbbf24'
                      : ((delivPhone || delivAddress) ? '#34d399' : '#fbbf24'),
                    fontSize: 12,
                    fontWeight: 750,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    whiteSpace: 'nowrap',
                    touchAction: 'manipulation',
                  }}
                >
                  <Phone size={13} />
                  <span>{editingDeliveryInfo ? 'Done' : ((delivPhone || delivAddress) ? 'Edit Customer' : '+ Customer / Address')}</span>
                </button>
              </div>

              {editingDeliveryInfo ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <input
                      id="delivery-phone-input"
                      type="tel"
                      className="form-input"
                      placeholder="Mobile # (optional)"
                      value={delivPhone}
                      onChange={e => {
                        const val = e.target.value;
                        setDelivPhone(val);
                        syncInlineDelivery(val, delivName, delivAddress);
                      }}
                      style={{ height: 36, fontSize: 12, padding: '0 10px', borderRadius: 8 }}
                    />
                    <input
                      id="delivery-name-input"
                      type="text"
                      className="form-input"
                      placeholder="Name (optional)"
                      value={delivName}
                      onChange={e => {
                        const val = e.target.value;
                        setDelivName(val);
                        syncInlineDelivery(delivPhone, val, delivAddress);
                      }}
                      style={{ height: 36, fontSize: 12, padding: '0 10px', borderRadius: 8 }}
                    />
                  </div>
                  <input
                    id="delivery-address-input"
                    type="text"
                    className="form-input"
                    placeholder="Delivery Address / Landmark (optional)"
                    value={delivAddress}
                    onChange={e => {
                      const val = e.target.value;
                      setDelivAddress(val);
                      syncInlineDelivery(delivPhone, delivName, val);
                    }}
                    style={{ height: 36, fontSize: 12, padding: '0 10px', borderRadius: 8 }}
                  />
                </div>
              ) : (delivAddress || customer?.address || customer?.deliveryAddress) && (
                <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', lineHeight: 1.3, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <MapPin size={12} color="#f59e0b" style={{ flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {delivAddress || customer?.address || customer?.deliveryAddress}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* 2. Payment Methods (Clean Responsive Grid) */}
          <div style={{ flexShrink: 0 }}>
            <div className="payment-methods-grid" style={{ display: 'grid', gridTemplateColumns: `repeat(${visibleMethods.length}, minmax(0, 1fr))`, gap: 10 }}>
              {visibleMethods.map(m => {
                const isSelected = paymentMethod === m.key;
                return (
                  <button
                    key={m.key}
                    id={`payment-method-${m.key}`}
                    type="button"
                    onClick={() => setPaymentMethod(m.key)}
                    className={`payment-method-btn ${isSelected ? 'selected' : ''}`}
                    style={{
                      minHeight: 52,
                      padding: '8px 6px',
                      borderRadius: 12,
                      touchAction: 'manipulation'
                    }}
                  >
                    <div style={{ marginBottom: 2 }}>
                      <m.icon size={19} color={isSelected ? '#10b981' : 'var(--color-label-secondary)'} />
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 800 }}>
                      {m.label}
                    </div>
                  </button>
                );
              })}
            </div>
            {(customer?.phone || customerPhone) && (
              <button
                type="button"
                id="payment-method-khata"
                onClick={() => setPaymentMethod('khata')}
                className={`payment-method-btn ${paymentMethod === 'khata' ? 'selected' : ''}`}
                style={{
                  width: '100%',
                  marginTop: 8,
                  padding: '8px 12px',
                  borderRadius: 10,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  borderColor: paymentMethod === 'khata' ? '#f59e0b' : undefined,
                  background: paymentMethod === 'khata' ? 'rgba(245, 158, 11, 0.14)' : undefined
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 800, color: paymentMethod === 'khata' ? '#fbbf24' : 'var(--color-label)' }}>
                  📒 Khata / Credit Account ({customerName || customer?.name || customerPhone || customer?.phone})
                </span>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)' }}>
                  {Number(customer?.khataBalance || 0) > 0 ? `Due: ${formatCurrency(customer.khataBalance, currency)}` : 'Monthly Settlement'}
                </span>
              </button>
            )}
          </div>

          <div key={paymentMethod} className="payment-panel-swap" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Split Bill section */}
          {paymentMethod === 'split' && (
            <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {onOpenSplitManager && (
                <button
                  type="button"
                  onClick={onOpenSplitManager}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 16px',
                    borderRadius: '12px',
                    background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.15) 0%, rgba(56, 189, 248, 0.15) 100%)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    color: 'var(--color-label, #ffffff)',
                    cursor: 'pointer',
                    marginBottom: '4px',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{ width: 32, height: 32, borderRadius: '8px', background: 'var(--color-accent, #10b981)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}>
                      <Split size={17} />
                    </div>
                    <div style={{ textAlign: 'left' }}>
                      <div style={{ fontWeight: 700, fontSize: '13px' }}>Seat & Itemized Check Manager</div>
                      <div style={{ fontSize: '11px', color: 'var(--color-label-secondary, #94a3b8)' }}>Split by seat numbers or drag-and-drop items</div>
                    </div>
                  </div>
                  <ChevronDown size={16} style={{ transform: 'rotate(-90deg)', color: 'var(--color-accent, #10b981)' }} />
                </button>
              )}

              {/* Tab Selector */}
              <div style={{ display: 'flex', borderBottom: '1px solid var(--color-separator)', marginBottom: 'var(--space-2)' }}>
                <button
                  type="button"
                  onClick={() => handleSelectSplitMode('equal')}
                  style={{
                    flex: 1,
                    padding: '8px 0',
                    background: 'none',
                    border: 'none',
                    borderBottom: `2.5px solid ${splitMode === 'equal' ? 'var(--color-accent)' : 'transparent'}`,
                    color: splitMode === 'equal' ? 'var(--color-accent)' : 'var(--color-label-secondary)',
                    fontWeight: 'var(--weight-bold)',
                    fontSize: 'var(--text-footnote)',
                    cursor: 'pointer',
                    fontFamily: 'var(--font-family)',
                  }}
                >
                  Split Equally
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectSplitMode('mixed')}
                  style={{
                    flex: 1,
                    padding: '8px 0',
                    background: 'none',
                    border: 'none',
                    borderBottom: `2.5px solid ${splitMode === 'mixed' ? 'var(--color-accent)' : 'transparent'}`,
                    color: splitMode === 'mixed' ? 'var(--color-accent)' : 'var(--color-label-secondary)',
                    fontWeight: 'var(--weight-bold)',
                    fontSize: 'var(--text-footnote)',
                    cursor: 'pointer',
                    fontFamily: 'var(--font-family)',
                  }}
                >
                  Mixed Payments
                </button>
              </div>

              {/* Mode: Equal */}
              {splitMode === 'equal' && (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-3)' }}>
                    <span style={{ fontSize: 'var(--text-footnote)', fontWeight: 'var(--weight-semibold)', color: 'var(--color-label-secondary)' }}>NUMBER OF GUESTS</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                      <button
                        type="button"
                        className="qty-btn"
                        aria-label="Decrease guests"
                        disabled={numGuests <= 2}
                        onClick={() => setNumGuests(n => Math.max(2, n - 1))}
                        style={{ width: 38, height: 38, fontSize: 18 }}
                      >-</button>
                      <span style={{ fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-bold)', minWidth: 28, textAlign: 'center' }}>
                        {numGuests}
                      </span>
                      <button
                        type="button"
                        className="qty-btn"
                        aria-label="Increase guests"
                        disabled={numGuests >= 10}
                        onClick={() => setNumGuests(n => Math.min(10, n + 1))}
                        style={{ width: 38, height: 38, fontSize: 18 }}
                      >+</button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', maxHeight: 180, overflowY: 'auto', paddingRight: 4 }}>
                    {guestSplits.map((guest) => (
                      <div
                        key={guest.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px var(--space-3)',
                          background: guest.paid ? 'var(--color-green-light)' : 'var(--color-bg-secondary)',
                          borderRadius: 'var(--radius-md)',
                          border: `1.5px solid ${guest.paid ? 'var(--color-green)' : 'var(--color-separator-opaque)'}`,
                          transition: 'all var(--duration-fast)',
                        }}
                      >
                        <div>
                          <span style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-footnote)', color: guest.paid ? 'var(--color-green)' : 'var(--color-label)' }}>
                            Guest {guest.id}
                          </span>
                          <span style={{ fontSize: 'var(--text-caption2)', color: 'var(--color-label-secondary)', marginLeft: 8 }}>
                            ({formatCurrency(guest.amount, currency)})
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                          {!guest.paid && (
                            <select
                              className="form-select"
                              value={guest.method}
                              onChange={e => {
                                const updated = guestSplits.map(g => g.id === guest.id ? { ...g, method: e.target.value } : g);
                                setGuestSplits(updated);
                              }}
                              style={{ width: 75, height: 28, padding: '2px 4px', fontSize: 11, borderRadius: 'var(--radius-xs)', border: '1px solid var(--color-separator-opaque)' }}
                            >
                              <option value="cash">Cash</option>
                              <option value="card">Card</option>
                              {hasTerminal && <option value="terminal">Terminal</option>}
                              <option value="upi">UPI</option>
                            </select>
                          )}
                          <button
                            type="button"
                            className={`btn btn-xs ${guest.paid ? 'btn-secondary' : 'btn-success'}`}
                            onClick={() => {
                              const updated = guestSplits.map(g => g.id === guest.id ? { ...g, paid: !g.paid } : g);
                              setGuestSplits(updated);
                            }}
                            style={{ fontSize: 11, padding: '4px 10px', height: 28, borderRadius: 'var(--radius-sm)' }}
                          >
                            {guest.paid ? 'Undo' : 'Pay'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Mode: Mixed */}
              {splitMode === 'mixed' && (
                <div>
                  {/* Amount input + 50% */}
                  <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                    <input
                      type="number"
                      className="form-input"
                      placeholder="Amount"
                      value={nextAmount}
                      onChange={e => setNextAmount(e.target.value)}
                      style={{ flex: 1, height: 36, padding: '4px var(--space-3)', fontSize: 'var(--text-footnote)' }}
                    />
                    {remainingMixed > 0 && (
                      <button
                        type="button"
                        onClick={() => setNextAmount((Math.round((remainingMixed / 2) * 100) / 100).toString())}
                        style={{
                          height: 36,
                          padding: '0 12px',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--color-separator-opaque)',
                          background: 'var(--color-bg-secondary)',
                          color: 'var(--color-label)',
                          fontSize: 12,
                          fontWeight: 'var(--weight-semibold)',
                          cursor: 'pointer',
                          fontFamily: 'var(--font-family)',
                        }}
                      >
                        50%
                      </button>
                    )}
                  </div>

                  {/* Quick cash chips */}
                  {remainingMixed > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 'var(--space-2)' }}>
                      {[100, 200, 500, 1000, 2000]
                        .filter(amt => amt < remainingMixed)
                        .map(amt => (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => setNextAmount(amt.toString())}
                            style={{
                              padding: '3px 10px',
                              borderRadius: 'var(--radius-sm)',
                              border: '1px solid var(--color-separator-opaque)',
                              background: 'var(--color-bg-secondary)',
                              color: 'var(--color-label-secondary)',
                              fontSize: 11,
                              fontWeight: 'var(--weight-semibold)',
                              cursor: 'pointer',
                              fontFamily: 'var(--font-family)',
                            }}
                          >
                            {formatCurrency(amt, currency).replace(/\.00$/, '')}
                          </button>
                        ))}
                    </div>
                  )}

                  {/* 1-tap method action buttons */}
                  {remainingMixed > 0 && (
                    <div style={{ display: 'flex', gap: 6, marginBottom: 'var(--space-3)', flexWrap: 'wrap' }}>
                      {[
                        { key: 'cash', label: '+ Cash', Icon: Banknote },
                        { key: 'upi', label: '+ UPI', Icon: Smartphone },
                        { key: 'card', label: '+ Card', Icon: CreditCard },
                        ...(hasTerminal ? [{ key: 'terminal', label: '+ Terminal', Icon: CreditCard }] : []),
                      ].map(({ key, label, Icon }) => {
                        const disabled = !nextAmount || parseFloat(nextAmount) <= 0;
                        return (
                          <button
                            key={key}
                            type="button"
                            disabled={disabled}
                            onClick={() => addMixedPayment(key)}
                            style={{
                              flex: 1,
                              minWidth: 74,
                              height: 36,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 5,
                              borderRadius: 'var(--radius-sm)',
                              border: '1.5px solid var(--color-separator-opaque)',
                              background: 'var(--color-bg-secondary)',
                              color: 'var(--color-label)',
                              fontSize: 12,
                              fontWeight: 'var(--weight-semibold)',
                              cursor: disabled ? 'not-allowed' : 'pointer',
                              opacity: disabled ? 0.5 : 1,
                              fontFamily: 'var(--font-family)',
                            }}
                          >
                            <Icon size={13} />
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Captured payments */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 'var(--space-3)' }}>
                    <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', fontWeight: 'var(--weight-semibold)', textTransform: 'uppercase' }}>
                      Payments Captured:
                    </div>
                    {mixedPayments.map((p, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '6px var(--space-3)',
                          background: 'var(--color-bg-secondary)',
                          borderRadius: 'var(--radius-md)',
                          border: '1px solid var(--color-separator)'
                        }}
                      >
                        <div style={{ fontSize: 'var(--text-footnote)', fontWeight: 'var(--weight-semibold)', textTransform: 'capitalize' }}>
                          {p.method}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                          <span style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-accent)' }}>
                            {formatCurrency(p.amount, currency)}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeMixedPayment(idx)}
                            style={{ background: 'none', border: 'none', color: 'var(--color-red)', cursor: 'pointer', padding: 2, display: 'flex', alignItems: 'center' }}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                    {mixedPayments.length === 0 && (
                      <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', fontSize: 11, padding: '6px 0' }}>
                        No payments added yet.
                      </div>
                    )}
                  </div>

                  {/* Mixed Balances */}
                  <div style={{ background: 'var(--color-bg-secondary)', padding: 'var(--space-3) var(--space-4)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-label-secondary)' }}>
                      <span>Total Paid:</span>
                      <span style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-label)' }}>{formatCurrency(totalPaidMixed, currency)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-footnote)', color: remainingMixed > 0 ? 'var(--color-orange)' : 'var(--color-green)' }}>
                      <span>Remaining:</span>
                      <span style={{ fontWeight: 'var(--weight-bold)' }}>{formatCurrency(remainingMixed, currency)}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}


          {/* Cash tendered field */}
          {paymentMethod === 'cash' && (
            <div style={{
              marginTop: 0,
              padding: '10px 12px',
              background: 'rgba(255, 255, 255, 0.035)',
              borderRadius: 14,
              border: 'none'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Cash Received
                </span>
                <span style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                  Bill: <strong style={{ color: 'var(--color-label)' }}>{String(formatCurrency(effectiveDue, currency) || '').replace(/\.00$/, '')}</strong>
                </span>
              </div>

              {/* Input row with clear button */}
              <div style={{ position: 'relative', marginBottom: 8 }}>
                <span style={{
                  position: 'absolute',
                  left: 14,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  fontSize: 18,
                  fontWeight: 800,
                  color: 'var(--color-label-secondary)',
                  pointerEvents: 'none'
                }}>
                  {getCurrencySymbol(currency)}
                </span>
                <input
                  id="cash-tendered-input"
                  className="form-input payment-cash-input"
                  type="text"
                  inputMode="none"
                  readOnly
                  tabIndex={-1}
                  placeholder="0.00"
                  value={cashTendered}
                  onFocus={e => e.target.blur()}
                  onClick={openCashPad}
                  style={{ cursor: 'pointer', height: 44, fontSize: 18, fontWeight: 800, borderRadius: 10 }}
                />
                {cashTendered && (
                  <button
                    type="button"
                    onClick={() => setCashTendered('')}
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      width: 34,
                      height: 34,
                      borderRadius: '50%',
                      background: 'var(--color-bg-tertiary, #e2e8f0)',
                      border: 'none',
                      color: 'var(--color-label-secondary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      fontSize: 14,
                      fontWeight: 700,
                      touchAction: 'manipulation'
                    }}
                    title="Clear"
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Clean 1-Tap Cash Tender Chips — fixed balanced 4-column single row */}
              {quickCashOptions.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(quickCashOptions.length, 4)}, minmax(0, 1fr))`, gap: 8, marginBottom: change > 0 || change < 0 ? 10 : 0 }}>
                  {quickCashOptions.map((opt, idx) => {
                    const isSelected = Math.abs(parseFloat(cashTendered || 0) - opt.amount) < 0.01;
                    const amountLabel = String(formatCurrency(opt.amount, currency) || '').replace(/\.00$/, '');
                    const isExact = opt.change === 0;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          if (isSelected && canConfirm && !loading) {
                            handleConfirm();
                          } else {
                            setCashTendered(opt.amount.toString());
                          }
                        }}
                        disabled={loading}
                        title={isSelected ? 'Tap again to complete payment' : `Select ${amountLabel}`}
                        className={`payment-denom-btn ${isSelected ? 'selected' : ''}`}
                        style={{
                          minHeight: 42,
                          padding: '6px 6px',
                          borderRadius: 10,
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 1,
                          overflow: 'hidden',
                          touchAction: 'manipulation'
                        }}
                      >
                        {isExact && (
                          <span style={{
                            fontSize: 10,
                            fontWeight: 800,
                            lineHeight: 1,
                            color: isSelected ? 'rgba(255, 255, 255, 0.88)' : 'var(--color-label-secondary)',
                            textTransform: 'uppercase',
                            letterSpacing: '0.04em'
                          }}>
                            Exact
                          </span>
                        )}
                        <span style={{ fontSize: 15, fontWeight: 800, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {amountLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Minimal Return Change Bar (only shown when change > 0) */}
              {change !== null && change > 0 && (
                <div className="payment-change-bar has-change" style={{ padding: '8px 12px' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 750, color: 'var(--color-green, #059669)' }}>
                    Return Change
                  </span>
                  <span style={{
                    fontSize: 17,
                    fontWeight: 900,
                    fontVariantNumeric: 'tabular-nums',
                    color: 'var(--color-green, #059669)',
                    letterSpacing: '-0.02em'
                  }}>
                    {String(formatCurrency(change, currency) || '').replace(/\.00$/, '')}
                  </span>
                </div>
              )}
              {change !== null && change < 0 && (
                <div style={{
                  padding: '10px 14px',
                  background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.12) 0%, rgba(220, 38, 38, 0.06) 100%)',
                  borderRadius: 10,
                  border: '1.5px solid rgba(239, 68, 68, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  color: '#dc2626'
                }}>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 800 }}>Remaining Due</div>
                    <div style={{ fontSize: 10, opacity: 0.85 }}>Additional cash needed</div>
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 900, fontVariantNumeric: 'tabular-nums' }}>
                    {formatCurrency(Math.abs(change), currency)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Card payment section */}
          {paymentMethod === 'card' && (
            <div style={{
              marginTop: 12,
              padding: '16px 18px',
              background: 'var(--color-bg-secondary)',
              borderRadius: 14,
              border: '1px solid var(--color-separator)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{
                    width: 38,
                    height: 38,
                    borderRadius: 10,
                    background: 'linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)',
                    color: '#ffffff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 4px 12px rgba(59, 130, 246, 0.25)'
                  }}>
                    <CreditCard size={18} />
                  </div>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--color-label)' }}>
                      External Card Machine / EDC POS
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                      Swipe, insert chip, or tap contactless card on your reader
                    </div>
                  </div>
                </div>

                {restaurant?.terminalConfig?.provider && restaurant?.terminalConfig?.provider !== 'manual' && (
                  <button
                    type="button"
                    onClick={() => { setPaymentMethod('terminal'); startTerminalSimulation(); }}
                    style={{
                      background: 'rgba(99, 102, 241, 0.12)',
                      border: '1px solid rgba(99, 102, 241, 0.3)',
                      color: '#6366f1',
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '4px 10px',
                      cursor: 'pointer'
                    }}
                  >
                    Wake Smart Reader
                  </button>
                )}
              </div>

              <div className="payment-info-box">
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-label-secondary)' }}>Amount to Charge:</span>
                <span style={{ fontSize: 16, fontWeight: 900, color: 'var(--color-label)', fontVariantNumeric: 'tabular-nums' }}>
                  {formatCurrency(effectiveDue, currency)}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label className="form-label" style={{ fontSize: 11, marginBottom: 0 }}>
                  Approval Code / Card Ref (Optional)
                </label>
                <input
                  id="card-ref-input"
                  className="form-input"
                  placeholder="e.g. Last 4 digits or Auth Code"
                  value={upiRef || ''}
                  onChange={e => setUpiRef(e.target.value)}
                  style={{ height: 34, fontSize: 12, borderRadius: 8 }}
                />
              </div>
            </div>
          )}

          {/* Terminal section */}
          {paymentMethod === 'terminal' && (() => {
            const termProvider = restaurant?.terminalConfig?.provider || (restaurant?.stripePublishableKey ? 'stripe' : 'simulator');
            const provMeta = TERMINAL_PROVIDERS.find(p => p.id === termProvider) || { name: 'Smart Reader' };
            const readerIdent = restaurant?.terminalConfig?.terminalId || restaurant?.terminalConfig?.terminalIp || restaurant?.stripeReaderId || 'Virtual Reader #1';

            return (
              <div style={{
                marginTop: 12,
                padding: '16px 18px',
                background: 'var(--color-bg-secondary)',
                borderRadius: 14,
                border: '1px solid var(--color-separator)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      background: 'linear-gradient(135deg, #6366f1 0%, #4338ca 100%)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 4px 12px rgba(99, 102, 241, 0.25)'
                    }}>
                      <CreditCard size={18} />
                    </div>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--color-label)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>{provMeta.name}</span>
                        <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 6, background: '#10b98122', color: '#10b981', fontWeight: 800 }}>
                          ● Online
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Paired Device: <strong style={{ color: 'var(--color-label)' }}>{readerIdent}</strong>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={startTerminalSimulation}
                    className="btn btn-primary btn-sm"
                    style={{ fontSize: 11.5, fontWeight: 700, padding: '5px 12px', borderRadius: 8 }}
                  >
                    Wake Reader
                  </button>
                </div>

                <div className="payment-info-box">
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-label-secondary)' }}>Ready for Customer Tap:</span>
                  <span style={{ fontSize: 16, fontWeight: 900, color: 'var(--color-accent)', fontVariantNumeric: 'tabular-nums' }}>
                    {formatCurrency(effectiveDue, currency)}
                  </span>
                </div>

                <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', lineHeight: 1.4 }}>
                  Supports <strong>Apple Pay, Google Pay, Contactless NFC Tap, and EMV Chip &amp; PIN</strong> with automatic transaction reconciliation.
                </div>
              </div>
            );
          })()}

          {/* UPI scan to pay section */}
          {paymentMethod === 'upi' && (
            <div style={{
              marginTop: 'var(--space-4)',
              padding: 'var(--space-4)',
              background: 'var(--color-bg-secondary)',
              borderRadius: 'var(--radius-xl)',
              border: '1.5px solid var(--color-separator-opaque)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 'var(--space-4)',
              textAlign: 'center'
            }}>
              {restaurant?.upiConfig?.enabled !== false && restaurant?.upiConfig?.vpa?.trim() ? (
                <>
                  {/* QR Container */}
                  <div style={{
                    background: '#ffffff',
                    padding: 'var(--space-3)',
                    borderRadius: 'var(--radius-lg)',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.05)',
                    border: '1px solid var(--color-separator)',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    width: 236,
                    height: 236
                  }}>
                    {qrDataUrl ? (
                      <img src={qrDataUrl} alt="UPI QR Code" style={{ width: 212, height: 212, display: 'block' }} />
                    ) : (
                      <div style={{ color: 'var(--color-label-tertiary)', fontSize: 11 }}>Generating QR Code...</div>
                    )}
                  </div>

                  {/* Merchant Details & Instructions */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontSize: 12, fontWeight: 'var(--weight-bold)', color: 'var(--color-label)' }}>
                      SCAN TO PAY WITH ANY UPI APP
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                      Merchant VPA: <strong style={{ color: 'var(--color-accent)' }}>{restaurant.upiConfig.vpa.trim()}</strong>
                    </div>
                    {restaurant?.upiConfig?.name && (
                      <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                        Name: <strong>{restaurant.upiConfig.name}</strong>
                      </div>
                    )}
                  </div>

                  {/* Supported apps */}
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    marginTop: 2,
                    opacity: 0.85
                  }}>
                    {['Google Pay', 'PhonePe', 'Paytm', 'BHIM'].map(app => (
                      <span key={app} style={{
                        fontSize: 9,
                        fontWeight: 'var(--weight-bold)',
                        color: 'var(--color-label-secondary)',
                        padding: '2px 6px',
                        background: 'var(--color-bg-tertiary)',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--color-separator-opaque)'
                      }}>
                        {app}
                      </span>
                    ))}
                  </div>

                  {/* Action buttons */}
                  <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => {
                        const upiUrl = buildUpiPaymentUrl();
                        if (!upiUrl) {
                          toast.error('UPI VPA ID not configured');
                          return;
                        }
                        if (navigator.clipboard && navigator.clipboard.writeText) {
                          navigator.clipboard.writeText(upiUrl)
                            .then(() => toast.success('UPI link copied!'))
                            .catch(() => toast.error('Could not copy link to clipboard'));
                        } else {
                          toast.error('Clipboard access not supported');
                        }
                      }}
                      style={{ flex: 1, fontSize: 12, fontWeight: 700, padding: '0 12px', height: 34, border: 'none', borderRadius: 8 }}
                    >
                      Copy UPI Link
                    </button>
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 4px' }}>
                  <div style={{ fontSize: 12, fontWeight: 'var(--weight-bold)', color: 'var(--color-label)' }}>
                    COLLECT VIA COUNTER UPI QR
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', lineHeight: 1.45 }}>
                    {restaurant?.upiConfig?.enabled === false
                      ? "Dynamic UPI QR is disabled in Settings — ask the customer to scan your restaurant's counter QR."
                      : "No UPI ID configured in Settings — ask the customer to scan your restaurant's counter QR."}
                  </div>
                </div>
              )}

              {/* Cashier input for reference ID */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%', textAlign: 'left', borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-3)' }}>
                <label className="form-label" style={{ fontSize: 11, marginBottom: 0 }}>UPI Transaction ID / Ref (Optional)</label>
                <input
                  id="upi-ref-input"
                  className="form-input"
                  placeholder="e.g. Last 4 or 6 digits of UPI Ref No."
                  value={upiRef || ''}
                  onChange={e => setUpiRef(e.target.value)}
                  style={{ height: 38, fontSize: 12.5, border: 'none', borderRadius: 9, padding: '0 12px' }}
                />
              </div>
            </div>
          )}
          </div>

          {/* Loyalty Points Redemption Toggle */}
          {customer && customer.points > 0 && (
            <div style={{
              padding: '8px 12px',
              background: 'var(--color-bg-secondary)',
              borderRadius: 10,
              border: '1px solid var(--color-separator)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontSize: 12, fontWeight: 700 }}>
                  Redeem Loyalty Points
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--color-label-secondary)' }}>
                  Available: <strong>{customer.points} pts</strong> ({formatCurrency(customer.points / 10, currency)})
                </span>
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={redeemingPoints}
                  onChange={e => setRedeemingPoints(e.target.checked)}
                  style={{ width: 17, height: 17, cursor: 'pointer' }}
                />
              </label>
            </div>
          )}

          {/* Secondary Options Strip (Tip & Voucher) — Minimal, Clean & Expandable */}
          <div style={{
            paddingTop: 4,
            display: 'flex',
            flexDirection: 'column',
            gap: 8
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {!showDiscountSection && discountAmt <= 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setDiscMode(discountType || 'percent');
                    setDiscInput(discount > 0 ? String(discount) : '');
                    setShowDiscountSection(true);
                    setShowTipSection(false);
                    setIsVoucherOpen(false);
                  }}
                  style={{
                    background: 'var(--surface-subtle, #f1f5f9)',
                    border: '1px solid var(--border-default, #e2e8f0)',
                    minHeight: 34,
                    padding: '0 12px',
                    borderRadius: 9,
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: 'var(--color-label)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    cursor: 'pointer',
                    touchAction: 'manipulation'
                  }}
                >
                  <Tag size={15} color="var(--color-accent, #10b981)" />
                  <span>+ Discount</span>
                </button>
              )}

              {discountAmt > 0 && (
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 34,
                  padding: '0 12px',
                  borderRadius: 9,
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: 'none',
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: '#10b981'
                }}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowDiscountSection(prev => !prev);
                      setShowTipSection(false);
                      setIsVoucherOpen(false);
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', font: 'inherit' }}
                    title="Edit discount"
                  >
                    <Tag size={14} />
                    <span>Disc: -{String(formatCurrency(discountAmt, currency) || '').replace(/\.00$/, '')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { setDiscount(0, 'fixed'); setDiscInput(''); setShowDiscountSection(false); }}
                    style={{ background: 'rgba(239, 68, 68, 0.14)', border: 'none', width: 24, height: 24, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#ef4444', fontSize: 14, lineHeight: 1 }}
                    title="Remove Discount"
                  >
                    ×
                  </button>
                </div>
              )}

              {!showTipSection && tipAmount === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setShowTipSection(true);
                    setShowDiscountSection(false);
                    setIsVoucherOpen(false);
                  }}
                  style={{
                    background: 'var(--surface-subtle, #f1f5f9)',
                    border: '1px solid var(--border-default, #e2e8f0)',
                    minHeight: 34,
                    padding: '0 12px',
                    borderRadius: 9,
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: 'var(--color-label)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    cursor: 'pointer',
                    touchAction: 'manipulation'
                  }}
                >
                  <HeartHandshake size={15} color="var(--color-accent, #10b981)" />
                  <span>+ Add Tip</span>
                </button>
              )}

              {tipAmount > 0 && (
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 34,
                  padding: '0 12px',
                  borderRadius: 9,
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: 'none',
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: '#10b981'
                }}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowTipSection(prev => !prev);
                      setShowDiscountSection(false);
                      setIsVoucherOpen(false);
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', font: 'inherit' }}
                    title="Edit tip"
                  >
                    <HeartHandshake size={14} />
                    <span>Tip: +{String(formatCurrency(tipAmount, currency) || '').replace(/\.00$/, '')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { setTip(0); setTipPreset('none'); setShowTipSection(false); }}
                    style={{ background: 'rgba(239, 68, 68, 0.14)', border: 'none', width: 24, height: 24, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#ef4444', fontSize: 14, lineHeight: 1 }}
                    title="Remove Tip"
                  >
                    ×
                  </button>
                </div>
              )}

              {!isVoucherOpen && !giftCardCode && (
                <button
                  type="button"
                  onClick={() => {
                    setIsVoucherOpen(true);
                    setShowDiscountSection(false);
                    setShowTipSection(false);
                  }}
                  style={{
                    background: 'var(--surface-subtle, #f1f5f9)',
                    border: '1px solid var(--border-default, #e2e8f0)',
                    minHeight: 34,
                    padding: '0 12px',
                    borderRadius: 9,
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: 'var(--color-label)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    cursor: 'pointer',
                    touchAction: 'manipulation'
                  }}
                >
                  <Ticket size={15} color="var(--color-accent, #10b981)" />
                  <span>+ Voucher / Gift Card</span>
                </button>
              )}

              {giftCardCode && (
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 8px',
                  borderRadius: 8,
                  background: 'rgba(99, 102, 241, 0.12)',
                  border: '1px solid rgba(99, 102, 241, 0.3)',
                  fontSize: 11,
                  fontWeight: 700,
                  color: '#6366f1'
                }}>
                  <Ticket size={13} />
                  <span>{giftCardCode}: -{formatCurrency(giftCardDeduction, currency)}</span>
                  <button
                    type="button"
                    onClick={removeGiftCard}
                    style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#ef4444', fontSize: 13, lineHeight: 1, marginLeft: 2 }}
                    title="Remove Voucher"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>

            {/* Expanded Discount Drawer */}
            {showDiscountSection && (
              <div style={{
                padding: '12px',
                background: 'var(--surface-subtle, #f8fafc)',
                borderRadius: 12,
                border: '1px solid var(--border-default, #e2e8f0)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)' }}>Discount</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ display: 'inline-flex', background: 'var(--surface-card, #ffffff)', borderRadius: 8, border: '1px solid var(--border-default, #e2e8f0)', padding: 2 }}>
                      <button
                        type="button"
                        onClick={() => {
                          setDiscMode('percent');
                          const n = parseFloat(discInput) || 0;
                          if (n > 0) setDiscount(Math.min(100, n), 'percent');
                        }}
                        style={{
                          border: 'none',
                          borderRadius: 6,
                          minHeight: 34,
                          padding: '0 14px',
                          fontSize: 13,
                          fontWeight: 700,
                          cursor: 'pointer',
                          touchAction: 'manipulation',
                          background: discMode === 'percent' ? 'var(--accent)' : 'transparent',
                          color: discMode === 'percent' ? '#fff' : 'var(--color-label-secondary)'
                        }}
                      >
                        %
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDiscMode('fixed');
                          const n = parseFloat(discInput) || 0;
                          if (n > 0) setDiscount(Math.min(subtotal, n), 'fixed');
                        }}
                        style={{
                          border: 'none',
                          borderRadius: 6,
                          minHeight: 34,
                          padding: '0 14px',
                          fontSize: 13,
                          fontWeight: 700,
                          cursor: 'pointer',
                          touchAction: 'manipulation',
                          background: discMode === 'fixed' ? 'var(--accent)' : 'transparent',
                          color: discMode === 'fixed' ? '#fff' : 'var(--color-label-secondary)'
                        }}
                      >
                        {currency === 'INR' || !currency ? '₹' : currency}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowDiscountSection(false)}
                      style={{ background: 'var(--surface-card, #ffffff)', border: '1px solid var(--border-default, #e2e8f0)', height: 34, padding: '0 14px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)', cursor: 'pointer', touchAction: 'manipulation' }}
                    >
                      Done
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                  {(discMode === 'percent' ? [5, 10, 15, 20] : [50, 100, 200, 500]).map(val => {
                    const isSelected = discountType === discMode && Math.abs((discount || 0) - val) < 0.01;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          setDiscInput(String(val));
                          setDiscount(val, discMode);
                        }}
                        className={`payment-preset-btn ${isSelected ? 'selected' : ''}`}
                        style={{ minHeight: 38, fontSize: 13, fontWeight: 700, borderRadius: 9, touchAction: 'manipulation' }}
                      >
                        {discMode === 'percent' ? `${val}%` : `${currency === 'INR' || !currency ? '₹' : currency}${val}`}
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="number"
                    min="0"
                    max={discMode === 'percent' ? 100 : subtotal}
                    placeholder={discMode === 'percent' ? 'Custom % (e.g. 12)' : 'Custom amount'}
                    value={discInput}
                    onChange={e => {
                      const raw = e.target.value;
                      setDiscInput(raw);
                      const n = parseFloat(raw);
                      if (!raw || Number.isNaN(n) || n <= 0) {
                        setDiscount(0, discMode);
                      } else {
                        const capped = discMode === 'percent' ? Math.min(100, n) : Math.min(subtotal, n);
                        setDiscount(capped, discMode);
                      }
                    }}
                    className="form-input"
                    style={{ flex: 1, height: 38, minHeight: 38, padding: '0 12px', fontSize: 14, fontWeight: 600, borderRadius: 9, border: '1px solid var(--border-default, #e2e8f0)', background: 'var(--surface-card, #ffffff)' }}
                  />
                  {discountAmt > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDiscount(0, 'fixed');
                        setDiscInput('');
                        setShowDiscountSection(false);
                      }}
                      className="btn btn-secondary"
                      style={{ height: 38, minHeight: 38, padding: '0 14px', fontSize: 13, fontWeight: 700, borderRadius: 9, border: 'none', color: '#ef4444', touchAction: 'manipulation' }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Expanded Tip Drawer */}
            {showTipSection && (
              <div style={{
                padding: '12px',
                background: 'var(--surface-subtle, #f8fafc)',
                borderRadius: 12,
                border: '1px solid var(--border-default, #e2e8f0)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label)' }}>Tip / Gratuity</span>
                  <button
                    type="button"
                    onClick={() => { setShowTipSection(false); if (tipAmount === 0) setTipPreset('none'); }}
                    style={{ background: 'var(--surface-card, #ffffff)', border: '1px solid var(--border-default, #e2e8f0)', height: 34, padding: '0 14px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)', cursor: 'pointer', touchAction: 'manipulation' }}
                  >
                    Done
                  </button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                  {(currency === 'INR' || !currency
                    ? [
                        { key: 'none', label: 'No Tip' },
                        { key: '5',    label: '5%' },
                        { key: '10',   label: '10%' },
                        { key: '15',   label: '15%' },
                        { key: 'custom', label: 'Custom' },
                      ]
                    : [
                        { key: 'none', label: 'No Tip' },
                        { key: '15',   label: '15%' },
                        { key: '18',   label: '18%' },
                        { key: '20',   label: '20%' },
                        { key: 'custom', label: 'Custom' },
                      ]
                  ).map(preset => {
                    const isSelected = tipPreset === preset.key;
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        id={`tip-preset-${preset.key}`}
                        onClick={() => {
                          setTipPreset(preset.key);
                          if (preset.key === 'none') {
                            setTip(0);
                            setCustomTip('');
                            setShowTipSection(false);
                          } else if (preset.key !== 'custom') {
                            const pct = parseFloat(preset.key);
                            setTip((tipBaseAmount * pct) / 100);
                            setCustomTip('');
                          } else {
                            setCustomTip(tipAmount > 0 ? tipAmount.toFixed(2) : '');
                          }
                        }}
                        className={`payment-preset-btn ${isSelected ? 'selected' : ''}`}
                        style={{ minHeight: 42, padding: '6px 4px', fontSize: 12.5, borderRadius: 9 }}
                      >
                        <div>{preset.label}</div>
                      </button>
                    );
                  })}
                </div>

                {/* 1-Tap Flat Cash Tip Chips */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginTop: 6 }}>
                  {[20, 50, 100, 200].map(amt => {
                    const isSelectedFlat = tipPreset === `flat-${amt}` && Math.abs(tipAmount - amt) < 0.01;
                    return (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setTipPreset(`flat-${amt}`);
                          setTip(amt);
                          setCustomTip('');
                        }}
                        className={`payment-preset-btn ${isSelectedFlat ? 'selected' : ''}`}
                        style={{ minHeight: 42, padding: '6px 8px', fontSize: 13, borderRadius: 9 }}
                      >
                        {formatCurrency(amt, currency).replace(/\.00$/, '')}
                      </button>
                    );
                  })}
                </div>
                {tipPreset === 'custom' && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <input
                      id="tip-custom-input"
                      type="number"
                      inputMode="decimal"
                      className="form-input"
                      placeholder="Custom tip amount"
                      value={customTip}
                      min="0"
                      step="0.01"
                      onChange={e => setCustomTip(e.target.value)}
                      onBlur={() => {
                        const val = parseFloat(customTip);
                        if (!isNaN(val) && val >= 0) setTip(val);
                        else { setCustomTip(''); setTip(0); }
                      }}
                      style={{ flex: 1, height: 36, fontSize: 13, borderRadius: 9, border: 'none' }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ height: 32, padding: '0 10px', borderRadius: 6, fontSize: 11 }}
                      onClick={() => {
                        const val = parseFloat(customTip);
                        if (!isNaN(val) && val >= 0) setTip(val);
                        else { setCustomTip(''); setTip(0); }
                      }}
                    >
                      Apply
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Expanded Voucher Drawer */}
            {isVoucherOpen && !giftCardCode && (
              <div style={{
                padding: '12px',
                background: 'var(--surface-subtle, #f8fafc)',
                borderRadius: 12,
                border: '1px solid var(--border-default, #e2e8f0)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label)' }}>Voucher / Gift Card</span>
                  <button
                    type="button"
                    onClick={() => setIsVoucherOpen(false)}
                    style={{ background: 'var(--surface-card, #ffffff)', border: '1px solid var(--border-default, #e2e8f0)', height: 34, padding: '0 14px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)', cursor: 'pointer', touchAction: 'manipulation' }}
                  >
                    Done
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    placeholder="Enter gift card code (e.g. GC-XXXX)"
                    value={gcInput}
                    onChange={e => setGcInput(e.target.value)}
                    style={{ height: 42, fontSize: 13.5, flex: 1, textTransform: 'uppercase', borderRadius: 9, border: '1px solid var(--border-default, #e2e8f0)', background: 'var(--surface-card, #ffffff)', padding: '0 12px' }}
                    id="gift-card-redeem-input"
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleVerifyGiftCard}
                    disabled={verifyingGc || !gcInput.trim()}
                    style={{ height: 42, padding: '0 18px', borderRadius: 9, fontWeight: 700, fontSize: 13.5, border: 'none', touchAction: 'manipulation' }}
                    id="gift-card-redeem-btn"
                  >
                    {verifyingGc ? '...' : 'Apply'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Touch-Friendly Highlighted Print, Kitchen & WhatsApp Row */}
          {(() => {
            const getToggleStyle = (active, variant = 'emerald') => {
              const activeBg = variant === 'amber'
                ? 'rgba(245, 158, 11, 0.16)'
                : variant === 'sky'
                  ? 'rgba(2, 132, 199, 0.12)'
                  : 'rgba(16, 185, 129, 0.14)';
              const activeBorder = variant === 'amber'
                ? '1px solid rgba(217, 119, 6, 0.35)'
                : variant === 'sky'
                  ? '1px solid rgba(2, 132, 199, 0.32)'
                  : '1px solid rgba(16, 185, 129, 0.35)';
              const idleBg = variant === 'amber'
                ? 'rgba(245, 158, 11, 0.08)'
                : variant === 'sky'
                  ? 'rgba(56, 189, 248, 0.08)'
                  : 'var(--surface-subtle, #f1f5f9)';
              const idleBorder = '1px solid var(--border-default, #e2e8f0)';
              return {
                flex: '1 1 140px',
                height: 44,
                padding: '0 12px',
                borderRadius: 12,
                background: active ? activeBg : idleBg,
                border: active ? activeBorder : idleBorder,
                color: 'var(--color-label)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                cursor: 'pointer',
                fontSize: 14.5,
                fontWeight: 800,
                minWidth: 0,
                whiteSpace: 'nowrap',
                touchAction: 'manipulation',
                transition: 'background-color 0.12s ease, transform 0.08s ease'
              };
            };
            const renderCheckBadge = (checked, color = '#10b981') => (
              <span style={{
                width: 22,
                height: 22,
                borderRadius: 7,
                background: checked ? color : 'rgba(148, 163, 184, 0.18)',
                border: 'none',
                color: '#fff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}>
                {checked && <Check size={14} strokeWidth={3} />}
              </span>
            );
            const hasWa = Boolean((restaurant?.whatsapp?.phoneNumberId || restaurant?.settings?.whatsapp?.phoneNumberId) && (restaurant?.whatsapp?.enabled !== false && restaurant?.settings?.whatsapp?.enabled !== false));

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 2 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => setShouldPrintReceipt(prev => !prev)}
                    style={getToggleStyle(shouldPrintReceipt, 'sky')}
                    title="Print customer receipt"
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <Printer size={18} color={shouldPrintReceipt ? '#38bdf8' : 'var(--color-label)'} style={{ flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {billPrinted ? 'Print (Already Printed)' : 'Print'}
                      </span>
                    </span>
                    {renderCheckBadge(shouldPrintReceipt, '#0284c7')}
                  </button>

                  {!isExistingOrder && kitchenEnabled && (
                    <button
                      type="button"
                      onClick={() => setSendToKitchen(prev => !prev)}
                      style={getToggleStyle(sendToKitchen, 'amber')}
                      title={sendToKitchen ? 'Send order to kitchen (KDS & KOT)' : 'Skip kitchen — bill & complete immediately'}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <ChefHat size={18} color={sendToKitchen ? '#fbbf24' : 'var(--color-label)'} style={{ flexShrink: 0 }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Kitchen</span>
                      </span>
                      {renderCheckBadge(sendToKitchen, '#f59e0b')}
                    </button>
                  )}

                  {hasWa && (
                    <button
                      type="button"
                      onClick={() => setEditingWaPhone(p => !p)}
                      style={getToggleStyle(Boolean(customerPhone || customer?.phone), 'emerald')}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <Phone size={16} color={(customerPhone || customer?.phone) ? '#10b981' : 'var(--color-label-secondary)'} style={{ flexShrink: 0 }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {(customerPhone || customer?.phone) ? (customerPhone || customer?.phone) : 'WhatsApp'}
                        </span>
                      </span>
                      <span style={{ fontSize: 12, color: '#10b981', fontWeight: 800, flexShrink: 0 }}>
                        {editingWaPhone ? 'Done' : ((customerPhone || customer?.phone) ? 'Edit' : '+')}
                      </span>
                    </button>
                  )}
                </div>

                {editingWaPhone && hasWa && (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="tel"
                      className="form-input"
                      placeholder="Enter mobile # (e.g. 9400112833)"
                      value={waPhoneInput}
                      onChange={e => setWaPhoneInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleSaveWaPhone();
                      }}
                      style={{ flex: 1, height: 38, fontSize: 13, padding: '0 12px', borderRadius: 10 }}
                    />
                    <button
                      type="button"
                      onClick={handleSaveWaPhone}
                      className="btn btn-success btn-sm"
                      style={{ height: 38, padding: '0 14px', fontSize: 13, fontWeight: 700, borderRadius: 10 }}
                    >
                      Save
                    </button>
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        <div className="modal-footer" style={{
          padding: '8px 18px 14px',
          display: 'flex',
          gap: 10,
          background: 'transparent',
          flexShrink: 0
        }}>
          <button 
            className="btn btn-secondary" 
            onClick={onClose} 
            id="payment-cancel-btn"
            style={{ flex: '0 0 auto', padding: '0 20px', height: 48, borderRadius: 12, fontWeight: 700, fontSize: 14.5, border: '1px solid var(--border-default, #e2e8f0)', background: 'var(--surface-subtle, #f8fafc)', touchAction: 'manipulation' }}
          >
            {t('cancel')}
          </button>
          <button
            className="btn btn-success btn-lg"
            onClick={handleConfirm}
            disabled={!canConfirm || loading}
            id="payment-confirm-btn"
            style={{
              flex: 1,
              height: 48,
              borderRadius: 12,
              fontWeight: 800,
              fontSize: 16,
              letterSpacing: '-0.01em',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              background: canConfirm ? '#10b981' : 'var(--color-bg-secondary)',
              color: canConfirm ? '#ffffff' : 'var(--color-label-tertiary)',
              border: canConfirm ? 'none' : '1px solid var(--color-separator)',
              boxShadow: 'none',
              cursor: canConfirm ? 'pointer' : 'not-allowed',
              opacity: canConfirm ? 1 : 0.65,
              transition: 'transform 0.08s ease, background 0.15s ease',
              touchAction: 'manipulation'
            }}
          >
            {loading ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} strokeWidth={2.5} />}
            <span>Complete Payment &middot; {formatCleanAmount(effectiveDue)}</span>
          </button>
        </div>
      </div>

      {/* Touch Cash Numpad Overlay */}
      {isCashPadOpen && (() => {
        const draftNum = parseFloat(cashPadDraft) || 0;
        const draftChange = Math.round((draftNum - effectiveDue) * 100) / 100;
        const currSymbol = getCurrencySymbol(currency);
        const pressKey = (key) => {
          if (key === 'back') {
            if (cashPadFresh) {
              setCashPadDraft('');
              setCashPadFresh(false);
            } else {
              setCashPadDraft(prev => prev.slice(0, -1));
            }
            return;
          }
          if (key === '.') {
            if (cashPadFresh) {
              setCashPadDraft('0.');
              setCashPadFresh(false);
              return;
            }
            if (!cashPadDraft.includes('.')) {
              setCashPadDraft(prev => (prev || '0') + '.');
            }
            return;
          }
          if (cashPadFresh) {
            setCashPadDraft(key);
            setCashPadFresh(false);
            return;
          }
          if (cashPadDraft.length >= 9) return;
          if (cashPadDraft.includes('.') && cashPadDraft.split('.')[1]?.length >= 2) return;
          setCashPadDraft(prev => (prev === '0' ? key : prev + key));
        };

        return (
          <div
            className="modal-overlay"
            onClick={e => e.target === e.currentTarget && setIsCashPadOpen(false)}
            style={{ zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <div
              className="modal animate-slide-up"
              style={{
                width: 'min(360px, 92vw)',
                background: 'var(--color-bg-elevated)',
                borderRadius: 20,
                border: '1.5px solid var(--color-separator)',
                boxShadow: '0 24px 48px rgba(0,0,0,0.55)',
                overflow: 'hidden'
              }}
            >
              <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--color-separator)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 750, color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Cash Received
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                    Bill: <strong style={{ color: 'var(--color-label)' }}>{formatCleanAmount(effectiveDue)}</strong>
                    {draftChange > 0 && (
                      <span style={{ color: '#10b981', fontWeight: 750, marginLeft: 8 }}>
                        · Change {formatCleanAmount(draftChange)}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsCashPadOpen(false)}
                  className="modal-close-touch"
                  aria-label="Close cash numpad"
                >
                  <X size={18} />
                </button>
              </div>

              <div style={{ padding: '14px 18px 10px', textAlign: 'right', background: 'var(--color-bg-secondary)' }}>
                <div style={{ fontSize: 32, fontWeight: 900, fontVariantNumeric: 'tabular-nums', color: 'var(--color-label)', letterSpacing: '-0.02em' }}>
                  {currSymbol} {cashPadDraft || '0'}
                </div>
              </div>

              <div style={{ padding: 14, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'].map(k => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => pressKey(k)}
                    style={{
                      height: 54,
                      borderRadius: 12,
                      border: '1px solid var(--color-separator)',
                      background: k === 'back' ? 'var(--color-bg-secondary)' : 'var(--color-bg-tertiary, var(--color-bg-secondary))',
                      color: 'var(--color-label)',
                      fontSize: 20,
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer'
                    }}
                  >
                    {k === 'back' ? <Delete size={20} /> : k}
                  </button>
                ))}
              </div>

              <div style={{ padding: '0 14px 14px', display: 'grid', gridTemplateColumns: '1fr 1fr 1.6fr', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => {
                    setCashPadDraft(String(effectiveDue));
                    setCashPadFresh(true);
                  }}
                  style={{
                    height: 46,
                    borderRadius: 12,
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-label)',
                    fontSize: 13,
                    fontWeight: 750,
                    cursor: 'pointer'
                  }}
                >
                  Exact
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCashPadDraft('');
                    setCashPadFresh(false);
                  }}
                  style={{
                    height: 46,
                    borderRadius: 12,
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-label-secondary)',
                    fontSize: 13,
                    fontWeight: 750,
                    cursor: 'pointer'
                  }}
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const cleaned = cashPadDraft.replace(/\.$/, '');
                    setCashTendered(cleaned || '0');
                    setIsCashPadOpen(false);
                  }}
                  style={{
                    height: 46,
                    borderRadius: 12,
                    border: 'none',
                    background: '#10b981',
                    color: '#ffffff',
                    fontSize: 15,
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
