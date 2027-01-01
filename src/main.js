import './styles.css';
import {
  fetchLocalEditions,
  subscribeToFirestoreEditions,
} from './firebase.js';

const STORAGE_THEME = '1tipaday_theme';
const STORAGE_LARGE = '1tipaday_large_text';
const STORAGE_DONE = '1tipaday_done_items';

const CATEGORIES = [
  { key: 'music', label: 'Muziektip', shortLabel: 'Muziek', icon: '🎧', stickerClass: 'sticker--scrap', hasTape: false, checkLabel: 'Beluisterd' },
  { key: 'movie', label: 'Filmtip', shortLabel: 'Film', icon: '🎬', stickerClass: 'sticker--ink', hasTape: true, checkLabel: 'Gezien' },
  { key: 'game', label: 'Topgame', shortLabel: 'Game', icon: '🎮', stickerClass: 'sticker--hot', hasTape: false, checkLabel: 'Gespeeld' },
  { key: 'app', label: 'App-tip', shortLabel: 'App', icon: '📱', stickerClass: 'sticker--scrap', hasTape: false, checkLabel: 'Uitproberen' },
  { key: 'book', label: 'Boekentip', shortLabel: 'Boek', icon: '📚', stickerClass: 'sticker--bright', hasTape: true, checkLabel: 'Op leeslijst' },
  { key: 'techNews', label: 'Tech-nieuws', shortLabel: 'Tech', icon: '⚡', stickerClass: 'sticker--hot', hasTape: true, checkLabel: 'Gelezen' },
  { key: 'ictTip', label: 'ICT-coördinator', shortLabel: 'ICT', icon: '🛠️', stickerClass: 'sticker--bright', hasTape: false, checkLabel: 'Uitproberen' },
];

const state = {
  editions: [],
  activeView: 'today',
  selectedDate: null,
  archiveCategory: 'all',
  archiveQuery: '',
  doneMap: loadDoneMap(),
  dataSource: 'local',
};

const mediaCache = new Map();
let activeAudioEl = null;

function extractSpotifyTrackId(url) {
  if (!url) return null;
  const match = String(url).match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([A-Za-z0-9]+)/i);
  return match ? match[1] : null;
}

function getHostnameFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function fetchItunesPreview(artist, title) {
  const key = `music:${artist || ''} — ${title || ''}`.trim().toLowerCase();
  if (mediaCache.has(key)) return mediaCache.get(key);

  const term = `${artist || ''} ${title || ''}`.trim();
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`iTunes API ${res.status}`);
  const data = await res.json();
  const track = data.results?.[0];
  const result = track
    ? {
        previewUrl: track.previewUrl || '',
        artworkUrl: track.artworkUrl100
          ? track.artworkUrl100.replace('100x100bb', '600x600bb')
          : '',
        trackViewUrl: track.trackViewUrl || '',
      }
    : null;
  mediaCache.set(key, result);
  return result;
}

