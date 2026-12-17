// mind4metal-listener-geo — live listener locations + private listener log
//
// Routes (see wrangler.toml):
//   POST mind4metal.com/api/listeners/ping   public heartbeat from the site's player
//   GET  mind4metal.com/admin/listeners      private page (behind Cloudflare Access)
//   GET  mind4metal.com/admin/listeners/api/live
//   GET  mind4metal.com/admin/listeners/api/log?days=30
//   (radio.mind4metal.com is NOT routed here any more — proxying the audio blew the free-plan CPU limit;
//    stream listeners come from Cloudflare analytics instead, see USE_GRAPHQL in wrangler.toml)
//   POST mind4metal.com/api/listeners/pc/claim    one-time: the Streaming PC registers its upload key
//   POST mind4metal.com/api/listeners/pc/upload   the Streaming PC sends its Icecast listener log (hourly)
//   cron every 10 min: tidies old rows (Cloudflare analytics pull only if USE_GRAPHQL=1)
//
// Stream listeners (every app and player, not only the website) are counted on the Streaming PC by
// tools/streaming-pc/listener-log.mjs, which reads Icecast locally and uploads once an hour.
//
// Privacy: raw IPs are never stored. Each IP is salted + hashed so the same
// listener can be grouped and Ryan's own connections can be marked "You".

import PAGE_HTML from './page.html';

const ACCESS_ISS_DEFAULT = 'https://bellevillesystems.cloudflareaccess.com';
const ADMIN_HOSTS = new Set(['mind4metal.com', 'www.mind4metal.com']);
const LIVE_WINDOW_S = 150;          // a web listener counts as "now" if pinged in the last 2.5 min
const LOG_RETENTION_DAYS = 400;     // keep the log a little over a year
const BYTES_PER_SECOND = 24000;     // 192 kbps MP3
const MAX_LIVE_PER_IP = 4;
const STREAM_HOSTS = new Set(['radio.mind4metal.com']);
const MONITOR_UA = /Mind4Metal-StreamWatch|UptimeRobot|Pingdom|StatusCake|BetterUptime|Better Stack|Uptime-Kuma|HetrixTools|Site24x7|Freshping|monitor|healthcheck/i;
const OPEN_UNTIL = 4102444800;      // last_seen for a stream connection that is still open (year 2100)
const STREAM_STUCK_S = 24 * 3600;   // an open stream row older than this is treated as ended

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    // Safety net: if a radio.mind4metal.com route is ever re-added, pass the audio straight through
    // with no tracking work, so long listens can't hit the CPU limit and cut out.
    if (STREAM_HOSTS.has(url.hostname)) return fetch(request);

    try {
      if (path === '/api/listeners/ping') return await handlePing(request, env);
      if (path === '/api/listeners/pc/claim') return await handlePcClaim(request, env);
      if (path === '/api/listeners/pc/upload') return await handlePcUpload(request, env);

      if (path === '/admin/listeners' || path.startsWith('/admin/listeners/')) {
        if (!ADMIN_HOSTS.has(url.hostname)) return text('Not found', 404);
        const who = await verifyAccess(request, env);
        if (!who) return text('Forbidden', 403);
        if (path === '/admin/listeners') {
          return new Response(PAGE_HTML, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Robots-Tag': 'noindex',
              'X-Frame-Options': 'SAMEORIGIN',
            },
          });
        }
        if (path === '/admin/listeners/api/live') return await handleLive(request, env, ctx);
        if (path === '/admin/listeners/api/log') return await handleLog(request, env, url);
        if (path === '/admin/listeners/api/refresh') {
          const result = await pullStreamAnalytics(env);
          return json(result);
        }
        return text('Not found', 404);
      }

      return text('Not found', 404);
    } catch (err) {
      return json({ ok: false, error: String(err?.message || err) }, 500);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runCron(env));
  },
};

// ───────────────────────────── helpers ─────────────────────────────

