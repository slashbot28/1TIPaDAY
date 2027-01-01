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
        ed.game?.title ? `Game: ${ed.game.title} (${ed.game.year ?? ''})` : null,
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
  required: ['techNews', 'ictTip', 'music', 'movie', 'app', 'book', 'game'],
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
    game: {
      type: 'OBJECT',
      required: ['title', 'platform', 'year', 'reason', 'infoUrl'],
      properties: {
        title: { type: 'STRING' },
        platform: { type: 'STRING' },
        year: { type: 'INTEGER' },
        reason: { type: 'STRING' },
        infoUrl: { type: 'STRING' },
        imageUrl: { type: 'STRING' },
      },
    },
  },
};

/**
 * Stap 2: Zet alle 7 categorieën strikt om naar geldige JSON via responseSchema.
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

Voeg daarnaast 5 originele, sterke tips toe (met directe link):
- music: 1 muziektip (artiest, titel, korte persoonlijke motivatie in 2 zinnen, spotifyUrl om te luisteren).
- movie: 1 filmtip (titel, releasejaar als integer, korte kijkmotivatie in 2 zinnen, trailerUrl op YouTube).
- game: 1 topgame (retro-klassieker, sterke indiegame of opvallende moderne titel die aansluit bij tech-/retro-gamingliefhebbers; titel, platform bijv. "PC / Switch / Retro", releasejaar als integer, korte speelsmotivatie in 2 zinnen, infoUrl bijv. Steam/GOG/Wikipedia).
- app: 1 praktische of open-source app-tip (naam, duidelijke omschrijving in 2-3 zinnen, infoUrl naar officiële site/download).
- book: 1 boekentip (non-fictie, tech- of retro-gaminggeschiedenis, outdoor/klimmen/reizen of sterke graphic novel/strip; titel, auteur, korte motivatie in 2-3 zinnen, infoUrl naar extra info).

Laat imageUrl altijd leeg (die wordt automatisch opgehaald via publieke cover-API's).

HERHAAL GEEN van deze eerder gegeven tips, artiesten, films, games, apps of boeken:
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
 * Snelle HEAD-check (met GET-fallback bij 405/403) op bronlinks.
 * Volgt redirects (o.a. vertexaisearch.cloud.google.com/grounding-api-redirect)
 * en geeft de echte finale URL terug. Werkt de link niet, dan wordt '' teruggegeven
 * zodat de frontend de bronnaam veilig als platte tekst toont.
 */
async function verifyUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  const isGroundingRedirect = /vertexaisearch\.cloud\.google\.com\/grounding-api-redirect/i.test(url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    let res = await fetch(url, {
      method: isGroundingRedirect ? 'GET' : 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': '1TIPaDAY-LinkChecker/1.0' },
    });
    if (!isGroundingRedirect && (res.status === 405 || res.status === 403)) {
      res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': '1TIPaDAY-LinkChecker/1.0' },
      });
    }
    if (res.ok) {
      const finalUrl = res.url || url;
      return /^https?:\/\//i.test(finalUrl) ? finalUrl : url;
    }
    console.warn(`Bronlink gaf status ${res.status} en wordt als platte tekst getoond: ${url}`);
    return '';
  } catch (err) {
    console.warn(`Bronlink onbereikbaar (${err.message}): ${url}`);
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

async function verifySpotifyUrl(url, artist, title) {
  const q = `${artist || ''} ${title || ''}`.trim();
  const fallback = q ? `https://open.spotify.com/search/${encodeURIComponent(q)}` : '';
  if (!url || !/^https:\/\/open\.spotify\.com\//i.test(url)) return fallback;
  if (url.includes('/search/')) return url;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, {
      signal: controller.signal,
    });
    if (res.ok) return url;
    console.warn(`Spotify-link bestaat niet (${res.status}), gebruik zoeklink: ${url}`);
    return fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': '1TIPaDAY-CoverFetcher/1.0' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchWikipediaThumbnail(pageTitle) {
  const clean = String(pageTitle || '').trim();
  if (!clean) return '';
  const data = await fetchJsonWithTimeout(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean.replaceAll(' ', '_'))}`
  );
  return data?.thumbnail?.source || data?.originalimage?.source || '';
}

async function fetchMusicCover(artist, title) {
  const term = `${artist || ''} ${title || ''}`.trim();
  if (!term) return '';
  const data = await fetchJsonWithTimeout(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=1`
  );
  const art = data?.results?.[0]?.artworkUrl100 || '';
  return art ? art.replace('100x100bb', '600x600bb') : '';
}

