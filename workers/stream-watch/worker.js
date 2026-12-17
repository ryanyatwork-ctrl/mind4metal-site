// mind4metal-stream-watch — tells Ryan on Telegram when Mind4Metal Radio goes offline, and when it's back.
//
// Cron every 2 min (see wrangler.toml). Each run reads Icecast's small status file instead of
// downloading audio: the old check pulled 96 KB of MP3 through JavaScript every minute, which
// kept tripping the free-plan CPU limit (10 ms per run).
//
// "Up" means: Icecast answers through the tunnel AND a source is connected to /stream.mp3.
// GET on the Worker returns the current state as JSON.

const STATUS_URL = 'https://radio.mind4metal.com/status-json.xsl';
const STREAM_URL = 'https://radio.mind4metal.com/stream.mp3';
const MOUNT = '/stream.mp3';
const SITE_URL = 'https://mind4metal.com';
const CHECK_EVERY_MIN = 2;
const FAILS_TO_ALERT = 2;           // 2 failed checks in a row (~4 min) before alerting
const OKS_TO_RECOVER = 2;
const REMINDER_MS = 2 * 60 * 60 * 1000;
const TIMEOUT_MS = 15000;
const UA = 'Mind4Metal-StreamWatch/2.0';

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env));
  },
  async fetch(request, env) {
    const s = await loadState(env);
    const body = {
      station: 'Mind4Metal Radio',
      stream: STREAM_URL,
      status: s.status,
      last_check: s.last_check ? new Date(s.last_check).toISOString() : null,
      last_detail: s.last_detail,
      down_since: s.down_since ? new Date(s.down_since).toISOString() : null,
      telegram_linked: Boolean(env.TELEGRAM_CHAT_ID || s.chat_id),
      telegram_token_set: Boolean(env.TELEGRAM_BOT_TOKEN),
    };
    return new Response(JSON.stringify(body, null, 2), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  },
};

// One small request: is Icecast reachable, and is something broadcasting to /stream.mp3?
async function checkStream() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(STATUS_URL, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'cache-control': 'no-cache' },
      cf: { cacheTtl: 0 },
    });
    if (!res.ok) return { ok: false, detail: explainStatus(res.status) };
    let data;
    try { data = await res.json(); }
    catch { return { ok: false, detail: "Icecast status page didn't return valid JSON" }; }
    let src = data?.icestats?.source;
    if (!src) return { ok: false, detail: 'Icecast is up but nothing is broadcasting (no source connected)' };
    if (!Array.isArray(src)) src = [src];
    const mount = src.find(m => String(m.listenurl || '').includes(MOUNT));
    if (!mount) return { ok: false, detail: `Icecast is up but nothing is broadcasting to ${MOUNT} (source disconnected)` };
    const title = mount.title || [mount.artist, mount.title].filter(Boolean).join(' - ') || null;
    const listeners = mount.listeners ?? null;
    return {
      ok: true,
      title,
      listeners: Number.isFinite(Number(listeners)) ? Number(listeners) : null,
      detail: `Live${listeners != null ? ` · ${listeners} listener${listeners === 1 ? '' : 's'}` : ''}`,
    };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, detail: 'Icecast status page did not answer within 15 seconds' };
    return { ok: false, detail: `Couldn't connect: ${e && e.message ? e.message : e}` };
  } finally {
    clearTimeout(timer);
  }
}

function explainStatus(code) {
  if (code === 530 || code === 1033) return `HTTP ${code}: Cloudflare Tunnel can't reach the Streaming PC (PC off, asleep, offline, or cloudflared stopped)`;
  if (code === 502 || code === 503 || code === 504) return `HTTP ${code}: tunnel is up but Icecast isn't answering`;
  return `HTTP ${code} from Icecast`;
}

async function loadState(env) {
  const row = await env.DB.prepare('SELECT * FROM state WHERE id = 1').first();
  return row || { status: 'unknown', fail_count: 0, ok_count: 0 };
}

async function saveState(env, s) {
  await env.DB.prepare(
    `INSERT INTO state (id, status, fail_count, ok_count, down_since, last_reminder, chat_id, last_check, last_detail)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, fail_count=excluded.fail_count,
       ok_count=excluded.ok_count, down_since=excluded.down_since, last_reminder=excluded.last_reminder,
       chat_id=excluded.chat_id, last_check=excluded.last_check, last_detail=excluded.last_detail`
  ).bind(
    s.status, s.fail_count, s.ok_count, s.down_since ?? null, s.last_reminder ?? null,
    s.chat_id ?? null, s.last_check, s.last_detail ?? null
  ).run();
}

