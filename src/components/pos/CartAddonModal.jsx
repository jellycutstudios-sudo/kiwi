import React, { useEffect } from 'react';
import { FileText, Tag, X, Gift, Check } from 'lucide-react';

const NOTE_PRESETS = [
  'Less Spicy',
  'No Onion',
  'No Garlic',
  'Extra Chutney',
  'Pack Separately',
  'Allergy Alert',
];

const DISCOUNT_PRESETS = [5, 10, 15, 20];

export function hasPresetTag(currentNote, preset) {
  const parts = String(currentNote || '')
    .split(',')
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);
  return parts.includes(preset.toLowerCase());
}

export function togglePresetTag(currentNote, preset) {
  const rawParts = String(currentNote || '')
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  const target = preset.toLowerCase();
  const exists = rawParts.some(p => p.toLowerCase() === target);
  if (exists) {
    return rawParts.filter(p => p.toLowerCase() !== target).join(', ');
  }
  return [...rawParts, preset].join(', ');
}

/**
 * Spacious Toast-style touch modal for Kitchen Special Note & Order Discount.
 * Replaces cramped inline footer drawers inside narrow cart columns.
 */
export default function CartAddonModal({
  mode,
  note = '',
  setNote,
  discount = 0,
  discountType = 'percent',
  setDiscount,
  isComplimentary = false,
  setComplimentary,
  currency = '₹',
  onClose,
}) {
  useEffect(() => {
    if (!mode) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, onClose]);

  if (!mode) return null;

  const isNote = mode === 'note';

  return (
    <div
      className="modal-overlay pos-addon-modal-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={isNote ? 'Kitchen Special Note' : 'Order Discount'}
    >
      <div
        className="pos-addon-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="pos-addon-modal-header">
          <div className="pos-addon-modal-title-wrap">
            <span className="pos-addon-modal-icon">
              {isNote ? <FileText size={18} /> : <Tag size={18} />}
            </span>
            <div>
              <h3 className="pos-addon-modal-title">
                {isNote ? 'Kitchen Special Note' : 'Order Discount'}
              </h3>
              <p className="pos-addon-modal-subtitle">
                {isNote
                  ? 'Printed on kitchen ticket for all items'
                  : 'Apply percentage, flat deduction, or NC comp'}
              </p>
            </div>
          </div>

          <button
            type="button"
            className="pos-addon-modal-close"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={20} />
          </button>
        </div>

        {/* Modal Body */}
        {isNote ? (
          <div className="pos-addon-modal-body">
            <div className="pos-addon-input-wrap">
              <input
                id="order-note-input"
                type="text"
                className="pos-addon-input"
                placeholder="Type special kitchen instructions..."
                value={note}
                onChange={(e) => setNote?.(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onClose?.();
                  }
                }}
                autoFocus
              />
              {note && (
                <button
                  type="button"
                  className="pos-addon-input-clear"
                  onClick={() => setNote?.('')}
                  aria-label="Clear note text"
                >
                  <X size={16} />
                </button>
              )}
            </div>

            <div className="pos-addon-presets-grid">
              {NOTE_PRESETS.map((preset) => {
                const active = hasPresetTag(note, preset);
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`pos-addon-touch-chip ${active ? 'active' : ''}`}
                    onClick={() => setNote?.(togglePresetTag(note, preset))}
                  >
                    {active && <Check size={15} strokeWidth={2.5} />}
                    <span>{preset}</span>
                  </button>
                );
              })}
            </div>

            <div className="pos-addon-modal-footer">
              {note && (
                <button
                  type="button"
                  className="pos-addon-clear-btn"
                  onClick={() => {
                    setNote?.('');
                  }}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                className="pos-addon-save-btn"
                onClick={onClose}
              >
                Save Note
              </button>
            </div>
          </div>
        ) : (
          <div className="pos-addon-modal-body">
            <div className="pos-addon-discount-row">
              <div className="pos-addon-segmented">
                <button
                  type="button"
                  className={`pos-addon-seg-btn ${discountType === 'percent' ? 'active' : ''}`}
                  onClick={() => setDiscount?.(discount, 'percent')}
                >
                  %
                </button>
                <button
                  type="button"
                  className={`pos-addon-seg-btn ${discountType === 'fixed' ? 'active' : ''}`}
                  onClick={() => setDiscount?.(discount, 'fixed')}
                >
                  {currency}
                </button>
              </div>

              <input
                type="number"
                className="pos-addon-input pos-addon-number-input"
                min={0}
                value={discount === 0 ? '' : discount}
                onChange={(e) => setDiscount?.(parseFloat(e.target.value) || 0, discountType)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onClose?.();
                  }
                }}
                placeholder="0"
                autoFocus
              />
            </div>

            <div className="pos-addon-discount-presets">
              {DISCOUNT_PRESETS.map((pct) => {
                const active = !isComplimentary && discountType === 'percent' && discount === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    className={`pos-addon-touch-chip ${active ? 'active' : ''}`}
                    onClick={() => {
                      if (isComplimentary) setComplimentary?.(false);
                      setDiscount?.(pct, 'percent');
                    }}
                  >
                    {pct}%
                  </button>
                );
              })}
            </div>

            {setComplimentary && (
              <button
                type="button"
                className={`pos-addon-nc-btn ${isComplimentary ? 'active' : ''}`}
                onClick={() => {
                  setComplimentary(!isComplimentary, 'Management Comp');
                  onClose?.();
                }}
              >
                <Gift size={16} />
                <span>{isComplimentary ? 'Remove Complimentary (NC)' : 'Mark 100% Complimentary (NC Comp)'}</span>
              </button>
            )}

            <div className="pos-addon-modal-footer">
              {(discount > 0 || isComplimentary) && (
                <button
                  type="button"
                  className="pos-addon-clear-btn"
                  onClick={() => {
                    if (isComplimentary) setComplimentary?.(false);
                    setDiscount?.(0, discountType);
                  }}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                className="pos-addon-save-btn"
                onClick={onClose}
              >
                Apply
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
