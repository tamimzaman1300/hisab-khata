// Keeps the app itself available offline. Data (/api) is handled by app.js.
const NAME = "hishab-v3";
const FILES = ["/", "/app.js", "/style.css", "/manifest.webmanifest", "/icon-192.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(NAME).then((c) => c.put(url.pathname, copy))); }
      return r;
    }).catch(() => caches.match(url.pathname)));
});
