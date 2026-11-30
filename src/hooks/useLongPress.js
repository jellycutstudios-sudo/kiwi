import { useRef, useCallback } from 'react';

/**
 * useLongPress — returns pointer & click-suppression handlers for smooth touch/mouse long-press.
 *
 * - Normal tap (< delay): fires regular `onClick` cleanly on release without double-firing.
 * - Hold (>= delay): fires `onLongPress` and suppresses the trailing `click` / `contextmenu` event.
 * - Scroll/drag (> moveThreshold px): cancels hold immediately so scrolling never triggers it.
 */
export function useLongPress(onLongPress, {
  delay = 450,
  holdIndicatorDelay = 120,
  moveThreshold = 10,
  onStart,
  onCancel,
} = {}) {
  const timerRef = useRef(null);
  const indicatorTimerRef = useRef(null);
  const startPosRef = useRef(null);
  const firedRef = useRef(false);
  const suppressClickRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (indicatorTimerRef.current) {
      clearTimeout(indicatorTimerRef.current);
      indicatorTimerRef.current = null;
    }
  }, []);

  const clear = useCallback((cancelled = false) => {
    clearTimers();
    if (cancelled && !firedRef.current && onCancel) {
      onCancel();
    }
    startPosRef.current = null;
    firedRef.current = false;
  }, [clearTimers, onCancel]);

  const handlePointerDown = useCallback((e) => {
    if (e.button !== undefined && e.button !== 0) return;
    clearTimers();
    firedRef.current = false;
    suppressClickRef.current = false;
    startPosRef.current = { x: e.clientX, y: e.clientY };

    if (onStart) {
      indicatorTimerRef.current = setTimeout(() => {
        indicatorTimerRef.current = null;
        if (startPosRef.current && !firedRef.current) {
          onStart(e);
        }
      }, holdIndicatorDelay);
    }

    timerRef.current = setTimeout(() => {
      firedRef.current = true;
      suppressClickRef.current = true;
      clearTimers();
      onLongPress(e);
    }, delay);
  }, [onLongPress, delay, holdIndicatorDelay, onStart, clearTimers]);

  const handlePointerMove = useCallback((e) => {
    if (!startPosRef.current || firedRef.current) return;
    const dx = e.clientX - startPosRef.current.x;
    const dy = e.clientY - startPosRef.current.y;
    if (Math.sqrt(dx * dx + dy * dy) > moveThreshold) {
      clear(true);
    }
  }, [clear, moveThreshold]);

  const handlePointerUp = useCallback(() => {
    if (!firedRef.current) {
      clear(true);
    } else {
      startPosRef.current = null;
      firedRef.current = false;
    }
  }, [clear]);

  const handlePointerLeave = useCallback(() => {
    clear(true);
  }, [clear]);

  const consumeClick = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
    onPointerLeave: handlePointerLeave,
    onPointerCancel: handlePointerLeave,
    consumeClick,
  };
}