async function fetchAppIcon(name) {
  const clean = String(name || '').trim();
  if (!clean) return '';
  const data = await fetchJsonWithTimeout(
    `https://itunes.apple.com/search?term=${encodeURIComponent(clean)}&entity=software&limit=3`
  );
  const art = data?.results?.[0]?.artworkUrl100 || '';
  return art ? art.replace('100x100bb', '512x512bb') : '';
}

async function fetchMoviePoster(title, year) {
  const clean = String(title || '').trim();
  if (!clean) return '';
  const candidates = [
    year ? `${clean} (${year} film)` : '',
    `${clean} (film)`,
    clean,
  ].filter(Boolean);
  for (const c of candidates) {
    const found = await fetchWikipediaThumbnail(c);
    if (found) return found;
  }
  return '';
}

async function fetchGameCover(title, year) {
  const clean = String(title || '').trim();
  if (!clean) return '';
  const candidates = [
    year ? `${clean} (${year} video game)` : '',
    `${clean} (video game)`,
    clean,
  ].filter(Boolean);
  for (const c of candidates) {
    const found = await fetchWikipediaThumbnail(c);
    if (found) return found;
  }
  return '';
}

async function fetchBookCover(title, author) {
  const cleanTitle = String(title || '').trim();
  const cleanAuthor = String(author || '').trim();
  if (!cleanTitle) return '';

  // 1. Open Library
  const titleVariants = [cleanTitle];
  if (cleanTitle.includes(':')) titleVariants.push(cleanTitle.split(':')[0].trim());
  for (const t of titleVariants) {
    const params = new URLSearchParams({ title: t, limit: '5' });
    if (cleanAuthor) params.set('author', cleanAuthor.split(/\s+en\s+|\s*&\s*|,/i)[0].trim());
    const data = await fetchJsonWithTimeout(`https://openlibrary.org/search.json?${params.toString()}`);
    const doc = (data?.docs || []).find((d) => d.cover_i);
    if (doc?.cover_i) return `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`;
  }

  // 2. Google Books
  const q = [cleanTitle, cleanAuthor].filter(Boolean).join(' ');
  const gb = await fetchJsonWithTimeout(
    `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=3`
  );
  const thumb = (gb?.items || []).find((it) => it.volumeInfo?.imageLinks?.thumbnail)?.volumeInfo?.imageLinks?.thumbnail;
  if (thumb) return thumb.replace(/^http:\/\//i, 'https://');

  // 3. Wikipedia fallback
  for (const c of titleVariants) {
    const found = await fetchWikipediaThumbnail(c);
    if (found) return found;
  }
  return '';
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

  console.log(`Stap 2: gestructureerde JSON (7 categorieën) genereren met ${MODEL}…`);
  const generated = await generateStructuredEdition(dateInfo, research, dedupeSummary);

  console.log('Stap 3: bronlinks controleren en redirects uitpakken…');
  generated.techNews.sourceUrl = await verifyUrl(generated.techNews.sourceUrl);
  generated.ictTip.sourceUrl = await verifyUrl(generated.ictTip.sourceUrl);
  generated.music.spotifyUrl = await verifySpotifyUrl(
    generated.music?.spotifyUrl,
    generated.music?.artist,
    generated.music?.title
  );
  if (generated.app?.infoUrl) {
    generated.app.infoUrl = await verifyUrl(generated.app.infoUrl);
  }
  if (generated.book?.infoUrl) {
    generated.book.infoUrl = await verifyUrl(generated.book.infoUrl);
  }
  if (generated.game?.infoUrl) {
    generated.game.infoUrl = await verifyUrl(generated.game.infoUrl);
  }

  console.log('Stap 4: echte covers/posters/iconen ophalen via publieke API’s…');
  generated.music.imageUrl = (await fetchMusicCover(generated.music?.artist, generated.music?.title)) || '';
  generated.movie.imageUrl = (await fetchMoviePoster(generated.movie?.title, generated.movie?.year)) || '';
  generated.app.imageUrl = (await fetchAppIcon(generated.app?.name)) || '';
  generated.book.imageUrl = (await fetchBookCover(generated.book?.title, generated.book?.author)) || '';
  generated.game.imageUrl = (await fetchGameCover(generated.game?.title, generated.game?.year)) || '';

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
    game: generated.game,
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
