// mind4metal-requests: song request form and community email signup -> email to the station inbox.
// Routes: mind4metal.com/api/request* and mind4metal.com/api/signup*  (and www.)
// Binding: D1 "DB" (mind4metal-recent-tracks, table signups) keeps the signup list.
// Binding: send_email "REQUESTS" (destination mind4metal@hotmail.com, a verified
// Email Routing destination, so sends are free and need no Email Sending setup).
// Route /api/notify-guestbook*: the community page posts each guestbook entry here so the
// station gets an email (replaces the old Formspree notification).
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

    const path = new URL(request.url).pathname;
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
