const CACHE_NAME = "got-games-app-v2";
const APP_SHELL = ["/offline.html", "/manifest.json", "/favicon.png", "/got-app-icon.svg", "/site-shell.css", "/site-shell.js", "/pwa.js"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    const navigationRequest = url.pathname === "/site-doctor.html"
      ? new Request(request, { cache: "no-store" })
      : request;
    event.respondWith(fetch(navigationRequest).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    }).catch(async () => (await caches.match(request)) || (await caches.match("/offline.html"))));
    return;
  }
  if (["/rest/v1/", "/auth/v1/", "/functions/v1/"].some(path => url.pathname.startsWith(path))) return;
  event.respondWith(caches.match(request).then(cached => {
    const network = fetch(request).then(response => {
      if (response.ok) caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
      return response;
    }).catch(() => cached);
    return cached || network;
  }));
});