// One row per check: how many people Icecast says are connected to /stream.mp3 right now,
// from any app or player (not only the website). Kept for the monthly sponsor listener report.
async function recordListeners(env, ts, listeners) {
  if (listeners == null) return;
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO listener_counts (ts, listeners) VALUES (?, ?)').bind(Math.floor(ts / 1000), listeners),
      env.DB.prepare('DELETE FROM listener_counts WHERE ts < ?').bind(Math.floor(ts / 1000) - 400 * 86400),
    ]);
  } catch {}
}

async function logEvent(env, kind, detail) {
  try {
    await env.DB.prepare('INSERT INTO events (ts, kind, detail) VALUES (?, ?, ?)').bind(Date.now(), kind, detail).run();
  } catch {}
}

async function sendTelegram(env, chatId, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function discoverChat(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates?limit=20`);
    if (!res.ok) return null;
    const data = await res.json();
    const updates = (data.result || []).filter(u => u.message?.chat?.type === 'private');
    if (!updates.length) return null;
    return String(updates[updates.length - 1].message.chat.id);
  } catch {
    return null;
  }
}

function since(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

async function run(env) {
  const now = Date.now();
  const s = await loadState(env);
  const result = await checkStream();
  if (result.ok) await recordListeners(env, now, result.listeners);

  let chatId = env.TELEGRAM_CHAT_ID || s.chat_id || null;
  let justLinked = false;
  if (!chatId && env.TELEGRAM_BOT_TOKEN) {
    chatId = await discoverChat(env);
    if (chatId) { s.chat_id = chatId; justLinked = true; }
  }

  if (result.ok) {
    s.ok_count = (s.ok_count || 0) + 1;
    s.fail_count = 0;
    if (s.status === 'down') {
      if (s.ok_count >= OKS_TO_RECOVER) {
        const lines = [
          '✅ Mind4Metal Radio is BACK ONLINE',
          s.down_since ? `Down for about ${since(now - s.down_since)}.` : null,
          result.title ? `Now playing: ${result.title}` : null,
          SITE_URL,
        ].filter(Boolean);
        if (await sendTelegram(env, chatId, lines.join('\n'))) {
          await logEvent(env, 'up', s.down_since ? `down ${since(now - s.down_since)}` : '');
          s.status = 'up';
          s.down_since = null;
          s.last_reminder = null;
        }
      }
    } else {
      s.status = 'up';
      s.down_since = null;
    }
  } else {
    s.fail_count = (s.fail_count || 0) + 1;
    s.ok_count = 0;
    if (s.fail_count === 1 || !s.down_since) s.down_since = now;
    if (s.status !== 'down' && s.fail_count >= FAILS_TO_ALERT) {
      const text = [
        '\u{1F534} Mind4Metal Radio is OFFLINE',
        result.detail,
        `Failing since ${new Date(s.down_since).toUTCString()} (${FAILS_TO_ALERT} checks in a row).`,
        "I'll tell you when it's back.",
      ].join('\n');
      if (await sendTelegram(env, chatId, text)) {
        await logEvent(env, 'down', result.detail);
        s.status = 'down';
        s.last_reminder = now;
      }
    } else if (s.status === 'down' && s.last_reminder && now - s.last_reminder >= REMINDER_MS) {
      const text = `\u{1F534} Mind4Metal Radio is still offline (about ${since(now - s.down_since)}).\n${result.detail}`;
      if (await sendTelegram(env, chatId, text)) s.last_reminder = now;
    }
  }

  if (justLinked) {
    const text = [
      '\u{1F44B} Mind4Metal Stream Watch is connected.',
      `I check the stream every ${CHECK_EVERY_MIN} minutes and will message you here if it goes offline, and again when it's back.`,
      '',
      result.ok ? 'Right now: ✅ LIVE' : 'Right now: \u{1F534} not streaming',
      result.detail,
      result.title ? `Now playing: ${result.title}` : null,
    ].filter(l => l !== null).join('\n');
    await sendTelegram(env, chatId, text);
    await logEvent(env, 'linked', result.ok ? 'live' : result.detail);
  }

  s.last_check = now;
  s.last_detail = result.detail;
  await saveState(env, s);
}
