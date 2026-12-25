/* ============================================================
   CafeFinder — service worker (sw.js)
   • Precaches the app shell so CafeFinder opens offline.
   • Never caches live café/place API responses (Nominatim,
     Overpass) — those always go to the network so results
     stay fresh; offline they fail gracefully in the app.
   • Map tiles + Leaflet/fonts use stale-while-revalidate so
     previously seen areas still render offline.
   Bump CACHE_VERSION whenever you change the app files.
   ============================================================ */

const CACHE_VERSION = "v2";
const SHELL_CACHE = `cafefinder-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `cafefinder-runtime-${CACHE_VERSION}`;

const APP_SHELL = [
  "./",
  "./index.html",
  "./offline.html",
  "./style.css",
  "./script.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./apple-touch-icon.png",
  "./favicon-32.png",
];

// Hosts whose responses must never be cached (live data APIs).
const NETWORK_ONLY_HOSTS = [
  "nominatim.openstreetmap.org",
  "overpass-api.de",
  "overpass.kumi.systems",
  "overpass.private.coffee",
  "maps.mail.ru",
];

// Hosts safe for stale-while-revalidate (static assets / tiles).
const RUNTIME_HOSTS = [
  "tile.openstreetmap.org",
  "unpkg.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return; // Overpass POSTs pass through

  const url = new URL(request.url);

  // Live data APIs: network only, never cached.
  if (NETWORK_ONLY_HOSTS.includes(url.hostname)) return;

  // Page navigations: network first, fall back to the cached
  // app shell, then to the offline page.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        return (
          (await cache.match("./index.html")) ||
          (await cache.match("./offline.html")) ||
          Response.error()
        );
      })
    );
    return;
  }

  // Same-origin app files: cache first (they're versioned with
  // the cache name above), refresh in the background.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // Leaflet, fonts, map tiles: stale-while-revalidate.
  if (RUNTIME_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            if (response.ok || response.type === "opaque") {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
  }
  // Anything else: default network behaviour.
});
