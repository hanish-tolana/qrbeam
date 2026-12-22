// Offline support: keeps a copy of the app so it opens without internet after the first visit.
// Bump CACHE when releasing a new version. The explainer video is never cached; its small poster image is.
const CACHE = 'qrbeam-v10';
const ASSETS = [
  './',
  'index.html',
  'glass.css',
  'styles.css',
  'fx.js',
  'app.js',
  'protocol.js',
  'qr.js',
  'geometry.js',
  'decoder-worker.js',
  'vendor/qrcode.mjs',
  'vendor/jsQR.js',
  'fonts/InterVariable-latin.woff2',
  'fonts/InterVariable-latin-ext.woff2',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'media/explainer-poster.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // 'reload' skips the HTTP cache, so a new version never stores old copies of the files (GitHub Pages caches them for 10 min).
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Serve from the cache right away and refresh the cached copy in the background.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Video streams use Range requests (206 responses can't be cached); leave the video to the network.
  // Its small poster image is kept offline like the rest of the app.
  if (request.headers.has('range') || url.pathname.endsWith('.mp4')) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: true });
      const network = fetch(request)
        .then((response) => {
          if (response.status === 200) cache.put(request, response.clone()).catch(() => {});
          return response;
        })
        .catch(() => null);
      if (cached) {
        event.waitUntil(network);
        return cached;
      }
      const fresh = await network;
      if (fresh) return fresh;
      if (request.mode === 'navigate') return (await cache.match('index.html')) || Response.error();
      return Response.error();
    }),
  );
});
