// Mind4Metal listener log — runs on the Streaming PC every 2 minutes (Windows scheduled task).
//
// 1. Reads Icecast on this PC (localhost, nothing goes over the internet) for who is connected.
// 2. Keeps the connections in data/state.json and a daily count file data/counts-YYYY-MM.csv.
// 3. Once an hour, sends a summary to mind4metal.com/api/listeners/pc/upload (about 24 requests a day).
//
// Locations come from the free DB-IP "IP to City Lite" database (CC BY 4.0, https://db-ip.com),
// downloaded once a month to data/. Raw IPs leave this PC only inside the hourly HTTPS upload,
// where the Cloudflare Worker hashes them and never stores them.
//
// Settings: config.json next to this file ({ "icecastXml": "...", "upload": "https://..." }).
// Run by hand:  node listener-log.mjs          (one sample, uploads if an hour has passed)
//               node listener-log.mjs --upload (one sample and upload now)

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(DIR, 'data');
const STATE = path.join(DATA, 'state.json');
const KEY = path.join(DATA, 'upload-key.txt');
const LOG = path.join(DATA, 'run.log');
const UPLOAD_EVERY_S = 3600;
const KEEP_S = 3 * 86400;
const BUCKET_S = 900;

fs.mkdirSync(DATA, { recursive: true });
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const BASE = (cfg.upload || 'https://mind4metal.com/api/listeners/pc').replace(/\/+$/, '');
const now = Math.floor(Date.now() / 1000);

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  process.stdout.write(line);
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2_000_000) fs.renameSync(LOG, LOG + '.old');
    fs.appendFileSync(LOG, line);
  } catch {}
}

// ── Icecast settings, read from icecast.xml each run (the admin password never leaves this PC) ──
function icecastSettings() {
  const xml = fs.readFileSync(cfg.icecastXml, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const tag = (name, src = xml) => unxml((src.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, 'i')) || [])[1] || '');
  const sock = (xml.match(/<listen-socket>([\s\S]*?)<\/listen-socket>/i) || [])[1] || '';
  return {
    port: Number(tag('port', sock)) || 8000,
    user: tag('admin-user') || 'admin',
    pass: tag('admin-password'),
    proxyIpSet: /<x-forwarded-for>/i.test(xml),
  };
}

async function get(url, auth) {
  const headers = { 'User-Agent': 'Mind4Metal-ListenerLog' };
  if (auth) headers.Authorization = 'Basic ' + Buffer.from(auth).toString('base64');
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${url.replace(/\?.*/, '')} -> HTTP ${r.status}`);
  return r.text();
}

const unxml = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

async function readIcecast(ic) {
  const base = `http://127.0.0.1:${ic.port}`;
  const status = JSON.parse(await get(`${base}/status-json.xsl`));
  let sources = status?.icestats?.source || [];
  if (!Array.isArray(sources)) sources = [sources];
  const clients = [];
  let total = 0;
  for (const src of sources) {
    total += Number(src.listeners) || 0;
    let mount = '';
    try { mount = new URL(src.listenurl).pathname; } catch {}
    if (!mount) continue;
    const xml = await get(`${base}/admin/listclients?mount=${encodeURIComponent(mount)}`, `${ic.user}:${ic.pass}`);
    for (const m of xml.matchAll(/<listener\b[^>]*>([\s\S]*?)<\/listener>/gi)) {
      const t = name => unxml((m[1].match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i')) || [])[1]).trim();
      clients.push({ id: `${mount}#${t('ID') || t('id')}`, ip: t('IP'), ua: t('UserAgent'), connected: Number(t('Connected')) || 0 });
    }
  }
  return { total, clients };
}

// ── Locations: DB-IP City Lite, refreshed monthly ──
async function geoReader() {
  const month = d => d.toISOString().slice(0, 7);
  const file = path.join(DATA, 'dbip-city-lite.mmdb');
  const stamp = path.join(DATA, 'dbip-month.txt');
  const want = month(new Date());
  const have = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
  if (have !== want || !fs.existsSync(file)) {
    const prev = new Date(); prev.setUTCDate(1); prev.setUTCMonth(prev.getUTCMonth() - 1);
    for (const m of [want, month(prev)]) {
      try {
        const r = await fetch(`https://download.db-ip.com/free/dbip-city-lite-${m}.mmdb.gz`, { signal: AbortSignal.timeout(300000) });
        if (!r.ok) continue;
        const buf = zlib.gunzipSync(Buffer.from(await r.arrayBuffer()));
        fs.writeFileSync(file + '.tmp', buf);
        fs.renameSync(file + '.tmp', file);
        fs.writeFileSync(stamp, want);
        log(`location database updated (${m})`);
        break;
      } catch (e) { log(`location database download failed (${m}): ${e.message}`); }
    }
  }
  if (!fs.existsSync(file)) return null;
  const maxmind = (await import('maxmind')).default;
  return maxmind.open(file);
}

const isPrivate = ip => !ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fc|fd|fe80)/i.test(ip);

function locate(reader, ip) {
  if (!reader || isPrivate(ip)) return {};
  try {
    const g = reader.get(ip);
    if (!g) return {};
    return {
      country: g.country?.iso_code || '',
      region: g.subdivisions?.[0]?.names?.en || '',
      city: g.city?.names?.en || '',
      lat: g.location?.latitude ?? null,
      lon: g.location?.longitude ?? null,
    };
  } catch { return {}; }
}

// ── upload key: made here, registered once ──
async function uploadKey() {
  if (fs.existsSync(KEY)) return fs.readFileSync(KEY, 'utf8').trim();
  const key = crypto.randomBytes(32).toString('base64url');
  const r = await fetch(`${BASE}/claim`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: key }), signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`could not register upload key: ${j.error || 'HTTP ' + r.status}`);
  fs.writeFileSync(KEY, key);
  log('upload key registered with mind4metal.com');
  return key;
}

