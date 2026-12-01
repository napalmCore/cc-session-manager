// The installed app's service worker (FR-49). It keeps only the offline page and its icon, never
// session data, and it never answers a request the server can answer.
// Change the version whenever offline.html, offline.css, or the icon changes, so installed apps
// get the new files (review of #121).
const CACHE = "ccsm-offline-v1";
const OFFLINE = "/offline.html";
const KEPT = [OFFLINE, "/offline.css", "/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(KEPT))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode === "navigate") {
    // Only when the server can't be reached at all: a refusal such as "Not signed in" is shown.
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE)));
    return;
  }
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && KEPT.includes(path)) {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(path).then((kept) => kept ?? Response.error()),
      ),
    );
  }
});
