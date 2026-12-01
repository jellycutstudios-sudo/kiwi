// src/firebase.js
// Initialize Firebase — replace config with your Firebase project credentials
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import {
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
} from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

const apiKey = import.meta.env.VITE_FIREBASE_API_KEY;
export const isFirebaseConfigured = !!(
  apiKey &&
  apiKey !== 'YOUR_API_KEY' &&
  apiKey !== 'your_api_key' &&
  apiKey !== ''
);

let app = null;
let auth = null;
let db = null;
let messaging = null;
let storage = null;
let functions = null;

function ensureFirestoreStorageHeadroom() {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  const ls = window.localStorage;
  const disposablePrefixes = [
    'dineos_cached_transactions_',
    'dineos_cached_customers',
    'dineos_cached_payroll_',
    'dineos_cached_res_',
    'dineos_cached_waitlist',
    'dineos_cached_expenses',
    'dineos_cached_staff',
    'dineos_cached_menu',
    'dineos_cached_settings_',
  ];
  const canWriteProbe = () => {
    try {
      ls.setItem('__fs_quota_probe__', 'ok');
      ls.removeItem('__fs_quota_probe__');
      return true;
    } catch {
      return false;
    }
  };
  let totalChars = 0;
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k) totalChars += k.length + (ls.getItem(k)?.length || 0);
  }
  if (totalChars > 1_500_000 || !canWriteProbe()) {
    const keysToRemove = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && disposablePrefixes.some(p => k.startsWith(p))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => { try { ls.removeItem(k); } catch {} });
  }
  if (!canWriteProbe()) {
    const fsKeys = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith('firestore_')) fsKeys.push(k);
    }
    fsKeys.forEach(k => { try { ls.removeItem(k); } catch {} });
  }
  return canWriteProbe();
}

if (isFirebaseConfigured) {
  const firebaseConfig = {
    apiKey:            import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain:        import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId:         import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket:     import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId:             import.meta.env.VITE_FIREBASE_APP_ID,
  };

  try {
    const useEmulators = import.meta.env.DEV && import.meta.env.VITE_FIREBASE_EMULATORS === 'true';
    if (useEmulators && !firebaseConfig.projectId?.startsWith('demo-')) throw new Error('Local emulator mode requires a demo- project ID.');
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    functions = getFunctions(app);

    // Enable offline persistence using the modern API
    // Prune bloated disposable caches first so persistentMultipleTabManager never hits localStorage QuotaExceededError
    const hasStorageHeadroom = ensureFirestoreStorageHeadroom();
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: hasStorageHeadroom
          ? persistentMultipleTabManager()
          : persistentSingleTabManager({})
      })
    });
    // Explicit opt-in for isolated local testing; demo projects never reach live Firebase.
    if (useEmulators) {
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      connectFirestoreEmulator(db, '127.0.0.1', 8088);
    }
  } catch (error) {
    console.error('Firebase initialization failed:', error);
  }
}

// Optional Firebase services — dynamically loaded when feature is actively used
export async function getFirebaseStorage() {
  if (!storage && app) {
    const { getStorage } = await import('firebase/storage');
    storage = getStorage(app);
  }
  return storage;
}

export async function getFirebaseMessaging() {
  if (!messaging && app) {
    const { getMessaging, isSupported } = await import('firebase/messaging');
    const supported = await isSupported();
    if (supported) {
      messaging = getMessaging(app);
    }
  }
  return messaging;
}

export { app, auth, db, messaging, storage, functions };
