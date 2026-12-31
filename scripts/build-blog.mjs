#!/usr/bin/env node
// Mind4Metal blog builder. No dependencies, Node 18+.
//
// Writes: blog.html (index), blog/<slug>.html (one page per post), feed.xml (RSS), sitemap.xml.
// Source: blog/posts.json (titles, dates, categories, images) + blog/src/<slug>.html (post body).
//
// ADD A POST
//   1. Write the body as plain HTML in blog/src/<your-slug>.html
//   2. Add an entry to "posts" in blog/posts.json with "status": "draft"
//   3. Preview drafts:  node scripts/build-blog.mjs --preview   (then open blog.html locally)
//   4. Publish: change "status" to "published", then run  node scripts/build-blog.mjs
//      and commit. A normal build leaves drafts out of the index, RSS feed and sitemap,
//      and does not write their pages.
//
// Run from the repo root:  node scripts/build-blog.mjs

import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = process.argv.includes('--preview');

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtDate = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const rfc822 = iso => new Date(iso + 'T12:00:00Z').toUTCString();
const isLogo = img => /Dragon|Banner/i.test(img);
const isWide = img => /\/images\/blog\//i.test(img);

const data = JSON.parse(await readFile(path.join(ROOT, 'blog/posts.json'), 'utf8'));
const SITE = data.site.replace(/\/$/, '');
const catById = Object.fromEntries(data.categories.map(c => [c.id, c]));

const all = data.posts.slice().sort((a, b) => b.date.localeCompare(a.date));
const posts = all.filter(p => p.status === 'published' || (PREVIEW && p.status === 'draft'));
for (const p of posts) {
  if (!catById[p.category]) throw new Error(`Unknown category "${p.category}" in ${p.slug}`);
  const src = path.join(ROOT, 'blog/src', p.slug + '.html');
  if (!existsSync(src)) throw new Error(`Missing body file blog/src/${p.slug}.html`);
  p.body = (await readFile(src, 'utf8')).trim();
  if (p.status === 'published' && p.body.includes('story-pending')) throw new Error(`${p.slug} still has a story placeholder; add the story or remove the placeholder before publishing`);
  const words = p.body.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  p.minutes = Math.max(1, Math.round(words / 230));
  p.url = `/blog/${p.slug}.html`;
}

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://j.bellevillesystems.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https: data:; connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://j.bellevillesystems.com https://static.cloudflareinsights.com https://cloudflareinsights.com; worker-src 'self' blob:; base-uri 'self';";

const ANALYTICS = `<!-- Google Analytics -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-EVLV2T57J8"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag("js",new Date());gtag("config","G-EVLV2T57J8");</script>
<script>
!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host+"/static/array.full.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],Object.defineProperty(u,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e}}),Object.defineProperty(u.people,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(){return u.toString(1)+".people (stub)"}}),o="capture identify alias people.set people.set_once set_config register register_once unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
posthog.init('phc_w3P5BnZop9Bn7XZr4Tjguo2BfK6ut3JgqJKgNztR2XBR', {api_host: 'https://j.bellevillesystems.com', ui_host: 'https://us.posthog.com', defaults: '2025-05-24', person_profiles: 'identified_only'});
</script>`;

function head({ title, description, url, image, type = 'website', noindex = false, extra = '' }) {
  const img = image.startsWith('http') ? image : SITE + image;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex, nofollow">\n' : ''}<link rel="canonical" href="${SITE}${url}">
<link rel="icon" type="image/png" href="/optimized/Mind4Metal_Dragon-256.png">
<link rel="alternate" type="application/rss+xml" title="Mind4Metal Radio Blog" href="/feed.xml">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Oswald:wght@300;400;600;700&family=Barlow+Condensed:wght@300;400;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/blog/blog.css">
<!-- Open Graph / Twitter -->
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="Mind4Metal Radio">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE}${url}">
<meta property="og:image" content="${esc(img)}">
<meta name="twitter:card" content="summary_large_image">
${extra}${ANALYTICS}
</head>
<body>
<div class="bg-fixed"></div>
<div class="wrapper">
${noindex ? '<div class="draft-banner">Draft preview: not published yet</div>\n' : ''}
<nav>
  <a href="/index.html" class="nav-logo">
    <img src="/optimized/Mind4Metal_Dragon-256.webp?v=2" alt="Mind4Metal" width="40" height="40" decoding="async">
    <div class="nav-logo-text">Mind4Metal Radio</div>
  </a>
  <div class="nav-links">
    <a href="/index.html">&larr; <span>Listen </span>Live</a>
    <a href="/releases.html">Releases</a>
    <a href="/gear.html">Gear</a>
    <a href="/community.html">Community</a>
    <a href="/blog.html" class="active">Blog</a>
    <a href="/shop.html">Shop</a>
    <a href="/support.html" class="nav-support">Support</a>
  </div>
