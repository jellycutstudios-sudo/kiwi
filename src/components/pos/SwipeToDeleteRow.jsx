import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { hapticTap } from '../../utils/soundNotifications';

const SWIPE_OPEN_OFFSET = -76;
const PEEK_THRESHOLD = -36;
const FULL_DELETE_THRESHOLD = -130;
const MAX_LEFT_DRAG = -165;

/**
 * Touch-friendly left-swipe container for cart rows.
 * - Vertical drags pass through seamlessly to list scrolling.
 * - Short left swipe reveals the Delete button; full left swipe deletes immediately.
 */
export default function SwipeToDeleteRow({
  children,
  onDelete,
  itemLabel = 'item',
}) {
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const baseOffsetRef = useRef(0);
  const lockAxisRef = useRef(null); // null | 'x' | 'y'
  const suppressClickRef = useRef(false);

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

    const next = Math.max(MAX_LEFT_DRAG, Math.min(0, baseOffsetRef.current + dx));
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

    setOffsetX(0);
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 60);
  };

  const handleClickCapture = (e) => {
    if (e.target.closest?.('.swipe-delete-btn')) {
      suppressClickRef.current = false;
      return;
    }
    // If row is currently slid open, tapping the row closes the tray instead of opening modal
    if (offsetX < 0) {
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

  const showTray = offsetX < 0;

  return (
    <div
      className="swipe-delete-wrapper"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onClickCapture={handleClickCapture}
    >
      {showTray && (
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