function text(body, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

const nowS = () => Math.floor(Date.now() / 1000);

async function getMeta(env, k) {
  const row = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first();
  return row ? row.v : null;
}

async function setMeta(env, k, v) {
  await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
}

let saltCache = null;
async function salt(env) {
  if (saltCache) return saltCache;
  let s = await getMeta(env, 'salt');
  if (!s) {
    s = crypto.randomUUID() + crypto.randomUUID();
    await env.DB.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').bind('salt', s).run();
    s = await getMeta(env, 'salt');
  }
  saltCache = s;
  return s;
}

async function hashIp(env, ip) {
  if (!ip) return '';
  const data = new TextEncoder().encode((await salt(env)) + '|' + ip);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

const PLAYERS = [
  [/VLC|LibVLC/i, 'VLC'], [/AppleCoreMedia|iTunes|Music\//i, 'Apple Music / iTunes'], [/Winamp/i, 'Winamp'],
  [/foobar/i, 'foobar2000'], [/Sonos/i, 'Sonos'], [/Alexa|Echo|AmazonEcho/i, 'Alexa'], [/TuneIn/i, 'TuneIn'],
  [/Roku/i, 'Roku'], [/Chromecast|CrKey/i, 'Chromecast'], [/RadioGarden|Radio Garden/i, 'Radio Garden'],
  [/myTuner/i, 'myTuner'], [/Streema/i, 'Streema'], [/Kodi|XBMC/i, 'Kodi'], [/mpv/i, 'mpv'], [/MPlayer/i, 'MPlayer'],
  [/Lavf|FFmpeg/i, 'FFmpeg player'], [/Windows-Media-Player|NSPlayer/i, 'Windows Media Player'],
  [/Dalvik|ExoPlayer|stagefright/i, 'Android app'], [/CFNetwork/i, 'iPhone / Mac app'],
];
function deviceFromUA(ua) {
  ua = ua || '';
  if (!/Mozilla\//.test(ua)) {
    for (const [re, name] of PLAYERS) if (re.test(ua)) return name;
    return ua ? 'App or player' : 'Unknown player';
  }
  const mobile = /iPhone|iPad|Android|Mobile/i.test(ua);
  let browser = 'Browser';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';
  let os = '';
  if (/iPhone|iPad/.test(ua)) os = 'iOS';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = 'Mac';
  else if (/Linux/.test(ua)) os = 'Linux';
  return `${mobile ? 'Phone' : 'Computer'} · ${browser}${os ? ' on ' + os : ''}`;
}

// ───────────────────────── Cloudflare Access ─────────────────────────

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let certCache = { at: 0, keys: [] };
async function accessKeys(iss) {
  if (Date.now() - certCache.at < 3600_000 && certCache.keys.length) return certCache.keys;
  const r = await fetch(`${iss}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('access_certs_' + r.status);
  const j = await r.json();
  certCache = { at: Date.now(), keys: j.keys || [] };
  return certCache.keys;
}

function cookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}

// Returns the signed-in email (or 'ok') when the request carries a valid Access JWT
// from Ryan's team; null otherwise. Belt-and-braces: Access already blocks the path.
async function verifyAccess(request, env) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || cookie(request, 'CF_Authorization');
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch { return null; }
  const iss = (env.ACCESS_TEAM_DOMAIN || ACCESS_ISS_DEFAULT).replace(/\/+$/, '');
  if (payload.iss !== iss) return null;
  if (!payload.exp || payload.exp < nowS()) return null;
  if (env.ACCESS_AUD) {
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(env.ACCESS_AUD)) return null;
  }
  const keys = await accessKeys(iss);
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1])
  );
  return ok ? (payload.email || 'ok') : null;
}

// ───────────────────────────── ping ─────────────────────────────

async function handlePing(request, env) {
  const cors = { 'Access-Control-Allow-Origin': 'https://mind4metal.com' };
  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' } });
  }
  if (request.method !== 'POST') return text('Method not allowed', 405);

  const origin = request.headers.get('Origin');
  if (origin && !/^https:\/\/(www\.)?mind4metal\.com$/.test(origin)) return text('Forbidden', 403);

  let body = {};
  try { body = JSON.parse(await request.text()); } catch {}
  const sid = String(body.sid || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(sid)) return json({ ok: false }, 400, cors);
  const page = String(body.page || 'home').slice(0, 16);

  const now = nowS();
  const db = env.DB;

  if (body.stop) {
    const row = await db.prepare('SELECT first_seen FROM live WHERE sid = ?').bind(sid).first();
    if (row) {
      await db.batch([
        db.prepare('UPDATE log SET seconds = ? WHERE sid = ?').bind(Math.max(0, now - row.first_seen), sid),
        db.prepare('DELETE FROM live WHERE sid = ?').bind(sid),
      ]);
    }
    return json({ ok: true }, 200, cors);
  }

  const existing = await db.prepare('SELECT first_seen, last_seen FROM live WHERE sid = ?').bind(sid).first();
  if (existing) {
    if (now - existing.last_seen < 25) return json({ ok: true, skipped: true }, 200, cors);
    await db.batch([
      db.prepare('UPDATE live SET last_seen = ? WHERE sid = ?').bind(now, sid),
      db.prepare('UPDATE log SET seconds = ? WHERE sid = ?').bind(now - existing.first_seen, sid),
    ]);
    return json({ ok: true }, 200, cors);
  }

  const cf = request.cf || {};
  const ipHash = await hashIp(env, request.headers.get('CF-Connecting-IP'));
  const sameIp = await db.prepare('SELECT COUNT(*) AS n FROM live WHERE ip_hash = ? AND last_seen > ?')
    .bind(ipHash, now - LIVE_WINDOW_S).first();
  if ((sameIp?.n || 0) >= MAX_LIVE_PER_IP) return json({ ok: true, capped: true }, 200, cors);

  const country = String(cf.country || '');
  const region = String(cf.region || '');
  const city = String(cf.city || '');
  const lat = cf.latitude != null ? Number(cf.latitude) : null;
  const lon = cf.longitude != null ? Number(cf.longitude) : null;
  const device = deviceFromUA(request.headers.get('User-Agent'));
  const ref = typeof body.ref === 'string' && /^[a-z0-9.-]{1,120}$/i.test(body.ref) ? body.ref.toLowerCase() : '';
  const o = originInfo(request, ref);

  const stmts = [
    db.prepare(`INSERT INTO live (sid, first_seen, last_seen, country, region, city, lat, lon, ip_hash, device, page, network, asn, referer, ua)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(sid, now, now, country, region, city, lat, lon, ipHash, device, page, o.network, o.asn, o.referer, o.ua),
    db.prepare(`INSERT OR IGNORE INTO log (source, bucket, ip_hash, country, region, city, lat, lon, connections, seconds, device, sid, network, asn, referer, ua)
                VALUES ('web', ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?)`)
      .bind(now, ipHash, country, region, city, lat, lon, device, sid, o.network, o.asn, o.referer, o.ua),
  ];
  if (city && lat != null && lon != null) {
    stmts.push(db.prepare('INSERT OR IGNORE INTO cities (k, lat, lon, tried) VALUES (?, ?, ?, 1)')
      .bind(cityKey(country, region, city), lat, lon));
  }
  await db.batch(stmts);
  return json({ ok: true }, 200, cors);
}

// ─────────────────────── Streaming PC uploads ───────────────────────
// The Streaming PC makes its own random key on first run and registers it here once, while
// meta.pc_claim_until is in the future. Only the key's SHA-256 is stored.

async function sha256Hex(str) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function readJson(request, max = 512 * 1024) {
  const t = await request.text();
  if (t.length > max) throw new Error('too large');
  return JSON.parse(t);
}

async function handlePcClaim(request, env) {
  if (request.method !== 'POST') return text('Method not allowed', 405);
  let body = {};
  try { body = await readJson(request, 4096); } catch { return json({ ok: false }, 400); }
  const token = String(body.token || '');
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(token)) return json({ ok: false, error: 'bad key' }, 400);
  const hash = await sha256Hex(token);
  const have = await getMeta(env, 'pc_token_hash');
  if (have) return have === hash ? json({ ok: true, already: true }) : json({ ok: false, error: 'already registered' }, 409);
  const until = Number(await getMeta(env, 'pc_claim_until') || 0);
  if (!(until > nowS())) return json({ ok: false, error: 'registration closed' }, 403);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pc_token_hash', ?)").bind(hash),
    env.DB.prepare("DELETE FROM meta WHERE k = 'pc_claim_until'"),
  ]);
  return json({ ok: true });
}