async function fetchWikipediaThumbnail(pageTitle) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle.replaceAll(' ', '_'))}`;
  const res = await fetch(url);
  if (!res.ok) return '';
  const data = await res.json();
  return data.thumbnail?.source || data.originalimage?.source || '';
}

async function fetchMoviePoster(title, year) {
  const key = `movie:${title || ''} (${year || ''})`.trim().toLowerCase();
  if (mediaCache.has(key)) return mediaCache.get(key);

  const cleanTitle = String(title || '').trim();
  const candidates = [];
  if (year) candidates.push(`${cleanTitle} (${year} film)`);
  candidates.push(`${cleanTitle} (film)`);
  candidates.push(cleanTitle);

  let posterUrl = '';
  for (const candidate of candidates) {
    try {
      const found = await fetchWikipediaThumbnail(candidate);
      if (found) {
        posterUrl = found;
        break;
      }
    } catch {
      // probeer volgende kandidaat
    }
  }

  mediaCache.set(key, posterUrl);
  return posterUrl;
}

async function fetchAppLogo(name, infoUrl) {
  const key = `app:${name || ''}`.trim().toLowerCase();
  if (mediaCache.has(key)) return mediaCache.get(key);

  // 1) Probeer App Store icon (haarscherp, werkt voor veel cross-platform apps)
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(name || '')}&entity=software&limit=3`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const needle = String(name || '').toLowerCase();
      const match =
        data.results?.find((r) => String(r.trackName || '').toLowerCase().includes(needle)) ||
        null;
      const iconUrl = match?.artworkUrl512 || match?.artworkUrl100 || '';
      if (iconUrl) {
        mediaCache.set(key, iconUrl);
        return iconUrl;
      }
    }
  } catch {
    // val door naar favicon-fallback
  }

  // 2) Fallback: hoge-resolutie favicon van de officiële website
  const host = getHostnameFromUrl(infoUrl);
  const faviconUrl = host
    ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`
    : '';
  mediaCache.set(key, faviconUrl);
  return faviconUrl;
}

async function fetchBookCover(title, author) {
  const key = `book:${title || ''} — ${author || ''}`.trim().toLowerCase();
  if (mediaCache.has(key)) return mediaCache.get(key);

  const cleanTitle = String(title || '').trim();
  // Korte hoofdtitel voor strips/series (bijv. "Blacksad: Tome 1 - ..." -> "Blacksad")
  const mainTitle = cleanTitle
    .split(/\s*[:\-–—]\s*/)[0]
    .replace(/\b(tome|deel|vol\.?|volume|book|boek)\s*\d+.*$/i, '')
    .trim();
  // Eerste auteur (splits op Nederlands "en", Engels "and", "&" of komma)
  const primaryAuthor = String(author || '')
    .split(/\s+(?:en|and)\s+|&|,|\//i)[0]
    .trim();

  const tryOpenLibrary = async (queryTitle, queryAuthor) => {
    if (!queryTitle) return '';
    const params = new URLSearchParams({ title: queryTitle, limit: '5' });
    if (queryAuthor) params.set('author', queryAuthor);
    const res = await fetch(`https://openlibrary.org/search.json?${params.toString()}`);
    if (!res.ok) return '';
    const data = await res.json();
    const doc = (data.docs || []).find((d) => d.cover_i);
    return doc?.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : '';
  };

  let coverUrl = '';
  const olAttempts = [
    [cleanTitle, primaryAuthor],
    [cleanTitle, ''],
    [mainTitle && mainTitle !== cleanTitle ? mainTitle : '', primaryAuthor],
    [mainTitle && mainTitle !== cleanTitle ? mainTitle : '', ''],
  ].filter(([t]) => Boolean(t));

  for (const [t, a] of olAttempts) {
    try {
      coverUrl = await tryOpenLibrary(t, a);
      if (coverUrl) break;
    } catch {
      // probeer volgende fallback
    }
  }

  // Fallback 2: Google Books API (sterk voor strips, graphic novels en NL-boeken)
  if (!coverUrl) {
    try {
      const q = `${mainTitle || cleanTitle} ${primaryAuthor}`.trim();
      const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=3`);
      if (res.ok) {
        const data = await res.json();
        const item = (data.items || []).find((it) => it.volumeInfo?.imageLinks?.thumbnail);
        const thumb = item?.volumeInfo?.imageLinks?.thumbnail || '';
        if (thumb) coverUrl = thumb.replace(/^http:\/\//i, 'https://');
      }
    } catch {
      // probeer Wikipedia fallback
    }
  }

  // Fallback 3: Wikipedia REST API (werkt uitstekend voor bekende strips/graphic novels)
  if (!coverUrl) {
    for (const candidate of [cleanTitle, mainTitle].filter(Boolean)) {
      try {
        coverUrl = await fetchWikipediaThumbnail(candidate);
        if (coverUrl) break;
      } catch {
        // negeer
      }
    }
  }

  mediaCache.set(key, coverUrl);
  return coverUrl;
}

async function fetchGameCover(title, year) {
  const key = `game:${title || ''} (${year || ''})`.trim().toLowerCase();
  if (mediaCache.has(key)) return mediaCache.get(key);

  const cleanTitle = String(title || '').trim();
  const candidates = [];
  if (year) candidates.push(`${cleanTitle} (${year} video game)`);
  candidates.push(`${cleanTitle} (video game)`);
  candidates.push(cleanTitle);

  let coverUrl = '';
  for (const candidate of candidates) {
    try {
      const found = await fetchWikipediaThumbnail(candidate);
      if (found) {
        coverUrl = found;
        break;
      }
    } catch {
      // probeer volgende kandidaat
    }
  }

  mediaCache.set(key, coverUrl);
  return coverUrl;
}

function hydrateCardMedia(edition) {
  const applyImage = (catKey, url, altText, fallbackIcon, fallbackLabel) => {
    if (!url) return;
    const card = els.todayView.querySelector(`[data-card-key="${edition.date}:${catKey}"]`);
    const mediaBox = card?.querySelector('.tip-media');
    if (!mediaBox || mediaBox.querySelector('img')) return;
    const img = document.createElement('img');
    img.src = url;
    img.alt = altText;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      mediaBox.innerHTML = `<div class="tip-media__fallback" aria-hidden="true"><span class="tip-media__fallback-icon">${fallbackIcon}</span><span>${escapeHtml(fallbackLabel)}</span></div>`;
    });
    mediaBox.innerHTML = '';
    mediaBox.appendChild(img);
  };

  if (edition.music && !edition.music.imageUrl) {
    fetchItunesPreview(edition.music.artist, edition.music.title)
      .then((info) => {
        if (info?.artworkUrl) {
          applyImage('music', info.artworkUrl, `Albumcover voor ${edition.music.title}`, '🎧', 'Cover');
        }
      })
      .catch(() => {});
  }

  if (edition.movie && !edition.movie.imageUrl) {
    fetchMoviePoster(edition.movie.title, edition.movie.year)
      .then((url) => {
        if (url) {
          applyImage('movie', url, `Filmposter voor ${edition.movie.title}`, '🎬', 'Poster');
        }
      })
      .catch(() => {});
  }

  if (edition.app && !edition.app.imageUrl) {
    fetchAppLogo(edition.app.name, edition.app.infoUrl)
      .then((url) => {
        if (url) {
          applyImage('app', url, `Logo voor ${edition.app.name}`, '📱', 'Logo');
        }
      })
      .catch(() => {});
  }

  if (edition.book && !edition.book.imageUrl) {
    fetchBookCover(edition.book.title, edition.book.author)
      .then((url) => {
        if (url) {
          applyImage('book', url, `Boekcover voor ${edition.book.title}`, '📚', 'Cover');
        }
      })
      .catch(() => {});
  }

  if (edition.game && !edition.game.imageUrl) {
    fetchGameCover(edition.game.title, edition.game.year)
      .then((url) => {
        if (url) {
          applyImage('game', url, `Cover voor ${edition.game.title}`, '🎮', 'Game');
        }
      })
      .catch(() => {});
  }
}

const els = {
  loading: document.getElementById('loading-state'),
  todayView: document.getElementById('view-today'),
  archiveView: document.getElementById('view-archive'),
  tabToday: document.getElementById('tab-today'),
  tabArchive: document.getElementById('tab-archive'),
  archiveCount: document.getElementById('archive-count'),
  fontToggle: document.getElementById('font-toggle'),
  brandHome: document.getElementById('brand-home'),
  sourceBadge: document.getElementById('data-source-badge'),
  toast: document.getElementById('toast'),
};

function loadDoneMap() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_DONE) || '{}');
  } catch {
    return {};
  }
}

function saveDoneMap() {
  try {
    localStorage.setItem(STORAGE_DONE, JSON.stringify(state.doneMap));
  } catch {
    // negeer storage-fouten in private browsing
  }
}

function getBrusselsTodayIso() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Brussels',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatEditionNumber(edition, fallbackIndex) {
  const num = Number(edition.editionNumber) || fallbackIndex;
  return `#${String(num).padStart(3, '0')}`;
}

function formatSummaryParagraphs(text) {
  const blocks = String(text ?? '').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return blocks
    .map((block) => {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      const allBullets = lines.length > 0 && lines.every((l) => /^[•\-*]/.test(l));
      if (allBullets) {
        const items = lines
          .map((l) => `<li>${escapeHtml(l.replace(/^[•\-*]\s*/, ''))}</li>`)
          .join('');
        return `<ul class="tip-card__list">${items}</ul>`;
      }
      return `<p>${lines.map((l) => escapeHtml(l)).join('<br />')}</p>`;
    })
    .join('');
}

let toastTimer = null;
function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove('is-visible');
  }, 2400);
}

