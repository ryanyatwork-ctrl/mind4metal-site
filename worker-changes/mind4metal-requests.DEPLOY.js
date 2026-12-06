// mind4metal-requests: song request form and community email signup -> email to the station inbox.
// Routes: mind4metal.com/api/request* and mind4metal.com/api/signup*  (and www.)
// Binding: D1 "DB" (mind4metal-recent-tracks, table signups) keeps the signup list.
// Binding: send_email "REQUESTS" (destination mind4metal@hotmail.com, a verified
// Email Routing destination, so sends are free and need no Email Sending setup).
// Route /api/notify-guestbook*: fallback email for a guestbook entry the page could not save.
// Route /api/guestbook*: the shared public guestbook, stored in D1 table guestbook.
//   GET  /api/guestbook              -> latest 50 visible entries
//   POST /api/guestbook              -> sign (honeypot, rate limit, length limits, vulgarity filter),
//                                       then email the station with a link to hide the entry
//   GET  /api/guestbook/hide?id&t    -> confirm page;  POST there -> hides (or unhides) the entry.
//   The link's token is unique to each entry and only ever sent to the station inbox.
// Route /api/band*: "More about this band" panel. GET /api/band?name=ARTIST[&song=TITLE]
//   Looks the band up on MusicBrainz (plus a short Wikipedia intro) and caches the answer
//   in D1 table band_info and the edge cache. MusicBrainz calls are spaced 1.1 s apart
//   across all visitors through D1 table mb_gate (their limit is 1 request a second).
const TO = 'mind4metal@hotmail.com';
const FROM = { email: 'requests@mind4metal.com', name: 'Mind4Metal Requests' };
const ALLOWED_ORIGINS = ['https://mind4metal.com', 'https://www.mind4metal.com'];
const LIMITS = { name: 80, artist: 120, song: 160, message: 500, email: 160 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function reply(data, status, origin) {
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin) { h['Access-Control-Allow-Origin'] = origin; h['Vary'] = 'Origin'; }
  return new Response(JSON.stringify(data), { status, headers: h });
}

function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const okOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : '';

    const path = new URL(request.url).pathname;
    if (path === '/api/band' || path === '/api/band/') return band(request, env, ctx);
    const gb = path.match(/^\/api\/guestbook(-staging)?/);
    if (gb) return guestbook(request, env, okOrigin, gb[0], path.slice(gb[0].length));

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': okOrigin || ALLOWED_ORIGINS[0],
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Vary': 'Origin' } });
    }
    if (request.method !== 'POST') return reply({ ok: false, error: 'method_not_allowed' }, 405, okOrigin);
    if (!okOrigin) return reply({ ok: false, error: 'forbidden' }, 403, '');

    let body;
    try { body = await request.json(); } catch { return reply({ ok: false, error: 'invalid_json' }, 400, okOrigin); }

    // Honeypot: bots fill the hidden "website" field. Pretend success.
    if (clean(body.website, 200)) return reply({ ok: true }, 200, okOrigin);

    if (path.startsWith('/api/signup')) return signup(body, request, env, okOrigin);
    if (path.startsWith('/api/notify-guestbook')) return guestbookMail(body, request, env, okOrigin);

    const name = clean(body.name, LIMITS.name);
    const artist = clean(body.artist, LIMITS.artist);
    const song = clean(body.song, LIMITS.song);
    const message = clean(body.message, LIMITS.message);
    const email = clean(body.email, LIMITS.email);
    if (!name || !artist || !song) return reply({ ok: false, error: 'name, artist and song are required' }, 400, okOrigin);

    const oneLine = s => s.replace(/[\r\n]+/g, ' ');
    const country = request.cf && request.cf.country ? request.cf.country : '';
    const text = [
      'New song request from mind4metal.com',
      '',
      `Name:    ${name}`,
      `Artist:  ${artist}`,
      `Song:    ${song}`,
      email ? `Email:   ${email}` : null,
      message ? `\nMessage:\n${message}` : null,
      '',
      `Sent ${new Date().toISOString()}${country ? ' from ' + country : ''}`,
    ].filter(l => l !== null).join('\n');

    const msg = {
      to: TO,
      from: FROM,
      subject: oneLine(`Song request: ${artist} - ${song} (from ${name})`).slice(0, 200),
      text,
    };
    if (EMAIL_RE.test(email)) msg.replyTo = email;

    try {
      const res = await env.REQUESTS.send(msg);
      return reply({ ok: true, id: res && res.messageId }, 200, okOrigin);
    } catch (e) {
      console.error('send failed', e && e.code, e && e.message);
      return reply({ ok: false, error: 'send_failed', code: (e && e.code) || null }, 502, okOrigin);
    }
  },
};

