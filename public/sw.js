// Groundline service worker: lets the app open and show recent data with no signal.
// Sending while offline is handled by the page's outbox (app.js), which works in every browser.
const VERSION = 'gl-v4';
const SHELL = `${VERSION}-shell`, API = 'gl-api', IMG = 'gl-img', TILES = 'gl-tiles';
const CORE = ['/', '/app.css', '/app.js', '/js/pwa.js', '/js/map.js', '/js/reports.js', '/js/tasks.js', '/js/schedule.js', '/js/translate.js', '/js/integrations.js', '/js/places.js', '/js/suppliers.js', '/js/messages.js', '/js/access.js', '/icon.svg', '/icon-192.png', '/manifest.webmanifest', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.endsWith('-shell') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'signout') e.waitUntil(Promise.all([caches.delete(API), caches.delete(IMG)]));
});

async function trim(name, max) {
  const c = await caches.open(name), keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}
// Network first, with a time limit, then the last saved copy.
async function networkFirst(req, cacheName, ms) {
  const c = await caches.open(cacheName);
  const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()).then(() => trim(cacheName, 300)); return res; });
  const timer = new Promise((r) => setTimeout(r, ms));
  const first = await Promise.race([net.catch(() => null), timer.then(() => null)]);
  if (first) return first;
  const saved = await c.match(req);
  return saved || net; // nothing saved: wait for the network and let its error through
}
async function cacheFirst(req, cacheName, max) {
  const c = await caches.open(cacheName);
  const saved = await c.match(req);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') { c.put(req, res.clone()); trim(cacheName, max); }
  return res;
}
async function staleWhileRevalidate(req, event) {
  const c = await caches.open(SHELL);
  const saved = await c.match(req, { ignoreSearch: true });
  const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; });
  if (saved) { event.waitUntil(net.catch(() => {})); return saved; }
  return net;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (url.pathname.endsWith('/live')) return; // WebSockets
    if (/^\/api\/(photos|supply-images)\/\d+$/.test(url.pathname)) return e.respondWith(cacheFirst(req, IMG, 400));
    if (url.pathname.startsWith('/api/')) {
      if (/\/(export|transcribe)/.test(url.pathname)) return;
      return e.respondWith(networkFirst(req, API, 6000));
    }
    if (req.mode === 'navigate') return e.respondWith(networkFirst(new Request('/'), SHELL, 4000));
    return e.respondWith(staleWhileRevalidate(req, e));
  }
  if (url.hostname.endsWith('tile.openstreetmap.org')) return e.respondWith(cacheFirst(req, TILES, 600));
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return e.respondWith(cacheFirst(req, `${VERSION}-fonts`, 30));
});
