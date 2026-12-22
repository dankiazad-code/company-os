'use strict';
// Hält die App ohne Internet startbereit und zeigt Push-Nachrichten. Firmendaten (/api/…) werden hier nie gespeichert.
const CACHE = 'cos-app-2';
const SHELL = ['/app/', '/app/app.css', '/app/app.js', '/app/route.js', '/app/extras.js', '/app/codes.js', '/app/voice.js', '/app/store.js', '/app/scan.js', '/app/manifest.webmanifest', '/app/icon-192.png', '/app/vendor/zxing_reader.js', '/app/vendor/zxing_reader.wasm'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('cos-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// Mit Internet immer der neueste Stand; bei Funkloch oder sehr langsamem Netz die gespeicherte Fassung
async function shell(req, key) {
  const cache = await caches.open(CACHE);
  const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async r => { if (r.ok) await cache.put(key, r.clone()); return r; });
  const saved = await cache.match(key);
  if (!saved) return net;
  const slow = new Promise(ok => setTimeout(() => ok(saved), 3000));
  return Promise.race([net.then(r => (r.status >= 500 ? saved : r)).catch(() => saved), slow]);
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/app/vendor/')) e.respondWith(caches.match(u.pathname, { cacheName: CACHE }).then(r => r || fetch(e.request)));
  else if (e.request.mode === 'navigate' && u.pathname === '/app/') e.respondWith(shell(e.request, '/app/'));
  else if (SHELL.includes(u.pathname) || u.pathname === '/team.js' || u.pathname === '/team.css') e.respondWith(shell(e.request, u.pathname));
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch (_) {}
  e.waitUntil(self.registration.showNotification(d.title || 'Company OS', { body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, icon: '/app/icon-192.png', lang: 'de', data: { url: d.url || '/app/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data.url, location.origin);
  if (url.origin !== location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async cs => {
    const c = cs.find(x => new URL(x.url).pathname === '/app/');
    if (!c) return self.clients.openWindow(url.href);
    await c.focus(); c.postMessage({ open: url.hash });
  }));
});
