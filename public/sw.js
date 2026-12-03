/* SPPS Block 1 service worker: caches the app's own files so it opens offline.
   It never sees athlete records: those live in the page's local storage, not in network requests. */
const VERSION = "spps-block1-v1.18.1";
const SHELL = [
  "./", "index.html", "app.js?v=1.18.1", "theme-init.js", "manifest.webmanifest", "logo.webp", "favicon.svg", "config.js", "vendor/supabase-2.119.2.js",
  "legal/terms.html", "legal/privacy.html", "legal/clinical-disclaimer.html", "legal/legal.css",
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
    /* Only the app itself is stored as index.html; other pages (legal) are cached under their own address */
    const path = new URL(req.url).pathname, isApp = path === "/" || path === "/index.html";
    e.respondWith(fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(isApp ? "index.html" : req, copy)); } return res; })
      .catch(() => caches.match(isApp ? "index.html" : req, { ignoreSearch: true }).then(hit => hit || caches.match("index.html"))));
    return;
  }
  /* Files: cached first, then network */
  e.respondWith(caches.match(req).then(hit => hit || fetch(req)));
});
/* Tapping a pop-up brings SPPS to the front (or opens it) and asks it to show Today or the notification centre.
   Pop-ups themselves are created by the page; this worker never reads records and receives no push messages. */
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const go = e.notification.data && e.notification.data.go === "notifs" ? "notifs" : "home";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const c = list.find(x => "focus" in x);
    if (c) { c.postMessage({ type: "alert-open", go }); return c.focus(); }
    return self.clients.openWindow("./?go=" + go);
  }));
});