/* ---------- Theme & Font Size ---------- */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.setTheme === theme));
  });
  try {
    localStorage.setItem(STORAGE_THEME, theme);
  } catch {}
}

function applyLargeText(enabled) {
  document.documentElement.classList.toggle('is-large-text', enabled);
  els.fontToggle.setAttribute('aria-pressed', String(enabled));
  try {
    localStorage.setItem(STORAGE_LARGE, enabled ? '1' : '0');
  } catch {}
}

/* ---------- URL State ---------- */
function readUrlState() {
  const params = new URLSearchParams(window.location.search);
  const dateParam = params.get('date');
  const hash = window.location.hash || '';

  if (hash.startsWith('#archief')) {
    state.activeView = 'archive';
    const qIndex = hash.indexOf('?');
    if (qIndex !== -1) {
      const hParams = new URLSearchParams(hash.slice(qIndex + 1));
      const cat = hParams.get('cat');
      if (cat && (cat === 'all' || CATEGORIES.some((c) => c.key === cat))) {
        state.archiveCategory = cat;
      }
    }
  } else {
    state.activeView = 'today';
  }

  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    state.selectedDate = dateParam;
  }
}

function syncUrl({ push = false } = {}) {
  const url = new URL(window.location.href);
  if (state.activeView === 'archive') {
    url.searchParams.delete('date');
    url.hash =
      state.archiveCategory && state.archiveCategory !== 'all'
        ? `#archief?cat=${encodeURIComponent(state.archiveCategory)}`
        : '#archief';
  } else {
    url.hash = '';
    if (state.selectedDate) {
      url.searchParams.set('date', state.selectedDate);
    } else {
      url.searchParams.delete('date');
    }
  }

  const next = url.pathname + url.search + url.hash;
  if (push) {
    window.history.pushState({}, '', next);
  } else {
    window.history.replaceState({}, '', next);
  }
}

/* ---------- Rendering ---------- */
function getEditionIndexByDate(date) {
  return state.editions.findIndex((e) => e.date === date);
}

function getSelectedEdition() {
  if (state.editions.length === 0) return null;
  if (state.selectedDate) {
    const found = state.editions.find((e) => e.date === state.selectedDate);
    if (found) return found;
  }
  return state.editions[0];
}

function buildFallbackSearchUrl(catKey, item) {
  if (catKey === 'music' && item.title) {
    const q = `${item.artist || ''} ${item.title}`.trim();
    return `https://open.spotify.com/search/${encodeURIComponent(q)}`;
  }
  if (catKey === 'movie' && item.title) {
    const q = `${item.title} ${item.year || ''} official trailer`.trim();
    return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
  }
  if (catKey === 'app' && item.name) {
    return `https://duckduckgo.com/?q=${encodeURIComponent(item.name + ' official app')}`;
  }
  if (catKey === 'book' && item.title) {
    const q = `${item.title} ${item.author || ''} boek`.trim();
    return `https://duckduckgo.com/?q=${encodeURIComponent(q)}`;
  }
  if (catKey === 'game' && item.title) {
    const q = `${item.title} ${item.year || ''} game`.trim();
    return `https://store.steampowered.com/search/?term=${encodeURIComponent(item.title)}`;
  }
  return '';
}

