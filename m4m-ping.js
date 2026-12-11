// Mind4Metal listener heartbeat.
// While the site's player is playing, tells /api/listeners/ping once a minute so the
// private admin map can show where website listeners are, and which site sent them.
// No personal data is sent;
// the server only sees the usual request (country and city come from Cloudflare).
(function () {
  var audio = document.getElementById('audio');
  if (!audio || !window.fetch) return;
  var URL_PING = '/api/listeners/ping';
  var page = /mini/.test(location.pathname) ? 'mini' : 'home';
  var sid = null, timer = null;
  // The site that sent this visitor, host name only (for example google.com), or '' if they came straight here.
  var ref = '';
  try { var h = document.referrer ? new URL(document.referrer).hostname : ''; if (h && !/(^|\.)mind4metal\.com$/i.test(h)) ref = h; } catch (e) {}

  function newSid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  function send(stop) {
    if (!sid) return;
    var body = JSON.stringify({ sid: sid, page: page, stop: !!stop, ref: ref });
    try {
      if (stop && navigator.sendBeacon) { navigator.sendBeacon(URL_PING, body); return; }
      fetch(URL_PING, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(function () {});
    } catch (e) {}
  }
  function start() {
    if (timer) return;
    if (!sid) sid = newSid();
    send(false);
    timer = setInterval(function () { send(false); }, 60000);
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    if (sid) { send(true); sid = null; }
  }
  audio.addEventListener('playing', start);
  audio.addEventListener('pause', stop);
  audio.addEventListener('ended', stop);
  audio.addEventListener('emptied', stop);
  window.addEventListener('pagehide', stop);
  if (!audio.paused && audio.readyState > 2) start();
})();
