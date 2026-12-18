import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: process.env.ELECTRON === 'true' ? './' : '/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeManifestIcons: false,
      includeAssets: [],
      manifest: {
        name: 'DineOS POS',
        short_name: 'DineOS',
        description: 'Lightning-fast restaurant POS system with offline resilience',
        id: '/',
        categories: ['business', 'food', 'productivity'],
        theme_color: '#0c0d11',
        background_color: '#0c0d11',
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone', 'minimal-ui'],
        orientation: 'any',
        scope: '/',
        start_url: '/?source=pwa',
        launch_handler: {
          client_mode: 'navigate-existing'
        },
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icons/icon-maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ],
        shortcuts: [
          {
            name: 'POS Terminal',
            short_name: 'POS',
            description: 'Open Point of Sale terminal to take orders',
            url: '/pos',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }]
          },
          {
            name: 'Table Map',
            short_name: 'Tables',
            description: 'View table layout and dining status',
            url: '/tables',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }]
          },
          {
            name: 'Active Orders',
            short_name: 'Orders',
            description: 'Track real-time kitchen and dining orders',
            url: '/orders',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }]
          },
          {
            name: 'Kitchen Display (KDS)',
            short_name: 'Kitchen',
            description: 'Kitchen order tickets and status',
            url: '/kds',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }]
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,wav,mp3}'],
        globIgnores: [
          '**/firebase-messaging-sw.js',
          '**/menu-images/**',
          '**/plus-jakarta-sans-vietnamese-*.woff2',
          '**/plus-jakarta-sans-latin-ext-*.woff2',
          '**/AreaChart-*.{js,css}',
          '**/Reports-*.{js,css}',
          '**/PosterManager-*.{js,css}',
          '**/Settings-*.{js,css}',
          '**/Restaurants-*.{js,css}',
          '**/Payroll-*.{js,css}',
          '**/LandingPage-*.{js,css}',
          '**/OnlineOrderPage-*.{js,css}',
          '**/PosterDisplay-*.{js,css}',
          '**/SelfServiceKiosk-*.{js,css}',
          '**/MenuEditor-*.{js,css}',
          '**/DeliveryHub-*.{js,css}',
          '**/Inventory-*.{js,css}',
          '**/OnlineOrders-*.{js,css}',
          '**/foodTransliteration-*.js',
          '**/groqService-*.js',
          '**/whatsappService-*.js',
          '**/tallyExport-*.js',
          '**/confetti.module-*.js'
        ],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/__/],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // Keep non-precached lazy route JS/CSS chunks available offline after first visit
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith('/assets/') && /\.(?:js|css)$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'app-lazy-assets',
              expiration: {
                maxEntries: 120,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              },
              cacheableResponse: {
                statuses: [200]
              }
            }
          },
          {
            // Cache i18n locale translation JSON files for instant offline switching
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith('/locales/') && url.pathname.endsWith('.json'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'i18n-locales',
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              },
              cacheableResponse: {
                statuses: [200]
              }
            }
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-stylesheets',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365 // 1 year
              }
            }
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              expiration: {
                maxEntries: 30,
                maxAgeSeconds: 60 * 60 * 24 * 365 // 1 year
              }
            }
          },
          {
            urlPattern: /^https:\/\/firebasestorage\.googleapis\.com/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'firebase-storage-images',
              expiration: {
                maxEntries: 300,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|webp|gif)$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'menu-assets-cache',
              expiration: {
                maxEntries: 300,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      }
    })
  ],
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('lucide-react')) {
               return 'ui-vendor';
            }
            if (id.includes('react') || id.includes('scheduler')) {
               return 'react-vendor';
            }
            if (id.includes('firebase')) {
               return 'firebase-vendor';
            }
            if (id.includes('i18next')) {
               return 'i18n-vendor';
            }
            // Non-core vendor libraries (recharts, d3, etc.) are bundled with their
            // consuming lazy routes rather than forced into an eager initial vendor bundle.
          }
        }
      }
    }
  },
  resolve: { alias: { '@': '/src' } }
})
