import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const EDITIONS_PATH = path.resolve('public/editions.json');
const MAX_HISTORY_FOR_DEDUPE = 14;

if (!API_KEY) {
  throw new Error('GEMINI_API_KEY ontbreekt in de environment variables.');
}

function getBrusselsDateInfo(now = new Date()) {
  const isoParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Brussels',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = isoParts.find((p) => p.type === 'year').value;
  const month = isoParts.find((p) => p.type === 'month').value;
  const day = isoParts.find((p) => p.type === 'day').value;
  const date = `${year}-${month}-${day}`;

  const weekday = new Intl.DateTimeFormat('nl-BE', {
    timeZone: 'Europe/Brussels',
    weekday: 'long',
  }).format(now);

  const displayDate = new Intl.DateTimeFormat('nl-BE', {
    timeZone: 'Europe/Brussels',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);

  return { date, weekday, displayDate };
}

async function loadExistingEditions() {
  try {
    const raw = await fs.readFile(EDITIONS_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.sort((a, b) => b.date.localeCompare(a.date))
      : [];
  } catch {
    return [];
  }
}

function buildDedupeSummary(editions) {
  const recent = editions.slice(0, MAX_HISTORY_FOR_DEDUPE);
  if (recent.length === 0) return 'Geen eerdere edities.';

  return recent
    .map((ed) => {
      const parts = [
        `[${ed.date}]`,
        ed.techNews?.title ? `Tech: "${ed.techNews.title}"` : null,
        ed.ictTip?.title ? `ICT: "${ed.ictTip.title}"` : null,
        ed.music?.title ? `Muziek: ${ed.music.artist} - ${ed.music.title}` : null,
        ed.movie?.title ? `Film: ${ed.movie.title} (${ed.movie.year ?? ''})` : null,
        ed.app?.name ? `App: ${ed.app.name}` : null,
        ed.book?.title ? `Boek: ${ed.book.title}${ed.book.author ? ` (${ed.book.author})` : ''}` : null,
      ].filter(Boolean);
      return `- ${parts.join(' | ')}`;
    })
    .join('\n');
}

async function callGemini(body) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API fout (${res.status}): ${errText}`);
  }
  return res.json();
}

/**
 * Stap 1: Zoek actueel nieuws & Vlaamse ICT-onderwijstip met Google Search grounding.
 * Door dit los te koppelen van responseSchema vermijden we SDK/API-conflicten.
 */
async function researchCurrentNewsAndIct(displayDate, dedupeSummary) {
  const researchPrompt = `
Vandaag is het ${displayDate} (België).
Zoek met Google Search actuele, betrouwbare Nederlandstalige of Europese bronnen voor:
1. 1 interessant, recent tech-nieuwsartikel (bij voorkeur België of EU). Vermeld titel, samenvatting, bronnaam en exacte URL.
2. 1 leerzame, praktische tip voor een ICT-coördinator in het Vlaamse onderwijs (bijv. Digisprong, Digiplan, Pictos, mediawijsheid, cybersecurity of EU AI Act). Vermeld titel, praktische samenvatting, bronnaam en exacte URL.

Herhaal GEEN onderwerpen of artikels uit deze recente edities:
${dedupeSummary}

Geef het resultaat duidelijk en feitelijk terug in het Nederlands, met exacte bron-URL's.
`.trim();

  const data = await callGemini({
    contents: [{ parts: [{ text: researchPrompt }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.4 },
  });

  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') ?? '';
  const groundingChunks =
    data.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const groundingUrls = groundingChunks
    .map((c) => ({
      title: c.web?.title || '',
      uri: c.web?.uri || '',
    }))
    .filter((c) => c.uri);

  return { text, groundingUrls };
}

const EDITION_SCHEMA = {
  type: 'OBJECT',
  required: ['techNews', 'ictTip', 'music', 'movie', 'app', 'book'],
  properties: {
    techNews: {
      type: 'OBJECT',
      required: ['title', 'summary', 'sourceName', 'sourceUrl'],
      properties: {
        title: { type: 'STRING' },
        summary: { type: 'STRING' },
        sourceName: { type: 'STRING' },
        sourceUrl: { type: 'STRING' },
      },
    },
    ictTip: {
      type: 'OBJECT',
      required: ['title', 'summary', 'sourceName', 'sourceUrl'],
      properties: {
        title: { type: 'STRING' },
        summary: { type: 'STRING' },
        sourceName: { type: 'STRING' },
        sourceUrl: { type: 'STRING' },
      },
    },
    music: {
      type: 'OBJECT',
      required: ['artist', 'title', 'reason', 'spotifyUrl'],
      properties: {
        artist: { type: 'STRING' },
        title: { type: 'STRING' },
        reason: { type: 'STRING' },
        spotifyUrl: { type: 'STRING' },
        imageUrl: { type: 'STRING' },
      },
    },
    movie: {
      type: 'OBJECT',
      required: ['title', 'year', 'reason', 'trailerUrl'],
      properties: {
        title: { type: 'STRING' },
        year: { type: 'INTEGER' },
        reason: { type: 'STRING' },
        trailerUrl: { type: 'STRING' },
        imageUrl: { type: 'STRING' },
      },
    },
    app: {
      type: 'OBJECT',
      required: ['name', 'summary', 'infoUrl'],
      properties: {
        name: { type: 'STRING' },
        summary: { type: 'STRING' },
        infoUrl: { type: 'STRING' },
        imageUrl: { type: 'STRING' },
      },
    },
    book: {
      type: 'OBJECT',
      required: ['title', 'author', 'reason', 'infoUrl'],
      properties: {
        title: { type: 'STRING' },
        author: { type: 'STRING' },
        reason: { type: 'STRING' },
        infoUrl: { type: 'STRING' },
        imageUrl: { type: 'STRING' },
      },
    },
  },
};

/**
 * Stap 2: Zet alle 6 categorieën strikt om naar geldige JSON via responseSchema.
 */
async function generateStructuredEdition(dateInfo, research, dedupeSummary) {
  const urlsText =
    research.groundingUrls.length > 0
      ? research.groundingUrls.map((u) => `- ${u.title}: ${u.uri}`).join('\n')
      : '(gebruik de URL uit de onderzoeksnotities)';

  const structuredPrompt = `
Vandaag is het ${dateInfo.displayDate}.
Stel de dagelijkse ochtendbriefing op voor Geert, een Belgische (Vlaamse) ICT-coördinator en tech-liefhebber (gebruikt Linux, Windows, Android; houdt van campervan-reizen, Ardennen, outdoor/klimmen, retro-gaming en graphic novels/strips).

Gebruik voor techNews en ictTip onderstaande actuele onderzoeksnotities en bron-URL's:
${research.text}

Beschikbare bron-URL's uit Google Search grounding:
${urlsText}

Voeg daarnaast 4 originele, sterke tips toe (met directe link en optionele cover/poster/logo-URL):
- music: 1 muziektip (artiest, titel, korte persoonlijke motivatie in 2 zinnen, spotifyUrl om te luisteren, imageUrl voor albumcover indien zeker of leeg laten).
- movie: 1 filmtip (titel, releasejaar als integer, korte kijkmotivatie in 2 zinnen, trailerUrl op YouTube, imageUrl voor filmposter indien zeker of leeg laten).
- app: 1 praktische of open-source app-tip (naam, duidelijke omschrijving in 2-3 zinnen, infoUrl naar officiële site/download, imageUrl voor logo indien zeker of leeg laten).
- book: 1 boekentip (non-fictie, tech- of retro-gaminggeschiedenis, outdoor/klimmen/reizen of sterke graphic novel/strip; titel, auteur, korte motivatie in 2-3 zinnen, infoUrl naar extra info, imageUrl voor boekcover indien zeker of leeg laten).

HERHAAL GEEN van deze eerder gegeven tips, artiesten, films, apps of boeken:
${dedupeSummary}

Schrijf alles in natuurlijk Nederlands (nl-BE).
Geef de JSON exact volgens het opgegeven schema terug.
`.trim();

  const data = await callGemini({
    contents: [{ parts: [{ text: structuredPrompt }] }],
    generationConfig: {
      temperature: 0.7,
      responseMimeType: 'application/json',
      responseSchema: EDITION_SCHEMA,
    },
  });

  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  return JSON.parse(cleaned);
}

/**
 * Snelle HEAD-check (met GET-fallback bij 405) op bronlinks.
 * Werkt de link niet of is ze leeg, dan wordt sourceUrl leeggemaakt zodat
 * de frontend de bronnaam veilig als platte tekst toont.
 */
async function verifyUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    let res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': '1TIPaDAY-LinkChecker/1.0' },
    });
    if (res.status === 405 || res.status === 403) {
      res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': '1TIPaDAY-LinkChecker/1.0' },
      });
    }
    if (res.ok) return url;
    console.warn(`Bronlink gaf status ${res.status} en wordt als platte tekst getoond: ${url}`);
    return '';
  } catch (err) {
    console.warn(`Bronlink onbereikbaar (${err.message}): ${url}`);
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

async function writeToFirestoreIfConfigured(edition) {
  const saJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!saJson && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.log('Geen FIREBASE_SERVICE_ACCOUNT ingesteld; sla Firestore-write over.');
    return;
  }

  try {
    const { initializeApp, cert, applicationDefault, getApps } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');

    if (getApps().length === 0) {
      initializeApp({
        credential: saJson ? cert(JSON.parse(saJson)) : applicationDefault(),
      });
    }
    const db = getFirestore();
    await db.collection('editions').doc(edition.date).set(edition, { merge: true });
    console.log(`Editie ${edition.date} weggeschreven naar Firestore.`);
  } catch (err) {
    console.warn('Firestore-write mislukt (public/editions.json is wel bijgewerkt):', err.message);
  }
}

async function run() {
  const dateInfo = getBrusselsDateInfo();
  const existing = await loadExistingEditions();

  if (existing.some((e) => e.date === dateInfo.date) && process.env.FORCE_OVERWRITE !== '1') {
    console.log(`Editie voor ${dateInfo.date} bestaat al. Gebruik FORCE_OVERWRITE=1 om te overschrijven.`);
    return;
  }

  const dedupeSummary = buildDedupeSummary(existing);
  console.log(`Stap 1: actueel nieuws & ICT-tip opzoeken voor ${dateInfo.displayDate}…`);
  const research = await researchCurrentNewsAndIct(dateInfo.displayDate, dedupeSummary);

  console.log(`Stap 2: gestructureerde JSON (6 categorieën) genereren met ${MODEL}…`);
  const generated = await generateStructuredEdition(dateInfo, research, dedupeSummary);

  console.log('Stap 3: bronlinks en media-URLs controleren…');
  generated.techNews.sourceUrl = await verifyUrl(generated.techNews.sourceUrl);
  generated.ictTip.sourceUrl = await verifyUrl(generated.ictTip.sourceUrl);
  if (generated.app?.infoUrl) {
    generated.app.infoUrl = await verifyUrl(generated.app.infoUrl);
  }
  if (generated.book?.infoUrl) {
    generated.book.infoUrl = await verifyUrl(generated.book.infoUrl);
  }
  for (const key of ['music', 'movie', 'app', 'book']) {
    if (generated[key]?.imageUrl) {
      generated[key].imageUrl = await verifyUrl(generated[key].imageUrl);
    }
  }

  const maxNumber = existing.reduce((max, e) => Math.max(max, Number(e.editionNumber) || 0), 0);
  const existingSameDay = existing.find((e) => e.date === dateInfo.date);

  const edition = {
    editionNumber: existingSameDay?.editionNumber ?? maxNumber + 1,
    date: dateInfo.date,
    weekday: dateInfo.weekday,
    displayDate: dateInfo.displayDate,
    techNews: generated.techNews,
    ictTip: generated.ictTip,
    music: generated.music,
    movie: generated.movie,
    app: generated.app,
    book: generated.book,
    createdAt: new Date().toISOString(),
  };

  const nextEditions = [
    edition,
    ...existing.filter((e) => e.date !== edition.date),
  ].sort((a, b) => b.date.localeCompare(a.date));

  await fs.mkdir(path.dirname(EDITIONS_PATH), { recursive: true });
  await fs.writeFile(EDITIONS_PATH, JSON.stringify(nextEditions, null, 2) + '\n', 'utf-8');
  console.log(`Editie #${edition.editionNumber} (${edition.date}) opgeslagen in ${EDITIONS_PATH}.`);

  await writeToFirestoreIfConfigured(edition);
}

run().catch((err) => {
  console.error('Fout tijdens genereren van dagelijkse tips:', err);
  process.exit(1);
});