async function signup(body, request, env, okOrigin) {
  const name = clean(body.name, LIMITS.name);
  const email = clean(body.email, LIMITS.email).toLowerCase();
  if (!name || !EMAIL_RE.test(email)) return reply({ ok: false, error: 'name and a valid email are required' }, 400, okOrigin);
  const country = request.cf && request.cf.country ? request.cf.country : '';
  let isNew = true;
  try {
    const r = await env.DB.prepare('INSERT OR IGNORE INTO signups (email, name, country) VALUES (?, ?, ?)').bind(email, name, country).run();
    isNew = !!(r.meta && r.meta.changes);
  } catch (e) {
    console.error('signup save failed', e && e.message);
  }
  if (!isNew) return reply({ ok: true, already: true }, 200, okOrigin);
  const text = ['New email signup on mind4metal.com', '', `Name:   ${name}`, `Email:  ${email}`, '', `Sent ${new Date().toISOString()}${country ? ' from ' + country : ''}`].join('\n');
  try {
    await env.REQUESTS.send({ to: TO, from: { email: 'signups@mind4metal.com', name: 'Mind4Metal Signups' }, subject: `New signup: ${name}`.replace(/[\r\n]+/g, ' ').slice(0, 200), text, replyTo: email });
  } catch (e) {
    console.error('signup mail failed', e && e.code, e && e.message);
  }
  return reply({ ok: true }, 200, okOrigin);
}

