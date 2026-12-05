import { useState, useEffect, useRef } from 'react';
import { X, Trash2, Clock, Hourglass, Check, ShoppingBag, PackageCheck, ChevronDown, Delete } from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getItemVisuals } from '../../utils/itemVisuals';
import { hapticTap } from '../../utils/soundNotifications';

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
  const [qty, setQty] = useState(item?.qty ?? 1);
  const [itemNote, setItemNote] = useState(item?.itemNote || item?.notes || '');
  const [prepState, setPrepState] = useState(item?.prepState || 'fired');
  const [course, setCourse] = useState(item?.course || 'Mains');
  const [seatNumber, setSeatNumber] = useState(item?.seatNumber ?? null);
  const [isTakeaway, setIsTakeaway] = useState(Boolean(item?.isTakeaway));
  const [showMore, setShowMore] = useState(Boolean(item?.seatNumber));
  const [padPristine, setPadPristine] = useState(true);

  const modalRef = useRef(null);
  useFocusTrap(modalRef, !!item);

  if (item !== prevItem) {
    setPrevItem(item);
    if (item) {
      setQty(item.qty ?? 1);
      setItemNote(item.itemNote || item?.notes || '');
      setPrepState(item.prepState || 'fired');
      setCourse(item.course || 'Mains');
      setSeatNumber(item.seatNumber ?? null);
      setIsTakeaway(Boolean(item.isTakeaway));
      setShowMore(Boolean(item.seatNumber));
      setPadPristine(true);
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

  // Inline numpad handlers (used for both cart edit & pre-add)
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
        style={{ maxWidth: 860, width: 'min(860px, 95vw)' }}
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

        {/* Body — 2-Column Spacious Layout on Tablet/Desktop, Stacked on Mobile */}
        <div
          className="modal-body cime-body cime-body-grid"
          style={{
            maxHeight: '80vh',
            overflowY: 'auto',
            padding: '18px 20px',
          }}
        >
          {/* Left Column: Quantity Display + Quick Presets + Big Tactile Numpad */}
          <div className="cime-col-qty">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--color-bg-secondary)', borderRadius: 12, padding: '12px 18px' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--color-label-secondary)' }}>Quantity</span>
              <span data-testid="cime-qty-value" style={{ fontSize: 38, fontWeight: 800, color: 'var(--color-label)', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{effectiveQty}</span>
            </div>

            {/* Quick bulk presets */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
              {PAD_SET_PRESETS.map(n => (
                <button
                  key={n}
                  type="button"
                  className={`cime-chip ${effectiveQty === n ? 'is-active' : ''}`}
                  onClick={() => handlePadSet(n)}
                  aria-label={`Set quantity to ${n}`}
                  style={{ height: 46, fontSize: 16, fontWeight: 750 }}
                >
                  {n}
                </button>
              ))}
            </div>

            {/* Digit grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
              {PAD_DIGITS.map((d) => {
                if (d === 'clear') {
                  return (
                    <button
                      key="clear"
                      type="button"
                      className="cime-pad-key is-clear"
                      onClick={() => handlePadDigit('clear')}
                      aria-label="Clear quantity"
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
                    >
                      <Delete size={20} strokeWidth={2.2} />
                    </button>
                  );
                }
                return (
                  <button
                    key={d}
                    type="button"
                    className="cime-pad-key"
                    onClick={() => handlePadDigit(d)}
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
                    {item.selectedModifiers?.length
                      ? item.selectedModifiers.map(m => m.name).join(', ')
                      : 'None selected — tap to add'}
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