async function main() {
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { conns: {}, lastUpload: 0 };
  const ic = icecastSettings();
  const { total, clients } = await readIcecast(ic);

  for (const c of clients) {
    const start = now - c.connected;
    const old = state.conns[c.id];
    // Icecast reuses IDs after a restart; treat a different IP or a much later start as a new connection.
    const key = old && (old.ip !== c.ip || Math.abs(old.start - start) > 300) ? `${c.id}@${start}` : c.id;
    const prev = state.conns[key] || { ip: c.ip, ua: c.ua.slice(0, 200), start };
    prev.last = now;
    prev.seconds = Math.max(prev.seconds || 0, c.connected);
    state.conns[key] = prev;
  }
  for (const [k, v] of Object.entries(state.conns)) if (now - v.last > KEEP_S) delete state.conns[k];

  const csv = path.join(DATA, `counts-${new Date().toISOString().slice(0, 7)}.csv`);
  if (!fs.existsSync(csv)) fs.writeFileSync(csv, 'time_utc,listeners\n');
  fs.appendFileSync(csv, `${new Date(now * 1000).toISOString()},${total}\n`);

  const force = process.argv.includes('--upload');
  if (force || now - (state.lastUpload || 0) >= UPLOAD_EVERY_S) {
    const reader = await geoReader().catch(e => { log(`location lookup off: ${e.message}`); return null; });
    // one row per listener IP per 15-minute slot in which their connection started
    const agg = new Map();
    for (const v of Object.values(state.conns)) {
      const bucket = Math.floor(v.start / BUCKET_S) * BUCKET_S;
      const ip = isPrivate(v.ip) ? '' : v.ip;
      const k = `${bucket}|${ip}`;
      const a = agg.get(k) || { bucket, ip, ua: v.ua, connections: 0, seconds: 0, ...locate(reader, ip) };
      a.connections += 1;
      a.seconds += v.seconds || 0;
      agg.set(k, a);
    }
    const rows = [...agg.values()];
    const key = await uploadKey();
    const r = await fetch(`${BASE}/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ rows, listeners: total, geo: !!reader }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw new Error(`upload failed: HTTP ${r.status}`);
    state.lastUpload = now;
    const local = rows.filter(x => !x.ip).length;
    log(`uploaded ${rows.length} rows (${total} listening now)${local ? `, ${local} without a real address` : ''}${ic.proxyIpSet ? '' : ' [icecast.xml has no x-forwarded-for, so tunnel listeners show as local]'}`);
  }
  fs.writeFileSync(STATE + '.tmp', JSON.stringify(state));
  fs.renameSync(STATE + '.tmp', STATE);
}

main().catch(e => { log(`ERROR ${e.message}`); process.exitCode = 1; });