async function guestbookMail(body, request, env, okOrigin) {
  const name = clean(body.name, 60);
  const location = clean(body.location, 80);
  const message = clean(body.message, 500);
  const rating = clean(body.rating, 12);
  if (!name || !message) return reply({ ok: false, error: 'name and message are required' }, 400, okOrigin);
  const country = request.cf && request.cf.country ? request.cf.country : '';
  const text = [
    'New guestbook entry on mind4metal.com',
    '',
    `Name:     ${name}`,
    `From:     ${location || 'Unknown'}`,
    `Rating:   ${rating || 'none'}`,
    '',
    message,
    '',
    `Sent ${new Date().toISOString()}${country ? ' from ' + country : ''}`,
  ].join('\n');
  try {
    await env.REQUESTS.send({
      to: TO,
      from: { email: 'guestbook@mind4metal.com', name: 'Mind4Metal Guestbook' },
      subject: `Guestbook: ${name} from ${location || 'Unknown'}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
      text,
    });
    return reply({ ok: true }, 200, okOrigin);
  } catch (e) {
    console.error('guestbook mail failed', e && e.code, e && e.message);
    return reply({ ok: false, error: 'send_failed' }, 502, okOrigin);
  }
}

// ── Shared guestbook ─────────────────────────────────────────────────────────
const GB_LIMIT = 50;
const GB_PER_IP_HOUR = 3;
const GB_ALL_HOUR = 30;

// Vulgarity filter. Metal-friendly: "hell", "damn", "Helloween", "Dickinson" stay allowed.
const BAD_PARTS = ['fuck', 'fuk', 'fck', 'phuck', 'phuk', 'fvck', 'btch', 'ahole', 'azzhole', 'shit', 'nigg', 'faggot', 'motherf', 'asshole',
  'bitch', 'whore', 'slut', 'pussy', 'dickhead', 'cocksuck', 'jizz', 'retard', 'wetback', 'tranny', 'blowjob', 'dildo'];
const BAD_WORDS = new Set(['fck', 'fk', 'fu', 'fuq', 'stfu', 'gtfo', 'wtf', 'sht', 'cock', 'cocks', 'dick', 'dicks',
  'fag', 'fags', 'kike', 'kikes', 'spic', 'spics', 'chink', 'chinks', 'coon', 'coons', 'twat', 'twats', 'ass', 'asses',
  'arse', 'tits', 'porn', 'cnt', 'dck', 'dcks', 'niga', 'nigas', 'niger', 'nigers', 'cum', 'skank', 'wank', 'wanker', 'bastard', 'bastards']);
const LEET = { '0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '8': 'b', '9': 'g', '+': 't' };

function isVulgar(...parts) {
  const raw = parts.join(' ').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const leet = raw.replace(/[01!|3457@$89+]/g, c => LEET[c]);
  // Drop symbols used to mask letters inside a word: f*ck, f.u.c.k, f-u-c-k
  const masked = leet.replace(/([a-z])[*~^'`]+(?=[a-z])/g, '$1').replace(/[*]/g, '');
  const tokens = masked.split(/[^a-z]+/).filter(Boolean);
  // Join runs of single letters: "f u c k" -> "fuck"
  const joined = []; let run = '';
  for (const t of tokens) { if (t.length === 1) run += t; else { if (run.length > 1) joined.push(run); run = ''; } }
  if (run.length > 1) joined.push(run);
  const all = tokens.concat(joined);
  for (const t of all) {
    const c = t.replace(/(.)\1+/g, '$1');
    if (BAD_WORDS.has(t) || BAD_WORDS.has(c) || t.startsWith('cunt') || c.startsWith('cunt') || t.startsWith('sht') || t.startsWith('cnts')) return true;
    for (const p of BAD_PARTS) {
      const pc = p.replace(/(.)\1+/g, '$1');
      if (t.includes(p) || (pc.length >= 4 && c.includes(pc))) return true;
    }
  }
  return false;
}

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function page(title, bodyHtml, status) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;max-width:560px;margin:40px auto;padding:0 16px;line-height:1.5}.e{background:#1d1d1d;border:1px solid #333;border-radius:8px;padding:12px 14px;margin:16px 0}button{background:#c0392b;color:#fff;border:0;border-radius:6px;padding:10px 18px;font-size:16px;cursor:pointer}button.alt{background:#444}a{color:#f39c12}</style></head><body>${bodyHtml}</body></html>`;
  return new Response(html, { status: status || 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" } });
}

async function guestbook(request, env, okOrigin, prefix, sub) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': okOrigin || ALLOWED_ORIGINS[0], 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' } });
  }

  if (sub === '/hide') return hidePage(request, env, url, prefix);

  if (sub !== '' && sub !== '/') return reply({ ok: false, error: 'not_found' }, 404, okOrigin);

  if (request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT id, name, location, message, rating, created_at FROM guestbook WHERE hidden = 0 ORDER BY created_at DESC, id DESC LIMIT ?1').bind(GB_LIMIT).all();
    return reply({ ok: true, entries: (rows && rows.results) || [] }, 200, okOrigin);
  }
  if (request.method !== 'POST') return reply({ ok: false, error: 'method_not_allowed' }, 405, okOrigin);
  if (!okOrigin) return reply({ ok: false, error: 'forbidden' }, 403, '');

  let body;
  try { body = await request.json(); } catch { return reply({ ok: false, error: 'invalid_json' }, 400, okOrigin); }
  if (clean(body.website, 200)) return reply({ ok: true }, 200, okOrigin); // honeypot

  const name = clean(body.name, 60);
  const location = clean(body.location, 80);
  const message = clean(body.message, 500);
  const rating = clean(body.rating, 12);
  if (!name || !message) return reply({ ok: false, error: 'required', message: 'Name and message are required.' }, 400, okOrigin);
  if (/https?:\/\/|www\./i.test(name + ' ' + location + ' ' + message)) {
    return reply({ ok: false, error: 'not_allowed', message: 'Links aren’t allowed in the guestbook. Please remove them and try again.' }, 400, okOrigin);
  }
  if (isVulgar(name, location, message)) {
    return reply({ ok: false, error: 'not_allowed', message: 'Please keep it clean. Vulgar words aren’t allowed in the guestbook.' }, 400, okOrigin);
  }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const ipHash = await sha256('m4m-guestbook:' + ip);
  const since = new Date(Date.now() - 3600 * 1000).toISOString();
  const counts = await env.DB.prepare('SELECT SUM(CASE WHEN ip_hash = ?1 THEN 1 ELSE 0 END) AS mine, COUNT(*) AS total FROM guestbook WHERE created_at > ?2').bind(ipHash, since).first();
  if ((counts && counts.mine) >= GB_PER_IP_HOUR || (counts && counts.total) >= GB_ALL_HOUR) {
    return reply({ ok: false, error: 'rate_limited' }, 429, okOrigin);
  }

  const createdAt = new Date().toISOString();
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  const ins = await env.DB.prepare('INSERT INTO guestbook (name, location, message, rating, created_at, ip_hash, hidden, hide_token) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)')
    .bind(name, location || null, message, rating || null, createdAt, ipHash, token).run();
  const id = ins && ins.meta && ins.meta.last_row_id;

  const hideUrl = `${url.origin}${prefix}/hide?id=${id}&t=${token}`;
  const country = request.cf && request.cf.country ? request.cf.country : '';
  const text = [
    'New guestbook entry on mind4metal.com (now showing on the site)',
    '',
    `Name:     ${name}`,
    `From:     ${location || 'Unknown'}`,
    `Rating:   ${rating || 'none'}`,
    '',
    message,
    '',
    `Sent ${createdAt}${country ? ' from ' + country : ''}`,
    '',
    'To hide this entry from the site, open this link and press Hide:',
    hideUrl,
  ].join('\n');
  try {
    await env.REQUESTS.send({
      to: TO,
      from: { email: 'guestbook@mind4metal.com', name: 'Mind4Metal Guestbook' },
      subject: `Guestbook: ${name} from ${location || 'Unknown'}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
      text,
    });
  } catch (e) {
    console.error('guestbook mail failed', e && e.code, e && e.message);
  }
  return reply({ ok: true, id }, 200, okOrigin);
}

async function hidePage(request, env, url, prefix) {
  let id, t, action = 'hide';
  if (request.method === 'POST') {
    // The per-entry token is the check; browsers send Origin: null here because of no-referrer.
    const f = await request.formData();
    id = f.get('id'); t = f.get('t'); action = f.get('action') === 'unhide' ? 'unhide' : 'hide';
  } else if (request.method === 'GET') {
    id = url.searchParams.get('id'); t = url.searchParams.get('t');
  } else {
    return page('Not allowed', '<p>Not allowed.</p>', 405);
  }
  id = parseInt(id, 10);
  if (!id || !t || !/^[a-f0-9]{64}$/.test(String(t))) return page('Link not valid', '<p>This link isn’t valid.</p>', 400);
  const row = await env.DB.prepare('SELECT id, name, location, message, created_at, hidden FROM guestbook WHERE id = ?1 AND hide_token = ?2').bind(id, String(t)).first();
  if (!row) return page('Already removed', '<h2>Already removed</h2><p>This guestbook entry has been deleted, so it isn’t on the site and there’s nothing to hide.</p><p><a href="/community.html#guestbook">Back to the guestbook</a></p>', 404);

  if (request.method === 'POST') {
    await env.DB.prepare('UPDATE guestbook SET hidden = ?1 WHERE id = ?2').bind(action === 'hide' ? 1 : 0, id).run();
    row.hidden = action === 'hide' ? 1 : 0;
  }
  const entry = `<div class="e"><b>${esc(row.name)}</b>${row.location ? ' · ' + esc(row.location) : ''}<br><small>${esc(row.created_at)}</small><p>${esc(row.message)}</p></div>`;
  const form = (act, label, cls) => `<form method="post" action="${esc(prefix)}/hide"><input type="hidden" name="id" value="${id}"><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="action" value="${act}"><button${cls ? ' class="' + cls + '"' : ''}>${label}</button></form>`;
  if (row.hidden) {
    return page('Entry hidden', `<h2>Hidden from the guestbook</h2>${entry}<p>Visitors no longer see this entry.</p>${form('unhide', 'Show it again', 'alt')}<p><a href="/community.html#guestbook">Back to the guestbook</a></p>`);
  }
  return page('Hide guestbook entry?', `<h2>Hide this guestbook entry?</h2>${entry}${form('hide', 'Hide', '')}<p><small>It’s showing on the site now. You can show it again later from this same link.</small></p>`);
}

// ── Band info: MusicBrainz + Wikipedia ───────────────────────────────────────
const MB_API = 'https://musicbrainz.org/ws/2';
const BAND_UA = 'Mind4MetalRadio/1.0 ( https://mind4metal.com/ ; info@mind4metal.com )';
const BAND_VERSION = 1;                       // bump to ignore older cached answers
const BAND_FOUND_TTL = 30 * 86400 * 1000;     // refresh found bands monthly
const BAND_MISS_TTL = 2 * 86400 * 1000;       // retry unknown names after 2 days
const MB_SPACING = 1100;                      // ms between MusicBrainz calls, all visitors
const ROCKISH = /metal|rock|punk|grunge|hardcore|thrash|doom|sludge|glam|aor|nwobhm|djent|grind|stoner|shred|industrial|speed|power metal|black metal|death metal|blues/;

function bandReply(data, status, maxAge) {
  return new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    'X-Robots-Tag': 'noindex' } });
}

// "Ozzy Osbourne feat. Lemmy" -> "Ozzy Osbourne"
function bandBaseName(s) {
  return s.replace(/\s*[\(\[]?\s*\b(feat\.?|ft\.?|featuring)\s.*$/i, '').trim();
}

function bandKey(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
}

function luceneQuote(s) {
  return '"' + s.replace(/[\\"]/g, '\\$&') + '"';
}

function yearOf(d) {
  const m = /^(\d{4})/.exec(d || '');
  return m ? +m[1] : null;
}

async function band(request, env, ctx) {
  if (request.method !== 'GET') return bandReply({ ok: false, error: 'method_not_allowed' }, 405);
  const url = new URL(request.url);
  const raw = clean(url.searchParams.get('name'), 120);
  const song = clean(url.searchParams.get('song'), 160);
  const name = bandBaseName(raw);
  const k = bandKey(name);
  if (!k) return bandReply({ ok: true, found: false, query: raw }, 200, 3600);

  const cache = caches.default;
  const cacheKey = new Request(`https://mind4metal.com/api/band?k=${encodeURIComponent(k)}&v=${BAND_VERSION}`);
  const hit = await cache.match(cacheKey);
  if (hit) return new Response(hit.body, { status: 200, headers: hit.headers });

  let row = null;
  try {
    row = await env.DB.prepare('SELECT found, data, fetched_at FROM band_info WHERE k = ?1').bind(k).first();
  } catch (e) { console.error('band cache read', e && e.message); }

  let data = null;
  if (row) {
    const age = Date.now() - row.fetched_at;
    const parsed = row.data ? JSON.parse(row.data) : null;
    const fresh = age < (row.found ? BAND_FOUND_TTL : BAND_MISS_TTL) && (!parsed || parsed.v === BAND_VERSION);
    if (fresh) data = parsed || { ok: true, found: false, query: name, v: BAND_VERSION };
    else if (parsed && parsed.found) data = parsed; // stale but usable if MusicBrainz is busy
    if (!fresh) data = (await refreshBand(env, k, name, song)) || data;
  } else {
    data = await refreshBand(env, k, name, song);
  }
  if (!data) return bandReply({ ok: false, error: 'busy', message: 'The music database is busy. Try again in a moment.' }, 503);

  data.query = name;
  const res = bandReply(data, 200, 3600);
  ctx && ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), { headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } })));
  return res;
}

