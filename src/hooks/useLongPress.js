import { useRef, useCallback } from 'react';

/**
 * useLongPress — returns onPointerDown / onPointerUp / onPointerLeave / onPointerCancel
 * handlers to attach to any element.
 *
 * @param {Function} onLongPress  — called after `delay` ms of continuous hold
 * @param {object}   options
 *   delay        {number}   ms before firing (default 480)
 *   moveThreshold {number}  px pointer may drift before cancelling (default 10)
 *   onStart      {Function} called immediately on pointer down
 *   onCancel     {Function} called if the hold is cancelled before firing
 */
export function useLongPress(onLongPress, {
  delay = 480,
  moveThreshold = 10,
  onStart,
  onCancel,
} = {}) {
  const timerRef = useRef(null);
  const startPosRef = useRef(null);
  const firedRef = useRef(false);

  const clear = useCallback((cancelled = false) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (cancelled && !firedRef.current && onCancel) {
      onCancel();
    }
    startPosRef.current = null;
    firedRef.current = false;
  }, [onCancel]);

  const handlePointerDown = useCallback((e) => {
    // Only primary pointer (finger or left-click); ignore stylus/right-click
    if (e.button !== undefined && e.button !== 0) return;
    firedRef.current = false;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    if (onStart) onStart(e);

    timerRef.current = setTimeout(() => {
      firedRef.current = true;
      timerRef.current = null;
      onLongPress(e);
    }, delay);
  }, [onLongPress, delay, onStart]);

  const handlePointerMove = useCallback((e) => {
    if (!startPosRef.current || firedRef.current) return;
    const dx = e.clientX - startPosRef.current.x;
    const dy = e.clientY - startPosRef.current.y;
    if (Math.sqrt(dx * dx + dy * dy) > moveThreshold) {
      clear(true);
    }
  }, [clear, moveThreshold]);

  const handlePointerUp = useCallback(() => {
    if (!firedRef.current) clear(true);
    else { startPosRef.current = null; firedRef.current = false; }
  }, [clear]);

  const handlePointerLeave = useCallback(() => {
    clear(true);
  }, [clear]);

  return {
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
    onPointerLeave: handlePointerLeave,
    onPointerCancel: handlePointerLeave,
  };
}
