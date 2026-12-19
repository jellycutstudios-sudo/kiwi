import { useState, useEffect, useRef } from 'react';
import { X, Trash2, Clock, Hourglass, Check, ShoppingBag, PackageCheck, ChevronDown, Minus, Plus, Delete } from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getItemVisuals } from '../../utils/itemVisuals';
import { hapticTap } from '../../utils/soundNotifications';
import { splitItemModifiersForBill } from '../../utils/taxUtils';

const PAD_SET_PRESETS = [2, 5, 10, 20];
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
  onEditModifiers = null,
  onClose,
  /** pre-add mode: opened from menu card long-press before item is in cart.
   *  Hides Remove, changes Save label to "Add to Cart". */
  mode = 'edit',
}) {
  const isPreAdd = mode === 'pre-add';
  const [prevItem, setPrevItem] = useState(item);
  const [qty, setQty] = useState((isPreAdd || (item?.qty ?? 1) === 1) ? '' : String(item?.qty));
  const [itemNote, setItemNote] = useState(item?.itemNote || item?.notes || '');
  const [prepState, setPrepState] = useState(item?.prepState || 'fired');
  const [course, setCourse] = useState(item?.course || 'Mains');
  const [seatNumber, setSeatNumber] = useState(item?.seatNumber ?? null);
  const [isTakeaway, setIsTakeaway] = useState(Boolean(item?.isTakeaway));
  const [showMore, setShowMore] = useState(Boolean(item?.seatNumber));

  const modalRef = useRef(null);
  useFocusTrap(modalRef, !!item);

  if (item !== prevItem) {
    setPrevItem(item);
    if (item) {
      setQty((isPreAdd || (item.qty ?? 1) === 1) ? '' : String(item.qty));
      setItemNote(item.itemNote || item?.notes || '');
      setPrepState(item.prepState || 'fired');
      setCourse(item.course || 'Mains');
      setSeatNumber(item.seatNumber ?? null);
      setIsTakeaway(Boolean(item.isTakeaway));
      setShowMore(Boolean(item.seatNumber));
    }
  }

  useEffect(() => {
    if (!item) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const effectiveQty = Math.max(1, parseInt(qty, 10) || 1);
  const unitPrice = Number(item.price) || 0;
  const lineTotal = unitPrice * effectiveQty;
  const visuals = getItemVisuals(item);

  // Clean stepper + direct numeric typing handlers
  const handleStepQty = (delta) => {
    hapticTap('light');
    const next = Math.max(1, Math.min(999, effectiveQty + delta));
    setQty(String(next));
  };

  const handleQtyInputChange = (e) => {
    const raw = e.target.value.replace(/[^0-9]/g, '');
    if (raw === '') {
      setQty('');
      return;
    }
    const n = Math.min(999, Math.max(0, parseInt(raw, 10) || 0));
    setQty(n === 0 ? '' : String(n));
  };

  const handlePadSet = (n) => {
    hapticTap('light');
    setQty(String(n));
  };

  const handlePadDigit = (d) => {
    hapticTap('light');
    if (d === 'clear') {
      setQty('');
      return;
    }
    if (d === 'del') {
      setQty(prev => {
        const s = String(prev ?? '');
        return s.length > 1 ? s.slice(0, -1) : '';
      });
      return;
    }
    setQty(prev => {
      const s = String(prev ?? '');
      const next = s === '' ? (d === 0 ? '10' : String(d)) : s + String(d);
      const n = parseInt(next, 10);
      return isNaN(n) ? '' : String(Math.min(999, Math.max(1, n)));
    });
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
        style={{ maxWidth: 780, width: 'min(780px, 95vw)' }}
        role="dialog"
        aria-modal="true"
        aria-label={isPreAdd ? `Quick add ${item.name}` : `Edit ${item.name}`}
      >
        {/* Header */}
        <div className="modal-header cime-header" style={{ padding: '14px 20px' }}>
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
                {item.selectedModifiers?.length > 0 && (() => {
                  const { variants, addons } = splitItemModifiersForBill(item);
                  const modLabels = [...variants, ...addons.map(a => a.name)];
                  if (modLabels.length === 0) return null;
                  return (
                    <div className="cart-item-modifiers-inline">
                      {modLabels.map((label, idx) => (
                        <span key={idx} className="cart-modifier-chip">
                          +{label}
                        </span>
                      ))}
                    </div>
                  );
                })()}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--color-label-secondary)', marginTop: 1 }}>
                {formatCurrency(unitPrice, currency).replace(/\.00$/, '')} each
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

        {/* Body — Clean 2-Column Layout on Tablet/Desktop, Stacked on Mobile */}
        <div
          className="modal-body cime-body cime-body-grid"
          style={{
            maxHeight: '80vh',
            overflowY: 'auto',
            padding: '16px 20px',
          }}
        >
          {/* Left Column: Stepper + Typeable Input + Quick Presets + Compact Numpad */}
          <div className="cime-col-qty">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: 'var(--color-bg-secondary)', borderRadius: 12, padding: '10px 14px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--color-label)' }}>Quantity</span>
                {qty === '' && (
                  <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                    Default: 1
                  </span>
                )}
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="cime-pad-key"
                  onClick={() => handleStepQty(-1)}
                  disabled={effectiveQty <= 1}
                  aria-label="Decrease quantity"
                  style={{ width: 42, height: 42, minHeight: 42, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', opacity: effectiveQty <= 1 ? 0.45 : 1 }}
                >
                  <Minus size={17} strokeWidth={2.5} />
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  data-testid="cime-qty-value"
                  aria-label="Quantity"
                  placeholder="1"
                  value={qty}
                  onChange={handleQtyInputChange}
                  className="form-input cime-qty-input"
                  style={{
                    width: 68,
                    height: 42,
                    minHeight: 42,
                    padding: '0 6px',
                    textAlign: 'center',
                    fontSize: 19,
                    fontWeight: qty === '' ? 600 : 800,
                    fontVariantNumeric: 'tabular-nums',
                    borderRadius: 10,
                  }}
                />
                <button
                  type="button"
                  className="cime-pad-key"
                  onClick={() => handleStepQty(1)}
                  aria-label="Increase quantity"
                  style={{ width: 42, height: 42, minHeight: 42, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  <Plus size={17} strokeWidth={2.5} />
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {PAD_SET_PRESETS.map(n => (
                <button
                  key={n}
                  type="button"
                  className={`cime-chip ${effectiveQty === n && qty !== '' ? 'is-active' : ''}`}
                  onClick={() => handlePadSet(n)}
                  aria-label={`Set quantity to ${n}`}
                  style={{ height: 38, fontSize: 14, fontWeight: 700 }}
                >
                  {n}
                </button>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {PAD_DIGITS.map((d) => {
                if (d === 'clear') {
                  return (
                    <button
                      key="clear"
                      type="button"
                      className="cime-pad-key is-clear"
                      onClick={() => handlePadDigit('clear')}
                      aria-label="Clear quantity"
                      style={{ height: 44, minHeight: 44, fontSize: 13 }}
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
                      style={{ height: 44, minHeight: 44 }}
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
                    style={{ height: 44, minHeight: 44, fontSize: 16 }}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Column: Kitchen Toggles, Note, Presets, Course & Seat */}
          <div className="cime-col-options">
            {onEditModifiers && !isPreAdd && (
              <button
                type="button"
                className="cime-toggle-btn"
                onClick={() => {
                  hapticTap('light');
                  onEditModifiers(item);
                }}
                style={{
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderColor: item.selectedModifiers?.length ? 'rgba(59, 130, 246, 0.35)' : undefined,
                  background: item.selectedModifiers?.length ? 'rgba(59, 130, 246, 0.08)' : undefined,
                }}
              >
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left', minWidth: 0 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)' }}>
                    Add-ons &amp; Extras
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--color-label-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
                    {(() => {
                      if (!item.selectedModifiers?.length) return 'None selected — tap to add';
                      const { variants, addons } = splitItemModifiersForBill(item);
                      const modLabels = [...variants, ...addons.map(a => a.name)];
                      return modLabels.length ? modLabels.join(', ') : 'None selected — tap to add';
                    })()}
                  </span>
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-text, #0051c3)', flexShrink: 0 }}>
                  {item.selectedModifiers?.length ? 'Edit' : '+ Add'}
                </span>
              </button>
            )}

            {/* Fast 1-Tap Kitchen Toggles */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: orderType === 'dine-in' ? '1fr 1fr' : '1fr',
                gap: 10,
              }}
            >
            <button
              type="button"
              className={`cime-toggle-btn tint-hold ${prepState === 'hold' ? 'is-amber' : ''}`}
              onClick={() => {
                hapticTap('light');
                setPrepState(prev => (prev === 'hold' ? 'fired' : 'hold'));
              }}
              aria-label={prepState === 'hold' ? 'On Hold (Tap to Fire)' : 'Hold Item'}
              title={prepState === 'hold' ? 'On Hold — tap to fire' : 'Hold this item before firing to kitchen'}
            >
              {prepState === 'hold' ? (
                <Hourglass size={20} className="cime-icon-hourglass" />
              ) : (
                <>
                  <Clock size={15} />
                  Hold Item
                </>
              )}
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
                aria-label={
                  isAlreadyCooked
                    ? 'Pack / Takeaway · Locked'
                    : (isTakeaway ? 'Pack / Takeaway active' : 'Pack / Takeaway')
                }
                title={
                  isAlreadyCooked
                    ? 'Locked · Already cooked/ready'
                    : (isTakeaway ? 'Packed for takeaway — tap to undo' : 'Pack this item as takeaway')
                }
              >
                {isAlreadyCooked ? (
                  <>
                    <ShoppingBag size={15} />
                    Pack / Takeaway · Locked
                  </>
                ) : isTakeaway ? (
                  <PackageCheck size={20} className="cime-icon-pack" />
                ) : (
                  <>
                    <ShoppingBag size={15} />
                    Pack / Takeaway
                  </>
                )}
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

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
              {QUICK_NOTE_PRESETS.map(preset => {
                const active = hasPreset(preset);
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`cime-chip ${active ? 'is-active' : ''}`}
                    onClick={() => toggleNotePreset(preset)}
                    style={{ height: 46, fontSize: 13.5 }}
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
              ? `Add to Cart · ${formatCurrency(lineTotal, currency).replace(/\.00$/, '')}`
              : `Save · ${formatCurrency(lineTotal, currency).replace(/\.00$/, '')}`}
          </button>
        </div>
      </div>
    </div>
  );
}
