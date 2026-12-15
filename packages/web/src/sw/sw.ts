// The web UI's service worker, served at /_/sw.js with scope /_/. It makes the
// dashboard installable and lets it open offline to its shell; it never caches
// API responses, item content or anything outside /_/ (policy.ts decides).
//
// vite.config.ts builds this file as its own entry and fills in BUILD: this
// build's version (a hash of every output file) and the files to precache. A
// deploy changes the version, so the browser installs the new worker, which
// takes over at once and deletes the old caches.

import { cacheName, SHELL, staleCaches, strategyFor, isCacheable } from "./policy";

declare const self: ServiceWorkerGlobalScope;

// Replaced by vite.config.ts (swBuild) with { version, files }.
const BUILD = "__GUNK_SW_BUILD__" as unknown as { version: string; files: string[] };
const CACHE = cacheName(BUILD.version);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // `reload`: straight from the network, not a stale HTTP-cached copy.
      await cache.addAll(BUILD.files.map((f) => new Request(f, { cache: "reload" })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await Promise.all(staleCaches(await caches.keys(), BUILD.version).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  switch (strategyFor(req, self.location.origin)) {
    case "navigate":
      return event.respondWith(networkFirst(req, SHELL));
    case "static":
      return event.respondWith(networkFirst(req, req));
    case "hashed":
      return event.respondWith(cacheFirst(req));
    case "pass":
      return;
  }
});

/** The network; offline, the cached `fallback`. Never writes: the precache is this build's. */
async function networkFirst(req: Request, fallback: Request | string): Promise<Response> {
  try {
    return await fetch(req);
  } catch (e) {
    const cached = await caches.match(fallback, { cacheName: CACHE, ignoreSearch: true });
    if (cached) return cached;
    throw e;
  }
}

async function cacheFirst(req: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (isCacheable(res)) await cache.put(req, res.clone());
  return res;
}