function renderCardMedia(cat, item, title) {
  if (!['music', 'movie', 'game', 'app', 'book'].includes(cat.key)) return '';
  const isPoster = cat.key === 'movie' || cat.key === 'book' || cat.key === 'game';
  const isLogo = cat.key === 'app';
  const mediaClass = `tip-media ${isPoster ? 'tip-media--poster' : ''} ${isLogo ? 'tip-media--logo' : ''}`;
  const fallbackLabel =
    cat.key === 'music' ? 'Cover' : cat.key === 'movie' ? 'Poster' : cat.key === 'game' ? 'Game' : cat.key === 'app' ? 'Logo' : 'Cover';
  const fallbackHtml = `<div class="tip-media__fallback" aria-hidden="true"><span class="tip-media__fallback-icon">${cat.icon}</span><span>${fallbackLabel}</span></div>`;

  if (item.imageUrl && /^https?:\/\//i.test(item.imageUrl)) {
    return `
      <div class="${mediaClass}">
        <img
          src="${escapeHtml(item.imageUrl)}"
          alt="${escapeHtml(fallbackLabel)} voor ${escapeHtml(title)}"
          loading="lazy"
          referrerpolicy="no-referrer"
          data-fallback-icon="${cat.icon}"
          data-fallback-label="${fallbackLabel}"
        />
      </div>
    `;
  }

  return `<div class="${mediaClass}">${fallbackHtml}</div>`;
}

function renderCardHtml(edition, cat) {
  const item = edition[cat.key];
  if (!item) return '';

  const doneKey = `${edition.date}:${cat.key}`;
  const isDone = Boolean(state.doneMap[doneKey]);

  let title = '';
  let subtitle = '';
  let bodyHtml = '';
  let actionHtml = '';

  if (cat.key === 'techNews' || cat.key === 'ictTip') {
    title = item.title || '';
    bodyHtml = formatSummaryParagraphs(item.summary || '');
    if (item.sourceUrl) {
      const label = item.sourceName || 'Lees bronartikel';
      actionHtml = `<a href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer" class="highlighter-link">Bron: ${escapeHtml(label)} ↗</a>`;
    } else if (item.sourceName) {
      actionHtml = `<span class="source-plain">Bron: ${escapeHtml(item.sourceName)}</span>`;
    }
  } else if (cat.key === 'music') {
    title = item.title || '';
    subtitle = item.artist || '';
    bodyHtml = formatSummaryParagraphs(item.reason || '');
    const spotifyUrl = item.spotifyUrl || buildFallbackSearchUrl('music', item);
    actionHtml = `
      <div class="tip-actions-group">
        <button
          type="button"
          class="tip-action-link tip-action-link--hot tip-action-link--spotify tip-action-btn"
          data-play-music="${escapeHtml(doneKey)}"
          data-artist="${escapeHtml(item.artist || '')}"
          data-title="${escapeHtml(item.title || '')}"
          data-spotify="${escapeHtml(item.spotifyUrl || '')}"
        >
          ▶ Play
        </button>
        ${spotifyUrl ? `<a href="${escapeHtml(spotifyUrl)}" target="_blank" rel="noopener noreferrer" class="tip-action-link tip-action-link--info">Spotify ↗</a>` : ''}
      </div>
    `;
  } else if (cat.key === 'movie') {
    title = item.title || '';
    subtitle = item.year ? `Releasejaar: ${item.year}` : '';
    bodyHtml = formatSummaryParagraphs(item.reason || '');
    const trailerUrl = item.trailerUrl || buildFallbackSearchUrl('movie', item);
    if (trailerUrl) {
      actionHtml = `<a href="${escapeHtml(trailerUrl)}" target="_blank" rel="noopener noreferrer" class="tip-action-link tip-action-link--youtube">▶ Trailer op YouTube ↗</a>`;
    }
  } else if (cat.key === 'app') {
    title = item.name || '';
    bodyHtml = formatSummaryParagraphs(item.summary || '');
    const infoUrl = item.infoUrl || buildFallbackSearchUrl('app', item);
    if (infoUrl) {
      actionHtml = `<a href="${escapeHtml(infoUrl)}" target="_blank" rel="noopener noreferrer" class="tip-action-link tip-action-link--info">↓ Info &amp; download ↗</a>`;
    }
  } else if (cat.key === 'book') {
    title = item.title || '';
    subtitle = item.author ? `Door ${item.author}` : '';
    bodyHtml = formatSummaryParagraphs(item.reason || item.summary || '');
    const infoUrl = item.infoUrl || buildFallbackSearchUrl('book', item);
    if (infoUrl) {
      actionHtml = `<a href="${escapeHtml(infoUrl)}" target="_blank" rel="noopener noreferrer" class="tip-action-link tip-action-link--info">📖 Extra info ↗</a>`;
    }
  } else if (cat.key === 'game') {
    title = item.title || '';
    subtitle = [item.platform, item.year].filter(Boolean).join(' • ');
    bodyHtml = formatSummaryParagraphs(item.reason || item.summary || '');
    const infoUrl = item.infoUrl || buildFallbackSearchUrl('game', item);
    if (infoUrl) {
      actionHtml = `<a href="${escapeHtml(infoUrl)}" target="_blank" rel="noopener noreferrer" class="tip-action-link tip-action-link--youtube">🎮 Meer info ↗</a>`;
    }
  }

  const mediaHtml = renderCardMedia(cat, item, title);

  return `
    <article class="tip-card tip-card--${cat.key} ${cat.hasTape ? 'has-tape' : ''} ${isDone ? 'is-done' : ''}" data-card-key="${escapeHtml(doneKey)}">
      ${isDone ? `<span class="done-stamp" aria-hidden="true">${escapeHtml(cat.checkLabel)} ✓</span>` : ''}
      <span class="tip-card__sticker ${cat.stickerClass}">
        <span aria-hidden="true">${cat.icon}</span>
        <span>${escapeHtml(cat.label)}</span>
      </span>

      <div class="tip-card__head ${mediaHtml ? 'tip-card__head--media' : ''}">
        ${mediaHtml}
        <div class="tip-card__head-text">
          <h3 class="tip-card__title">${escapeHtml(title)}</h3>
          ${subtitle ? `<p class="tip-card__subtitle">${escapeHtml(subtitle)}</p>` : ''}
        </div>
      </div>

      <div class="tip-card__body">${bodyHtml}</div>
      ${cat.key === 'music' ? `<div class="music-player is-hidden" id="player-${escapeHtml(doneKey)}"></div>` : ''}

      <div class="tip-card__footer">
        <div>${actionHtml}</div>
        <label class="check-toggle">
          <input type="checkbox" data-done-key="${escapeHtml(doneKey)}" ${isDone ? 'checked' : ''} />
          <span>${escapeHtml(cat.checkLabel)}</span>
        </label>
      </div>
    </article>
  `;
}

