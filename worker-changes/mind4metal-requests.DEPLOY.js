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
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const okOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : '';

    const path = new URL(request.url).pathname;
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
