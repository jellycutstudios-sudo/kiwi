import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Play, Trash2, Clock, User, Armchair, ShoppingBag, PauseCircle } from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';

function formatTimeAgo(timestamp) {
  if (!timestamp) return '';
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ${diffMin % 60}m ago`;
}

export default function HeldOrdersModal({
  isOpen,
  onClose,
  heldOrders = [],
  onResume,
  onDiscard,
  onClearAll,
  currency = 'INR'
}) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Held Orders"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        backgroundColor: 'var(--scrim)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        boxSizing: 'border-box'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '20px',
          width: '100%',
          maxWidth: '600px',
          maxHeight: 'min(90vh, 760px)',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow)',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Minimal Header */}
        <div style={{
          padding: '18px 20px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexShrink: 0,
          background: 'var(--surface)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
              color: 'var(--accent-text)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}>
              <PauseCircle size={22} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h3 style={{ fontSize: '19px', fontWeight: 800, margin: 0, color: 'var(--text)', letterSpacing: '-0.01em' }}>
                Held Orders
              </h3>
              <span style={{
                fontSize: '13px',
                fontWeight: 800,
                padding: '3px 10px',
                borderRadius: 9999,
                background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                color: 'var(--accent-text)'
              }}>
                {heldOrders.length}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title="Close (Esc)"
            aria-label="Close Held Orders"
            style={{
              width: 44,
              height: 44,
              minWidth: 44,
              minHeight: 44,
              borderRadius: 12,
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              padding: 0,
              flexShrink: 0
            }}
          >
            <X size={22} strokeWidth={2.2} />
          </button>
        </div>

        {/* Scrollable Held Orders List */}
        <div style={{
          padding: '18px 20px',
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          gap: '14px'
        }}>
          {heldOrders.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '48px 24px',
              color: 'var(--text-2)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10
            }}>
              <div style={{
                width: 60,
                height: 60,
                borderRadius: '50%',
                background: 'var(--surface-2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-3)'
              }}>
                <PauseCircle size={30} />
              </div>
              <h4 style={{ margin: '4px 0 0 0', fontSize: '17px', fontWeight: 700, color: 'var(--text)' }}>
                No held orders
              </h4>
              <p style={{ margin: 0, fontSize: '14px', maxWidth: '320px', lineHeight: 1.5, color: 'var(--text-3)' }}>
                Tap Hold in the cart to park an order and resume it here anytime.
              </p>
            </div>
          ) : (
            heldOrders.map((held, idx) => {
              const itemCount = (held.items || []).reduce((sum, i) => sum + (Number(i.qty) || 1), 0);
              const orderTypeLabel = held.orderType === 'dine-in'
                ? (held.tableName ? `Table ${held.tableName}` : 'Dine In')
                : (held.orderType === 'delivery' ? 'Delivery' : 'Takeaway');
              const itemsText = (held.items || [])
                .map(i => `${i.qty || 1}× ${i.name}`)
                .join(', ');

              return (
                <div
                  key={held.id}
                  style={{
                    background: 'var(--bg)',
                    border: '1px solid var(--border)',
                    borderRadius: '16px',
                    padding: '18px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '14px'
                  }}
                >
                  {/* Top Bar: Hold #, Order Type, Time */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span style={{
                        fontSize: '15px',
                        fontWeight: 800,
                        color: 'var(--text)'
                      }}>
                        Held #{held.holdNumber || (idx + 1)}
                      </span>

                      <span style={{
                        fontSize: '13px',
                        fontWeight: 700,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: 'var(--surface-2)',
                        color: 'var(--text-2)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5
                      }}>
                        {held.orderType === 'dine-in' ? <Armchair size={14} /> : <ShoppingBag size={14} />}
                        {orderTypeLabel}
                      </span>

                      {held.isComplimentary && (
                        <span className="badge-warning" style={{
                          fontSize: '12px',
                          fontWeight: 700,
                          padding: '4px 9px',
                          borderRadius: 8
                        }}>
                          NC / Comp
                        </span>
                      )}
                    </div>

                    <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-3)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Clock size={14} />
                      {formatTimeAgo(held.heldAt)}
                    </span>
                  </div>

                  {/* Customer (if present) */}
                  {(held.customerName || held.customerPhone) && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '14px', color: 'var(--text-2)' }}>
                      <User size={15} />
                      <strong style={{ color: 'var(--text)' }}>{held.customerName || 'Customer'}</strong>
                      {held.customerPhone && <span>({held.customerPhone})</span>}
                    </div>
                  )}

                  {/* Clean Readable Items Line */}
                  <div style={{
                    fontSize: '14px',
                    lineHeight: 1.5,
                    color: 'var(--text)',
                    background: 'var(--surface-2)',
                    padding: '12px 14px',
                    borderRadius: 12,
                    fontWeight: 500
                  }}>
                    {itemsText}
                  </div>

                  {/* Note (if present) */}
                  {held.note && (
                    <div style={{ fontSize: '13px', fontStyle: 'italic', color: 'var(--text-3)' }}>
                      Note: &ldquo;{held.note}&rdquo;
                    </div>
                  )}

                  {/* Bottom Row: Total & Big Touch Actions */}
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 12,
                    borderTop: '1px solid var(--border)',
                    paddingTop: '14px'
                  }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text-3)' }}>
                        {itemCount} {itemCount === 1 ? 'item' : 'items'}
                      </span>
                      <strong style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)', fontVariantNumeric: 'tabular-nums', lineHeight: 1.1 }}>
                        {formatCurrency(held.total || held.subtotal || 0, currency)}
                      </strong>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(`Discard held order #${held.holdNumber || idx + 1}?`)) {
                            onDiscard(held.id);
                          }
                        }}
                        style={{
                          height: 48,
                          minHeight: 48,
                          padding: '0 16px',
                          borderRadius: 12,
                          fontSize: '14px',
                          fontWeight: 700,
                          color: 'var(--danger)',
                          background: 'color-mix(in srgb, var(--danger) 12%, transparent)',
                          border: '1px solid color-mix(in srgb, var(--danger) 28%, transparent)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          cursor: 'pointer'
                        }}
                        title="Discard held order"
                      >
                        <Trash2 size={16} />
                        <span>Discard</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onResume(held)}
                        style={{
                          height: 48,
                          minHeight: 48,
                          minWidth: 130,
                          padding: '0 22px',
                          borderRadius: 12,
                          fontSize: '15px',
                          fontWeight: 800,
                          background: 'var(--accent)',
                          color: 'var(--on-accent)',
                          border: 'none',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 8,
                          cursor: 'pointer'
                        }}
                      >
                        <Play size={16} fill="currentColor" />
                        <span>Resume</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer only when multiple held orders exist */}
        {heldOrders.length > 1 && (
          <div style={{
            padding: '14px 20px',
            borderTop: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            flexShrink: 0
          }}>
            <button
              type="button"
              onClick={() => {
                if (window.confirm('Discard all held orders?')) {
                  onClearAll();
                }
              }}
              style={{
                height: 44,
                minHeight: 44,
                padding: '0 16px',
                borderRadius: 10,
                fontSize: '14px',
                fontWeight: 700,
                color: 'var(--danger)',
                background: 'color-mix(in srgb, var(--danger) 12%, transparent)',
                border: '1px solid color-mix(in srgb, var(--danger) 28%, transparent)',
                cursor: 'pointer'
              }}
            >
              Clear All Held
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
