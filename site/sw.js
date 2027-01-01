/* GlobalTCView service worker.
   App files: served from cache, refreshed in the background.
   Data (data/…): always fetched fresh; the cached copy is used only offline.
   Each build registers sw.js?v=<build>, so a new deploy gets a new cache. */
const VERSION = new URL(self.location).searchParams.get("v") || "dev";
const CACHE = "tcview-" + VERSION;
const SHELL = ["./", "index.html", "app.css", "shell.css", "style.css", "polish.css", "vendor/fonts/ibm-plex-sans-latin-400-normal.woff2", "vendor/fonts/ibm-plex-sans-latin-600-normal.woff2", "app.js", "shell.js", "mapguide.js",
  "appshell.js", "i18n.js", "config.js", "manifest.webmanifest", "icon-192.png", "favicon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, {cache: "reload"})).catch(() => null))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("tcview-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function isData(url) {
  return url.pathname.includes("/data/") || /\.(json|bin|mp4|webm)$/.test(url.pathname);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;           // maps tiles, CDNs: browser handles them
  if (req.headers.has("range")) return;                       // video seeking

  if (req.mode === "navigate" || isData(url)) {
    // Network first, cache as offline fallback.
    e.respondWith(fetch(req).then((res) => {
      if (res.ok && !url.pathname.endsWith(".mp4")) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match("index.html"))));
    return;
  }

  // App files: cache first, update in background.
  e.respondWith(caches.match(req).then((hit) => {
    const net = fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});
