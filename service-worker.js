const CACHE_NAME = 'cascade-mountain-weather-v100';
// Pages people have opened, so a forecast read at home still opens with no signal. Kept across versions.
const PAGES = 'cmw-pages';
const MAX_PAGES = 40;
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

async function offlinePage(request) {
  const saved = await caches.match(request, { cacheName: PAGES, ignoreSearch: true }) || await caches.match(request);
  return saved || new Response(
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline</title></head>' +
    '<body style="font-family:sans-serif;margin:2rem"><h1>Offline</h1><p>This page has not been saved on this device. Pages you have opened before still work without a connection, but their data may be old.</p>' +
    '<p><a href="/">Go to the home page</a></p></body></html>',
    { headers: { 'Content-Type': 'text/html' } }
  );
}

// Fetch event - always the network first; a saved copy is used only when the network fails
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.hostname.includes('buymeacoffee.com') || url.hostname.includes('googletagmanager.com')) return;

  const isPage = request.mode === 'navigate' && url.origin === self.location.origin;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.status === 200) {
          const copy = response.clone();
          event.waitUntil(save(isPage ? PAGES : CACHE_NAME, request, copy, isPage ? MAX_PAGES : MAX_FILES).catch(() => {}));
        }
        return response;
      })
      .catch(async () => isPage ? offlinePage(request) : (await caches.match(request)) || Response.error())
  );
});