async function refreshBand(env, k, name, song) {
  let data;
  try {
    data = await lookupBand(env, name, song);
  } catch (e) {
    console.error('band lookup failed', name, e && e.message);
    return null;
  }
  try {
    await env.DB.prepare('INSERT OR REPLACE INTO band_info (k, found, data, fetched_at) VALUES (?1, ?2, ?3, ?4)')
      .bind(k, data.found ? 1 : 0, JSON.stringify(data), Date.now()).run();
  } catch (e) { console.error('band cache write', e && e.message); }
  return data;
}

// Reserve the next MusicBrainz slot for every visitor at once, then wait for it.
async function mbSlot(env) {
  const now = Date.now();
  let at = now;
  try {
    const r = await env.DB.prepare('UPDATE mb_gate SET next_at = MAX(next_at, ?1) + ?2 WHERE id = 1 RETURNING next_at')
      .bind(now, MB_SPACING).first();
    if (r && r.next_at) at = r.next_at - MB_SPACING;
  } catch (e) { console.error('mb gate', e && e.message); }
  const wait = at - now;
  if (wait > 9000) throw new Error('mb queue too long');
  if (wait > 0) await new Promise(res => setTimeout(res, wait));
}

async function mbGet(env, path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await mbSlot(env);
    const r = await fetch(MB_API + path, { headers: { 'User-Agent': BAND_UA, 'Accept': 'application/json' } });
    if (r.status === 503 || r.status === 429) continue;
    if (!r.ok) throw new Error('musicbrainz ' + r.status);
    return r.json();
  }
  throw new Error('musicbrainz busy');
}