</nav>
`;
}

const FOOT = `
<footer>
  <div class="footer-left">
    <img src="/optimized/Mind4Metal_Dragon-256.webp?v=2" alt="" class="footer-logo" width="28" height="28" loading="lazy" decoding="async">
    <span>&copy; ${new Date().getUTCFullYear()} Mind4Metal Radio &middot; Coeur d'Alene, Idaho</span>
  </div>
  <div class="footer-links"><a href="/blog.html">Blog</a><a href="/feed.xml">RSS</a></div>
</footer>
</div>
<script src="/m4m-nav.js" defer></script>
</body>
</html>
`;

const catLine = p => `<div class="post-cat">${esc(catById[p.category].label)}${p.status === 'draft' ? ' <span class="badge-draft">Draft</span>' : ''}</div>`;

function card(p, featured = false) {
  return `<a class="${featured ? 'featured' : 'post-card'}" href="${p.url}" data-cat="${p.category}">
  <div class="thumb${isLogo(p.image) ? ' logo' : ''}"><img src="${p.image}" alt="${esc(p.imageAlt || '')}" loading="${featured ? 'eager' : 'lazy'}" decoding="async"></div>
  <div class="info">
    ${catLine(p)}
    <div class="post-title">${esc(p.title)}</div>
    <p class="post-excerpt">${esc(p.excerpt)}</p>
    <div class="post-date">${fmtDate(p.date)} &middot; ${p.minutes} min read</div>
  </div>
</a>`;
}

// ---------- Index ----------
const [lead, ...rest] = posts;
const chips = [`<button class="chip" data-filter="all" aria-pressed="true">All</button>`]
  .concat(data.categories.map(c => `<button class="chip" data-filter="${c.id}" aria-pressed="false">${esc(c.label)}</button>`)).join('\n  ');
const blurbs = JSON.stringify(Object.fromEntries(data.categories.map(c => [c.id, c.blurb])));

const index = head({
  title: 'Mind4Metal · Blog',
  description: 'Mind4Metal Radio Blog: band spotlights, new releases, station news and how to listen.',
  url: '/blog.html',
  image: '/optimized/Mind4Metal_Banner-og.jpg?v=2'
}) + `
<div class="page-header">
  <h1>The <span>Blog</span></h1>
  <p>Band Spotlights · New Releases · Station News</p>
  <a class="rss-link" href="/feed.xml">RSS Feed</a>
</div>

<div class="chips" role="toolbar" aria-label="Filter posts by category">
  ${chips}
</div>

<main class="main">
  <p class="cat-blurb" id="cat-blurb"></p>
  ${lead ? card(lead, true) : ''}
  <div class="grid" id="post-grid">
    ${rest.map(p => card(p)).join('\n    ')}
    <div class="empty" id="empty" hidden>Nothing here yet. Posts in this section are on the way.</div>
  </div>
</main>

<script>
(function(){
  var blurbs=${blurbs};
  var chips=[].slice.call(document.querySelectorAll('.chip'));
  var items=[].slice.call(document.querySelectorAll('[data-cat]'));
  var empty=document.getElementById('empty'), blurb=document.getElementById('cat-blurb');
  function apply(f){
    var shown=0;
    chips.forEach(function(c){c.setAttribute('aria-pressed',c.dataset.filter===f?'true':'false');});
    items.forEach(function(el){var on=f==='all'||el.dataset.cat===f;el.hidden=!on;if(on)shown++;});
    empty.hidden=shown>0; blurb.textContent=blurbs[f]||'';
  }
  chips.forEach(function(c){c.addEventListener('click',function(){
    var f=c.dataset.filter; apply(f);
    try{history.replaceState(null,'',f==='all'?location.pathname:location.pathname+'?cat='+f);}catch(e){}
  });});
  var q=new URLSearchParams(location.search).get('cat'); apply(q&&blurbs[q]?q:'all');
})();
</script>
` + FOOT;

await writeFile(path.join(ROOT, 'blog.html'), index);

// ---------- Post pages ----------
await mkdir(path.join(ROOT, 'blog'), { recursive: true });
const keep = new Set(posts.map(p => p.slug + '.html'));
for (const f of await readdir(path.join(ROOT, 'blog'))) {
  if (f.endsWith('.html') && !keep.has(f)) await unlink(path.join(ROOT, 'blog', f)); // drop unpublished/removed pages
}
for (const p of posts) {
  const draft = p.status === 'draft';
  const ld = {
    '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: p.excerpt,
    datePublished: p.date, image: SITE + p.image, mainEntityOfPage: SITE + p.url,
    author: { '@type': 'Organization', name: 'Mind4Metal Radio' },
    publisher: { '@type': 'Organization', name: 'Mind4Metal Radio', logo: { '@type': 'ImageObject', url: SITE + '/optimized/Mind4Metal_Dragon-256.png' } },
    keywords: (p.tags || []).join(', ')
  };
  const related = posts.filter(o => o.slug !== p.slug && o.category === p.category).slice(0, 3);
  const more = (related.length ? related : posts.filter(o => o.slug !== p.slug).slice(0, 3));
  const html = head({
    title: `${p.title} · Mind4Metal Blog`, description: p.excerpt, url: p.url, image: p.image, type: 'article', noindex: draft,
    extra: `<meta property="article:published_time" content="${p.date}">\n<script type="application/ld+json">${JSON.stringify(ld)}</script>\n`
  }) + `
