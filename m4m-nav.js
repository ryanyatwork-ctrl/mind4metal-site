/* Mind4Metal shared subpage header polish & responsive mobile drawer */
(function () {
  'use strict';

  var css = [
    'nav{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:0 24px;height:70px;background:rgba(7,8,11,0.9);border-bottom:1px solid rgba(255,85,0,0.22);box-shadow:0 6px 24px rgba(0,0,0,0.75);position:-webkit-sticky;position:sticky;top:0;z-index:100;-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);}',
    '.nav-logo{display:flex;align-items:center;gap:11px;text-decoration:none;flex-shrink:0;}',
    '.nav-logo img{width:40px;height:40px;border-radius:50%;filter:drop-shadow(0 0 10px rgba(255,85,0,0.45));}',
    '.nav-logo-text{font-family:"Oswald",sans-serif;font-size:16px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#fff;white-space:nowrap;}',
    '.nav-links{display:flex;align-items:center;gap:4px;}',
    '.nav-links a{padding:7px 11px;border-radius:5px;background:transparent;border:1px solid transparent;font-family:"Oswald",sans-serif;font-size:13px;font-weight:500;letter-spacing:.09em;text-transform:uppercase;color:var(--silver2,#939eab);text-decoration:none;transition:all .18s;white-space:nowrap;}',
    '.nav-links a:hover,.nav-links a.active{color:#fff;border-color:rgba(255,85,0,0.32);background:rgba(255,85,0,0.12);}',
    '.nav-links a.nav-live{background:linear-gradient(135deg,#ff5500,#ff8800);border-color:rgba(255,136,0,0.6);color:#fff;margin-right:4px;box-shadow:0 2px 12px rgba(255,85,0,0.26);}',
    '.nav-links a.nav-live:hover{box-shadow:0 4px 18px rgba(255,85,0,0.45);transform:translateY(-1px);}',
    '.m4m-burger{display:none;width:40px;height:40px;border-radius:6px;background:rgba(255,85,0,.1);border:1px solid rgba(255,85,0,.32);cursor:pointer;flex-direction:column;align-items:center;justify-content:center;gap:5px;flex-shrink:0;transition:all .2s;}',
    '.m4m-burger:hover{background:rgba(255,85,0,.2);border-color:rgba(255,85,0,.6);}',
    '.m4m-burger span{display:block;width:18px;height:2px;background:#ff8800;border-radius:1px;transition:all .28s;}',
    '.m4m-burger.open span:nth-child(1){transform:translateY(7px) rotate(45deg);}',
    '.m4m-burger.open span:nth-child(2){opacity:0;}',
    '.m4m-burger.open span:nth-child(3){transform:translateY(-7px) rotate(-45deg);}',
    '.m4m-overlay{position:fixed;inset:0;background:rgba(0,0,0,.76);z-index:220;opacity:0;pointer-events:none;transition:opacity .25s;-webkit-backdrop-filter:blur(5px);backdrop-filter:blur(5px);}',
    '.m4m-overlay.open{opacity:1;pointer-events:all;}',
    '.m4m-drawer{position:fixed;top:0;right:0;bottom:0;width:min(340px,100vw);background:linear-gradient(180deg,#11141c,#090b0f);border-left:1px solid rgba(255,85,0,.25);box-shadow:-12px 0 44px rgba(0,0,0,.9);z-index:221;transform:translateX(100%);transition:transform .3s cubic-bezier(.4,0,.2,1);overflow-y:auto;padding:22px 20px 32px;}',
    '.m4m-drawer.open{transform:translateX(0);}',
    '.m4m-drawer-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid rgba(255,85,0,.2);}',
    '.m4m-drawer-brand{display:flex;align-items:center;gap:10px;font-family:"Oswald",sans-serif;font-size:17px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#fff;}',
    '.m4m-drawer-brand img{width:28px;height:28px;border-radius:50%;}',
    '.m4m-drawer-close{width:36px;height:36px;border-radius:5px;background:rgba(255,85,0,.12);border:1px solid rgba(255,85,0,.28);color:#ff8800;font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center;}',
    '.m4m-drawer-links{display:flex;flex-direction:column;gap:6px;}',
    '.m4m-drawer-links a{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:6px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.06);font-family:"Oswald",sans-serif;font-size:16px;font-weight:500;letter-spacing:.07em;text-transform:uppercase;color:#d2d9e4;text-decoration:none;transition:all .18s;}',
    '.m4m-drawer-links a:hover,.m4m-drawer-links a.active{color:#ff8800;background:rgba(255,85,0,.1);border-color:rgba(255,85,0,.3);}',
    '.m4m-drawer-links a.cta-live{background:linear-gradient(135deg,#ff5500,#ff8800);border-color:rgba(255,136,0,.6);color:#fff;margin-bottom:6px;}',
    '.m4m-mobile-right{display:none;align-items:center;gap:8px;flex-shrink:0;}',
    '.m4m-mobile-live{padding:6px 11px;border-radius:5px;background:linear-gradient(135deg,#ff5500,#ff8800);color:#fff;font-family:"Oswald",sans-serif;font-size:12px;font-weight:600;letter-spacing:.09em;text-transform:uppercase;text-decoration:none;white-space:nowrap;}',
    '@media(max-width:780px){nav{padding:0 14px;height:64px;}.nav-logo img{width:36px;height:36px;}.nav-logo-text{display:block!important;font-size:14px;}.nav-links{display:none!important;}.m4m-mobile-right{display:flex;}.m4m-burger{display:flex;}}'
  ].join('\n');

  var style = document.createElement('style');
  style.id = 'm4m-shared-nav-css';
  style.textContent = css;
  document.head.appendChild(style);

  function init() {
    var nav = document.querySelector('nav');
    if (!nav || nav.dataset.m4mNavReady) return;
    nav.dataset.m4mNavReady = '1';

    var linksWrap = nav.querySelector('.nav-links');
    if (linksWrap) {
      var first = linksWrap.querySelector('a[href$="index.html"]');
      if (first) first.classList.add('nav-live');
    }

    var right = document.createElement('div');
    right.className = 'm4m-mobile-right';

    var liveBtn = document.createElement('a');
    liveBtn.className = 'm4m-mobile-live';
    liveBtn.href = '/index.html';
    liveBtn.innerHTML = '&#x25B6; Listen';

    var burger = document.createElement('button');
    burger.type = 'button';
    burger.className = 'm4m-burger';
    burger.setAttribute('aria-label', 'Open navigation menu');
    burger.setAttribute('aria-expanded', 'false');
    burger.innerHTML = '<span></span><span></span><span></span>';

    right.appendChild(liveBtn);
    right.appendChild(burger);
    nav.appendChild(right);

    var overlay = document.createElement('div');
    overlay.className = 'm4m-overlay';

    var drawer = document.createElement('aside');
    drawer.className = 'm4m-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-label', 'Navigation menu');
    drawer.setAttribute('aria-hidden', 'true');

    var p = location.pathname;
    var items = [
      { href: '/index.html', label: 'Listen Live', cls: 'cta-live' },
      { href: '/index.html#schedule', label: 'Schedule & Blocks' },
      { href: '/releases.html', label: 'New Releases', match: '/releases' },
      { href: '/gear.html', label: 'Metal Gear Picks', match: '/gear' },
      { href: '/community.html', label: 'Community & Guestbook', match: '/community' },
      { href: '/blog.html', label: 'Blog', match: '/blog' },
      { href: '/shop.html', label: 'Merch Shop', match: '/shop' },
      { href: '/sponsors.html', label: 'Labels & Sponsors', match: '/sponsors' },
      { href: '/support.html', label: 'Support the Station', match: '/support' },
      { href: '/miniplayer.html', label: 'Pop-Out Mini Player', target: 'mind4metal_mini' }
    ];

    drawer.innerHTML =
      '<div class="m4m-drawer-head">' +
        '<div class="m4m-drawer-brand"><img src="/optimized/Mind4Metal_Dragon-256.webp?v=2" alt="" width="28" height="28">Mind4Metal</div>' +
        '<button type="button" class="m4m-drawer-close" aria-label="Close navigation menu">&#x2715;</button>' +
      '</div>' +
      '<div class="m4m-drawer-links">' +
        items.map(function (it) {
          var active = it.match && p.indexOf(it.match) === 0 ? ' active' : '';
          var cls = (it.cls || '') + active;
          var tgt = it.target ? ' target="' + it.target + '"' : '';
          return '<a href="' + it.href + '"' + (cls ? ' class="' + cls.trim() + '"' : '') + tgt + '><span>' + it.label + '</span><span>&rarr;</span></a>';
        }).join('') +
      '</div>';

    document.body.appendChild(overlay);
    document.body.appendChild(drawer);

    var closeBtn = drawer.querySelector('.m4m-drawer-close');
    function open() {
      burger.classList.add('open');
      burger.setAttribute('aria-expanded', 'true');
      overlay.classList.add('open');
      drawer.classList.add('open');
      drawer.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
    }
    function close() {
      burger.classList.remove('open');
      burger.setAttribute('aria-expanded', 'false');
      overlay.classList.remove('open');
      drawer.classList.remove('open');
      drawer.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }
    burger.addEventListener('click', function () { drawer.classList.contains('open') ? close() : open(); });
    overlay.addEventListener('click', close);
    closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drawer.classList.contains('open')) close(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