function renderTodayView() {
  const edition = getSelectedEdition();
  if (!edition) {
    els.todayView.innerHTML = `<div class="empty-state">Nog geen edities beschikbaar.</div>`;
    return;
  }

  const idx = getEditionIndexByDate(edition.date);
  const olderEdition = state.editions[idx + 1] || null;
  const newerEdition = idx > 0 ? state.editions[idx - 1] : null;
  const fallbackNum = state.editions.length - idx;
  const editionLabel = `EDITIE ${formatEditionNumber(edition, fallbackNum)}`;

  const todayIso = getBrusselsTodayIso();
  const isFallbackLatest = idx === 0 && edition.date < todayIso;

  const cardsHtml = CATEGORIES.map((cat) => renderCardHtml(edition, cat)).join('');
  const missingBookNote = !edition.book
    ? `<p class="book-note"><span class="scribble">Goed om weten:</span> de <strong>Boekentip</strong> is als 6e categorie toegevoegd op 29 december 2026 en verschijnt automatisch vanaf de eerstvolgende ochtendbriefing.</p>`
    : '';

  els.todayView.innerHTML = `
    <div class="edition-header">
      <div>
        <div class="edition-header__meta">
          <span class="stamp-badge">${escapeHtml(editionLabel)}</span>
          ${isFallbackLatest ? `<span class="stamp-badge stamp-badge--warn">Vorige editie (vandaag nog niet gepubliceerd)</span>` : ''}
        </div>
        <h2 class="edition-date">${escapeHtml(edition.displayDate || edition.date)}</h2>
      </div>

      <div class="edition-actions">
        <button
          type="button"
          class="zine-btn"
          id="btn-prev-day"
          ${olderEdition ? `data-goto-date="${escapeHtml(olderEdition.date)}"` : 'disabled'}
        >
          ← Vorige dag
        </button>
        <button
          type="button"
          class="zine-btn"
          id="btn-next-day"
          ${newerEdition ? `data-goto-date="${escapeHtml(newerEdition.date)}"` : 'disabled'}
        >
          Volgende dag →
        </button>
        <button type="button" class="zine-btn zine-btn--hot" id="btn-share-edition">
          Deel deze editie
        </button>
      </div>
    </div>

    <div class="cards-grid">${cardsHtml}</div>
    ${missingBookNote}
  `;

  els.todayView.querySelectorAll('[data-goto-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openEdition(btn.dataset.gotoDate, { push: true });
    });
  });

  const shareBtn = document.getElementById('btn-share-edition');
  if (shareBtn) {
    shareBtn.addEventListener('click', async () => {
      const shareUrl = `${window.location.origin}${window.location.pathname}?date=${encodeURIComponent(edition.date)}`;
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('Link naar deze editie gekopieerd!');
      } catch {
        window.prompt('Kopieer deze link:', shareUrl);
      }
    });
  }

  els.todayView.querySelectorAll('[data-done-key]').forEach((checkbox) => {
    checkbox.addEventListener('change', (e) => {
      const key = e.target.dataset.doneKey;
      if (e.target.checked) {
        state.doneMap[key] = true;
      } else {
        delete state.doneMap[key];
      }
      saveDoneMap();
      renderTodayView();
    });
  });

  // Als een externe cover/poster/logo niet laadt, toon dan de nette Paste-up fallback
  els.todayView.querySelectorAll('.tip-media img').forEach((img) => {
    img.addEventListener('error', () => {
      const wrapper = img.parentElement;
      if (!wrapper) return;
      const icon = img.dataset.fallbackIcon || '🖼️';
      const label = img.dataset.fallbackLabel || 'Cover';
      wrapper.innerHTML = `<div class="tip-media__fallback" aria-hidden="true"><span class="tip-media__fallback-icon">${icon}</span><span>${escapeHtml(label)}</span></div>`;
    });
  });

  // Inline muziekspeler (Spotify embed of gratis 30s iTunes preview + echte albumcover)
  els.todayView.querySelectorAll('[data-play-music]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.playMusic;
      const artist = btn.dataset.artist || '';
      const title = btn.dataset.title || '';
      const spotifyUrl = btn.dataset.spotify || '';
      const playerBox = document.getElementById(`player-${key}`);
      if (!playerBox) return;

      await toggleMusicPlayer(btn, playerBox, { artist, title, spotifyUrl });
    });
  });

  // Haal automatisch albumcover, filmposter, app-logo en boekcover op als imageUrl nog leeg is
  hydrateCardMedia(edition);
}

