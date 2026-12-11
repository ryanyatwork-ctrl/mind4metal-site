// mind4metal-art-resolver \u2014 COMBINED DEPLOY (2026-12-02)
//
// Full drop-in for the mind4metal-art-resolver Worker. It is the live source
// (pulled from Cloudflare 2026-11-28) with three additions:
//
//   1. The station's own art comes first. /api/art/resolve checks
//      https://mind4metal.com/art-manifest.json (covers taken from each
//      track's embedded art or album folder) before Discogs or iTunes.
//      The Instagram now-playing poster uses this endpoint, so it gets the
//      station's own covers too.
//   2. Online fallbacks fixed (2026-12-03): Last.fm now needs a paid key and
//      Discogs lookups were failing, so Deezer (free, no key) is tried
//      first, then iTunes, then Discogs. Results sit in the edge cache, not KV.
//   3. POST/DELETE /api/art/override, so the admin page's Fix button
//      publishes for every listener instead of only the browser it was
//      clicked in. A manual fix beats the library and every online lookup.
//
// Kept as is: LOW_KV_MODE = true (no KV writes from lookups; only an admin
// Fix writes one KV entry), recent tracks, hardcoded ART_OVERRIDES.
//
// DEPLOY (Cloudflare dashboard):
//   Workers & Pages -> mind4metal-art-resolver -> Edit code ->
//   replace everything with this file -> Deploy.
//   Settings -> Variables and Secrets -> Add -> type Secret,
//   name ADMIN_API_TOKEN, value = the admin publish token.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders() });
    }

    if (url.pathname === '/api/art/resolve') {
      return handleResolve(request, env, url, ctx);
    }

    if (url.pathname === '/api/art/override') {
      return handleOverride(request, env);
    }

    if (url.pathname === '/api/recent') {
      return handleRecent(env);
    }

    if (url.pathname === '/api/recent/poll') {
      return handleRecentPoll(env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not found', { status: 404, headers: corsHeaders() });
  },

  async scheduled(_event, env, ctx) {
    if (LOW_KV_MODE) return;
    ctx.waitUntil(updateRecentTracks(env));
  },
};

const POSITIVE_TTL_SECONDS = 60 * 60 * 24 * 180; // 180 days
const MISS_TTL_SECONDS     = 60 * 60 * 24 * 3;   // 3 days
const STATUS_URL           = 'https://radio.mind4metal.com/status-json.xsl';
const RECENT_KEY           = 'recent:tracks';
const RECENT_LAST_KEY      = 'recent:last-combo';
const RECENT_MAX           = 15;
const DISCOGS_API_BASE     = 'https://api.discogs.com';
const DISCOGS_USER_AGENT   = 'Mind4MetalRadio/1.0 +https://mind4metal.com';
const LOW_KV_MODE          = true;

// The station's own art. Same file the website reads.
const SITE_ORIGIN          = 'https://mind4metal.com';
const LIBRARY_MANIFEST_URL = `${SITE_ORIGIN}/art-manifest.json`;
const LIBRARY_MANIFEST_TTL_MS = 10 * 60 * 1000; // re-read every 10 minutes

// Use stable public image URLs here. These beat all API lookups and KV misses.
// Key format is `${normalize(artist)}|||${normalize(title)}`.
const ART_OVERRIDES = {
  'glory|||like an eagle': {
    url: 'https://lastfm.freetls.fastly.net/i/u/300x300/e74c7701331564d8da84d30f12ea4447.png',
    artist: 'Glory',
    title: 'Like an Eagle',
    album: 'Danger in this Game',
  },
  // Add this once you upload the image somewhere public:
  // 'glory|||forbidden fruit': {
  //   url: 'https://mind4metal.com/art/glory-positive-buoyant.jpg',
  //   artist: 'Glory',
  //   title: 'Forbidden Fruit',
  //   album: 'Positive Buoyant',
  // },
};

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin':  '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control':                LOW_KV_MODE ? 'public, max-age=300' : 'no-store',
    'Content-Type':                 'application/json; charset=utf-8',
  };
}

function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { ...corsHeaders(), ...(init.headers || {}) },
  });
}

function recentStore(env) {
  return env.RECENT_TRACKS || env.ART_CACHE;
}

const ARTIST_DISPLAY_ALIASES = new Map([
  ['motleycrue', 'M\u00f6tley Cr\u00fce'],
]);

