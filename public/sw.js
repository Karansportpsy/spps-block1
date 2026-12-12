/* SPPS Block 1 service worker: caches the app's own files so it opens offline.
   It never sees athlete records: those live in the page's local storage, not in network requests. */
const VERSION = "spps-block1-v1.25.5";
const SHELL = [
  "./", "index.html", "app.js?v=1.25.5", "theme-init.js", "manifest.webmanifest", "logo.webp", "favicon.svg", "config.js", "vendor/supabase-2.119.2.js",
  "legal/terms.html", "legal/privacy.html", "legal/clinical-disclaimer.html", "legal/legal.css",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png",
  "fonts/poppins-latin-400-normal.woff2", "fonts/poppins-latin-500-normal.woff2",
  "fonts/poppins-latin-600-normal.woff2", "fonts/poppins-latin-700-normal.woff2"
];
/* The host sends index.html and the legal pages through a redirect to their clean address (/, /legal/terms).
   A browser will not open a page from a cached copy that came through a redirect, so each file is stored as a fresh copy. */
const plain = res => res.redirected ? res.blob().then(b => new Response(b, { status: res.status, statusText: res.statusText, headers: res.headers })) : res;
self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => fetch(new Request(u, { cache: "reload" })).then(res => {
    if (!res.ok) throw new Error("Could not cache " + u);
    return Promise.resolve(plain(res)).then(r => c.put(u, r));
  })))));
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
/* Reminders when SPPS is closed arrive as push messages holding only a title, a short generic line and a tag. No names, notes or
   scores exist on the server, so none can arrive here. If SPPS is open and visible it shows its own pop-up, so this stays quiet,
   except on iPhone and iPad, where every push must show something. */
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) {}
  const str = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
  const title = str(d.title, 80) || "SPPS", body = str(d.body, 160), tag = str(d.tag, 120) || "spps";
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!/iphone|ipad|ipod/i.test(self.navigator.userAgent) && list.some(c => c.visibilityState === "visible")) return;
    await self.registration.showNotification(title, { body, tag, icon: "icons/icon-192.png", data: { go: d.go === "notifs" ? "notifs" : "home" } });
  })());
});
/* Tapping a pop-up brings SPPS to the front (or opens it) and asks it to show Today or the notification centre.
   Pop-ups made by the page, and reminders pushed while it was closed, both end up here. */
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const go = e.notification.data && e.notification.data.go === "notifs" ? "notifs" : "home";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const c = list.find(x => "focus" in x);
    if (c) { c.postMessage({ type: "alert-open", go }); return c.focus(); }
    return self.clients.openWindow("./?go=" + go);
  }));
});
