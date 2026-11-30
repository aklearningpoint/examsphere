const CACHE_NAME = "examsphere-v1";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./core/firebase-config.js",
  "./modules/feed/feed-ui.js",
  "./modules/quiz/quiz-engine.js",
  "./modules/quiz/quiz-results.js",
  "./modules/season/season-engine.js",
  "./modules/vault/vault-ui.js",
  "./modules/admin/admin-studio.js",
  "./assets/icons/logo.png"
];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});