function editionMatchesQuery(edition, queryText, categoryKey) {
  const q = queryText.trim().toLowerCase();
  const keysToCheck = categoryKey === 'all' ? CATEGORIES.map((c) => c.key) : [categoryKey];

  const hasCategory =
    categoryKey === 'all' ? true : Boolean(edition[categoryKey]);
  if (!hasCategory) return false;
  if (!q) return true;

  const haystackParts = [edition.displayDate, edition.date, edition.weekday];
  for (const key of keysToCheck) {
    const item = edition[key];
    if (!item) continue;
    haystackParts.push(
      item.title,
      item.name,
      item.artist,
      item.author,
      item.summary,
      item.reason,
      item.sourceName
    );
  }
  return haystackParts.filter(Boolean).join(' ').toLowerCase().includes(q);
}

function renderArchiveItems(edition, categoryKey) {
  const keys =
    categoryKey === 'all'
      ? CATEGORIES
      : CATEGORIES.filter((c) => c.key === categoryKey);

  return keys
    .map((cat) => {
      const item = edition[cat.key];
      if (!item) return '';
      const label =
        cat.key === 'music'
          ? `${item.artist} — ${item.title}`
          : cat.key === 'app'
          ? item.name
          : cat.key === 'movie'
          ? `${item.title}${item.year ? ` (${item.year})` : ''}`
          : cat.key === 'game'
          ? `${item.title}${item.platform ? ` (${item.platform})` : ''}`
          : cat.key === 'book'
          ? `${item.title}${item.author ? ` — ${item.author}` : ''}`
          : item.title;

      if (cat.key === 'music') {
        const playerId = `archive-player-${edition.date}`;
        const spotifyUrl = item.spotifyUrl || buildFallbackSearchUrl('music', item);
        return `
          <li class="archive-card__item archive-card__item--music" data-focus-cat="music">
            <div class="archive-music-row">
              <div class="archive-music-info">
                <span class="archive-card__tag archive-card__tag--music">${escapeHtml(cat.shortLabel)}</span>
                <span>${escapeHtml(label)}</span>
              </div>
              <div class="archive-music-controls">
                <button
                  type="button"
                  class="archive-play-btn"
                  data-archive-play="${escapeHtml(edition.date)}"
                  data-artist="${escapeHtml(item.artist || '')}"
                  data-title="${escapeHtml(item.title || '')}"
                  data-spotify="${escapeHtml(item.spotifyUrl || '')}"
                  aria-label="Speel ${escapeHtml(item.title || '')} af"
                >
                  ▶ Play
                </button>
                ${spotifyUrl ? `<a href="${escapeHtml(spotifyUrl)}" target="_blank" rel="noopener noreferrer" class="archive-spotify-link" data-stop-card="1" aria-label="Open in Spotify">↗</a>` : ''}
              </div>
            </div>
            <div class="music-player music-player--compact is-hidden" id="${escapeHtml(playerId)}"></div>
          </li>
        `;
      }

      return `
        <li class="archive-card__item" data-focus-cat="${cat.key}">
          <span class="archive-card__tag archive-card__tag--${cat.key}">${escapeHtml(cat.shortLabel)}</span>
          ${escapeHtml(label)}
        </li>
      `;
    })
    .join('');
}

