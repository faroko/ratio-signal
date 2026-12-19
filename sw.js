/* Ratio signál service worker: aplikácia funguje aj offline s poslednými dátami. */
const V = 'ratio-signal-v19';
const SHELL = ['./', 'index.html', 'config.json', 'manifest.webmanifest', 'seed/history.json', 'seed/ratio_pre1975.json', 'kanal.mjs', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-180.png', 'icons/fav-64.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin === location.origin || u.hostname === 'raw.githubusercontent.com') {
    const key = u.origin + u.pathname; // bez ?t= pre offline zálohu
    e.respondWith(fetch(r, { cache: 'no-store' }).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(key, cp)); } return res; })
      .catch(() => caches.match(key).then(m => m || caches.match(r, { ignoreSearch: true })).then(m => m || caches.match('index.html'))));
  }
});
