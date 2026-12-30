const CACHE_NAME = 'cascade-mountain-weather-v110';
// Pages people have opened, so a forecast read at home still opens with no signal. Kept across versions.
const PAGES = 'cmw-pages';
const MAX_PAGES = 40;
const SLOW_MS = 4000;
const MAX_FILES = 250;   // scripts, data and images saved while browsing
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/style.css',
  '/posts/post-style.css',
  '/assets/header.js',
  '/assets/images/favicon-48.png',
  '/about.html',
  '/model-tools.html'
];

// Install event - cache core assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch((err) => {
        console.warn('Cache addAll failed for some assets:', err);
      });
    })
  );
  self.skipWaiting();
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) => Promise.all(
      names.filter((n) => n !== CACHE_NAME && n !== PAGES).map((n) => caches.delete(n))
    ))
  );
  self.clients.claim();
});

// Save a copy, newest last, and drop the oldest past the limit
async function save(name, request, response, limit) {
  const cache = await caches.open(name);
  await cache.delete(request);
  await cache.put(request, response);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - limit)).map((k) => cache.delete(k)));
}

function offlinePage() {
  return new Response(
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline</title></head>' +
    '<body style="font-family:sans-serif;margin:2rem"><h1>Offline</h1><p>This page has not been saved on this device. Pages you have opened before still work without a connection, but their data may be old.</p>' +
    '<p><a href="/">Go to the home page</a></p></body></html>',
    { headers: { 'Content-Type': 'text/html' } }
  );
}

// Mark a saved page as saved, with its date, so nobody reads an old forecast as the current one
async function labelled(saved) {
  const made = new Date(saved.headers.get('date') || NaN);
  const when = isNaN(made) ? '' : ' from ' + made.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const note = '<div id="saved-notice" role="status" style="position:relative;z-index:10000;background:#f59e0b;color:#111;padding:0.75rem 1rem;text-align:center;font-weight:600">' +
    'Saved copy' + when + '. The connection is slow or down, so this may be out of date. <a href="" style="color:#111;text-decoration:underline">Try again</a></div>';
  // after </head>, because a comment in the head also mentions <body>
  const html = (await saved.text()).replace(/<\/head>\s*<body[^>]*>/i, (tag) => tag + note);
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

// A page: the network first. If it has not answered after SLOW_MS (one bar of signal), show the saved copy, labelled;
// the live page keeps loading behind it and is saved for the next visit. Data files never take this shortcut.
async function page(request, live) {
  const saved = await caches.match(request, { cacheName: PAGES, ignoreSearch: true }) || await caches.match(request);
  if (!saved) return live.catch(() => offlinePage());
  const first = await Promise.race([live.catch(() => null), new Promise((resolve) => setTimeout(resolve, SLOW_MS, null))]);
  return first || labelled(saved);
}

// Fetch event - always the network first; a saved copy is used only when the network fails (or, for a page, is very slow)
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.hostname.includes('buymeacoffee.com') || url.hostname.includes('googletagmanager.com')) return;

  const isPage = request.mode === 'navigate' && url.origin === self.location.origin;
  let saving;
  const live = fetch(request).then((response) => {
    if (response.status === 200) saving = save(isPage ? PAGES : CACHE_NAME, request, response.clone(), isPage ? MAX_PAGES : MAX_FILES);
    return response;
  });
  event.waitUntil(live.then(() => saving).catch(() => {}));
  event.respondWith(isPage ? page(request, live) : live.catch(async () => (await caches.match(request)) || Response.error()));
});
