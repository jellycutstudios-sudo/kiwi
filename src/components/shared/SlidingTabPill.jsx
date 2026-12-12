import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

const LEAD_K = 620;
const LEAD_C = 40;
const TRAIL_K = 170;
const TRAIL_C = 19;

const stepSpring = (s, dt) => {
  const accel = -s.k * (s.x - s.t) - s.c * s.v;
  s.v += accel * dt;
  s.x += s.v * dt;
};

const isSettled = (s) => Math.abs(s.t - s.x) < 0.15 && Math.abs(s.v) < 0.5;

/**
 * Elastic two-spring sliding pill indicator for segmented tab bars.
 * Sleeps automatically when settled so idle CPU/GPU usage is 0%.
 */
export default function SlidingTabPill({
  containerRef,
  activeKey,
  className = 'sliding-tab-pill',
  style,
  layoutSignature = '',
}) {
  const pillRef = useRef(null);
  const activeKeyRef = useRef(activeKey);
  const stateRef = useRef({
    A: { x: 0, v: 0, t: 0, k: LEAD_K, c: LEAD_C },
    B: { x: 0, v: 0, t: 0, k: LEAD_K, c: LEAD_C },
    mounted: false,
    lastCenter: 0,
    rafId: 0,
    lastTs: 0,
  });

  const syncPill = useCallback((key) => {
    const container = containerRef?.current;
    const pill = pillRef.current;
    if (!container || !pill) return;

    const findActiveEl = () => {
      if (key !== undefined && key !== null && key !== '') {
        const escaped = String(key).replace(/"/g, '\\"');
        const byKey = container.querySelector(`[data-tab-key="${escaped}"]`);
        if (byKey) return byKey;
      }
      return container.querySelector(
        '[data-tab-active="true"], [aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], .is-active, .active'
      );
    };

    const applyGeometry = () => {
      const { A, B } = stateRef.current;
      const w = Math.max(0, B.x - A.x);
      pill.style.transform = `translate3d(${A.x.toFixed(2)}px, 0, 0)`;
      pill.style.width = `${w.toFixed(2)}px`;
      pill.style.opacity = w > 0.5 ? '1' : '0';
    };

    const stopLoop = () => {
      if (stateRef.current.rafId) {
        cancelAnimationFrame(stateRef.current.rafId);
        stateRef.current.rafId = 0;
      }
    };

    const tick = (now) => {
      const st = stateRef.current;
      const rawDt = st.lastTs ? (now - st.lastTs) / 1000 : 1 / 60;
      st.lastTs = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 1 / 30);

      for (let k = 0; k < 4; k++) {
        stepSpring(st.A, dt / 4);
        stepSpring(st.B, dt / 4);
      }
      applyGeometry();

      if (isSettled(st.A) && isSettled(st.B)) {
        st.A.x = st.A.t;
        st.A.v = 0;
        st.B.x = st.B.t;
        st.B.v = 0;
        applyGeometry();
        st.rafId = 0;
        st.lastTs = 0;
        return;
      }
      st.rafId = requestAnimationFrame(tick);
    };

    const targetEl = findActiveEl();
    if (!targetEl || targetEl.offsetWidth === 0) {
      pill.style.opacity = '0';
      stopLoop();
      return;
    }

    const nextLeft = targetEl.offsetLeft;
    const nextWidth = targetEl.offsetWidth;
    const nextRight = nextLeft + nextWidth;
    const nextCenter = nextLeft + nextWidth / 2;

    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const st = stateRef.current;
    st.A.t = nextLeft;
    st.B.t = nextRight;

    if (!st.mounted || reduceMotion) {
      st.A.x = nextLeft;
      st.A.v = 0;
      st.B.x = nextRight;
      st.B.v = 0;
      st.mounted = true;
      st.lastCenter = nextCenter;
      applyGeometry();
      stopLoop();
      return;
    }

    const movingRight = nextCenter >= st.lastCenter;
    st.lastCenter = nextCenter;
    if (movingRight) {
      st.B.k = LEAD_K;
      st.B.c = LEAD_C;
      st.A.k = TRAIL_K;
      st.A.c = TRAIL_C;
    } else {
      st.A.k = LEAD_K;
      st.A.c = LEAD_C;
      st.B.k = TRAIL_K;
      st.B.c = TRAIL_C;
    }

    if (!st.rafId) {
      st.lastTs = 0;
      st.rafId = requestAnimationFrame(tick);
    }
  }, [containerRef]);

  useLayoutEffect(() => {
    activeKeyRef.current = activeKey;
    syncPill(activeKey);
  }, [activeKey, layoutSignature, syncPill]);

  useEffect(() => {
    const container = containerRef?.current;
    // Parent host refs attach after child layout effects; initialize immediately once mounted.
    if (!stateRef.current.mounted) {
      syncPill(activeKeyRef.current);
    }
    if (!container || typeof ResizeObserver === 'undefined') return undefined;

    const ro = new ResizeObserver(() => {
      const currentKey = activeKeyRef.current;
      const escaped = currentKey !== undefined && currentKey !== null && currentKey !== ''
        ? String(currentKey).replace(/"/g, '\\"')
        : '';
      const targetEl =
        (escaped && container.querySelector(`[data-tab-key="${escaped}"]`)) ||
        container.querySelector('[data-tab-active="true"], [aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], .is-active, .active');
      const pill = pillRef.current;
      if (!targetEl || !pill || targetEl.offsetWidth === 0) return;

      const st = stateRef.current;
      if (!st.rafId) {
        st.A.t = st.A.x = targetEl.offsetLeft;
        st.B.t = st.B.x = targetEl.offsetLeft + targetEl.offsetWidth;
        st.lastCenter = targetEl.offsetLeft + targetEl.offsetWidth / 2;
        st.mounted = true;
        pill.style.transform = `translate3d(${st.A.x.toFixed(2)}px, 0, 0)`;
        pill.style.width = `${Math.max(0, st.B.x - st.A.x).toFixed(2)}px`;
        pill.style.opacity = '1';
      }
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [containerRef, syncPill]);

  useEffect(() => () => {
    if (stateRef.current.rafId) {
      cancelAnimationFrame(stateRef.current.rafId);
      stateRef.current.rafId = 0;
    }
  }, []);

  return <span ref={pillRef} className={className} style={style} aria-hidden="true" />;
}
