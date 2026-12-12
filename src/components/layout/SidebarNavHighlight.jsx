import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

const NAV_K = 380;
const NAV_C = 28;

const stepSpring = (s, dt) => {
  const accel = -NAV_K * (s.x - s.t) - NAV_C * s.v;
  s.v += accel * dt;
  s.x += s.v * dt;
};

const isSettled = (s) => Math.abs(s.t - s.x) < 0.15 && Math.abs(s.v) < 0.5;

/**
 * Vertical spring highlight pill for the active Sidebar route.
 * Uses GPU transforms only and stops rAF immediately when settled.
 */
export default function SidebarNavHighlight({
  navRef,
  activeSignature,
  isCollapsed,
}) {
  const hlRef = useRef(null);
  const stateRef = useRef({
    Y: { x: 0, v: 0, t: 0 },
    mounted: false,
    left: 0,
    width: 0,
    height: 40,
    rafId: 0,
    lastTs: 0,
  });

  const syncHighlight = useCallback((snap = false) => {
    const nav = navRef?.current;
    const hl = hlRef.current;
    if (!nav || !hl) return;

    const activeEl = nav.querySelector('.nav-item.active');
    if (!activeEl || activeEl.offsetHeight === 0 || activeEl.offsetWidth === 0) {
      hl.style.opacity = '0';
      if (stateRef.current.rafId) {
        cancelAnimationFrame(stateRef.current.rafId);
        stateRef.current.rafId = 0;
      }
      return;
    }

    const st = stateRef.current;
    st.left = activeEl.offsetLeft;
    st.width = activeEl.offsetWidth;
    st.height = activeEl.offsetHeight;
    st.Y.t = activeEl.offsetTop;

    const applyGeometry = () => {
      hl.style.transform = `translate3d(${st.left.toFixed(2)}px, ${st.Y.x.toFixed(2)}px, 0)`;
      hl.style.width = `${st.width.toFixed(2)}px`;
      hl.style.height = `${st.height.toFixed(2)}px`;
      hl.style.opacity = '1';
    };

    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!st.mounted || snap || reduceMotion) {
      st.Y.x = st.Y.t;
      st.Y.v = 0;
      st.mounted = true;
      if (st.rafId) {
        cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }
      applyGeometry();
      return;
    }

    const tick = (now) => {
      const rawDt = st.lastTs ? (now - st.lastTs) / 1000 : 1 / 60;
      st.lastTs = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 1 / 30);

      for (let k = 0; k < 4; k++) {
        stepSpring(st.Y, dt / 4);
      }
      applyGeometry();

      if (isSettled(st.Y)) {
        st.Y.x = st.Y.t;
        st.Y.v = 0;
        applyGeometry();
        st.rafId = 0;
        st.lastTs = 0;
        return;
      }
      st.rafId = requestAnimationFrame(tick);
    };

    if (!st.rafId) {
      st.lastTs = 0;
      st.rafId = requestAnimationFrame(tick);
    }
  }, [navRef]);

  useLayoutEffect(() => {
    // Snap geometry cleanly when collapsing/expanding; animate smoothly on route switches.
    syncHighlight(false);
  }, [activeSignature, syncHighlight]);

  useLayoutEffect(() => {
    syncHighlight(true);
  }, [isCollapsed, syncHighlight]);

  useEffect(() => {
    const nav = navRef?.current;
    if (!stateRef.current.mounted) {
      syncHighlight(true);
    }
    if (!nav || typeof ResizeObserver === 'undefined') return undefined;

    const ro = new ResizeObserver(() => {
      if (!stateRef.current.rafId) {
        syncHighlight(true);
      }
    });
    ro.observe(nav);
    return () => ro.disconnect();
  }, [navRef, syncHighlight]);

  useEffect(() => () => {
    if (stateRef.current.rafId) {
      cancelAnimationFrame(stateRef.current.rafId);
      stateRef.current.rafId = 0;
    }
  }, []);

  return <span ref={hlRef} className="sidebar-nav-hl" aria-hidden="true" />;
}
