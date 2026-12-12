// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SlidingTabPill from '../components/shared/SlidingTabPill';
import SidebarNavHighlight from '../components/layout/SidebarNavHighlight';

function TestTabs() {
  const ref = useRef(null);
  const [active, setActive] = useState('cash');

  return (
    <div ref={ref} data-testid="tabs-bar">
      {[
        { key: 'cash', left: 3, width: 80 },
        { key: 'card', left: 87, width: 80 },
        { key: 'upi', left: 171, width: 80 },
      ].map((t) => (
        <button
          key={t.key}
          type="button"
          data-tab-key={t.key}
          aria-selected={active === t.key}
          ref={(el) => {
            if (el) {
              Object.defineProperty(el, 'offsetLeft', { configurable: true, value: t.left });
              Object.defineProperty(el, 'offsetWidth', { configurable: true, value: t.width });
            }
          }}
          onClick={() => setActive(t.key)}
        >
          {t.key}
        </button>
      ))}
      <SlidingTabPill containerRef={ref} activeKey={active} className="sliding-tab-pill" />
    </div>
  );
}

describe('SlidingTabPill spring indicator', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('snaps immediately to initial active tab with zero idle rAF loop', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    render(<TestTabs />);
    const container = screen.getByTestId('tabs-bar');
    const pill = container.querySelector('.sliding-tab-pill');

    expect(pill).toBeInTheDocument();
    expect(pill.style.transform).toBe('translate3d(3.00px, 0, 0)');
    expect(parseFloat(pill.style.width)).toBe(80);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('stretches on tab switch via rAF and stops looping once settled', () => {
    let ts = 100;
    const callbacks = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    render(<TestTabs />);
    const container = screen.getByTestId('tabs-bar');
    const pill = container.querySelector('.sliding-tab-pill');

    fireEvent.click(screen.getByRole('button', { name: 'upi' }));
    expect(callbacks.length).toBeGreaterThan(0);

    // Run until spring settles (guard max 120 frames)
    let frames = 0;
    while (callbacks.length > 0 && frames < 120) {
      const cb = callbacks.shift();
      ts += 16;
      cb(ts);
      frames += 1;
    }

    expect(frames).toBeLessThan(120);
    expect(callbacks.length).toBe(0); // Stopped automatically once settled
    expect(pill.style.transform).toBe('translate3d(171.00px, 0, 0)');
    expect(parseFloat(pill.style.width)).toBe(80);
  });

  it('snaps directly when prefers-reduced-motion is enabled', () => {
    window.matchMedia = vi.fn().mockImplementation((q) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    render(<TestTabs />);
    const container = screen.getByTestId('tabs-bar');
    const pill = container.querySelector('.sliding-tab-pill');

    fireEvent.click(screen.getByRole('button', { name: 'card' }));
    expect(rafSpy).not.toHaveBeenCalled();
    expect(pill.style.transform).toBe('translate3d(87.00px, 0, 0)');
    expect(parseFloat(pill.style.width)).toBe(80);
  });
});

function TestSidebarNav() {
  const navRef = useRef(null);
  const [route, setRoute] = useState('/dashboard');
  const [collapsed, setCollapsed] = useState(false);

  return (
    <nav ref={navRef} data-testid="sidebar-nav">
      {[
        { path: '/dashboard', top: 10 },
        { path: '/reports', top: 56 },
        { path: '/admin/settings', top: 148 },
      ].map((r) => (
        <button
          key={r.path}
          type="button"
          className={`nav-item ${route === r.path ? 'active' : ''}`}
          ref={(el) => {
            if (el) {
              Object.defineProperty(el, 'offsetLeft', { configurable: true, value: 8 });
              Object.defineProperty(el, 'offsetTop', { configurable: true, value: r.top });
              Object.defineProperty(el, 'offsetWidth', { configurable: true, value: collapsed ? 42 : 200 });
              Object.defineProperty(el, 'offsetHeight', { configurable: true, value: 40 });
            }
          }}
          onClick={() => setRoute(r.path)}
        >
          {r.path}
        </button>
      ))}
      <button type="button" onClick={() => setCollapsed(c => !c)}>toggle</button>
      <SidebarNavHighlight navRef={navRef} activeSignature={route} isCollapsed={collapsed} />
    </nav>
  );
}

describe('SidebarNavHighlight vertical spring indicator', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  it('snaps on mount, animates Y on route change, and snaps on collapse', () => {
    let ts = 100;
    const callbacks = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    render(<TestSidebarNav />);
    const nav = screen.getByTestId('sidebar-nav');
    const hl = nav.querySelector('.sidebar-nav-hl');

    expect(hl.style.transform).toBe('translate3d(8.00px, 10.00px, 0)');
    expect(callbacks.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: '/admin/settings' }));
    expect(callbacks.length).toBeGreaterThan(0);

    let frames = 0;
    while (callbacks.length > 0 && frames < 120) {
      const cb = callbacks.shift();
      ts += 16;
      cb(ts);
      frames += 1;
    }

    expect(frames).toBeLessThan(120);
    expect(callbacks.length).toBe(0);
    expect(hl.style.transform).toBe('translate3d(8.00px, 148.00px, 0)');

    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    expect(parseFloat(hl.style.width)).toBe(42);
  });
});
