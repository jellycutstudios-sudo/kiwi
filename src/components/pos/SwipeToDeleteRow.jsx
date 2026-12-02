import { useRef, useState } from 'react';
import { Trash2, Clock, Flame, ShoppingBag, PackageCheck } from 'lucide-react';
import { hapticTap } from '../../utils/soundNotifications';

const SWIPE_OPEN_OFFSET = -76;
const PEEK_THRESHOLD = -36;
const FULL_DELETE_THRESHOLD = -130;
const MAX_LEFT_DRAG = -165;
const PEEK_RIGHT_THRESHOLD = 36;
const MAX_RIGHT_DRAG = 165;

/**
 * Touch-friendly bidirectional swipe container for cart rows.
 * - Vertical drags pass through seamlessly to list scrolling.
 * - Left swipe reveals Delete (full left swipe deletes immediately).
 * - Right swipe reveals reversible kitchen quick actions (Hold/Fire & Pack).
 */
export default function SwipeToDeleteRow({
  children,
  onDelete,
  onToggleHold = null,
  onTogglePack = null,
  isHeld = false,
  isPacked = false,
  itemLabel = 'item',
}) {
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const baseOffsetRef = useRef(0);
  const lockAxisRef = useRef(null); // null | 'x' | 'y'
  const suppressClickRef = useRef(false);

  const hasRightActions = Boolean(onToggleHold || onTogglePack);
  const rightActionCount = (onToggleHold ? 1 : 0) + (onTogglePack ? 1 : 0);
  const rightOpenOffset = rightActionCount >= 2 ? 144 : 74;

  const handleTouchStart = (e) => {
    const touch = e.touches?.[0];
    if (!touch) return;
    startXRef.current = touch.clientX;
    startYRef.current = touch.clientY;
    baseOffsetRef.current = offsetX;
    lockAxisRef.current = null;
    suppressClickRef.current = false;
    setIsDragging(true);
  };

  const handleTouchMove = (e) => {
    const touch = e.touches?.[0];
    if (!touch || lockAxisRef.current === 'y') return;

    const dx = touch.clientX - startXRef.current;
    const dy = touch.clientY - startYRef.current;

    if (lockAxisRef.current === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        lockAxisRef.current = 'y';
        setIsDragging(false);
        return;
      }
      lockAxisRef.current = 'x';
      suppressClickRef.current = true;
    }

    const maxRight = hasRightActions ? MAX_RIGHT_DRAG : 0;
    const next = Math.max(MAX_LEFT_DRAG, Math.min(maxRight, baseOffsetRef.current + dx));
    setOffsetX(next);
  };

  const handleTouchEnd = () => {
    setIsDragging(false);
    if (lockAxisRef.current !== 'x') {
      lockAxisRef.current = null;
      return;
    }
    lockAxisRef.current = null;

    if (offsetX <= FULL_DELETE_THRESHOLD) {
      hapticTap('medium');
      suppressClickRef.current = false;
      setOffsetX(0);
      onDelete?.();
      return;
    }

    if (offsetX <= PEEK_THRESHOLD) {
      hapticTap('light');
      suppressClickRef.current = false;
      setOffsetX(SWIPE_OPEN_OFFSET);
      return;
    }

    if (hasRightActions && offsetX >= PEEK_RIGHT_THRESHOLD) {
      hapticTap('light');
      suppressClickRef.current = false;
      setOffsetX(rightOpenOffset);
      return;
    }

    setOffsetX(0);
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 60);
  };

  const handleClickCapture = (e) => {
    if (e.target.closest?.('.swipe-delete-btn') || e.target.closest?.('.swipe-right-action-btn')) {
      suppressClickRef.current = false;
      return;
    }
    // If row is currently slid open, tapping the row closes the tray instead of opening modal
    if (offsetX !== 0) {
      e.stopPropagation();
      e.preventDefault();
      suppressClickRef.current = false;
      setOffsetX(0);
      return;
    }
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const showDeleteTray = offsetX < 0;
  const showRightTray = hasRightActions && offsetX > 0;

  return (
    <div
      className="swipe-delete-wrapper"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onClickCapture={handleClickCapture}
    >
      {showDeleteTray && (
        <div className="swipe-delete-action-bg">
          <button
            type="button"
            className="swipe-delete-btn"
            onClick={(e) => {
              e.stopPropagation();
              hapticTap('medium');
              setOffsetX(0);
              onDelete?.();
            }}
            aria-label={`Delete ${itemLabel}`}
          >
            <Trash2 size={15} strokeWidth={2.2} />
            <span>Delete</span>
          </button>
        </div>
      )}

      {showRightTray && (
        <div className="swipe-right-action-bg">
          {onToggleHold && (
            <button
              type="button"
              className={`swipe-right-action-btn ${isHeld ? 'is-fire' : 'is-hold'}`}
              onClick={(e) => {
                e.stopPropagation();
                hapticTap('light');
                setOffsetX(0);
                onToggleHold();
              }}
              aria-label={isHeld ? `Fire ${itemLabel}` : `Hold ${itemLabel}`}
            >
              {isHeld ? <Flame size={15} strokeWidth={2.2} /> : <Clock size={15} strokeWidth={2.2} />}
              <span>{isHeld ? 'Fire' : 'Hold'}</span>
            </button>
          )}
          {onTogglePack && (
            <button
              type="button"
              className={`swipe-right-action-btn ${isPacked ? 'is-packed' : 'is-pack'}`}
              onClick={(e) => {
                e.stopPropagation();
                hapticTap('light');
                setOffsetX(0);
                onTogglePack();
              }}
              aria-label={isPacked ? `Unpack ${itemLabel}` : `Pack ${itemLabel}`}
            >
              {isPacked ? <PackageCheck size={15} strokeWidth={2.2} /> : <ShoppingBag size={15} strokeWidth={2.2} />}
              <span>{isPacked ? 'Packed' : 'Pack'}</span>
            </button>
          )}
        </div>
      )}

      <div
        className="swipe-delete-content"
        style={{
          transform: offsetX !== 0 ? `translate3d(${offsetX}px, 0, 0)` : undefined,
          transition: isDragging ? 'none' : 'transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1)',
        }}
      >
        {children}
      </div>
    </div>
  );
}