<main class="article">
  <div class="crumbs"><a href="/blog.html">Blog</a> &rsaquo; <a href="/blog.html?cat=${p.category}">${esc(catById[p.category].label)}</a></div>
  ${catLine(p)}
  <h1>${esc(p.title)}</h1>
  <p class="lede">${esc(p.excerpt)}</p>
  <div class="post-date" style="margin:0 0 20px">${fmtDate(p.date)} &middot; ${p.minutes} min read</div>
  <div class="hero${isLogo(p.image) ? ' logo' : isWide(p.image) ? ' wide' : ''}"><img src="${p.image}" alt="${esc(p.imageAlt || '')}" decoding="async"></div>
  <div class="fire-bar"></div>
  <article class="prose">
${p.body}
  </article>
  ${(p.tags || []).length ? `<div class="tags">${p.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
  <div class="cta-row">
    <a class="cta" href="/index.html">Tune In Live &rarr;</a>
    <a class="cta ghost" href="/community.html#guestbook">Sign the Guestbook</a>
  </div>
</main>
<section class="more">
  <h2>More from the blog</h2>
  <div class="grid">
    ${more.map(o => card(o)).join('\n    ')}
  </div>
</section>
` + FOOT;
  await writeFile(path.join(ROOT, 'blog', p.slug + '.html'), html);
}

// ---------- RSS + sitemap (published posts only, even in preview) ----------
const live = all.filter(p => p.status === 'published');
for (const p of live) if (!p.body) {
  p.body = (await readFile(path.join(ROOT, 'blog/src', p.slug + '.html'), 'utf8')).trim();
  p.url = `/blog/${p.slug}.html`;
}
// Keep the GUID a post was first published with (older posts used https://www.mind4metal.com),
// so feed readers don't re-announce them; new posts get ${SITE}${p.url}.
const feedPath = path.join(ROOT, 'feed.xml');
const oldGuids = {};
if (existsSync(feedPath)) for (const [, g] of (await readFile(feedPath, 'utf8')).matchAll(/<guid[^>]*>([^<]+)<\/guid>/g))
  oldGuids[new URL(g).pathname] = g;
const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>Mind4Metal Radio Blog</title>
  <link>${SITE}/blog.html</link>
  <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
  <description>Band spotlights, new releases and station news from Mind4Metal Radio.</description>
  <language>en-us</language>
${live.map(p => `  <item>
    <title>${esc(p.title)}</title>
    <link>${SITE}${p.url}</link>
    <guid isPermaLink="true">${oldGuids[p.url] || SITE + p.url}</guid>
    <pubDate>${rfc822(p.date)}</pubDate>
    <category>${esc(catById[p.category].label)}</category>
    <description>${esc(p.excerpt)}</description>
  </item>`).join('\n')}
</channel>
</rss>
`;
await writeFile(path.join(ROOT, 'feed.xml'), rss);

const today = new Date().toISOString().slice(0, 10);
const newest = live[0]?.date || today;
// Keep every page the sitemap already lists (home, community, shop, support, seasonal pages...),
// and rebuild only the blog index line and the blog post lines.
const smPath = path.join(ROOT, 'sitemap.xml');
const existing = existsSync(smPath) ? (await readFile(smPath, 'utf8')).split('\n')
  .filter(l => l.trim().startsWith('<url>') && !l.includes('/blog.html<') && !l.includes('/blog/')) : [];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${existing.join('\n')}
  <url><loc>${SITE}/blog.html</loc><lastmod>${newest}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>
${live.map(p => `  <url><loc>${SITE}${p.url}</loc><lastmod>${p.date}</lastmod><changefreq>monthly</changefreq><priority>0.6</priority></url>`).join('\n')}
</urlset>
`;
await writeFile(path.join(ROOT, 'sitemap.xml'), sitemap);

console.log(`Built ${posts.length} post page(s)${PREVIEW ? ' (preview: drafts included)' : ''}; ${live.length} published in RSS and sitemap.`);
