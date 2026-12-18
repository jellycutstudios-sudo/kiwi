import { lazy } from 'react';

/**
 * Resilient lazy loader that catches stale chunk 404 errors when a new app version
 * is deployed, automatically reloading the browser once to fetch the latest bundles.
 */
export function lazyWithRetry(componentImport) {
  return lazy(async () => {
    try {
      const component = await componentImport();
      return component;
    } catch (error) {
      const isChunkError = error?.message?.includes('dynamically imported module') ||
        error?.message?.includes('Loading chunk') ||
        error?.name === 'ChunkLoadError';

      if (isChunkError && typeof window !== 'undefined') {
        const lastReload = parseInt(window.sessionStorage.getItem('dineos_chunk_reload_at') || '0', 10);
        const now = Date.now();
        if (!lastReload || now - lastReload > 10000) {
          window.sessionStorage.setItem('dineos_chunk_reload_at', String(now));
          window.location.reload();
          return { default: () => null };
        }
      }
      throw error;
    }
  });
}
