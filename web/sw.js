/* MacRemote Service Worker — caches app shell by VERSION, never /api/* or /ws */
const CACHE_NAME = "macremote-shell-0.9.0-r30";
const APP_SHELL = [
  "./",
  "./index.html",
  "./theme/theme.css",
  "./theme/tokens.css",
  "./components/base.css",
  "./components/buttons.css",
  "./components/inputs.css",
  "./components/surfaces.css",
  "./components/overlays.css",
  "./screens/control.css",
  "./screens/keyboard.css",
  "./screens/sheets.css",
  "./screens/overlays.css",
  "./screens/responsive.css",
  "./gallery.html",
  "./style.css",
  "./app.js",
  "./gestures.js",
  "./screen.js",
  "./modules/store.js",
  "./modules/icons.js",
  "./modules/connection.js",
  "./modules/gestures.js",
  "./modules/keyboard.js",
  "./modules/stream.js",
  "./manifest.json",
  "./icon.svg",
  "./favicon.ico",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-192-maskable.png",
  "./icon-512-maskable.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith("macremote-shell-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws") ||
    url.pathname === "/health"
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match("./index.html")))
  );
});
