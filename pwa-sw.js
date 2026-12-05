const cachePrefix = "mediassist-robot-";
const cacheName = "mediassist-robot-7328b1450e0e98";
const shell = new URL('./', self.registration.scope);
const staticFiles = ["./", "./manifest.webmanifest", "./pwa-icon-180.png", "./pwa-icon-192.png", "./pwa-icon-512.png", "/FE_ROBOT_INTERFACE/_expo/static/js/web/index-f266ce5b856b54ddcbec58cc314c2f2e.js", "./pwa-register.js"].map(path => new URL(path, shell).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(staticFiles)));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== shell.origin) return;

  if (request.mode === 'navigate' && url.pathname === shell.pathname) {
    event.respondWith(fetch(request).catch(() => caches.match(shell.href)));
    return;
  }

  const asset = url.pathname.startsWith(shell.pathname + '_expo/')
    || url.pathname.startsWith(shell.pathname + 'assets/');
  if (!asset || url.search || request.headers.has('range')) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    const stored = await cache.match(request);
    if (stored) return stored;
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  }));
});