function renderArchiveView() {
  const filtered = state.editions.filter((ed) =>
    editionMatchesQuery(ed, state.archiveQuery, state.archiveCategory)
  );

  const pillsHtml = [
    `<button type="button" class="pill ${state.archiveCategory === 'all' ? 'is-active' : ''}" data-cat="all">Alles</button>`,
    ...CATEGORIES.map(
      (c) =>
        `<button type="button" class="pill ${state.archiveCategory === c.key ? 'is-active' : ''}" data-cat="${c.key}">${c.icon} ${escapeHtml(c.shortLabel)}</button>`
    ),
  ].join('');

  const cardsHtml =
    filtered.length > 0
      ? filtered
          .map((ed) => {
            const origIdx = getEditionIndexByDate(ed.date);
            const fallbackNum = state.editions.length - origIdx;
            return `
              <article class="archive-card" data-open-date="${escapeHtml(ed.date)}" role="button" tabindex="0" aria-label="Open editie ${escapeHtml(ed.displayDate || ed.date)}">
                <div class="archive-card__top">
                  <span class="archive-card__date">${escapeHtml(ed.displayDate || ed.date)}</span>
                  <span class="archive-card__num">${escapeHtml(formatEditionNumber(ed, fallbackNum))}</span>
                </div>
                <ul class="archive-card__items">
                  ${renderArchiveItems(ed, state.archiveCategory)}
                </ul>
                <div class="archive-card__cta" aria-hidden="true">Open volledige editie →</div>
              </article>
            `;
          })
          .join('')
      : `<div class="empty-state"><p class="scribble">Geen tips gevonden voor deze zoekopdracht.</p></div>`;

  els.archiveView.innerHTML = `
    <div class="archive-toolbar">
      <div class="archive-search-row">
        <input
          type="search"
          id="archive-search"
          class="search-input"
          placeholder="Zoek op titel, artiest, auteur of trefwoord (bijv. Digisprong, AI Act)…"
          value="${escapeHtml(state.archiveQuery)}"
          aria-label="Zoek in archief"
        />
        <button type="button" class="zine-btn zine-btn--bright" id="btn-random-edition">
          🎲 Verras me
        </button>
      </div>
      <div class="filter-pills" role="group" aria-label="Filter op categorie">
        ${pillsHtml}
      </div>
    </div>

    <p class="archive-summary">
      ${filtered.length} ${filtered.length === 1 ? 'editie' : 'edities'} getoond (van ${state.editions.length})
    </p>

    <div class="archive-list">${cardsHtml}</div>
  `;

  const searchInput = document.getElementById('archive-search');
  searchInput.addEventListener('input', (e) => {
    const caret = e.target.selectionStart;
    state.archiveQuery = e.target.value;
    renderArchiveView();
    const nextInput = document.getElementById('archive-search');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(caret, caret);
    }
  });

  document.getElementById('btn-random-edition').addEventListener('click', () => {
    if (state.editions.length === 0) return;
    const pool =
      state.editions.length > 1
        ? state.editions.filter((e) => e.date !== state.selectedDate)
        : state.editions;
    const random = pool[Math.floor(Math.random() * pool.length)];
    openEdition(random.date, { push: true });
    showToast(`Willekeurige editie: ${random.displayDate || random.date}`);
  });

  els.archiveView.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.archiveCategory = btn.dataset.cat;
      syncUrl({ push: false });
      renderArchiveView();
    });
  });

  els.archiveView.querySelectorAll('[data-open-date]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-archive-play], [data-stop-card], .music-player')) return;
      const clickedItem = e.target.closest('[data-focus-cat]');
      const focusCat =
        clickedItem?.dataset.focusCat ||
        (state.archiveCategory !== 'all' ? state.archiveCategory : null);
      openEdition(card.dataset.openDate, { push: true, focusCat });
    });
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const focusCat = state.archiveCategory !== 'all' ? state.archiveCategory : null;
        openEdition(card.dataset.openDate, { push: true, focusCat });
      }
    });
  });

  els.archiveView.querySelectorAll('[data-archive-play]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const date = btn.dataset.archivePlay;
      const artist = btn.dataset.artist || '';
      const title = btn.dataset.title || '';
      const spotifyUrl = btn.dataset.spotify || '';
      const playerBox = document.getElementById(`archive-player-${date}`);
      if (!playerBox) return;

      await toggleMusicPlayer(btn, playerBox, { artist, title, spotifyUrl });
    });
  });
}

let activePlayBtn = null;
async function toggleMusicPlayer(btn, playerBox, { artist, title, spotifyUrl }) {
  // Toggle als dezelfde speler al geladen is
  if (!playerBox.classList.contains('is-hidden') && playerBox.dataset.loaded === '1') {
    const audio = playerBox.querySelector('audio');
    if (audio) {
      if (audio.paused) {
        if (activeAudioEl && activeAudioEl !== audio) {
          activeAudioEl.pause();
          if (activePlayBtn) activePlayBtn.textContent = '▶ Play';
        }
        activeAudioEl = audio;
        activePlayBtn = btn;
        audio.play().catch(() => {});
        btn.textContent = '⏸ Pauze';
      } else {
        audio.pause();
        btn.textContent = '▶ Play';
      }
      return;
    }
  }

  if (activeAudioEl) {
    activeAudioEl.pause();
    activeAudioEl = null;
  }
  if (activePlayBtn && activePlayBtn !== btn) {
    activePlayBtn.textContent = '▶ Play';
  }
  activePlayBtn = btn;

  playerBox.classList.remove('is-hidden');
  playerBox.innerHTML = `<p class="music-player__status">Fragment laden…</p>`;

  const trackId = extractSpotifyTrackId(spotifyUrl);
  if (trackId) {
    playerBox.innerHTML = `
      <iframe
        src="https://open.spotify.com/embed/track/${encodeURIComponent(trackId)}?utm_source=generator"
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
        loading="lazy"
        title="Spotify speler voor ${escapeHtml(title)}"
      ></iframe>
    `;
    playerBox.dataset.loaded = '1';
    btn.textContent = '♫ Speelt';
    return;
  }

  try {
    const info = await fetchItunesPreview(artist, title);
    if (info?.artworkUrl) {
      const card = btn.closest('.tip-card');
      const mediaBox = card?.querySelector('.tip-media');
      if (mediaBox && !mediaBox.querySelector('img')) {
        mediaBox.innerHTML = `<img src="${escapeHtml(info.artworkUrl)}" alt="Albumcover voor ${escapeHtml(title)}" loading="lazy" referrerpolicy="no-referrer" />`;
      }
    }
    if (info?.previewUrl) {
      playerBox.innerHTML = `
        <p class="music-player__status">30s preview — ${escapeHtml(artist)} · ${escapeHtml(title)}</p>
        <audio controls autoplay preload="auto" src="${escapeHtml(info.previewUrl)}"></audio>
      `;
      playerBox.dataset.loaded = '1';
      const audio = playerBox.querySelector('audio');
      activeAudioEl = audio;
      btn.textContent = '⏸ Pauze';
      audio.addEventListener('pause', () => {
        if (activePlayBtn === btn || activeAudioEl === audio) btn.textContent = '▶ Play';
      });
      audio.addEventListener('play', () => {
        if (activeAudioEl && activeAudioEl !== audio) {
          activeAudioEl.pause();
          if (activePlayBtn && activePlayBtn !== btn) activePlayBtn.textContent = '▶ Play';
        }
        activeAudioEl = audio;
        activePlayBtn = btn;
        btn.textContent = '⏸ Pauze';
      });
      audio.addEventListener('ended', () => {
        btn.textContent = '▶ Play';
      });
    } else {
      playerBox.innerHTML = `<p class="music-player__status">Geen directe preview gevonden — open via Spotify ↗</p>`;
    }
  } catch (err) {
    console.warn('Kon audiopreview niet ophalen:', err);
    playerBox.innerHTML = `<p class="music-player__status">Preview tijdelijk niet beschikbaar — gebruik Spotify ↗</p>`;
  }
}

