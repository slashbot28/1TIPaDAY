import { initializeApp } from 'firebase/app';
import {
  collection,
  getFirestore,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';

/**
 * Vul hier je echte Firebase webconfiguratie in (of via .env met VITE_FIREBASE_*).
 * Zolang de placeholder actief is, schakelt de app automatisch over op /editions.json.
 */
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'YOUR_API_KEY',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'your-firebase-project-id.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'your-firebase-project-id',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'your-firebase-project-id.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '000000000000',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:000000000000:web:placeholder',
};

export function isFirebaseConfigured() {
  return (
    Boolean(firebaseConfig.projectId) &&
    firebaseConfig.projectId !== 'your-firebase-project-id' &&
    firebaseConfig.apiKey !== 'YOUR_API_KEY'
  );
}

/**
 * Laadt edities uit lokaal fallback-bestand (/editions.json).
 */
export async function fetchLocalEditions() {
  const res = await fetch('/editions.json', { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`Kon /editions.json niet laden (${res.status})`);
  }
  const data = await res.json();
  return normalizeEditions(data);
}

/**
 * Abonneert op de Firestore-collectie `editions` (nieuwste eerst).
 * Geeft een unsubscribe-functie terug, of null als Firebase niet geconfigureerd is.
 */
export function subscribeToFirestoreEditions(onData, onError) {
  if (!isFirebaseConfigured()) {
    return null;
  }

  try {
    const app = initializeApp(firebaseConfig);
    const db = getFirestore(app);
    const q = query(collection(db, 'editions'), orderBy('date', 'desc'));

    return onSnapshot(
      q,
      (snapshot) => {
        if (snapshot.empty) {
          onError(new Error('Geen documenten in Firestore collectie editions.'));
          return;
        }
        const items = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        }));
        onData(normalizeEditions(items));
      },
      (err) => {
        onError(err);
      }
    );
  } catch (err) {
    onError(err);
    return null;
  }
}

function normalizeEditions(items) {
  if (!Array.isArray(items)) return [];
  return [...items]
    .filter((item) => item && typeof item.date === 'string')
    .sort((a, b) => b.date.localeCompare(a.date));
}