const PC_STR = (v, n) => String(v ?? '').slice(0, n);
async function handlePcUpload(request, env) {
  if (request.method !== 'POST') return text('Method not allowed', 405);
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const have = await getMeta(env, 'pc_token_hash');
  if (!token || !have || (await sha256Hex(token)) !== have) return text('Forbidden', 403);

  let body = {};
  try { body = await readJson(request); } catch { return json({ ok: false }, 400); }
  const rows = Array.isArray(body.rows) ? body.rows.slice(0, 3000) : [];
  const db = env.DB;
  const stmts = [];
  const hashes = new Map();
  const seenCities = new Set();
  for (const r of rows) {
    const bucket = Math.floor(Number(r.bucket));
    if (!(bucket > 1700000000) || bucket % 900) continue;
    const ip = PC_STR(r.ip, 64);
    let ipHash = hashes.get(ip);
    if (ipHash === undefined) { ipHash = ip ? await hashIp(env, ip) : ''; hashes.set(ip, ipHash); }
    const country = PC_STR(r.country, 8), region = PC_STR(r.region, 80), city = PC_STR(r.city, 80);
    const lat = Number.isFinite(r.lat) ? r.lat : null, lon = Number.isFinite(r.lon) ? r.lon : null;
    const ua = PC_STR(r.ua, 200);
    stmts.push(db.prepare(
      `INSERT INTO log (source, bucket, ip_hash, country, region, city, lat, lon, connections, seconds, device, ua)
       VALUES ('stream', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, bucket, ip_hash, country, region, city) DO UPDATE SET
         connections = excluded.connections, seconds = excluded.seconds,
         lat = COALESCE(excluded.lat, log.lat), lon = COALESCE(excluded.lon, log.lon),
         device = excluded.device, ua = excluded.ua
       WHERE log.connections != excluded.connections OR log.seconds != excluded.seconds`
    ).bind(bucket, ipHash, country, region, city, lat, lon,
      Math.max(0, Math.floor(Number(r.connections) || 0)), Math.max(0, Math.floor(Number(r.seconds) || 0)),
      deviceFromUA(ua), ua));
    const ck = cityKey(country, region, city);
    if (city && lat != null && lon != null && !seenCities.has(ck)) {
      seenCities.add(ck);
      stmts.push(db.prepare('INSERT OR IGNORE INTO cities (k, lat, lon, tried) VALUES (?, ?, ?, 1)').bind(ck, lat, lon));
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  await setMeta(env, 'pc_last', { at: nowS(), rows: rows.length, listeners: Number(body.listeners) || 0, geo: !!body.geo });
  return json({ ok: true, stored: rows.length });
}

// Where a connection came from: the network that owns the address (ISP, mobile carrier or data center),
// the site that sent them (host only, never the full address), and the app or browser.
const hostOnly = v => { try { const h = new URL(v).hostname.toLowerCase(); return /^[a-z0-9.-]{1,120}$/.test(h) ? h : ''; } catch { return ''; } };
function originInfo(request, refHost) {
  const cf = request.cf || {};
  return {
    network: String(cf.asOrganization || '').slice(0, 80),
    asn: Number.isFinite(Number(cf.asn)) ? Number(cf.asn) : null,
    referer: refHost !== undefined ? refHost : hostOnly(request.headers.get('Referer') || ''),
    ua: String(request.headers.get('User-Agent') || '').slice(0, 200),
  };
}

function cityKey(country, region, city) {
  return `${country}|${region}|${city}`.toLowerCase();
}

// ──────────────────────────── stream ────────────────────────────
// Sits in front of radio.mind4metal.com/stream*. The audio passes straight through
// untouched (no JS runs per chunk); the Worker only notes where the connection came
// from when it opens, and how long it lasted when it closes.

async function handleStream(request, env, ctx) {
  ctx.passThroughOnException();
  const isListen = request.method === 'GET' && /\.mp3$|^\/stream/.test(new URL(request.url).pathname);
  const upstream = await fetch(request);
  if (!isListen || !upstream.ok || !upstream.body) return upstream;
  // Uptime checks (the station's own Stream Watch, monitoring services) are not listeners.
  if (MONITOR_UA.test(request.headers.get('User-Agent') || '')) return upstream;

  const sid = 's-' + (request.headers.get('CF-Ray') || crypto.randomUUID());
  const started = nowS();
  const opened = recordStreamOpen(env, request, sid, started).catch(() => {});
  ctx.waitUntil(opened);

  // IdentityTransformStream is native: the audio is piped without running any JavaScript per chunk,
  // so a long listen costs no CPU time and the connection isn't cut by the Worker's limits.
  const { readable, writable } = new IdentityTransformStream();
  const done = upstream.body.pipeTo(writable).catch(() => {});
  ctx.waitUntil(done.then(() => opened).then(() => recordStreamClose(env, sid, started)).catch(() => {}));

  return new Response(readable, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
}

async function recordStreamOpen(env, request, sid, now) {
  const db = env.DB;
  const cf = request.cf || {};
  const ipHash = await hashIp(env, request.headers.get('CF-Connecting-IP'));
  const country = String(cf.country || '');
  const region = String(cf.region || '');
  const city = String(cf.city || '');
  const lat = cf.latitude != null ? Number(cf.latitude) : null;
  const lon = cf.longitude != null ? Number(cf.longitude) : null;
  const device = deviceFromUA(request.headers.get('User-Agent'));
  const o = originInfo(request);
  const stmts = [
    // A player that reconnects is the same listener: close their earlier connection so it isn't counted twice.
    db.prepare(`UPDATE log SET seconds = MAX(seconds, ? - bucket)
                 WHERE sid IN (SELECT sid FROM live WHERE page = 'stream' AND ip_hash = ? AND device = ?)`)
      .bind(now, ipHash, device),
    db.prepare("DELETE FROM live WHERE page = 'stream' AND ip_hash = ? AND device = ?").bind(ipHash, device),
    db.prepare(`INSERT OR REPLACE INTO live (sid, first_seen, last_seen, country, region, city, lat, lon, ip_hash, device, page, network, asn, referer, ua)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stream', ?, ?, ?, ?)`)
      .bind(sid, now, OPEN_UNTIL, country, region, city, lat, lon, ipHash, device, o.network, o.asn, o.referer, o.ua),
    db.prepare(`INSERT OR IGNORE INTO log (source, bucket, ip_hash, country, region, city, lat, lon, connections, seconds, device, sid, network, asn, referer, ua)
                VALUES ('stream', ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?)`)
      .bind(now, ipHash, country, region, city, lat, lon, device, sid, o.network, o.asn, o.referer, o.ua),
  ];
  if (city && lat != null && lon != null) {
    stmts.push(db.prepare('INSERT OR IGNORE INTO cities (k, lat, lon, tried) VALUES (?, ?, ?, 1)')
      .bind(cityKey(country, region, city), lat, lon));
  }
  await db.batch(stmts);
}

async function recordStreamClose(env, sid, started) {
  const secs = Math.max(0, nowS() - started);
  await env.DB.batch([
    env.DB.prepare('UPDATE log SET seconds = ? WHERE sid = ?').bind(secs, sid),
    env.DB.prepare('DELETE FROM live WHERE sid = ?').bind(sid),
  ]);
}

// ─────────────────────────── admin api ───────────────────────────

async function rememberAdminIp(request, env) {
  const h = await hashIp(env, request.headers.get('CF-Connecting-IP'));
  if (h) {
    await env.DB.prepare('INSERT INTO admin_ips (ip_hash, last_seen) VALUES (?, ?) ON CONFLICT(ip_hash) DO UPDATE SET last_seen = excluded.last_seen')
      .bind(h, nowS()).run();
  }
  return h;
}

async function adminHashes(env) {
  const { results } = await env.DB.prepare('SELECT ip_hash FROM admin_ips').all();
  return new Set((results || []).map(r => r.ip_hash));
}

async function handleLive(request, env, ctx) {
  const myHash = await rememberAdminIp(request, env);
  const mine = await adminHashes(env);
  const now = nowS();
  const { results: live } = await env.DB.prepare(
    `SELECT sid, first_seen, last_seen, country, region, city, lat, lon, ip_hash, device, page, network, asn, referer, ua
       FROM live WHERE last_seen > ? ORDER BY first_seen ASC`
  ).bind(now - LIVE_WINDOW_S).all();

  const { results: recent } = await env.DB.prepare(
    `SELECT source, bucket, ip_hash, country, region, city, lat, lon, connections, seconds, device, network, asn, referer, ua
       FROM log WHERE bucket > ? ORDER BY bucket DESC LIMIT 500`
  ).bind(now - 3 * 3600).all();

  const lastPull = await getMeta(env, 'last_pull');

  // keep the log fresh when Ryan is looking, at most every 3 minutes
  if (env.USE_GRAPHQL === '1' && (!lastPull || now - (JSON.parse(lastPull).at || 0) > 180)) {
    ctx.waitUntil(pullStreamAnalytics(env).catch(() => {}));
  }

  const strip = r => {
    const { ip_hash, ...rest } = r;
    return { ...rest, listener: ip_hash ? ip_hash.slice(0, 6) : '', you: !!ip_hash && mine.has(ip_hash), thisDevice: !!ip_hash && ip_hash === myHash };
  };

  return json({
    ok: true,
    now,
    liveWindow: LIVE_WINDOW_S,
    live: (live || []).map(strip),
    recent: (recent || []).map(strip),
    lastPull: lastPull ? JSON.parse(lastPull) : null,
  });
}

async function handleLog(request, env, url) {
  await rememberAdminIp(request, env);
  const mine = await adminHashes(env);
  const days = Math.min(LOG_RETENTION_DAYS, Math.max(1, parseInt(url.searchParams.get('days') || '30', 10) || 30));
  const since = nowS() - days * 86400;
  const { results } = await env.DB.prepare(
    `SELECT source, bucket, ip_hash, country, region, city, lat, lon, connections, seconds, device, network, asn, referer, ua
       FROM log WHERE bucket > ? ORDER BY bucket DESC LIMIT 20000`
  ).bind(since).all();
  return json({
    ok: true,
    days,
    rows: (results || []).map(r => {
      const { ip_hash, ...rest } = r;
      return { ...rest, listener: ip_hash ? ip_hash.slice(0, 6) : '', you: !!ip_hash && mine.has(ip_hash) };
    }),
  });
}

// ─────────────────────── stream analytics → log ───────────────────────

const DIM_SETS = [
  { name: 'ip+city', dims: ['datetimeFifteenMinutes', 'clientIP', 'clientCountryName', 'clientCity'] },
  { name: 'ip+country', dims: ['datetimeFifteenMinutes', 'clientIP', 'clientCountryName'] },
  { name: 'country', dims: ['datetimeFifteenMinutes', 'clientCountryName'] },
];
// Each run only re-reads the last couple of hours (the cron runs every 10 min, so that overlaps safely).
// A 24 h window meant re-hashing and re-writing every row each run, which blew the free-plan CPU limit.
const WINDOWS_H = [2, 1];

async function gql(env, query, variables) {
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.CF_API_TOKEN}` },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json().catch(() => ({}));
  if (j.errors && j.errors.length) throw new Error(j.errors.map(e => e.message).join('; ').slice(0, 300));
  return j;
}

function streamQuery(dims, withBytes) {
  return `query Listeners($zoneTag: string, $start: Time!, $end: Time!, $host: string!, $path: string!) {
    viewer { zones(filter: { zoneTag: $zoneTag }) {
      httpRequestsAdaptiveGroups(limit: 5000,
        filter: { datetime_geq: $start, datetime_lt: $end, clientRequestHTTPHost: $host, clientRequestPath: $path }) {
        count
        ${withBytes ? 'sum { edgeResponseBytes }' : ''}
        dimensions { ${dims.join(' ')} }
      }
    } }
  }`;
}

async function pullStreamAnalytics(env) {
  if (!env.CF_API_TOKEN || !env.CF_ZONE_ID) {
    const res = { at: nowS(), ok: false, error: 'CF_API_TOKEN or CF_ZONE_ID missing' };
    await setMeta(env, 'last_pull', res);
    return res;
  }
  const host = env.STREAM_HOST || 'radio.mind4metal.com';
  const path = env.STREAM_PATH || '/stream.mp3';
  const end = new Date();

  // remember which query shape worked last time so we don't retry failures every run
  let preferred = null;
  try { preferred = JSON.parse((await getMeta(env, 'gql_mode')) || 'null'); } catch {}
  const attempts = [];
  if (preferred && !WINDOWS_H.includes(preferred.w)) preferred = null; // forget an old 24 h preference
  if (preferred) attempts.push(preferred);
  for (const w of WINDOWS_H) for (const d of DIM_SETS) for (const b of [true, false]) {
    if (!preferred || preferred.w !== w || preferred.d !== d.name || preferred.b !== b) attempts.push({ w, d: d.name, b });
  }

  const errors = [];
  for (const a of attempts.slice(0, 8)) {
    const set = DIM_SETS.find(d => d.name === a.d);
    if (!set) continue;
    const start = new Date(end.getTime() - a.w * 3600_000);
    try {
      const j = await gql(env, streamQuery(set.dims, a.b), {
        zoneTag: env.CF_ZONE_ID, start: start.toISOString(), end: end.toISOString(), host, path,
      });
      const rows = j?.data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups || [];
      const written = await storeStreamRows(env, rows);
      await setMeta(env, 'gql_mode', a);
      const res = { at: nowS(), ok: true, mode: a, rows: rows.length, written };
      await setMeta(env, 'last_pull', res);
      return res;
    } catch (e) {
      errors.push(`${a.d}/${a.w}h/${a.b ? 'bytes' : 'count'}: ${e.message}`);
    }
  }
  const res = { at: nowS(), ok: false, errors: errors.slice(0, 4) };
  await setMeta(env, 'last_pull', res);
  return res;
}

async function storeStreamRows(env, rows) {
  if (!rows.length) return 0;
  const db = env.DB;
  const stmts = [];
  const hashes = new Map(); // same IP shows up in many 15-min buckets: hash it once
  for (const row of rows) {
    const d = row.dimensions || {};
    const bucket = Math.floor(Date.parse(d.datetimeFifteenMinutes) / 1000);
    if (!bucket) continue;
    let ipHash = '';
    if (d.clientIP) {
      ipHash = hashes.get(d.clientIP);
      if (ipHash === undefined) { ipHash = await hashIp(env, d.clientIP); hashes.set(d.clientIP, ipHash); }
    }
    const bytes = row.sum?.edgeResponseBytes || 0;
    const seconds = Math.round(bytes / BYTES_PER_SECOND);
    stmts.push(db.prepare(
      `INSERT INTO log (source, bucket, ip_hash, country, region, city, connections, seconds)
       VALUES ('stream', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, bucket, ip_hash, country, region, city) DO UPDATE SET
         connections = excluded.connections, seconds = excluded.seconds
       WHERE log.connections != excluded.connections OR log.seconds != excluded.seconds`
    ).bind(bucket, ipHash, String(d.clientCountryName || ''), String(d.clientRegionName || ''), String(d.clientCity || ''),
      row.count || 0, seconds));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return stmts.length;
}

// ───────────────────────────── geocoding ─────────────────────────────

async function geocodeMissing(env) {
  const db = env.DB;
  const { results } = await db.prepare(
    `SELECT DISTINCT country, region, city FROM log WHERE lat IS NULL AND city != '' LIMIT 15`
  ).all();
  for (const r of results || []) {
    const k = cityKey(r.country, r.region, r.city);
    let c = await db.prepare('SELECT lat, lon, tried FROM cities WHERE k = ?').bind(k).first();
    if (!c) {
      let lat = null, lon = null;
      try {
        const qs = new URLSearchParams({ name: r.city, count: '10', language: 'en', format: 'json' });
        const resp = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${qs}`);
        const j = await resp.json();
        const list = (j.results || []).filter(x => !r.country || (x.country_code || '').toUpperCase() === r.country.toUpperCase());
        const reg = (r.region || '').toLowerCase();
        const best = list.find(x => reg && (x.admin1 || '').toLowerCase() === reg) || list[0];
        if (best) { lat = best.latitude; lon = best.longitude; }
      } catch {}
      await db.prepare('INSERT OR REPLACE INTO cities (k, lat, lon, tried) VALUES (?, ?, ?, 1)').bind(k, lat, lon).run();
      c = { lat, lon };
    }
    if (c.lat != null) {
      await db.prepare('UPDATE log SET lat = ?, lon = ? WHERE lat IS NULL AND lower(country) = ? AND lower(region) = ? AND lower(city) = ?')
        .bind(c.lat, c.lon, r.country.toLowerCase(), r.region.toLowerCase(), r.city.toLowerCase()).run();
    } else {
      // no match: mark with NaN-safe sentinel so we stop retrying this city
      await db.prepare('UPDATE log SET lat = 999, lon = 999 WHERE lat IS NULL AND lower(country) = ? AND lower(region) = ? AND lower(city) = ?')
        .bind(r.country.toLowerCase(), r.region.toLowerCase(), r.city.toLowerCase()).run();
    }
  }
}

