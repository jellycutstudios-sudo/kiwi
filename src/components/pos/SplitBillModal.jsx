import { useState, useMemo, useRef, useEffect } from 'react';
import { 
  X, Split, Users, Check, CheckCircle2, 
  Printer, CreditCard, Banknote, Smartphone, Plus, Minus, 
  ArrowRightLeft, Coins, Sparkles, QrCode
} from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { splitItemModifiersForBill } from '../../utils/taxUtils';
import { 
  createSeatChecks, 
  createEvenChecks, 
  settleCheck, 
  areAllChecksSettled, 
  getRemainingBalance, 
  getTotalPaid,
  computeCheckTotals
} from '../../utils/splitCheckEngine';
import { printReceipt } from '../../utils/print';
import { hapticTap } from '../../utils/soundNotifications';
import toast from 'react-hot-toast';
import { getTerminalAdapter, TERMINAL_PROVIDERS } from '../../services/terminal';

export default function SplitBillModal({
  isOpen,
  onClose,
  items = [],
  tableName,
  tableId: _tableId,
  restaurant,
  currency = 'INR',
  orderDiscount = 0,
  orderDiscountType = 'fixed',
  editingOrderId,
  settledChecks = [],
  onSettleCheck,
  onSettleMixedPayment,
  onCompleteOrder
}) {

  // Split Modes: 'mixed' (Split Payment - default) | 'even' (N Ways) | 'custom' (Split by Items)
  const [splitMode, setSplitMode] = useState('mixed');
  const [numEvenGuests, setNumEvenGuests] = useState(2);
  const [activePayingCheckId, setActivePayingCheckId] = useState(null);
  const [movingItemContext, setMovingItemContext] = useState(null); // { item, fromCheckId }
  const [isSettlingMixed, setIsSettlingMixed] = useState(false);

  // Mixed Tender rows (default: UPI + Card, 1-tap switchable to Cash/UPI/Card)
  const [mixedLegs, setMixedLegs] = useState([
    { id: 'leg-1', method: 'upi', amount: '' },
    { id: 'leg-2', method: 'card', amount: '' },
  ]);

  // Smart Terminal Live Dispatch State
  const isMountedRef = useRef(true);
  const terminalTimerRef = useRef(null);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (terminalTimerRef.current) clearTimeout(terminalTimerRef.current);
    };
  }, []);
  const [terminalDispatchCheck, setTerminalDispatchCheck] = useState(null);
  const [terminalDispatchStatus, setTerminalDispatchStatus] = useState('waiting'); // 'waiting' | 'approved' | 'declined'
  const [terminalDispatchSimulated, setTerminalDispatchSimulated] = useState(false);

  // Compute base order subtotal
  const orderSubtotal = useMemo(() => {
    return items.reduce((sum, i) => sum + ((Number(i.price) || 0) + (Number(i.modifierTotal) || 0)) * (Number(i.qty) || 1), 0);
  }, [items]);

  // Overall order total calculation
  const overallTotals = useMemo(() => {
    return computeCheckTotals(items, {
      restaurant,
      orderDiscount,
      orderDiscountType,
      totalOrderSubtotal: orderSubtotal
    });
  }, [items, restaurant, orderDiscount, orderDiscountType, orderSubtotal]);

  // Generate initial checks for Split by Items (Check 1 + empty Check 2 ready for instant item move)
  const [customChecks, setCustomChecks] = useState(() => {
    const seatInitial = createSeatChecks(items, {
      restaurant,
      orderDiscount,
      orderDiscountType,
      sharedHandling: 'separate'
    });
    const baseChecks = seatInitial.map(chk => {
      const settled = settledChecks.find(s => s.checkId === chk.id || (s.seatNumber != null && s.seatNumber === chk.seatNumber));
      if (settled) {
        return {
          ...chk,
          isPaid: true,
          paidAt: settled.paidAt,
          paymentDetails: settled.paymentDetails || { method: settled.paymentMethod, amount: settled.total }
        };
      }
      return chk;
    });
    if (baseChecks.length === 1) {
      return [
        baseChecks[0],
        {
          id: 'check-custom-2',
          checkNumber: 2,
          title: 'Check 2',
          seatNumber: null,
          items: [],
          subtotal: 0,
          taxTotal: 0,
          serviceChargeAmount: 0,
          discountAmount: 0,
          total: 0,
          isPaid: false,
          paidAt: null,
          paymentDetails: null
        }
      ];
    }
    return baseChecks;
  });

  // Even split checks calculation
  const evenChecks = useMemo(() => {
    const evens = createEvenChecks(overallTotals.total, numEvenGuests, items, { restaurant });
    return evens.map(chk => {
      const settled = settledChecks.find(s => s.checkId === chk.id);
      if (settled) {
        return {
          ...chk,
          isPaid: true,
          paidAt: settled.paidAt,
          paymentDetails: settled.paymentDetails || { method: settled.paymentMethod, amount: settled.total }
        };
      }
      return chk;
    });
  }, [overallTotals.total, numEvenGuests, items, restaurant, settledChecks]);

  // Active checks depending on mode
  const currentChecks = useMemo(() => {
    if (splitMode === 'even') return evenChecks;
    return customChecks;
  }, [splitMode, evenChecks, customChecks]);

  // Financial summary
  const checkTotalPaid = useMemo(() => getTotalPaid(currentChecks), [currentChecks]);
  const checkRemainingDue = useMemo(() => getRemainingBalance(currentChecks), [currentChecks]);
  const isOrderFullyPaid = useMemo(() => areAllChecksSettled(currentChecks), [currentChecks]);

  const alreadySettledTotal = useMemo(() => {
    const sum = (settledChecks || []).reduce((acc, c) => acc + (Number(c?.total) || 0), 0);
    return Math.round(sum * 100) / 100;
  }, [settledChecks]);

  const effectiveMixedDue = useMemo(() => {
    return Math.round(Math.max(0, overallTotals.total - alreadySettledTotal) * 100) / 100;
  }, [overallTotals.total, alreadySettledTotal]);

  const mixedEnteredTotal = useMemo(() => {
    return Math.round(mixedLegs.reduce((sum, leg) => sum + Math.max(0, Number(leg.amount) || 0), 0) * 100) / 100;
  }, [mixedLegs]);
  const mixedRemaining = useMemo(() => {
    return Math.round(Math.max(0, effectiveMixedDue - mixedEnteredTotal) * 100) / 100;
  }, [effectiveMixedDue, mixedEnteredTotal]);
  const mixedChange = useMemo(() => {
    return Math.round(Math.max(0, mixedEnteredTotal - effectiveMixedDue) * 100) / 100;
  }, [effectiveMixedDue, mixedEnteredTotal]);

  // Keep customChecks synced when modal reopens or items/discounts/settledChecks change
  const itemsSignature = useMemo(
    () => items.map(i => `${i._lineId || i.id}:${i.qty}:${i.price}:${i.seatNumber ?? ''}`).join('|'),
    [items]
  );
  useEffect(() => {
    if (!isOpen) return;
    setCustomChecks(prev => {
      const seatInitial = createSeatChecks(items, {
        restaurant,
        orderDiscount,
        orderDiscountType,
        sharedHandling: 'separate'
      });
      const baseChecks = seatInitial.map(chk => {
        const settled = settledChecks.find(s => s.checkId === chk.id || (s.seatNumber != null && s.seatNumber === chk.seatNumber));
        if (settled) {
          return {
            ...chk,
            isPaid: true,
            paidAt: settled.paidAt,
            paymentDetails: settled.paymentDetails || { method: settled.paymentMethod, amount: settled.total }
          };
        }
        return chk;
      });
      if (baseChecks.length === 1) {
        const existingCheck2 = prev.find(c => c.id === 'check-custom-2');
        if (existingCheck2 && existingCheck2.items?.length > 0 && !existingCheck2.isPaid) {
          return prev;
        }
        return [
          baseChecks[0],
          {
            id: 'check-custom-2',
            checkNumber: 2,
            title: 'Check 2',
            seatNumber: null,
            items: [],
            subtotal: 0,
            taxTotal: 0,
            serviceChargeAmount: 0,
            discountAmount: 0,
            total: 0,
            isPaid: false,
            paidAt: null,
            paymentDetails: null
          }
        ];
      }
      return baseChecks;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, itemsSignature, orderDiscount, orderDiscountType, settledChecks]);

  const totalPaid = splitMode === 'mixed' ? mixedEnteredTotal : checkTotalPaid;
  const remainingDue = splitMode === 'mixed' ? mixedRemaining : checkRemainingDue;

  if (!isOpen) return null;

  const handleUpdateMixedLeg = (legId, patch) => {
    setMixedLegs(prev => prev.map(l => (l.id === legId ? { ...l, ...patch } : l)));
  };

  const handleFillRemaining = (legId) => {
    hapticTap('light');
    setMixedLegs(prev => {
      const otherSum = prev.reduce((s, l) => (l.id === legId ? s : s + Math.max(0, Number(l.amount) || 0)), 0);
      const fillAmt = Math.max(0, Math.round((effectiveMixedDue - otherSum) * 100) / 100);
      return prev.map(l => (l.id === legId ? { ...l, amount: fillAmt > 0 ? String(fillAmt) : '' } : l));
    });
  };

  const handleAddMixedLeg = () => {
    hapticTap('light');
    setMixedLegs(prev => [
      ...prev,
      { id: `leg-${Date.now()}`, method: 'cash', amount: mixedRemaining > 0 ? String(mixedRemaining) : '' }
    ]);
  };

  const handleRemoveMixedLeg = (legId) => {
    hapticTap('light');
    setMixedLegs(prev => (prev.length <= 2 ? prev : prev.filter(l => l.id !== legId)));
  };

  const handleConfirmMixedPayment = async () => {
    const validLegs = mixedLegs
      .map(l => ({ method: l.method, amount: Math.round((Number(l.amount) || 0) * 100) / 100 }))
      .filter(l => l.amount > 0);
    if (validLegs.length === 0 || mixedEnteredTotal < effectiveMixedDue - 0.01) {
      toast.error(`Please enter full ${formatCurrency(effectiveMixedDue, currency)} across payment methods`);
      return;
    }
    if (isSettlingMixed) return;
    setIsSettlingMixed(true);
    hapticTap('heavy');
    try {
      if (onSettleMixedPayment) {
        await onSettleMixedPayment(validLegs);
      } else {
        onClose();
      }
    } finally {
      if (isMountedRef.current) setIsSettlingMixed(false);
    }
  };

  // Add a blank new check in custom mode
  const handleAddCustomCheck = () => {
    hapticTap('medium');
    const nextNum = customChecks.length + 1;
    const newCheck = {
      id: `check-custom-${Date.now()}`,
      checkNumber: nextNum,
      title: `Check ${nextNum}`,
      seatNumber: null,
      items: [],
      subtotal: 0,
      taxTotal: 0,
      serviceChargeAmount: 0,
      discountAmount: 0,
      total: 0,
      isPaid: false,
      paidAt: null,
      paymentDetails: null
    };
    setCustomChecks([...customChecks, newCheck]);
  };

  // Move item between checks in custom mode
  const handleMoveItemToCheck = (targetCheckId) => {
    if (!movingItemContext) return;
    const { item, fromCheckId, fromIndex } = movingItemContext;
    if (fromCheckId === targetCheckId) {
      setMovingItemContext(null);
      return;
    }

    hapticTap('light');
    setCustomChecks(prev => {
      return prev.map(chk => {
        if (chk.id === fromCheckId) {
          const updatedItems = chk.items.filter((i, idx) => {
            if (item._lineId && i._lineId) return i._lineId !== item._lineId;
            if (typeof fromIndex === 'number') return idx !== fromIndex;
            return i !== item;
          });
          const totals = computeCheckTotals(updatedItems, {
            restaurant,
            orderDiscount,
            orderDiscountType,
            totalOrderSubtotal: orderSubtotal
          });
          return { ...chk, items: updatedItems, ...totals };
        }
        if (chk.id === targetCheckId) {
          const updatedItems = [...chk.items, item];
          const totals = computeCheckTotals(updatedItems, {
            restaurant,
            orderDiscount,
            orderDiscountType,
            totalOrderSubtotal: orderSubtotal
          });
          return { ...chk, items: updatedItems, ...totals };
        }
        return chk;
      });
    });

    setMovingItemContext(null);
  };

  // Print Guest Pre-Bill for a single check
  const handlePrintCheck = (check) => {
    hapticTap('light');
    const printOrder = {
      id: `${editingOrderId || 'ORDER'}-${check.checkNumber}`,
      type: 'dine-in',
      tableName: tableName ? `Table ${tableName} (${check.title})` : check.title,
      total: check.total,
      subtotal: check.subtotal,
      taxTotal: check.taxTotal || 0,
      serviceChargeAmount: check.serviceChargeAmount || 0,
      discountAmount: check.discountAmount || 0,
      paymentMethod: check.isPaid ? (check.paymentDetails?.method || 'Paid') : 'Guest Check (Unpaid)',
      isPaid: check.isPaid,
      currency
    };

    printReceipt({
      restaurant,
      order: printOrder,
      items: check.items.length > 0 ? check.items : items,
      taxInfo: check.taxInfo,
      staffName: 'Server'
    });
    toast.success(`Printing ${check.title} pre-bill...`, { icon: '🖨️' });
  };

  // Print all guest checks in one batch
  const handlePrintAllChecks = () => {
    hapticTap('medium');
    currentChecks.forEach((chk, idx) => {
      setTimeout(() => {
        handlePrintCheck(chk);
      }, idx * 250);
    });
  };

  // Execute final check settlement
  const executeCheckSettlement = async (check, method, paymentDetails) => {
    if (splitMode === 'even') {
      const updated = settleCheck(currentChecks, check.id, paymentDetails);
      if (onSettleCheck) {
        await onSettleCheck(check, method, paymentDetails);
      }
      setActivePayingCheckId(null);
      toast.success(`${check.title} settled via ${method.toUpperCase()}!`, { icon: '💳' });

      if (areAllChecksSettled(updated)) {
        toast.success(`Table ${tableName || ''} completely settled!`, { icon: '🎉', duration: 4000 });
        if (onCompleteOrder) onCompleteOrder();
      }
    } else {
      const updated = settleCheck(customChecks, check.id, paymentDetails);
      setCustomChecks(updated);
      if (onSettleCheck) {
        await onSettleCheck(check, method, paymentDetails);
      }
      setActivePayingCheckId(null);
      toast.success(`${check.title} settled via ${method.toUpperCase()}!`, { icon: '💳' });

      setTimeout(() => {
        handlePrintCheck({ ...check, isPaid: true, paymentDetails });
      }, 100);

      if (areAllChecksSettled(updated)) {
        toast.success(`All checks paid! Table ${tableName || ''} is now free!`, { icon: '🎉', duration: 4000 });
        if (onCompleteOrder) onCompleteOrder();
      }
    }
  };

  // Settle individual check payment
  const handlePayCheck = async (check, method) => {
    hapticTap('heavy');

    if (method === 'terminal') {
      const adapter = getTerminalAdapter(restaurant?.terminalConfig);
      const isSimulatedProvider = (restaurant?.terminalConfig?.provider || 'simulator') === 'simulator' || Boolean(restaurant?.terminalConfig?.demoMode);
      setTerminalDispatchSimulated(isSimulatedProvider);
      setTerminalDispatchCheck(check);
      setTerminalDispatchStatus('waiting');
      try {
        const res = await adapter.initiatePayment({
          amount: check.total,
          currency,
          orderId: check.id,
          terminalId: restaurant?.terminalConfig?.terminalId
        });
        if (!isMountedRef.current) return;
        if (res?.status === 'DECLINED' || res?.success === false) {
          setTerminalDispatchCheck(null);
          setTerminalDispatchStatus('declined');
          toast.error(res?.errorMessage || 'Terminal payment declined');
          return;
        }
        if (res?.status === 'APPROVED') {
          setTerminalDispatchStatus('approved');
          const paymentDetails = {
            method: 'terminal',
            amount: check.total,
            authCode: res.authCode || null,
            rrn: res.rrn || null,
            cardBrand: res.cardBrand || 'Contactless EMV',
            provider: res.provider || restaurant?.terminalConfig?.provider || 'terminal',
            terminalId: res.terminalId || restaurant?.terminalConfig?.terminalId || 'COUNTER-01',
            paidAt: new Date().toISOString()
          };
          if (terminalTimerRef.current) clearTimeout(terminalTimerRef.current);
          terminalTimerRef.current = setTimeout(() => {
            if (!isMountedRef.current) return;
            setTerminalDispatchCheck(null);
            executeCheckSettlement(check, 'terminal', paymentDetails);
          }, 700);
          return;
        }
        setTerminalDispatchSimulated(Boolean(isSimulatedProvider || res?.isSimulated));
      } catch (err) {
        console.warn('Terminal init error:', err);
        if (!isMountedRef.current) return;
        setTerminalDispatchCheck(null);
        setTerminalDispatchStatus('declined');
        toast.error(err?.message || 'Terminal payment initiation failed');
      }
      return;
    }

    const paymentDetails = {
      method,
      amount: check.total,
      paidAt: new Date().toISOString()
    };
    await executeCheckSettlement(check, method, paymentDetails);
  };

  // Approve Terminal card payment
  const handleTerminalApprove = async (check) => {
    hapticTap('heavy');
    setTerminalDispatchStatus('approved');
    const paymentDetails = {
      method: 'terminal',
      amount: check.total,
      authCode: `AUTH_${Math.floor(100000 + Math.random() * 900000)}`,
      rrn: `RRN_${Date.now()}`,
      cardBrand: 'Contactless EMV',
      provider: restaurant?.terminalConfig?.provider || 'pax',
      terminalId: restaurant?.terminalConfig?.terminalId || 'COUNTER-01',
      paidAt: new Date().toISOString()
    };
    if (terminalTimerRef.current) clearTimeout(terminalTimerRef.current);
    terminalTimerRef.current = setTimeout(() => {
      if (!isMountedRef.current) return;
      setTerminalDispatchCheck(null);
      executeCheckSettlement(check, 'terminal', paymentDetails);
    }, 700);
  };

  return (
    <div className="pos-split-modal-backdrop" onClick={onClose}>
      <div 
        className="pos-split-modal-container" 
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-labelledby="split-modal-title"
      >
        {/* Top Header */}
        <div className="pos-split-header">
          <div className="pos-split-header-left">
            <div className="pos-split-badge">
              <Split size={14} className="pos-split-badge-icon" />
              <span>Split Bill & Payment</span>
            </div>
            <h2 id="split-modal-title" className="pos-split-title">
              {tableName ? `Table ${tableName}` : 'Current Order'}
              <span className="pos-split-item-count">({items.reduce((s, i) => s + i.qty, 0)} items)</span>
            </h2>
          </div>

          <div className="pos-split-header-stats">
            <div className="split-stat-box">
              <span className="split-stat-label">Total Bill</span>
              <span className="split-stat-val val--total">{formatCurrency(overallTotals.total, currency)}</span>
            </div>
            <div className="split-stat-box">
              <span className="split-stat-label">{splitMode === 'mixed' ? 'Entered' : 'Paid So Far'}</span>
              <span className="split-stat-val val--paid">{formatCurrency(totalPaid, currency)}</span>
            </div>
            <div className="split-stat-box">
              <span className="split-stat-label">Remaining</span>
              <span className="split-stat-val val--due">{formatCurrency(remainingDue, currency)}</span>
            </div>
            <button 
              type="button" 
              className="pos-split-close-btn"
              onClick={onClose}
              title="Close split modal"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Mode Selector Tabs */}
        <div className="pos-split-controls-bar">
          <div className="pos-split-segmented-tabs">
            <div
              className="pos-split-glider"
              style={{
                transform: `translate3d(calc(${splitMode === 'mixed' ? 0 : splitMode === 'even' ? 1 : 2} * (100% + 4px)), 0, 0)`
              }}
              aria-hidden="true"
            />
            <button
              type="button"
              className={`pos-split-tab ${splitMode === 'mixed' ? 'active' : ''}`}
              onClick={() => { hapticTap('light'); setSplitMode('mixed'); }}
            >
              <Coins size={15} />
              <span>Split Payment</span>
            </button>
            <button
              type="button"
              className={`pos-split-tab ${splitMode === 'even' ? 'active' : ''}`}
              onClick={() => { hapticTap('light'); setSplitMode('even'); }}
            >
              <Users size={15} />
              <span>Split Evenly</span>
            </button>
            <button
              type="button"
              className={`pos-split-tab ${splitMode === 'custom' ? 'active' : ''}`}
              onClick={() => { hapticTap('light'); setSplitMode('custom'); }}
            >
              <ArrowRightLeft size={15} />
              <span>Split by Items</span>
            </button>
          </div>

          {/* Sub-controls depending on mode */}
          {splitMode !== 'mixed' && (
            <div className="pos-split-sub-controls">
              {splitMode === 'even' && (
                <div className="pos-split-even-picker">
                  <span className="pos-split-toggle-label">People:</span>
                  {[2, 3, 4, 5, 6].map(num => (
                    <button
                      key={num}
                      type="button"
                      className={`split-pill-btn ${numEvenGuests === num ? 'active' : ''}`}
                      onClick={() => { hapticTap('light'); setNumEvenGuests(num); }}
                    >
                      {num}
                    </button>
                  ))}
                  <div className="split-stepper">
                    <button 
                      type="button" 
                      className="split-stepper-btn"
                      onClick={() => { hapticTap('light'); setNumEvenGuests(prev => Math.max(2, prev - 1)); }}
                    >
                      <Minus size={12} />
                    </button>
                    <span className="split-stepper-val">{numEvenGuests}</span>
                    <button 
                      type="button" 
                      className="split-stepper-btn"
                      onClick={() => { hapticTap('light'); setNumEvenGuests(prev => Math.min(20, prev + 1)); }}
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                </div>
              )}

              {splitMode === 'custom' && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm pos-split-add-check-btn"
                  onClick={handleAddCustomCheck}
                >
                  <Plus size={14} /> Add Check
                </button>
              )}

              <button
                type="button"
                className="btn btn-ghost btn-sm pos-split-print-all-btn"
                onClick={handlePrintAllChecks}
                title="Print all checks"
              >
                <Printer size={14} /> Print All
              </button>
            </div>
          )}
        </div>

        {/* Moving item prompt banner */}
        {splitMode === 'custom' && movingItemContext && (
          <div className="pos-split-move-banner">
            <span className="move-banner-text">
              Tap destination check for: <strong>{movingItemContext.item.name}</strong> ({formatCurrency(movingItemContext.item.price * movingItemContext.item.qty, currency)})
            </span>
            <button
              type="button"
              className="move-banner-cancel"
              onClick={() => setMovingItemContext(null)}
            >
              Cancel
            </button>
          </div>
        )}

        {/* Mode Body */}
        {splitMode === 'mixed' ? (
          <div style={{ padding: '18px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, color: 'var(--color-label-secondary, #94a3b8)', fontWeight: 500 }}>
              Split a single bill across Cash, UPI, or Card (e.g., ₹120 UPI + ₹220 Card).
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {mixedLegs.map((leg, idx) => (
                <div key={leg.id} className="sbm-leg-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="sbm-leg-index">
                      #{idx + 1}
                    </span>
                    {[
                      { id: 'cash', label: 'Cash', icon: Banknote },
                      { id: 'upi', label: 'UPI', icon: QrCode },
                      { id: 'card', label: 'Card', icon: CreditCard },
                    ].map(opt => {
                      const Icon = opt.icon;
                      const active = leg.method === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`sbm-method-btn ${active ? 'active' : ''}`}
                          onClick={() => { hapticTap('light'); handleUpdateMixedLeg(leg.id, { method: opt.id }); }}
                        >
                          <Icon size={14} />
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
                    {mixedRemaining > 0.01 && (
                      <button
                        type="button"
                        className="sbm-fill-btn"
                        onClick={() => handleFillRemaining(leg.id)}
                      >
                        Fill {formatCurrency(mixedRemaining, currency)}
                      </button>
                    )}

                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      placeholder="0"
                      value={leg.amount}
                      onChange={(e) => handleUpdateMixedLeg(leg.id, { amount: e.target.value })}
                      aria-label={`Payment ${idx + 1} amount`}
                      className="sbm-amount-input"
                    />

                    {mixedLegs.length > 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveMixedLeg(leg.id)}
                        title="Remove payment method"
                        className="sbm-remove-btn"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div>
              <button
                type="button"
                onClick={handleAddMixedLeg}
                className="btn btn-secondary btn-sm"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <Plus size={14} /> Add Payment Method
              </button>
            </div>
          </div>
        ) : (
        <div className="pos-split-checks-grid">
          {currentChecks.map((check) => {
            const isPayingThis = activePayingCheckId === check.id;
            const isDestinationForMove = movingItemContext && movingItemContext.fromCheckId !== check.id;

            return (
              <div 
                key={check.id} 
                className={`pos-split-check-card ${check.isPaid ? 'is-paid' : ''} ${isDestinationForMove ? 'destination-highlight' : ''}`}
                onClick={() => {
                  if (isDestinationForMove) {
                    handleMoveItemToCheck(check.id);
                  }
                }}
              >
                {/* Check Header */}
                <div className="check-card-header">
                  <div className="check-title-group">
                    <span className="check-card-badge">#{check.checkNumber}</span>
                    <h3 className="check-card-title">{check.title}</h3>
                  </div>

                  {check.isPaid ? (
                    <span className="check-status-pill status--paid">
                      <CheckCircle2 size={12} /> Paid ({check.paymentDetails?.method?.toUpperCase() || 'PAID'})
                    </span>
                  ) : (
                    <span className="check-status-pill status--unpaid">
                      Unpaid
                    </span>
                  )}
                </div>

                {/* Items List */}
                <div className="check-card-items-wrap">
                  {check.isEvenSplit ? (
                    <div className="check-even-message">
                      <Sparkles size={16} className="even-icon" />
                      <span>Equal {100 / numEvenGuests}% share of table check</span>
                    </div>
                  ) : (check.items && check.items.length > 0) ? (
                    <div className="check-items-list">
                      {check.items.map((it, idx) => (
                        <div key={`${it.id}-${idx}`} className="check-item-row">
                          <div className="check-item-qty">{it.qty}x</div>
                          <div className="check-item-info">
                            <span className="check-item-name">{it.name}</span>
                            {it.selectedModifiers?.length > 0 && (() => {
                              const { variants, addons } = splitItemModifiersForBill(it);
                              const modLabels = [...variants, ...addons.map(a => a.name)];
                              if (modLabels.length === 0) return null;
                              return (
                                <span className="check-item-mods">
                                  {modLabels.join(', ')}
                                </span>
                              );
                            })()}
                          </div>
                          <div className="check-item-price">
                            {formatCurrency(((Number(it.price) || 0) + (Number(it.modifierTotal) || 0)) * it.qty, currency)}
                          </div>

                          {/* Move Item button in custom mode */}
                          {splitMode === 'custom' && !check.isPaid && (
                            <button
                              type="button"
                              className="check-item-move-btn"
                              title="Move item to another check"
                              onClick={(e) => {
                                e.stopPropagation();
                                hapticTap('light');
                                setMovingItemContext({ item: it, fromCheckId: check.id, fromIndex: idx });
                              }}
                            >
                              <ArrowRightLeft size={12} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="check-card-empty">
                      <span>No items in this check yet.</span>
                      {isDestinationForMove && (
                        <span className="tap-to-move-hint">Tap here to move item here</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Totals Breakdown */}
                <div className="check-card-footer">
                  <div className="check-totals-row sub">
                    <span>Subtotal:</span>
                    <span>{formatCurrency(check.subtotal, currency)}</span>
                  </div>
                  {check.taxTotal > 0 && (
                    <div className="check-totals-row sub">
                      <span>Tax:</span>
                      <span>{formatCurrency(check.taxTotal, currency)}</span>
                    </div>
                  )}
                  {check.serviceChargeAmount > 0 && (
                    <div className="check-totals-row sub">
                      <span>Service Charge:</span>
                      <span>{formatCurrency(check.serviceChargeAmount, currency)}</span>
                    </div>
                  )}
                  {check.discountAmount > 0 && (
                    <div className="check-totals-row sub discount">
                      <span>Discount:</span>
                      <span>-{formatCurrency(check.discountAmount, currency)}</span>
                    </div>
                  )}
                  <div className="check-totals-row grand">
                    <span className="grand-label">Total Due:</span>
                    <span className="grand-amount">{formatCurrency(check.total, currency)}</span>
                  </div>

                  {/* Actions Bar */}
                  <div className="check-actions-bar">
                    <button
                      type="button"
                      className="btn-check-action btn-print-check"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePrintCheck(check);
                      }}
                      title="Print check receipt"
                    >
                      <Printer size={13} />
                      <span>Print</span>
                    </button>

                    {check.isPaid ? (
                      <div className="check-settled-stamp">
                        <Check size={14} /> Settled
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn-check-action btn-pay-check"
                        onClick={(e) => {
                          e.stopPropagation();
                          hapticTap('light');
                          setActivePayingCheckId(isPayingThis ? null : check.id);
                        }}
                      >
                        <CreditCard size={13} />
                        <span>Pay {formatCurrency(check.total, currency)}</span>
                      </button>
                    )}
                  </div>

                  {/* Inline Payment Tender Sheet */}
                  {isPayingThis && !check.isPaid && (
                    <div className="check-tender-popup" onClick={e => e.stopPropagation()}>
                      <div className="tender-popup-title">
                        <span>Select Tender for #{check.checkNumber}</span>
                        <button type="button" onClick={() => setActivePayingCheckId(null)}>✕</button>
                      </div>
                      <div className="tender-buttons-row">
                        <button
                          type="button"
                          className="tender-btn tender--cash"
                          onClick={() => handlePayCheck(check, 'cash')}
                        >
                          <Banknote size={15} />
                          <span>Cash</span>
                        </button>
                        <button
                          type="button"
                          className="tender-btn tender--card"
                          onClick={() => handlePayCheck(check, 'card')}
                        >
                          <CreditCard size={15} />
                          <span>Card</span>
                        </button>
                        <button
                          type="button"
                          className="tender-btn tender--upi"
                          onClick={() => handlePayCheck(check, 'upi')}
                        >
                          <Smartphone size={15} />
                          <span>UPI</span>
                        </button>
                        <button
                          type="button"
                          className="tender-btn tender--terminal"
                          onClick={() => handlePayCheck(check, 'terminal')}
                        >
                          <Coins size={15} />
                          <span>Terminal</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        )}

        {/* Modal Bottom Sticky Bar */}
        <div className="pos-split-bottom-bar">
          <div className="bottom-bar-left">
            <span className="bottom-bar-summary">
              {splitMode === 'mixed' ? (
                mixedRemaining > 0.01 ? (
                  <span>
                    Remaining to allocate: <strong>{formatCurrency(mixedRemaining, currency)}</strong>
                  </span>
                ) : (
                  <span className="summary--all-paid">
                    <CheckCircle2 size={16} /> Ready to settle {formatCurrency(effectiveMixedDue, currency)}
                    {mixedChange > 0.01 ? ` (Change: ${formatCurrency(mixedChange, currency)})` : ''}
                  </span>
                )
              ) : isOrderFullyPaid ? (
                <span className="summary--all-paid">
                  <CheckCircle2 size={16} /> All {currentChecks.length} checks fully paid & settled
                </span>
              ) : (
                <span>
                  Remaining balance to settle: <strong>{formatCurrency(remainingDue, currency)}</strong>
                </span>
              )}
            </span>
          </div>

          <div className="bottom-bar-right" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {splitMode === 'mixed' ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-md"
                  onClick={onClose}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-md"
                  disabled={isSettlingMixed || mixedEnteredTotal < effectiveMixedDue - 0.01}
                  onClick={handleConfirmMixedPayment}
                  style={{
                    background: mixedEnteredTotal >= effectiveMixedDue - 0.01 ? '#10b981' : undefined,
                    borderColor: mixedEnteredTotal >= effectiveMixedDue - 0.01 ? '#10b981' : undefined,
                    fontWeight: 800,
                  }}
                >
                  <Check size={16} />
                  {isSettlingMixed ? 'Settling...' : `Complete Payment (${formatCurrency(effectiveMixedDue, currency)})`}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-md"
                onClick={onClose}
              >
                Done / Return to Register
              </button>
            )}
          </div>
        </div>

        {/* Smart Terminal Live Dispatch Overlay */}
        {terminalDispatchCheck && (
          <div className="pos-split-terminal-overlay" onClick={e => e.stopPropagation()}>
            <div className="terminal-dispatch-card">
              <div className="terminal-dispatch-header">
                <div className="terminal-header-title">
                  <CreditCard size={17} />
                  <span>
                    📟 {(TERMINAL_PROVIDERS.find(p => p.id === (restaurant?.terminalConfig?.provider || 'simulator'))?.name) || 'Smart Card Terminal'}
                  </span>
                </div>
                <button
                  type="button"
                  className="terminal-close-btn"
                  onClick={() => setTerminalDispatchCheck(null)}
                >
                  ✕
                </button>
              </div>

              <div className="terminal-dispatch-body">
                <div className="terminal-amount-badge">
                  <span className="terminal-amount-label">{terminalDispatchCheck.title} · Amount Pushed</span>
                  <span className="terminal-amount-val">{formatCurrency(terminalDispatchCheck.total, currency)}</span>
                </div>

                <div className="terminal-nfc-wave">
                  <div className="nfc-pulse-ring ring-1" />
                  <div className="nfc-pulse-ring ring-2" />
                  <div className="nfc-center-icon">
                    <Smartphone size={32} />
                  </div>
                </div>

                <div className="terminal-status-message">
                  {terminalDispatchStatus === 'waiting' && (
                    <>
                      <div className="status-primary">Ready for Card or Mobile Tap</div>
                      <div className="status-sub">Customer taps contactless Apple Pay, Google Pay, or inserts chip card</div>
                    </>
                  )}
                  {terminalDispatchStatus === 'approved' && (
                    <>
                      <div className="status-primary text-emerald">Card Payment Approved ⚡</div>
                      <div className="status-sub">Updating check and firing thermal receipt...</div>
                    </>
                  )}
                </div>

                <div className="terminal-sim-actions">
                  {terminalDispatchSimulated && (
                    <button
                      type="button"
                      className="btn btn-primary btn-md btn-simulate-tap"
                      onClick={() => handleTerminalApprove(terminalDispatchCheck)}
                    >
                      <CheckCircle2 size={16} />
                      <span>Customer Taps Card / Phone</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm btn-cancel-terminal"
                    onClick={() => setTerminalDispatchCheck(null)}
                  >
                    Cancel Transaction
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
