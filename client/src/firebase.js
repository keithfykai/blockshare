import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';

// Local dev talks to the Firebase emulators (seeded demo data, project "demo-blockshare").
// Production builds use the real project, configured through VITE_FIREBASE_* variables
// (a git-ignored .env.production.local locally, GitHub Actions variables in CI).
export const useEmulators = import.meta.env.DEV && import.meta.env.VITE_FIREBASE_USE_PROD !== '1';

export const EMULATOR_CONFIG = {
  apiKey: 'demo-api-key',
  authDomain: 'demo-blockshare.firebaseapp.com',
  projectId: 'demo-blockshare',
  appId: 'demo-app',
};

const env = import.meta.env;
const prodConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID,
};

export const firebaseApp = initializeApp(useEmulators ? EMULATOR_CONFIG : prodConfig);

if (useEmulators) {
  // Defaults match firebase.json; override to run a second copy next to `npm run dev`.
  const authHost = import.meta.env.VITE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  const [fsHost, fsPort] = (import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');
  connectAuthEmulator(getAuth(firebaseApp), `http://${authHost}`, { disableWarnings: true });
  connectFirestoreEmulator(getFirestore(firebaseApp), fsHost, Number(fsPort));
} else if (prodConfig.measurementId) {
  // Analytics is optional and only loads where the browser supports it.
  import('firebase/analytics')
    .then(async ({ getAnalytics, isSupported }) => { if (await isSupported()) getAnalytics(firebaseApp); })
    .catch(() => {});
}
