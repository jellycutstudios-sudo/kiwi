import { useState, useEffect, useRef } from 'react';
import { X, Minus, Plus, Hash, Trash2, Clock, Check, ShoppingBag, ChevronDown, Delete } from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getItemVisuals } from '../../utils/itemVisuals';
import { hapticTap } from '../../utils/soundNotifications';
import TouchQuantityPadModal from './TouchQuantityPadModal';

const QUICK_QTY_PRESETS = [2, 3, 5, 10];
// Pre-add mode uses a richer numpad — Set presets + Add presets
const PAD_SET_PRESETS = [1, 2, 5, 10, 20, 50, 100];
const PAD_ADD_PRESETS = [1, 5, 10, 20];
const PAD_DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 'clear', 0, 'del'];
const QUICK_NOTE_PRESETS = [
  'Less Spicy',
  'Extra Spicy',
  'No Onion',
  'No Garlic',
];
const COURSE_OPTIONS = ['Starters', 'Mains', 'Desserts', 'Drinks'];

export default function CartItemEditModal({
  item,
  currency,
  orderType = 'dine-in',
  onSave,
  onRemove,
  onClose,
  /** pre-add mode: opened from menu card long-press before item is in cart.
   *  Hides Remove, changes Save label to "Add to Cart". */
  mode = 'edit',
}) {
  const isPreAdd = mode === 'pre-add';
  const [prevItem, setPrevItem] = useState(item);
  const [qty, setQty] = useState(item?.qty ?? 1);
  const [itemNote, setItemNote] = useState(item?.itemNote || item?.notes || '');
  const [prepState, setPrepState] = useState(item?.prepState || 'fired');
  const [course, setCourse] = useState(item?.course || 'Mains');
  const [seatNumber, setSeatNumber] = useState(item?.seatNumber ?? null);
  const [isTakeaway, setIsTakeaway] = useState(Boolean(item?.isTakeaway));
  const [isKeypadOpen, setIsKeypadOpen] = useState(false);
  const [showMore, setShowMore] = useState(Boolean(item?.seatNumber));
  const [padPristine, setPadPristine] = useState(true);

  const modalRef = useRef(null);
  useFocusTrap(modalRef, !!item && !isKeypadOpen);

  if (item !== prevItem) {
    setPrevItem(item);
    if (item) {
      setQty(item.qty ?? 1);
      setItemNote(item.itemNote || item?.notes || '');
      setPrepState(item.prepState || 'fired');
      setCourse(item.course || 'Mains');
      setSeatNumber(item.seatNumber ?? null);
      setIsTakeaway(Boolean(item.isTakeaway));
      setIsKeypadOpen(false);
      setShowMore(Boolean(item.seatNumber));
      setPadPristine(true);
    }
  }

  useEffect(() => {
    if (!item || isKeypadOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [item, isKeypadOpen, onClose]);

  if (!item) return null;

  const effectiveQty = Math.max(1, parseInt(qty, 10) || 1);
  const unitPrice = Number(item.price) || 0;
  const lineTotal = unitPrice * effectiveQty;
  const visuals = getItemVisuals(item);

  const handleDec = () => {
    hapticTap('light');
    setQty(prev => Math.max(1, (parseInt(prev, 10) || 1) - 1));
  };

  const handleInc = () => {
    hapticTap('light');
    setQty(prev => Math.min(999, (parseInt(prev, 10) || 1) + 1));
  };

  const handleQtyChange = (e) => {
    const val = e.target.value;
    if (val === '') { setQty(''); return; }
    const clean = val.replace(/[^0-9]/g, '');
    if (clean === '') { setQty(''); return; }
    const parsed = parseInt(clean, 10);
    if (!isNaN(parsed)) setQty(Math.min(999, parsed));
  };

  const handleQtyBlur = () => {
    const parsed = parseInt(qty, 10);
    if (isNaN(parsed) || parsed < 1) setQty(1);
  };

  // Inline numpad handlers (pre-add mode only)
  const handlePadDigit = (d) => {
    hapticTap('light');
    if (d === 'clear') {
      setQty(1);
      setPadPristine(true);
      return;
    }
    if (d === 'del') {
      setPadPristine(false);
      setQty(prev => {
        const s = String(prev === '' ? '' : prev);
        return s.length > 1 ? s.slice(0, -1) : 1;
      });
      return;
    }
    setQty(prev => {
      const s = String(prev === '' ? '' : prev);
      const next = padPristine ? (d === 0 ? '10' : String(d)) : String(s) + String(d);
      const n = parseInt(next, 10);
      return isNaN(n) ? 1 : Math.min(999, n);
    });
    setPadPristine(false);
  };

  const handlePadSet = (n) => {
    hapticTap('light');
    setQty(n);
    setPadPristine(false);
  };

  const handlePadAdd = (n) => {
    hapticTap('light');
    setQty(prev => Math.min(999, (parseInt(prev, 10) || 1) + n));
    setPadPristine(false);
  };

  const toggleNotePreset = (preset) => {
    hapticTap('light');
    setItemNote(prev => {
      const parts = (prev || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      const existsIdx = parts.findIndex(p => p.toLowerCase() === preset.toLowerCase());
      if (existsIdx >= 0) {
        parts.splice(existsIdx, 1);
      } else {
        parts.push(preset);
      }
      return parts.join(', ');
    });
  };

  const hasPreset = (preset) => {
    const parts = (itemNote || '')
      .split(',')
      .map(s => s.trim().toLowerCase());
    return parts.includes(preset.toLowerCase());
  };

  const handleSave = () => {
    hapticTap('medium');
    onSave({
      qty: effectiveQty,
      itemNote: (itemNote || '').trim(),
      prepState,
      course,
      seatNumber: orderType === 'dine-in' ? seatNumber : null,
      isTakeaway: orderType === 'dine-in' ? isTakeaway : false,
    });
  };

  const handleRemove = () => {
    hapticTap('medium');
    onRemove();
  };

  const isAlreadyCooked = item.status === 'ready' || item.status === 'served';

  const pillSurface = {
    background: 'var(--color-bg-secondary)',
    border: '1px solid transparent',
  };

  return (
    <div
      className="modal-overlay"
      onClick={e => e.target === e.currentTarget && onClose()}
      style={{ zIndex: 9998 }}
    >
      <div
        className="modal cime-modal animate-slide-up"
        ref={modalRef}
        style={{ maxWidth: isPreAdd ? 580 : 520, width: isPreAdd ? 'min(580px, 95vw)' : 'min(520px, 94vw)' }}
        role="dialog"
        aria-modal="true"
        aria-label={isPreAdd ? `Quick add ${item.name}` : `Edit ${item.name}`}
      >
        {/* Header */}
        <div className="modal-header cime-header" style={{ padding: '16px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div
              className="dish-monogram-badge"
              data-palette={visuals.palette}
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: visuals.bg,
                border: `1px solid ${visuals.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <span className="dish-monogram-text" style={{ color: visuals.color, fontSize: 15, fontWeight: 800 }}>
                {visuals.monogram}
              </span>
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <h2
                  className="modal-title"
                  style={{ fontSize: 17, fontWeight: 800, margin: 0, letterSpacing: '-0.01em' }}
                >
                  {item.name}
                </h2>
                {item.selectedModifiers?.length > 0 && (
                  <div className="cart-item-modifiers-inline">
                    {item.selectedModifiers.map((m, idx) => (
                      <span key={idx} className="cart-modifier-chip">
                        +{m.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--color-label-secondary)', marginTop: 1 }}>
                {formatCurrency(unitPrice, currency)} each
              </div>
            </div>
          </div>

          <button
            type="button"
            className="cime-close-btn"
            onClick={onClose}
            aria-label="Close item editor"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body — Toast Neutral Charcoal Keys, Zero Green/Blue Visual Noise */}
        <div
          className="modal-body cime-body"
          style={{
            maxHeight: '78vh',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            padding: '18px 20px',
          }}
        >
          {/* 1. Quantity — inline numpad for pre-add, compact stepper for edit */}
          {isPreAdd ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {/* Big qty display */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--color-bg-secondary)', borderRadius: 12, padding: '10px 16px' }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-label-secondary)' }}>Quantity</span>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <span style={{ fontSize: 42, fontWeight: 800, color: 'var(--color-label)', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{effectiveQty}</span>
                  <span style={{ fontSize: 14, color: 'var(--color-label-secondary)', fontWeight: 600 }}>× {formatCurrency(unitPrice, currency).replace(/\.00$/, '')}</span>
                  <span style={{ fontSize: 16, fontWeight: 800, color: 'var(--color-tint, #22c55e)' }}>{formatCurrency(lineTotal, currency).replace(/\.00$/, '')}</span>
                </div>
              </div>

              {/* Set row */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', flexShrink: 0 }}>Set</span>
                <div style={{ display: 'flex', gap: 5, flex: 1, flexWrap: 'wrap' }}>
                  {PAD_SET_PRESETS.map(n => (
                    <button
                      key={n}
                      type="button"
                      className={`cime-chip ${effectiveQty === n ? 'is-active' : ''}`}
                      onClick={() => handlePadSet(n)}
                      style={{ height: 36, fontSize: 13.5, fontWeight: 700, flex: '1 0 auto', minWidth: 36 }}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              {/* Add row */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', flexShrink: 0 }}>Add</span>
                <div style={{ display: 'flex', gap: 5, flex: 1 }}>
                  {PAD_ADD_PRESETS.map(n => (
                    <button
                      key={n}
                      type="button"
                      className="cime-chip"
                      onClick={() => handlePadAdd(n)}
                      style={{ height: 36, fontSize: 13.5, fontWeight: 700, flex: 1 }}
                    >
                      +{n}
                    </button>
                  ))}
                </div>
              </div>

              {/* Digit grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                {PAD_DIGITS.map((d) => {
                  if (d === 'clear') {
                    return (
                      <button
                        key="clear"
                        type="button"
                        className="cime-pad-key"
                        onClick={() => handlePadDigit('clear')}
                        aria-label="Clear quantity"
                        style={{ fontSize: 14, fontWeight: 700, color: '#f87171', background: 'rgba(239, 68, 68, 0.1)', borderColor: 'rgba(239, 68, 68, 0.22)' }}
                      >
                        Clear
                      </button>
                    );
                  }
                  if (d === 'del') {
                    return (
                      <button
                        key="del"
                        type="button"
                        className="cime-pad-key"
                        onClick={() => handlePadDigit('del')}
                        aria-label="Delete"
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      >
                        <Delete size={18} strokeWidth={2.2} />
                      </button>
                    );
                  }
                  return (
                    <button
                      key={d}
                      type="button"
                      className="cime-pad-key"
                      onClick={() => handlePadDigit(d)}
                      style={{ fontSize: 22, fontWeight: 700 }}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            /* Edit mode — compact stepper */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="cime-stepper-btn"
                  onClick={handleDec}
                  disabled={effectiveQty <= 1}
                  aria-label="Decrease item quantity"
                >
                  <Minus size={18} strokeWidth={2.6} />
                </button>

                <input
                  type="text"
                  inputMode="none"
                  pattern="[0-9]*"
                  className="cime-qty-input"
                  value={qty}
                  readOnly
                  tabIndex={-1}
                  onFocus={e => e.target.blur()}
                  onClick={() => {
                    hapticTap('light');
                    setIsKeypadOpen(true);
                  }}
                  aria-label="Edit item quantity"
                  style={{ cursor: 'pointer' }}
                />

                <button
                  type="button"
                  className="cime-stepper-btn"
                  onClick={handleInc}
                  aria-label="Increase item quantity"
                >
                  <Plus size={18} strokeWidth={2.6} />
                </button>

                <button
                  type="button"
                  className="cime-stepper-btn"
                  onClick={() => {
                    hapticTap('light');
                    setIsKeypadOpen(true);
                  }}
                  title="Open Touch Number Pad"
                  aria-label="Open Touch Number Pad"
                >
                  <Hash size={17} strokeWidth={2.4} />
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                {QUICK_QTY_PRESETS.map(n => {
                  const isSelected = effectiveQty === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      className={`cime-chip ${isSelected ? 'is-active' : ''}`}
                      onClick={() => {
                        hapticTap('light');
                        setQty(n);
                      }}
                      style={{ height: 42, fontSize: 14.5 }}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. Fast 1-Tap Kitchen Toggles */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: orderType === 'dine-in' ? '1fr 1fr' : '1fr',
              gap: 8,
            }}
          >
            <button
              type="button"
              className={`cime-toggle-btn tint-hold ${prepState === 'hold' ? 'is-amber' : ''}`}
              onClick={() => {
                hapticTap('light');
                setPrepState(prev => (prev === 'hold' ? 'fired' : 'hold'));
              }}
            >
              <Clock size={14} />
              {prepState === 'hold' ? 'On Hold (Tap to Fire)' : 'Hold Item'}
            </button>

            {orderType === 'dine-in' && (
              <button
                type="button"
                className={`cime-toggle-btn tint-pack ${isTakeaway ? 'is-teal' : ''}`}
                disabled={isAlreadyCooked}
                onClick={() => {
                  hapticTap('light');
                  setIsTakeaway(prev => !prev);
                }}
                title={isAlreadyCooked ? 'Locked · Already cooked/ready' : 'Pack this item as takeaway'}
              >
                <ShoppingBag size={14} />
                {isAlreadyCooked ? 'Pack / Takeaway · Locked' : 'Pack / Takeaway'}
              </button>
            )}
          </div>

          {/* 3. Kitchen Note */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="text"
                className="cime-note-input"
                placeholder="Kitchen note (e.g. No sauce, extra hot)..."
                value={itemNote}
                onChange={e => setItemNote(e.target.value)}
                aria-label="Kitchen note"
              />
              {itemNote && (
                <button
                  type="button"
                  onClick={() => {
                    hapticTap('light');
                    setItemNote('');
                  }}
                  style={{
                    ...pillSurface,
                    height: 46,
                    padding: '0 14px',
                    borderRadius: 10,
                    color: '#f87171',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  Clear
                </button>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 7 }}>
              {QUICK_NOTE_PRESETS.map(preset => {
                const active = hasPreset(preset);
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`cime-chip ${active ? 'is-active' : ''}`}
                    onClick={() => toggleNotePreset(preset)}
                    style={{ height: 38, fontSize: 12.5 }}
                  >
                    {active && <Check size={12} strokeWidth={3} />}
                    {preset}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Collapsible Course & Seat */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              className="cime-disclosure-btn"
              onClick={() => {
                hapticTap('light');
                setShowMore(prev => !prev);
              }}
              aria-expanded={showMore}
            >
              <span>
                {orderType === 'dine-in' ? 'Course & Seat' : 'Course'} ·{' '}
                <strong style={{ color: 'var(--color-label)' }}>
                  {course}
                  {orderType === 'dine-in' && seatNumber ? ` · Seat ${seatNumber}` : ''}
                </strong>
              </span>
              <ChevronDown
                size={14}
                style={{
                  transform: showMore ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 0.15s ease',
                }}
              />
            </button>

            {showMore && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  {COURSE_OPTIONS.map(c => (
                    <button
                      key={c}
                      type="button"
                      className={`cime-chip ${course === c ? 'is-active' : ''}`}
                      onClick={() => {
                        hapticTap('light');
                        setCourse(c);
                      }}
                      style={{ height: 38, fontSize: 13 }}
                    >
                      {c}
                    </button>
                  ))}
                </div>

                {orderType === 'dine-in' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                    {[null, 1, 2, 3, 4].map(s => {
                      const active = (seatNumber ?? null) === s;
                      return (
                        <button
                          key={String(s)}
                          type="button"
                          className={`cime-chip ${active ? 'is-active' : ''}`}
                          onClick={() => {
                            hapticTap('light');
                            setSeatNumber(s);
                          }}
                          style={{ height: 38, fontSize: 13 }}
                        >
                          {s === null ? 'No Seat' : `Seat ${s}`}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="modal-footer" style={{ padding: '14px 20px', gap: 10 }}>
          {!isPreAdd && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleRemove}
              style={{
                height: 52,
                padding: '0 18px',
                fontSize: 14.5,
                fontWeight: 700,
                borderRadius: 11,
                color: '#ef4444',
                borderColor: 'transparent',
                background: 'rgba(239, 68, 68, 0.12)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Trash2 size={16} /> Remove
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={handleSave}
            style={{
              height: 52,
              padding: '0 22px',
              fontSize: 16,
              fontWeight: 800,
              borderRadius: 11,
              flex: 1,
            }}
          >
            {isPreAdd
              ? `Add to Cart · ${formatCurrency(lineTotal, currency)}`
              : `Save · ${formatCurrency(lineTotal, currency)}`}
          </button>
        </div>
      </div>

      {/* Nested Touch Number Pad for high bulk counts */}
      <TouchQuantityPadModal
        isOpen={isKeypadOpen}
        itemName={item.name}
        initialQty={effectiveQty}
        unitPrice={unitPrice}
        currency={currency}
        onConfirm={(newQ) => setQty(newQ)}
        onClose={() => setIsKeypadOpen(false)}
      />
    </div>
  );
}
