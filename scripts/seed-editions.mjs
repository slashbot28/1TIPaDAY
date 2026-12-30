import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

/**
 * Eenmalig seed-script om alle edities uit public/editions.json
 * naar Cloud Firestore (collectie: editions/{YYYY-MM-DD}) te uploaden.
 *
 * Gebruik:
 *   export GOOGLE_APPLICATION_CREDENTIALS=/pad/naar/service-account.json
 *   npm run seed:firestore
 *
 * Of met JSON in env:
 *   export FIREBASE_SERVICE_ACCOUNT='{"type":"service_account",...}'
 *   npm run seed:firestore
 */
async function loadAdmin() {
  const { initializeApp, cert, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');

  const rawSa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (rawSa) {
    const creds = JSON.parse(rawSa);
    initializeApp({ credential: cert(creds) });
  } else {
    initializeApp({ credential: applicationDefault() });
  }
  return getFirestore();
}

async function run() {
  const editionsPath = path.resolve('public/editions.json');
  const raw = await fs.readFile(editionsPath, 'utf-8');
  const editions = JSON.parse(raw);

  if (!Array.isArray(editions) || editions.length === 0) {
    throw new Error('public/editions.json bevat geen geldige lijst met edities.');
  }

  const db = await loadAdmin();
  const batch = db.batch();

  for (const edition of editions) {
    if (!edition.date || !/^\d{4}-\d{2}-\d{2}$/.test(edition.date)) {
      console.warn('Sla ongeldige editie over:', edition);
      continue;
    }
    const ref = db.collection('editions').doc(edition.date);
    batch.set(ref, edition, { merge: true });
  }

  await batch.commit();
  console.log(`Klaar! ${editions.length} edities geüpload naar Firestore collectie 'editions'.`);
}

run().catch((err) => {
  console.error('Fout bij seeden van Firestore:', err);
  process.exit(1);
});
