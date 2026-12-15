// What the service worker does with a request (sw.ts). Pure, so it's tested
// without a browser: policy.test.ts.
//
// The worker only ever caches the web UI's own static files under /_/: the
// shell (index.html), the content-hashed bundles in /_/assets/, and the few
// unhashed files from public/ (icons, manifest). Everything else passes
// through untouched: /api, /mcp, the artifact paths /c and /s (and their _ws,
// _yjs, _data), /_sdk.js, other origins, anything not a GET, anything carrying
// an Authorization header or a Range.

export const SCOPE = "/_/";
export const SHELL = "/_/index.html";
export const SW_PATH = "/_/sw.js";
/** Caches the worker owns are named `<prefix><build version>`; activate deletes the rest. */
export const CACHE_PREFIX = "gunk-shell-";

/**
 * - `navigate`: a page load under /_/: the network, else the cached shell (the UI routes itself).
 * - `static`: an unhashed file from public/: the network, else the cache.
 * - `hashed`: /_/assets/*: the cache, else the network (and keep it; the name is its hash).
 * - `pass`: not ours; the browser fetches it as if there were no worker.
 */
export type Strategy = "navigate" | "static" | "hashed" | "pass";

/** The parts of a Request the policy reads. */
export type RequestLike = { method: string; url: string; mode?: string; headers: { has(name: string): boolean } };

export function strategyFor(req: RequestLike, origin: string): Strategy {
  if (req.method !== "GET") return "pass";
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return "pass";
  }
  if (url.origin !== origin) return "pass";
  if (!url.pathname.startsWith(SCOPE)) return "pass";
  if (req.headers.has("authorization") || req.headers.has("range")) return "pass";
  if (req.mode === "navigate") return "navigate";
  if (url.pathname === SW_PATH || url.search) return "pass";
  if (url.pathname.startsWith("/_/assets/")) return "hashed";
  // Only files with an extension: an extensionless /_/… is an SPA route, not a file.
  if (/\.[a-z0-9]+$/i.test(url.pathname)) return "static";
  return "pass";
}

/** The parts of a Response the policy reads. */
export type ResponseLike = { ok: boolean; status: number; type: string; headers: { get(name: string): string | null } };

/** Only a plain 200 from our own origin, that doesn't ask not to be stored. */
export function isCacheable(res: ResponseLike): boolean {
  if (!res.ok || res.status !== 200 || res.type !== "basic") return false;
  const cc = (res.headers.get("cache-control") ?? "").toLowerCase();
  if (/\b(no-store|private)\b/.test(cc)) return false;
  return !(res.headers.get("vary") ?? "").includes("*");
}

export function cacheName(version: string): string {
  return CACHE_PREFIX + version;
}

/** The worker's old caches: ours by prefix, but not this build's. Other caches are left alone. */
export function staleCaches(names: readonly string[], version: string): string[] {
  const keep = cacheName(version);
  return names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== keep);
}
