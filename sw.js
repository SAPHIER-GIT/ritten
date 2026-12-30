// Offline: alle bestanden van de app zelf in de cache; nieuw ophalen als er internet is.
const CACHE = 'ritten-10';
const FILES = ['./', 'app.css', 'js/app.js', 'js/core.js', 'js/db.js', 'js/net.js', 'js/export.js', 'manifest.webmanifest',
  'vendor/xlsx.mini.min.js', 'vendor/jspdf.umd.min.js', 'vendor/jspdf.plugin.autotable.min.js', 'fonts/open-sauce-400.woff2', 'fonts/open-sauce-500.woff2', 'fonts/open-sauce-600.woff2', 'icons/180.png', 'icons/192.png', 'icons/512.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  })());
});
