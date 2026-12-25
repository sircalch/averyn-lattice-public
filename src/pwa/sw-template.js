/* eslint-disable no-undef */
const CACHE_NAME = "averyn-lattice-shell-v1";
const BUILD_ASSETS = __BUILD_ASSETS__;
const SHELL_URLS = [
  "./",
  "./manifest.webmanifest",
  "./icons/averyn-mark.svg",
  "./icons/averyn-mark-192.png",
  "./icons/averyn-mark-512.png",
  ...BUILD_ASSETS,
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("averyn-lattice-shell-") && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(new URL("./", self.location.href), response.clone());
        }
        return response;
      } catch {
        return (await caches.match(new URL("./", self.location.href))) || Response.error();
      }
    })());
    return;
  }

  if (!["script", "style", "image", "font", "manifest"].includes(request.destination)) return;
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
