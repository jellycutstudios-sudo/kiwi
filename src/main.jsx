import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './styles/theme.css';
import './index.css';
import { registerSW } from 'virtual:pwa-register';
import ErrorBoundary from './components/shared/ErrorBoundary.jsx';
import { logError } from './utils/logger.js';

import { useUpdateStore } from './stores/updateStore.js';
import { initSecurityGuards } from './utils/securityGuards.js';

// Initialize client-side security guards (blocks F12, inspect, right-click in production)
initSecurityGuards();

// Register service worker immediately so Android PWA installability criteria
// are met immediately. registerType='prompt' in vite.config.js ensures
// onNeedRefresh is triggered gracefully without disrupting active orders.
if (typeof window !== 'undefined') {
  // In development, clear any stale service workers/caches that prevent HMR/live updates
  if (import.meta.env.DEV && 'serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(regs => {
      regs.forEach(r => r.unregister());
    });
    if ('caches' in window) {
      caches.keys().then(keys => keys.forEach(k => caches.delete(k)));
    }
  } else {
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        // Mark global update store so UI buttons and indicators light up across all devices
        useUpdateStore.getState().setHasUpdate(true);

        // Trigger toast if AppShell listener is attached
        if (typeof window.__swUpdateReady === 'function') {
          window.__swUpdateReady();
        }
      },
      onOfflineReady() {
        console.info('[SW] App is ready for offline use.');
      },
      onRegisteredSW(swUrl, registration) {
        if (registration) {
          window.__swRegistration = registration;

          // Proactively check for new versions every 10 minutes
          setInterval(() => {
            registration.update().catch(() => {});
          }, 10 * 60 * 1000);
        }
      }
    });
    window.__updateSW = updateSW;

    // Check for updates when app tab regains focus, visibility, or network (throttled to max once/60s)
    let lastSwCheckAt = 0;
    const checkSwUpdateThrottled = () => {
      if (!window.__swRegistration) return;
      const now = Date.now();
      if (now - lastSwCheckAt < 60000) return;
      lastSwCheckAt = now;
      window.__swRegistration.update().catch(() => {});
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkSwUpdateThrottled();
    });

    window.addEventListener('focus', checkSwUpdateThrottled);
    window.addEventListener('online', checkSwUpdateThrottled);

    // Handle stale bundle chunks & stylesheets gracefully upon new deployments
    // Shares cooldown key with lazyWithRetry and preserves image/font/locale caches.
    const triggerSafeReload = () => {
      const lastReload = parseInt(sessionStorage.getItem('dineos_chunk_reload_at') || '0', 10);
      const now = Date.now();
      if (!lastReload || now - lastReload > 10000) {
        sessionStorage.setItem('dineos_chunk_reload_at', String(now));
        const PRESERVED_CACHES = new Set([
          'firebase-storage-images',
          'menu-assets-cache',
          'google-fonts-stylesheets',
          'google-fonts-webfonts',
          'i18n-locales',
        ]);
        if ('caches' in window) {
          caches.keys()
            .then(keys => Promise.all(
              keys.filter(k => !PRESERVED_CACHES.has(k)).map(k => caches.delete(k))
            ))
            .finally(() => window.location.reload());
        } else {
          window.location.reload();
        }
      }
    };

    window.addEventListener('vite:preloadError', (event) => {
      event.preventDefault();
      triggerSafeReload();
    });

    // Recover if an old cached index.html references a deleted hashed CSS file
    window.addEventListener('error', (event) => {
      const target = event?.target;
      if (target && target.tagName === 'LINK' && target.rel === 'stylesheet') {
        triggerSafeReload();
      }
    }, true);
  }

  // Request persistent storage so the browser/OS never purges offline IndexedDB & cache under disk pressure
  if ('storage' in navigator && 'persist' in navigator.storage) {
    navigator.storage.persist().catch(() => {});
  }

  // Catch unhandled promise rejections
  window.addEventListener('unhandledrejection', (event) => {
    logError(event.reason, { context: 'Unhandled Promise Rejection' });
  });
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
