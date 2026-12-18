import { useEffect } from 'react';
import toast, { Toaster, ToastBar, useToasterStore } from 'react-hot-toast';

export const MAX_VISIBLE_TOASTS = 2;

export const TOAST_DURATIONS = {
  default: 2000,
  success: 1800,
  error: 3500,
  loading: 3000,
};

/**
 * Restaurant POS Toast Governor (Toast POS / Square standard):
 * - Enforces a hard cap of MAX_VISIBLE_TOASTS (2) concurrent visible toasts
 *   so notifications never stack down the screen or block cart/checkout buttons.
 * - Tight default durations (1.8s success, 2s info, 3.5s error).
 * - Bottom-left placement (never covers top bar tabs, bottom-center Ready Pass, or bottom-right Pay button).
 * - Tap anywhere on a non-interactive part of a toast to dismiss immediately.
 */
export default function PosToaster({ maxVisible = MAX_VISIBLE_TOASTS }) {
  const { toasts } = useToasterStore();

  useEffect(() => {
    const visibleToasts = toasts.filter(t => t.visible);
    if (visibleToasts.length <= maxVisible) return;

    // react-hot-toast stores newest toasts first; dismiss oldest excess toasts
    visibleToasts
      .slice(maxVisible)
      .forEach(t => toast.dismiss(t.id));
  }, [toasts, maxVisible]);

  // Watchdog: react-hot-toast freezes ALL timers globally if `pausedAt` sticks
  // after a touchscreen tap or stationary pointer hover; force-close expired toasts.
  useEffect(() => {
    const hasVisible = toasts.some(t => t.visible || t.dismissed);
    if (!hasVisible) return undefined;

    const timer = setInterval(() => {
      const now = Date.now();
      toasts.forEach((t) => {
        if (!t?.createdAt) return;
        const baseDuration = (Number.isFinite(t.duration) && t.duration > 0)
          ? t.duration
          : (TOAST_DURATIONS[t.type] || TOAST_DURATIONS.default);
        const age = now - t.createdAt;
        if (t.visible && age >= baseDuration + 800) {
          toast.dismiss(t.id);
        }
        if (age >= baseDuration + 2500 && typeof toast.remove === 'function') {
          toast.remove(t.id);
        }
      });
    }, 500);

    return () => clearInterval(timer);
  }, [toasts]);

  return (
    <Toaster
      position="bottom-left"
      gutter={6}
      containerStyle={{
        bottom: 14,
        left: 14,
        zIndex: 99999,
      }}
      toastOptions={{
        duration: TOAST_DURATIONS.default,
        style: {
          fontFamily: 'var(--font-family)',
          fontSize: '12.5px',
          fontWeight: 600,
          padding: '7px 12px',
          borderRadius: '12px',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.24)',
          background: 'var(--color-bg-elevated)',
          color: 'var(--color-label)',
          border: 'none',
          maxWidth: 340,
        },
        success: {
          duration: TOAST_DURATIONS.success,
          iconTheme: { primary: 'var(--color-green)', secondary: '#fff' },
        },
        error: {
          duration: TOAST_DURATIONS.error,
          iconTheme: { primary: 'var(--color-red)', secondary: '#fff' },
        },
        loading: {
          duration: TOAST_DURATIONS.loading,
        },
      }}
    >
      {(t) => (
        <ToastBar toast={t}>
          {({ icon, message }) => (
            <div
              onClick={(e) => {
                if (e.target.closest('button, a, input, select, textarea')) return;
                toast.dismiss(t.id);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
              title="Tap to dismiss"
            >
              {icon}
              {message}
            </div>
          )}
        </ToastBar>
      )}
    </Toaster>
  );
}