const STALE_STREAMS = `WITH st AS (
    SELECT sid, first_seen, LEAD(first_seen) OVER (PARTITION BY ip_hash, device ORDER BY first_seen) AS nxt
      FROM live WHERE page = 'stream')`;

async function runCron(env) {
  const now = nowS();
  await env.DB.batch([
    // keep only the newest stream connection per listener; earlier ones ended when the next began
    env.DB.prepare(`${STALE_STREAMS}
      UPDATE log SET seconds = MAX(seconds, (SELECT nxt - st.first_seen FROM st WHERE st.sid = log.sid))
       WHERE sid IN (SELECT sid FROM st WHERE nxt IS NOT NULL)`),
    env.DB.prepare(`DELETE FROM live WHERE sid IN (${STALE_STREAMS} SELECT sid FROM st WHERE nxt IS NOT NULL)`),
    env.DB.prepare('DELETE FROM live WHERE last_seen < ?').bind(now - 3600),
    env.DB.prepare("DELETE FROM live WHERE page = 'stream' AND first_seen < ?").bind(now - STREAM_STUCK_S),
    env.DB.prepare('DELETE FROM log WHERE bucket < ?').bind(now - LOG_RETENTION_DAYS * 86400),
    env.DB.prepare('DELETE FROM admin_ips WHERE last_seen < ?').bind(now - 60 * 86400),
  ]);
  if (env.USE_GRAPHQL === '1') await pullStreamAnalytics(env);
  await geocodeMissing(env).catch(() => {});
}