async function lookupBand(env, name, song) {
  const k = bandKey(name);
  const search = await mbGet(env, `/artist?query=${encodeURIComponent(luceneQuote(name))}&limit=10&fmt=json`);
  const all = (search.artists || []).map(a => {
    const tags = (a.tags || []).map(t => ({ n: String(t.name || '').toLowerCase(), c: t.count || 0 }));
    const exact = bandKey(a.name) === k || (a.aliases || []).some(x => bandKey(x.name) === k);
    return { a, exact, rock: tags.some(t => ROCKISH.test(t.n)), pop: tags.reduce((s, t) => s + Math.max(t.c, 0), 0), score: a.score || 0 };
  });
  let pool = all.filter(c => c.exact);
  if (!pool.length) pool = all.filter(c => c.score >= 95);
  if (!pool.length) return { ok: true, found: false, query: name, v: BAND_VERSION };
  pool.sort((x, y) => (y.rock - x.rock) || (y.pop - x.pop) || (y.score - x.score));

  let pick = pool[0];
  // Same name, several artists: let the song that's playing decide.
  if (pool.length > 1 && song) {
    try {
      const ids = pool.slice(0, 5).map(c => c.a.id);
      const rq = `recording:${luceneQuote(song)} AND arid:(${ids.join(' OR ')})`;
      const rec = await mbGet(env, `/recording?query=${encodeURIComponent(rq)}&limit=5&fmt=json`);
      for (const r of rec.recordings || []) {
        const id = (r['artist-credit'] || []).map(c => c.artist && c.artist.id).find(id => ids.includes(id));
        if (id) { pick = pool.find(c => c.a.id === id) || pick; break; }
      }
    } catch (e) { console.error('band song check', e && e.message); }
  }

  const id = pick.a.id;
  const info = await mbGet(env, `/artist/${id}?inc=url-rels+genres+tags&fmt=json`);
  let groups = [];
  let offset = 0;
  for (let page = 0; page < 2; page++) {
    const rg = await mbGet(env, `/release-group?artist=${id}&type=album|ep&limit=100&offset=${offset}&fmt=json`);
    groups = groups.concat(rg['release-groups'] || []);
    offset += 100;
    if (offset >= (rg['release-group-count'] || 0)) break;
  }

  const byDate = (x, y) => (x.date || '9999').localeCompare(y.date || '9999') || x.title.localeCompare(y.title);
  const studio = [], eps = [];
  let live = 0, comps = 0;
  for (const g of groups) {
    const sec = g['secondary-types'] || [];
    const item = { title: g.title, year: yearOf(g['first-release-date']), date: g['first-release-date'] || '' };
    if (g['primary-type'] === 'Album' && !sec.length) studio.push(item);
    else if (g['primary-type'] === 'EP' && !sec.length) eps.push(item);
    else if (sec.includes('Live')) live++;
    else if (sec.includes('Compilation')) comps++;
  }
  studio.sort(byDate); eps.sort(byDate);
  const strip = list => list.map(({ title, year }) => ({ title, year }));

  const genreList = (info.genres && info.genres.length ? info.genres : (info.tags || []).filter(t => t.count > 0))
    .slice().sort((x, y) => (y.count || 0) - (x.count || 0)).map(g => g.name).slice(0, 5);

  const ls = info['life-span'] || {};
  const places = [];
  const begin = info['begin-area'] && info['begin-area'].name;
  const area = info.area && info.area.name;
  if (begin) places.push(begin);
  if (area && area !== begin) places.push(area);

  const rels = info.relations || [];
  const relUrl = type => { const r = rels.find(x => x.type === type && x.url && /^https?:\/\//.test(x.url.resource)); return r ? r.url.resource : null; };
  const site = (relUrl('official homepage') || '').replace(/^http:/, 'https:') || null;

  let wiki = null;
  try { wiki = await wikiIntro(rels); } catch (e) { console.error('wiki', e && e.message); }

  return {
    ok: true, found: true, v: BAND_VERSION, query: name,
    name: info.name, disambiguation: info.disambiguation || '', type: info.type || '',
    origin: places.join(', '), country: info.country || '',
    begin: ls.begin || '', end: ls.end || '', ended: !!ls.ended,
    genres: genreList,
    studio: strip(studio).slice(0, 60), eps: strip(eps).slice(0, 30), liveCount: live, compCount: comps,
    bio: wiki ? wiki.extract : '', bioUrl: wiki ? wiki.url : '', image: wiki ? wiki.image : '',
    site, mbUrl: `https://musicbrainz.org/artist/${id}`,
  };
}

async function wikiIntro(rels) {
  const get = async u => {
    const r = await fetch(u, { headers: { 'User-Agent': BAND_UA, 'Accept': 'application/json' } });
    return r.ok ? r.json() : null;
  };
  let title = null;
  const wp = rels.find(x => x.type === 'wikipedia' && x.url && /^https:\/\/en\.wikipedia\.org\/wiki\//.test(x.url.resource));
  if (wp) title = decodeURIComponent(wp.url.resource.split('/wiki/')[1]);
  if (!title) {
    const wd = rels.find(x => x.type === 'wikidata' && x.url && /wikidata\.org\/wiki\/Q\d+$/.test(x.url.resource));
    if (!wd) return null;
    const q = wd.url.resource.split('/').pop();
    const j = await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${q}&props=sitelinks&sitefilter=enwiki&format=json`);
    const sl = j && j.entities && j.entities[q] && j.entities[q].sitelinks && j.entities[q].sitelinks.enwiki;
    if (!sl) return null;
    title = sl.title;
  }
  const s = await get(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!s || s.type === 'disambiguation' || !s.extract) return null;
  // Keep the first few sentences.
  let text = s.extract.replace(/\s+/g, ' ').trim();
  if (text.length > 560) {
    const cut = text.slice(0, 560);
    const end = cut.lastIndexOf('. ');
    text = (end > 200 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…');
  }
  const pageUrl = s.content_urls && s.content_urls.desktop && s.content_urls.desktop.page;
  const img = s.thumbnail && s.thumbnail.source;
  return {
    extract: text,
    url: /^https:\/\/en\.wikipedia\.org\//.test(pageUrl || '') ? pageUrl : '',
    image: /^https:\/\/upload\.wikimedia\.org\//.test(img || '') ? img : '',
  };
}
