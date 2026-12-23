// Offline support: keeps a copy of the app so it opens without internet.
// Written by scripts/offline.mjs from the files the pages load. Run it after changing the app.
const VERSION = 'heliogram-v2.0.0-d54b2fea';
const SHELL = [
  './',
  'app.js',
  'codes.js',
  'decoder-worker.js',
  'fonts/InterVariable-latin-ext.woff2',
  'fonts/InterVariable-latin.woff2',
  'fx.js',
  'geometry.js',
  'glass.css',
  'guide.js',
  'guides/send-files-without-internet.html',
  'guides/wifi-qr-code.html',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'index.html',
  'maker.js',
  'manifest.webmanifest',
  'media/explainer-poster.jpg',
  'media/explainer.vtt',
  'protocol.js',
  'qr.js',
  'styles.css',
  'suite.css',
  'suite.js',
  'theme.js',
  'vendor/jsQR.js',
  'vendor/qrcode.mjs',
];
// ---- end of the generated part

const APP = VERSION.slice(0, VERSION.indexOf('-v') + 2);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      // cache: 'reload' skips the HTTP cache, so a new version never stores files from the old one.
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Only this app's old copies: the other apps live on the same address and share this storage.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(APP) && k !== VERSION && !k.endsWith('inbox')).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Answers from the saved copy, all from one version, so old and new files never mix. A new version
// arrives as a new sw.js, which the browser looks for each time the app opens.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Files sent here from the phone's Share menu: put aside for the page, which picks them up when it opens.
  if (request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(
      (async () => {
        const inbox = await caches.open(`${APP}inbox`);
        try {
          const form = await request.formData();
          let n = 0;
          for (const file of form.getAll('files')) {
            if (typeof file === 'string') continue;
            await inbox.put(`shared/${Date.now()}-${n}`, new Response(file, { headers: { 'content-type': file.type || 'application/octet-stream', 'x-name': encodeURIComponent(file.name) } }));
            n += 1;
          }
        } catch {
          /* nothing usable arrived: just open the app */
        }
        return Response.redirect('./?shared', 303);
      })(),
    );
    return;
  }
  // The video is large and streamed in ranges, so it always comes from the network.
  if (request.method !== 'GET' || request.headers.has('range') || url.pathname.endsWith('.mp4')) return;
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const saved = await cache.match(request, { ignoreSearch: true });
      if (saved) return saved;
      try {
        return await fetch(request);
      } catch {
        return (request.mode === 'navigate' && (await cache.match('index.html'))) || Response.error();
      }
    }),
  );
});
