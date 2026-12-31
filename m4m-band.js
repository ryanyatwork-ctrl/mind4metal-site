/* Mind4Metal: "More about this band" panel.
   M4MBand.open(artist, song) shows years active, origin, genres, a short
   Wikipedia intro and the studio albums, looked up through /api/band
   (MusicBrainz, cached by the site's Worker). */
(function () {
  'use strict';
  var API = '/api/band';
  var memo = {};
  var modal, body, lastFocus, seq = 0;

  var css = '' +
    '.band-btn{display:inline-flex;align-items:center;gap:6px;margin:-14px 0 20px;padding:6px 11px;background:rgba(0,0,0,.42);border:1px solid var(--border2,rgba(255,255,255,.14));border-radius:4px;font-family:"Oswald",sans-serif;font-size:12px;font-weight:500;letter-spacing:.09em;text-transform:uppercase;color:var(--silver2,#bbb);cursor:pointer;transition:all .18s;}' +
    '.band-btn:hover,.band-btn:focus-visible{color:var(--fire2,#ff8800);border-color:rgba(255,85,0,.45);background:rgba(255,85,0,.08);outline:none;}' +
    '.band-btn[hidden]{display:none;}' +
    '.td-ar .ar-link{background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer;text-align:left;text-decoration:underline dotted rgba(255,136,0,.5);text-underline-offset:3px;}' +
    '.td-ar .ar-link:hover,.td-ar .ar-link:focus-visible{color:var(--fire2,#ff8800);outline:none;}' +
    '.band-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:1000;display:flex;align-items:center;justify-content:center;padding:20px;}' +
    '.band-backdrop[hidden]{display:none;}' +
    '.band-modal{position:relative;width:100%;max-width:620px;max-height:86vh;overflow:auto;background:linear-gradient(180deg,#14161b,#0a0b0e);border:1px solid rgba(255,85,0,.3);border-radius:8px;box-shadow:0 20px 60px rgba(0,0,0,.6),0 0 40px rgba(255,85,0,.08);color:var(--text,#e8e8e8);font-family:"Barlow Condensed",sans-serif;padding:26px 26px 22px;}' +
    '.band-modal::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,var(--fire,#ff5500),var(--fire2,#ff8800),transparent);}' +
    '.band-close{position:absolute;top:10px;right:12px;width:34px;height:34px;border:1px solid rgba(255,255,255,.12);border-radius:4px;background:rgba(0,0,0,.4);color:#ccc;font-size:16px;cursor:pointer;}' +
    '.band-close:hover,.band-close:focus-visible{color:#fff;border-color:rgba(255,85,0,.5);outline:none;}' +
    '.band-eyebrow{font-size:11px;font-weight:700;letter-spacing:.24em;text-transform:uppercase;color:var(--fire2,#ff8800);margin-bottom:6px;}' +
    '.band-head{display:flex;gap:16px;align-items:flex-start;margin-bottom:14px;padding-right:36px;}' +
    '.band-head img{width:86px;height:86px;object-fit:cover;border-radius:6px;border:1px solid rgba(255,85,0,.25);flex-shrink:0;background:#111;}' +
    '.band-name{font-family:"Oswald",sans-serif;font-size:30px;font-weight:700;line-height:1.05;text-transform:uppercase;color:#fff;margin:0 0 4px;}' +
    '.band-dis{font-size:14px;color:var(--text-muted,#888);letter-spacing:.04em;}' +
    '.band-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:12px 0 14px;}' +
    '.band-fact{padding:9px 11px;background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.07);border-radius:5px;}' +
    '.band-fact span{display:block;font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--text-muted,#888);margin-bottom:3px;}' +
    '.band-fact b{font-family:"Oswald",sans-serif;font-size:17px;font-weight:500;color:#fff;letter-spacing:.03em;}' +
    '.band-tags{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;}' +
    '.band-tags span{padding:3px 9px;border:1px solid rgba(255,85,0,.3);border-radius:3px;background:rgba(255,85,0,.08);font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--silver,#ddd);}' +
    '.band-bio{font-size:16px;line-height:1.5;color:var(--silver,#d6d6d6);margin:0 0 6px;}' +
    '.band-src{font-size:12px;color:var(--text-muted,#888);margin-bottom:16px;}' +
    '.band-src a,.band-links a{color:var(--fire2,#ff8800);}' +
    '.band-sec{font-size:11px;font-weight:800;letter-spacing:.2em;text-transform:uppercase;color:var(--text-muted,#888);margin:16px 0 8px;}' +
    '.band-albums{list-style:none;margin:0;padding:0;columns:2;column-gap:22px;}' +
    '.band-albums li{break-inside:avoid;display:flex;gap:10px;padding:5px 0;border-bottom:1px solid rgba(255,255,255,.05);font-size:16px;}' +
    '.band-albums .y{font-family:"Oswald",sans-serif;color:var(--fire2,#ff8800);min-width:40px;}' +
    '.band-more{font-size:13px;color:var(--text-muted,#888);margin-top:8px;}' +
    '.band-links{display:flex;flex-wrap:wrap;gap:14px;margin-top:18px;padding-top:12px;border-top:1px solid rgba(255,255,255,.07);font-size:14px;letter-spacing:.05em;}' +
    '.band-state{padding:30px 0 20px;text-align:center;font-size:17px;color:var(--silver2,#bbb);}' +
    '.band-spin{width:30px;height:30px;margin:0 auto 12px;border:3px solid rgba(255,85,0,.2);border-top-color:var(--fire2,#ff8800);border-radius:50%;animation:bandspin .8s linear infinite;}' +
    '@keyframes bandspin{to{transform:rotate(360deg);}}' +
    '@media(max-width:600px){.band-btn{margin:-14px auto 18px;}.band-backdrop{align-items:flex-end;padding:0;}.band-modal{max-height:88vh;border-radius:12px 12px 0 0;padding:22px 16px 28px;}.band-name{font-size:24px;}.band-head img{width:64px;height:64px;}.band-albums{columns:1;}}' +
    '@media(prefers-reduced-motion:reduce){.band-spin{animation:none;}}';

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function link(href, text) {
    var a = el('a', null, text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }

  function build() {
    if (modal) return;
    modal = el('div', 'band-backdrop');
    modal.hidden = true;
    var box = el('div', 'band-modal');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'bandDialogTitle');
    box.tabIndex = -1;
    var close = el('button', 'band-close', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close band info');
    close.addEventListener('click', hide);
    body = el('div');
    box.appendChild(close); box.appendChild(body);
    modal.appendChild(box);
    modal.addEventListener('click', function (e) { if (e.target === modal) hide(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !modal.hidden) hide(); });
    document.body.appendChild(modal);
  }

  function hide() {
    modal.hidden = true;
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function state(msg, spin, artist) {
    body.textContent = '';
    var eb = el('div', 'band-eyebrow', 'About the band'); eb.id = 'bandDialogTitle';
    body.appendChild(eb);
    if (artist) body.appendChild(el('div', 'band-name', artist));
    var s = el('div', 'band-state');
    if (spin) s.appendChild(el('div', 'band-spin'));
    s.appendChild(el('div', null, msg));
    body.appendChild(s);
  }

  function years(d) {
    var by = (d.begin || '').slice(0, 4), ey = (d.end || '').slice(0, 4);
    if (d.type === 'Person') {
      var out = by ? 'Born ' + by : '';
      if (ey) out += (out ? ' · ' : '') + 'Died ' + ey;
      return out;
    }
    if (!by) return '';
    if (ey) return by + ' – ' + ey;
    return d.ended ? by + ' – ?' : by + ' – present';
  }

  function fact(grid, label, value) {
    if (!value) return;
    var f = el('div', 'band-fact');
    f.appendChild(el('span', null, label));
    f.appendChild(el('b', null, value));
    grid.appendChild(f);
  }

  function albumList(list) {
    var ul = el('ul', 'band-albums');
    list.forEach(function (a) {
      var li = el('li');
      li.appendChild(el('span', 'y', a.year ? String(a.year) : '—'));
      li.appendChild(el('span', null, a.title));
      ul.appendChild(li);
    });
    return ul;
  }

  function render(d) {
    body.textContent = '';
    var eb = el('div', 'band-eyebrow', 'About the band'); eb.id = 'bandDialogTitle';
    body.appendChild(eb);
    var head = el('div', 'band-head');
    if (d.image) {
      var img = el('img'); img.src = d.image; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.onerror = function () { img.remove(); };
      head.appendChild(img);
    }
    var ht = el('div');
    ht.appendChild(el('h3', 'band-name', d.name));
    if (d.disambiguation) ht.appendChild(el('div', 'band-dis', d.disambiguation));
    head.appendChild(ht);
    body.appendChild(head);

    var grid = el('div', 'band-facts');
    fact(grid, d.type === 'Person' ? 'Life' : 'Active', years(d));
    fact(grid, d.type === 'Person' ? 'From' : 'Formed in', d.origin);
    fact(grid, 'Studio albums', d.studio && d.studio.length ? String(d.studio.length) : '');
    if (grid.childNodes.length) body.appendChild(grid);

    if (d.genres && d.genres.length) {
      var tags = el('div', 'band-tags');
      d.genres.forEach(function (g) { tags.appendChild(el('span', null, g)); });
      body.appendChild(tags);
    }

    if (d.bio) {
      body.appendChild(el('p', 'band-bio', d.bio));
      if (d.bioUrl) {
        var src = el('div', 'band-src');
        src.appendChild(document.createTextNode('From '));
        src.appendChild(link(d.bioUrl, 'Wikipedia'));
        body.appendChild(src);
      }
    }

    if (d.studio && d.studio.length) {
      body.appendChild(el('div', 'band-sec', 'Studio albums'));
      body.appendChild(albumList(d.studio));
    }
    if (d.eps && d.eps.length) {
      body.appendChild(el('div', 'band-sec', 'EPs'));
      body.appendChild(albumList(d.eps.slice(0, 12)));
    }
    var extra = [];
    if (d.liveCount) extra.push(d.liveCount + ' live album' + (d.liveCount > 1 ? 's' : ''));
    if (d.compCount) extra.push(d.compCount + ' compilation' + (d.compCount > 1 ? 's' : ''));
    if (extra.length) body.appendChild(el('div', 'band-more', 'Plus ' + extra.join(' and ') + '.'));
    if (!(d.studio && d.studio.length) && !(d.eps && d.eps.length)) {
      body.appendChild(el('div', 'band-more', 'No albums listed for this artist yet.'));
    }

    var links = el('div', 'band-links');
    if (d.name) {
      var amz = link('https://www.amazon.com/s?k=' + encodeURIComponent(d.name + ' vinyl cd') + '&i=popular&tag=mind4metal-20', 'Vinyl & CDs on Amazon (ad)');
      amz.rel = 'sponsored noopener noreferrer';
      links.appendChild(amz);
    }
    if (d.site) links.appendChild(link(d.site, 'Official site'));
    if (d.mbUrl) links.appendChild(link(d.mbUrl, 'Full discography on MusicBrainz'));
    if (links.childNodes.length) body.appendChild(links);
  }

  function key(artist) { return String(artist || '').trim().toLowerCase(); }

  function open(artist, song) {
    artist = String(artist || '').trim();
    if (!artist) return;
    build();
    lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    modal.firstChild.focus();
    try { if (window.posthog && posthog.capture) posthog.capture('band_info_open', { artist: artist }); } catch (e) {}

    var k = key(artist);
    var id = ++seq;
    if (memo[k]) { render(memo[k]); return; }
    state('Digging through the archives…', true, artist);
    var url = API + '?name=' + encodeURIComponent(artist) + (song ? '&song=' + encodeURIComponent(song) : '');
    function get(tries) {
      return fetch(url).then(function (r) {
        return r.json().catch(function () { return { ok: false }; }).then(function (j) { j._status = r.status; return j; });
      }).then(function (j) {
        // The music database allows one lookup a second; if it was busy, wait and try once more.
        if (j && !j.ok && tries > 0 && id === seq) {
          return new Promise(function (res) { setTimeout(res, 2500); }).then(function () { return get(tries - 1); });
        }
        return j;
      });
    }
    get(1).then(function (j) {
      if (j && j.ok && j.found) memo[k] = j;
      if (id !== seq) return; // a newer band was opened meanwhile
      if (j && j.ok && j.found) render(j);
      else if (j && j.ok) state('We couldn’t find this band in our music database yet.', false, artist);
      else state('The music database is busy right now. Try again in a moment.', false, artist);
    }).catch(function () {
      if (id !== seq) return;
      state('Couldn’t load band info. Check your connection and try again.', false, artist);
    });
  }

  var style = el('style'); style.textContent = css; document.head.appendChild(style);
  window.M4MBand = { open: open };
})();