const MOJIBAKE_FIXES = [
  ['M\u00c3\u00b6tley Cr\u00c3\u00bce', 'M\u00f6tley Cr\u00fce'],
  ['Motley Crue', 'M\u00f6tley Cr\u00fce'],
  ['Mot\u00c3\u00b6rhead', 'Mot\u00f6rhead'],
  ['Queensr\u00c3\u00bfche', 'Queensr\u00ffche'],
  ['Blue \u00c3\u2013yster Cult', 'Blue \u00d6yster Cult'],
  ['\u00e2\u20ac\u201d', '\u2014'],
  ['\u00e2\u20ac\u201c', '\u2013'],
  ['\u00e2\u20ac\u2122', '\u2019'],
  ['\u00e2\u20ac\u0153', '\u201c'],
  ['\u00e2\u20ac\u009D', '\u201d'],
  ['\u00c2\u00a0', ' '],
];

function stripDiacritics(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function compactArtistKey(str) {
  return stripDiacritics(str).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function repairQuestionMarkApostrophes(str) {
  return String(str || '')
    .replace(/(^|[\s([{])\?([A-Za-z])(?=\s|$)/g, "$1'$2")
    .replace(/\b([A-Za-z])\?(?=\s+[A-Z])/g, "$1'")
    .replace(/([A-Za-z])\?([A-Za-z])/g, "$1'$2")
    .replace(/\b([A-Za-z]+in)\?(?=\s|$)/g, "$1'");
}

function repairMetadataText(str) {
  let out = String(str || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  for (const [bad, good] of MOJIBAKE_FIXES) out = out.split(bad).join(good);
  out = repairQuestionMarkApostrophes(out);
  return out.replace(/\s+/g, ' ');
}

function normalizeArtistDisplay(artist) {
  const repaired = repairMetadataText(artist);
  return ARTIST_DISPLAY_ALIASES.get(compactArtistKey(repaired)) || repaired;
}

function parseTrack(raw) {
  if (!raw || typeof raw !== 'string') return { artist: '', title: '' };
  const str = repairMetadataText(raw);
  const seps = [' - ', ' \u2014 ', ' \u2013 ', ' \u2012 '];
  for (const sep of seps) {
    const idx = str.indexOf(sep);
    if (idx > 0) {
      return {
        artist: normalizeArtistDisplay(str.substring(0, idx)),
        title:  repairMetadataText(str.substring(idx + sep.length)),
      };
    }
  }
  return { artist: '', title: repairMetadataText(str) };
}

async function parseIcecastResponse(response) {
  const buf = await response.arrayBuffer();
  const encodings = ['utf-8', 'windows-1252', 'iso-8859-1'];
  let lastError = null;
  for (const encoding of encodings) {
    try {
      const decoder = encoding === 'utf-8'
        ? new TextDecoder(encoding, { fatal: true })
        : new TextDecoder(encoding);
      const text = decoder.decode(buf)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
      return JSON.parse(text);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || new Error('Unable to decode Icecast status');
}

async function readCurrentTrack() {
  const response = await fetch(`${STATUS_URL}?_=${Date.now()}`, {
    cache: 'no-store',
    headers: { 'Accept': 'application/json' },
  });
  if (!response.ok) throw new Error(`Icecast status ${response.status}`);

  const payload = await parseIcecastResponse(response);
  const src = Array.isArray(payload?.icestats?.source)
    ? payload.icestats.source[0]
    : payload?.icestats?.source;
  if (!src) throw new Error('No stream source in status payload');

  const parsed = parseTrack(src.title || src.yp_currently_playing || '');
  const title = parsed.title || '';
  const artist = parsed.artist || '';
  if (!title && !artist) throw new Error('No track metadata in status payload');

  return {
    artist,
    title: title || 'Unknown',
    listeners: src.listeners ?? null,
    raw: src.title || src.yp_currently_playing || '',
    at: new Date().toISOString(),
  };
}

function recentCombo(track) {
  return `${track.artist || ''}|||${track.title || ''}`.toLowerCase();
}

async function updateRecentTracks(env) {
  const store = recentStore(env);
  if (!store) return { ok: false, error: 'recent_store_not_configured' };

  const track = await readCurrentTrack();
  const combo = recentCombo(track);
  const lastCombo = await store.get(RECENT_LAST_KEY);
  if (combo && combo === lastCombo) {
    return { ok: true, changed: false, current: track };
  }

  const recent = await store.get(RECENT_KEY, { type: 'json' }) || [];
  const next = [
    track,
    ...recent.filter(item => recentCombo(item) !== combo),
  ].slice(0, RECENT_MAX);

  await store.put(RECENT_KEY, JSON.stringify(next));
  await store.put(RECENT_LAST_KEY, combo);
  return { ok: true, changed: true, current: track, recent: next };
}

async function handleRecent(env) {
  if (LOW_KV_MODE) {
    return json({ ok: true, recent: [], lowKvMode: true });
  }

  const store = recentStore(env);
  if (!store) {
    return json({ ok: false, error: 'recent_store_not_configured', recent: [] }, { status: 503 });
  }
  const recent = await store.get(RECENT_KEY, { type: 'json' }) || [];
  return json({ ok: true, recent: Array.isArray(recent) ? recent.slice(0, RECENT_MAX) : [] });
}

async function handleRecentPoll(env) {
  if (LOW_KV_MODE) {
    return json({ ok: true, changed: false, lowKvMode: true });
  }

  try {
    const result = await updateRecentTracks(env);
    return json(result);
  } catch (error) {
    return json(
      { ok: false, error: 'recent_poll_failed', detail: String(error?.message || error) },
      { status: 502 }
    );
  }
}

function normalize(input) {
  return String(input || '')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bfeat\.?\b/gi, ' featuring ')
    .replace(/\bft\.?\b/gi, ' featuring ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function stripLiveInfo(input) {
  return normalize(input)
    .replace(/\s*\blive\b.*$/i, '')
    .replace(/\s*\bremaster(?:ed)?\b.*$/i, '')
    .replace(/\s*\b\d{4}\b.*$/i, '')
    .trim();
}

function stripDiscogsDisambiguation(input) {
  return String(input || '').replace(/\s+\(\d+\)$/g, '');
}

function trackKey(artist, title) {
  return `track:${normalize(artist)}|||${normalize(title)}`;
}

function overrideKey(artist, title) {
  return `${normalize(artist)}|||${normalize(title)}`;
}

// \u2500\u2500 Library art (the station's own covers) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// Matching mirrors the website's m4m-art.js so both always agree.

// Website-side normalizer (no feat->featuring rewrite), used for manifest keys.
function libNormalize(input) {
  return String(input || '')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const QUALIFIER_RE = /\s*[\[(](?:album version|single version|radio edit|re-?master(?:ed)?(?:\s+\d{4})?|instrumental|live(?: version)?|acoustic(?: version)?|demo(?: version)?|extended(?: version)?|deluxe(?: edition)?|bonus track|bonus|original version|official(?: video)?|explicit|clean(?: version)?|feat\..*|ft\..*)[\])]\s*$/gi;

function stripTitleQualifiers(title) {
  let t = String(title || '').trim();
  let prev;
  do { prev = t; t = t.replace(QUALIFIER_RE, '').trim(); } while (t !== prev);
  return t || String(title || '').trim();
}

function libKey(artist, title) {
  return `${libNormalize(artist)}|||${libNormalize(title)}`;
}

function looseArtist(artist) {
  let a = String(artist || '')
    .replace(/\s+(?:feat\.?|ft\.?|featuring|with)\s+.*$/i, '')
    .replace(/\s*,.*$/, '');
  a = libNormalize(a).replace(/^the /, '');
  return a || libNormalize(artist);
}

function looseTitle(title) {
  let t = String(title || '')
    .replace(/\s*[\[(][^\])]*[\])]/g, ' ')
    .replace(/\s+-\s+(?:live|remaster|demo|acoustic|single|radio|album|bonus|instrumental|mono|stereo|\d{4}).*$/i, '');
  t = libNormalize(t);
  return t || libNormalize(title);
}

function looseKey(artist, title) {
  return `${looseArtist(artist)}|||${looseTitle(title)}`;
}

function isRemoteArt(path) {
  return /^(https?:)?\/\//i.test(String(path || ''));
}

function absoluteArt(path) {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  if (path.startsWith('//')) return `https:${path}`;
  try { return new URL(path, `${SITE_ORIGIN}/`).href; } catch { return null; }
}

let libraryIndex = null;
let libraryLoadedAt = 0;
let libraryLoading = null;

function buildLibraryIndex(manifest) {
  const tracks = new Map();
  const loose = new Map();
  for (const entry of Array.isArray(manifest?.tracks) ? manifest.tracks : []) {
    if (!entry?.art) continue;
    const artists = [entry.artist, ...(entry.artistAliases || [])];
    const titles  = [entry.title,  ...(entry.titleAliases  || [])];
    for (const a of artists) {
      for (const t of titles) {
        if (!a || !t) continue;
        const k = libKey(a, t);
        if (!tracks.has(k)) tracks.set(k, entry);
        const lk = looseKey(a, t);
        const prev = loose.get(lk);
        if (!prev || (isRemoteArt(prev.art) && !isRemoteArt(entry.art))) loose.set(lk, entry);
      }
    }
  }
  return { tracks, loose };
}

async function loadLibraryIndex(ctx) {
  const now = Date.now();
  if (libraryIndex && now - libraryLoadedAt < LIBRARY_MANIFEST_TTL_MS) return libraryIndex;
  if (!libraryLoading) {
    libraryLoading = (async () => {
      try {
        const res = await fetch(LIBRARY_MANIFEST_URL, {
          headers: { 'Accept': 'application/json' },
          cf: { cacheTtl: 600, cacheEverything: true },
        });
        if (!res.ok) throw new Error(`manifest ${res.status}`);
        libraryIndex = buildLibraryIndex(await res.json());
        libraryLoadedAt = Date.now();
      } catch (_e) {
        // Keep serving the last good copy if a refresh fails.
      } finally {
        libraryLoading = null;
      }
      return libraryIndex;
    })();
  }
  // A stale copy answers at once while a refresh runs; a cold start waits.
  if (libraryIndex) {
    if (ctx?.waitUntil) ctx.waitUntil(libraryLoading);
    return libraryIndex;
  }
  return libraryLoading;
}

async function libraryArt(artist, title, ctx) {
  const index = await loadLibraryIndex(ctx);
  if (!index) return null;

  const clean = stripTitleQualifiers(title);
  let entry = index.tracks.get(libKey(artist, title))
    || (clean !== title ? index.tracks.get(libKey(artist, clean)) : null);
  let source = 'library-track';

  if (!entry) {
    const titleTries = [title];
    const parts = String(title || '').split(' - ');
    if (parts.length > 1) titleTries.push(parts[parts.length - 1]);
    for (const t of titleTries) {
      entry = index.loose.get(looseKey(artist, t));
      if (entry) { source = 'library-track-loose'; break; }
    }
  }

  const url = absoluteArt(entry?.art);
  if (!url) return null;
  return {
    url,
    source,
    entry: {
      artist: entry.displayArtist || entry.artist || artist,
      title: entry.displayTitle || entry.title || title,
      album: entry.album || '',
      art: url,
    },
  };
}

// \u2500\u2500 Online lookups (fallback only) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

function scoreCandidate(result, artist, title) {
  const a  = normalize(artist);
  const t  = normalize(title);
  const ts = stripLiveInfo(title);
  const ra = normalize(result.artistName || '');
  const rca = normalize(result.collectionArtistName || '');
  const rt = normalize(result.trackName || '');
  const rc = normalize(result.collectionName || '');

  let score = 0;
  if (ra === a || rca === a) score += 100;
  if (rt === t) score += 100;
  if (rc === t) score += 35;
  if (ts && rt === ts) score += 80;
  if (ts && rc === ts) score += 25;
  return score;
}

function resultArtistMatches(result, artist) {
  const expected = normalize(artist);
  return [
    result.artistName,
    result.collectionArtistName,
  ].map(normalize).filter(Boolean).some(candidate => candidate === expected);
}

function resultTitleMatches(result, title) {
  const expected = normalize(title);
  const simpleExpected = stripLiveInfo(title);
  return [
    result.trackName,
    result.collectionName,
  ].map(normalize).filter(Boolean).some(candidate =>
    candidate === expected || (simpleExpected && candidate === simpleExpected)
  );
}

function discogsArtistMatches(master, artist) {
  const expected = normalize(artist);
  const artists = Array.isArray(master?.artists) ? master.artists : [];
  return artists.some(item => normalize(stripDiscogsDisambiguation(item?.name)) === expected);
}

function discogsTrackMatches(master, title) {
  const expected = normalize(title);
  const simpleExpected = stripLiveInfo(title);
  const tracks = Array.isArray(master?.tracklist) ? master.tracklist : [];
  return tracks.some(item => {
    const candidate = normalize(item?.title || '');
    return candidate === expected || (simpleExpected && candidate === simpleExpected);
  });
}

function discogsMasterTitle(master) {
  return repairMetadataText(master?.title || '');
}

function pickDiscogsImage(master) {
  const images = Array.isArray(master?.images) ? master.images : [];
  const primary = images.find(img => img?.type === 'primary') || images[0];
  return primary?.uri || primary?.resource_url || primary?.uri150 || null;
}

function discogsHeaders(env) {
  const headers = {
    'Accept': 'application/json',
    'User-Agent': DISCOGS_USER_AGENT,
  };
  if (env.DISCOGS_TOKEN) {
    headers.Authorization = `Discogs token=${env.DISCOGS_TOKEN}`;
  }
  return headers;
}

async function fetchDiscogsJson(env, pathOrUrl) {
  const endpoint = pathOrUrl.startsWith('http')
    ? pathOrUrl
    : `${DISCOGS_API_BASE}${pathOrUrl}`;
  const response = await fetch(endpoint, { headers: discogsHeaders(env) });
  if (!response.ok) return null;
  return response.json();
}

async function fetchDiscogsMaster(env, resourceUrl) {
  const master = await fetchDiscogsJson(env, resourceUrl);
  if (!master?.id) return null;
  return master;
}

async function searchDiscogsMaster(env, artist, title) {
  const searches = [
    new URLSearchParams({ artist, track: title, type: 'master', per_page: '5' }),
    new URLSearchParams({ q: `${artist} ${title}`, type: 'master', per_page: '5' }),
  ];

  for (const qs of searches) {
    const payload = await fetchDiscogsJson(env, `/database/search?${qs}`);
    const results = Array.isArray(payload?.results) ? payload.results : [];
    for (const result of results) {
      const resourceUrl = result.master_url || result.resource_url;
      if (!resourceUrl) continue;

      const master = await fetchDiscogsMaster(env, resourceUrl);
      if (!discogsArtistMatches(master, artist) || !discogsTrackMatches(master, title)) continue;

      const artUrl = pickDiscogsImage(master);
      if (!artUrl) continue;

      return {
        url: artUrl,
        source: 'discogs-master',
        entry: {
          artist: stripDiscogsDisambiguation(master.artists?.[0]?.name) || artist,
          title,
          album: discogsMasterTitle(master),
          art: artUrl,
          discogsUrl: master.uri || null,
          masterId: master.id,
        },
      };
    }
  }

  return null;
}

function cachedArtMatches(cached, artist, title) {
  if (!cached?.url) return false;
  if (cached.source === 'itunes-artist' || cached.source === 'itunes-artist-kv') return false;
  if (cached.source === 'manual') return true;

  const expectedArtist = normalize(artist);
  const expectedTitle = normalize(title);
  const expectedSimpleTitle = stripLiveInfo(title);
  const cachedArtist = normalize(cached.entry?.artist || cached.artist || '');
  const cachedTitle = normalize(cached.entry?.title || cached.title || '');
  const cachedAlbum = normalize(cached.entry?.album || '');

  const artistOk = cachedArtist === expectedArtist;
  const titleOk =
    cachedTitle === expectedTitle ||
    cachedAlbum === expectedTitle ||
    (expectedSimpleTitle && cachedTitle === expectedSimpleTitle) ||
    (expectedSimpleTitle && cachedAlbum === expectedSimpleTitle);

  return artistOk && titleOk;
}

function hiResArtwork(url) {
  if (!url) return null;
  return url
    .replace(/\/[0-9]+x[0-9]+bb(?=[.-])/i, '/1200x1200bb')
    .replace(/\/[0-9]+x[0-9]+(?=[.-])/i,   '/1200x1200');
}

function manualOverride(artist, title) {
  const override = ART_OVERRIDES[overrideKey(artist, title)];
  if (!override?.url) return null;
  return {
    url: override.url,
    source: 'manual',
    entry: {
      artist: override.artist || artist,
      title: override.title || title,
      album: override.album || '',
      art: override.url,
    },
  };
}

// \u2500\u2500 Deezer (free, no key) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// Best free coverage for metal; returns the album cover for the track.
async function searchDeezerTrack(artist, title) {
  const a = normalize(artist);
  const t = normalize(title);
  const ts = stripLiveInfo(title);
  const queries = [
    `artist:"${artist}" track:"${title}"`,
    `${artist} ${ts || title}`,
  ];
  for (const q of queries) {
    const response = await fetch(`https://api.deezer.com/search?${new URLSearchParams({ q, limit: '10' })}`, {
      headers: { 'Accept': 'application/json' },
    });
    if (!response.ok) continue;
    const payload = await response.json().catch(() => null);
    const results = Array.isArray(payload?.data) ? payload.data : [];
    for (const r of results) {
      if (normalize(r?.artist?.name) !== a) continue;
      const names = [r.title, r.title_short].map(normalize).filter(Boolean);
      const simple = names.map(n => stripLiveInfo(n));
      const titleOk = names.includes(t) || (ts && (names.includes(ts) || simple.includes(ts)));
      if (!titleOk) continue;
      const art = r.album?.cover_xl || r.album?.cover_big;
      if (!art) continue;
      return {
        url: art,
        source: 'deezer',
        entry: { artist: r.artist.name, title, album: r.album?.title || '', art },
      };
    }
  }
  return null;
}

async function searchITunesTrack(artist, title) {
  const terms = [
    `${artist} ${title}`.trim(),
    `${artist} ${stripLiveInfo(title)}`.trim(),
  ].filter((term, index, arr) => term && arr.indexOf(term) === index);

  let best = null;

  for (const term of terms) {
    const qs = new URLSearchParams({ term, media: 'music', entity: 'song', limit: '10' });
    const response = await fetch(`https://itunes.apple.com/search?${qs}`, {
      headers: { 'Accept': 'application/json' },
    });
    if (!response.ok) continue;

    const payload = await response.json();
    const results = Array.isArray(payload?.results) ? payload.results : [];
    for (const result of results) {
      const candidate = { result, score: scoreCandidate(result, artist, title) };
      if (!best || candidate.score > best.score) best = candidate;
    }
  }

  if (
    !best ||
    best.score < 180 ||
    !resultArtistMatches(best.result, artist) ||
    !resultTitleMatches(best.result, title)
  ) {
    return null;
  }

  const artUrl = hiResArtwork(
    best.result.artworkUrl100 || best.result.artworkUrl60 || best.result.artworkUrl30
  );
  if (!artUrl) return null;

  return {
    url: artUrl,
    source: 'itunes-track',
    entry: {
      artist: best.result.artistName || artist,
      title: best.result.trackName || title,
      album: best.result.collectionName || '',
      art: artUrl,
      trackViewUrl: best.result.trackViewUrl || null,
      collectionViewUrl: best.result.collectionViewUrl || null,
    },
  };
}

// \u2500\u2500 Instant manual art publish from /admin \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// POST   {artist, title, url, album?, displayArtist?, displayTitle?} -> write
// POST   {artist, title, clear:true} or DELETE -> remove the manual override
// Auth: Authorization: Bearer <ADMIN_API_TOKEN>  (Worker secret)
async function handleOverride(request, env) {
  if (request.method !== 'POST' && request.method !== 'DELETE') {
    return json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
  }
  if (!env.ADMIN_API_TOKEN) {
    return json({ ok: false, error: 'override_not_configured' }, { status: 503 });
  }
  const auth = request.headers.get('Authorization') || '';
  if (auth !== `Bearer ${env.ADMIN_API_TOKEN}`) {
    return json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let body;
  try { body = await request.json(); }
  catch { return json({ ok: false, error: 'invalid_json' }, { status: 400 }); }

  const artist = String(body.artist || '').trim();
  const title  = String(body.title  || '').trim();
  if (!artist || !title) {
    return json({ ok: false, error: 'artist and title are required' }, { status: 400 });
  }
  const tKey = trackKey(artist, title);

  if (request.method === 'DELETE' || body.clear) {
    await env.ART_CACHE.delete(tKey);
    return json({ ok: true, cleared: true });
  }

  const artUrl = String(body.url || '').trim();
  if (!/^https:\/\//i.test(artUrl)) {
    return json(
      { ok: false, error: 'url must be a public https image URL (for uploaded files use Export manifest instead)' },
      { status: 400 }
    );
  }

  const stored = {
    url: artUrl,
    source: 'manual',
    artist,
    title,
    entry: {
      artist: String(body.displayArtist || '').trim() || artist,
      title:  String(body.displayTitle  || '').trim() || title,
      album:  String(body.album || '').trim(),
      art: artUrl,
    },
    checkedAt: new Date().toISOString(),
  };
  await env.ART_CACHE.put(tKey, JSON.stringify(stored)); // no TTL \u2014 permanent until cleared
  return json({ ok: true, ...stored, cache: 'kv-manual-write' }, { headers: { 'Cache-Control': 'no-store' } });
}

async function handleResolve(_request, env, url, ctx) {
  const artist = (url.searchParams.get('artist') || '').trim();
  const title  = (url.searchParams.get('title')  || '').trim();

  if (!artist || !title) {
    return json({ ok: false, error: 'artist and title are required' }, { status: 400 });
  }

  const tKey = trackKey(artist, title);
  const override = manualOverride(artist, title);
  if (override) {
    const stored = { ...override, artist, title, checkedAt: new Date().toISOString() };
    return json({ ok: true, ...stored, cache: 'manual-override-no-kv-write' });
  }

  // A Fix published from the admin page beats everything else.
  const cached = await env.ART_CACHE.get(tKey, { type: 'json' });
  if (cached?.source === 'manual' && cached.url) {
    return json({ ok: true, ...cached, cache: 'kv-manual' });
  }

  // The station's own art beats everything online, including old KV entries
  // that were resolved through Discogs/iTunes before this change.
  try {
    const own = await libraryArt(artist, title, ctx);
    if (own) {
      return json({ ok: true, ...own, artist, title, checkedAt: new Date().toISOString(), cache: 'library' });
    }
  } catch (_e) {
    // Fall through to the online lookups.
  }

  // Online results are kept in Cloudflare's edge cache (not KV), so the same
  // track isn't looked up again for every listener.
  const edgeKey = new Request(`https://art-cache.mind4metal.internal/${encodeURIComponent(tKey)}`);
  const edgeHit = await caches.default.match(edgeKey).catch(() => null);
  if (edgeHit) {
    const data = await edgeHit.json().catch(() => null);
    if (data) return json({ ...data, cache: 'edge-hit' });
  }
  const remember = (data, seconds) => {
    const res = new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${seconds}` },
    });
    ctx?.waitUntil?.(caches.default.put(edgeKey, res).catch(() => {}));
  };

  if (cached?.source === 'miss') {
    return json({ ok: false, ...cached, cache: 'kv-miss-hit' });
  }
  if (cached && cachedArtMatches(cached, artist, title)) {
    return json({ ok: !!cached.url, ...cached, cache: 'kv-hit' });
  }

  let resolved = null;

  try {
    // Online fallbacks for tracks the library has no art for.
    // Discogs goes last: it often returns another edition's cover.
    resolved = await searchDeezerTrack(artist, title);
    if (!resolved) resolved = await searchITunesTrack(artist, title);
    if (!resolved) resolved = await searchDiscogsMaster(env, artist, title);
  } catch (error) {
    return json(
      { ok: false, error: 'lookup_failed', detail: String(error?.message || error) },
      { status: 502 }
    );
  }

  if (!resolved) {
    const missPayload = {
      url: null,
      source: 'miss',
      artist,
      title,
      checkedAt: new Date().toISOString(),
    };
    if (LOW_KV_MODE) {
      remember({ ok: false, ...missPayload }, 6 * 60 * 60);
      return json({ ok: false, ...missPayload, cache: cached ? 'kv-rejected-miss-no-write' : 'miss-no-kv-write' });
    }
    await env.ART_CACHE.put(tKey, JSON.stringify(missPayload), { expirationTtl: MISS_TTL_SECONDS });
    return json({ ok: false, ...missPayload, cache: cached ? 'kv-rejected-stored-miss' : 'kv-miss-stored' });
  }

  const stored = { ...resolved, artist, title, checkedAt: new Date().toISOString() };
  if (LOW_KV_MODE) {
    remember({ ok: true, ...stored }, 7 * 24 * 60 * 60);
    return json({ ok: true, ...stored, cache: 'resolved-no-kv-write' });
  }
  await env.ART_CACHE.put(tKey, JSON.stringify(stored), { expirationTtl: POSITIVE_TTL_SECONDS });
  return json({ ok: true, ...stored, cache: 'kv-write' });
}
