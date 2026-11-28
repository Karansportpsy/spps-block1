/* SPPS Block 1 service worker: caches the app's own files so it opens offline.
   It never sees athlete records: those live in the page's local storage, not in network requests. */
const VERSION = "spps-block1-v1.1.0";
const SHELL = [
  "./", "index.html", "manifest.webmanifest", "logo.webp", "favicon.svg", "config.js", "vendor/supabase-2.119.2.js",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png",
  "fonts/poppins-latin-400-normal.woff2", "fonts/poppins-latin-500-normal.woff2",
  "fonts/poppins-latin-600-normal.woff2", "fonts/poppins-latin-700-normal.woff2"
];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))));
});
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener("message", e => { if (e.data === "skipWaiting") self.skipWaiting(); });
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    /* Pages: network first so updates arrive, cached copy when offline */
    e.respondWith(fetch(req).then(res => { const copy = res.clone(); caches.open(VERSION).then(c => c.put("index.html", copy)); return res; })
      .catch(() => caches.match("index.html")));
    return;
  }
  /* Files: cached first, then network */
  e.respondWith(caches.match(req).then(hit => hit || fetch(req)));
});