function renderActiveView() {
  els.loading.classList.add('is-hidden');
  els.archiveCount.textContent = String(state.editions.length);
  els.sourceBadge.textContent =
    state.dataSource === 'firestore' ? 'Live via Firestore' : 'Lokaal archief (editions.json)';

  const isArchive = state.activeView === 'archive';
  els.tabToday.classList.toggle('is-active', !isArchive);
  els.tabArchive.classList.toggle('is-active', isArchive);
  els.todayView.classList.toggle('is-hidden', isArchive);
  els.archiveView.classList.toggle('is-hidden', !isArchive);

  if (isArchive) {
    renderArchiveView();
  } else {
    renderTodayView();
  }
}

function openEdition(date, { push = false, focusCat = null } = {}) {
  state.selectedDate = date;
  state.activeView = 'today';
  syncUrl({ push });
  renderActiveView();

  if (focusCat) {
    requestAnimationFrame(() => {
      const target = els.todayView.querySelector(`[data-card-key="${date}:${focusCat}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.remove('is-spotlight');
        void target.offsetWidth;
        target.classList.add('is-spotlight');
        setTimeout(() => target.classList.remove('is-spotlight'), 1800);
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function switchView(view, { push = false } = {}) {
  state.activeView = view;
  syncUrl({ push });
  renderActiveView();
}

/* ---------- Events & Shortcuts ---------- */
function bindGlobalEvents() {
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.setTheme));
  });

  els.fontToggle.addEventListener('click', () => {
    const next = !document.documentElement.classList.contains('is-large-text');
    applyLargeText(next);
  });

  els.tabToday.addEventListener('click', () => switchView('today', { push: true }));
  els.tabArchive.addEventListener('click', () => switchView('archive', { push: true }));
  els.brandHome.addEventListener('click', (e) => {
    e.preventDefault();
    if (state.editions.length > 0) {
      openEdition(state.editions[0].date, { push: true });
    }
  });

  window.addEventListener('popstate', () => {
    readUrlState();
    renderActiveView();
  });

  window.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }

    if (e.key === '/') {
      e.preventDefault();
      switchView('archive', { push: true });
      setTimeout(() => document.getElementById('archive-search')?.focus(), 40);
      return;
    }

    if (e.key.toLowerCase() === 't') {
      if (state.editions.length > 0) {
        openEdition(state.editions[0].date, { push: true });
      }
      return;
    }

    if (state.activeView === 'today' && state.editions.length > 0) {
      const current = getSelectedEdition();
      const idx = getEditionIndexByDate(current.date);
      if (e.key === 'ArrowLeft' && state.editions[idx + 1]) {
        openEdition(state.editions[idx + 1].date, { push: true });
      } else if (e.key === 'ArrowRight' && idx > 0) {
        openEdition(state.editions[idx - 1].date, { push: true });
      }
    }
  });
}

/* ---------- Bootstrap ---------- */
async function init() {
  // Restore preferences
  const savedTheme = localStorage.getItem(STORAGE_THEME) || 'pink-blue';
  applyTheme(savedTheme);
  applyLargeText(localStorage.getItem(STORAGE_LARGE) === '1');

  readUrlState();
  bindGlobalEvents();

  // Start met directe lokale fallback zodat de site altijd meteen toont
  try {
    state.editions = await fetchLocalEditions();
    state.dataSource = 'local';
    if (!state.selectedDate && state.editions.length > 0) {
      state.selectedDate = state.editions[0].date;
    }
    renderActiveView();
  } catch (err) {
    console.error('Kon lokale edities niet laden:', err);
  }

  // Upgrade live naar Firestore zodra Firebase is geconfigureerd
  subscribeToFirestoreEditions(
    (editions) => {
      state.editions = editions;
      state.dataSource = 'firestore';
      if (!state.selectedDate && editions.length > 0) {
        state.selectedDate = editions[0].date;
      }
      renderActiveView();
    },
    (err) => {
      console.warn('Firestore niet actief, gebruik lokale fallback:', err?.message || err);
    }
  );
}

init();
