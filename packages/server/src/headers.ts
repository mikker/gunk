// Response header policies (PLAN §4.3, §4.5).
//
// - Artifact responses (/c/…, /s/…): the full sandbox set on EVERY response,
//   whatever the content type, including errors, redirects and preflights.
// - Trusted UI (/_/…): a strict CSP, no framing. Its installable-app files
//   (the service worker, the manifest, the hashed bundles) get the caching below.
// - Everything private (the API, sessions): Cache-Control: private, no-store.

export const ARTIFACT_CSP =
  "sandbox allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox";

export const ARTIFACT_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": ARTIFACT_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, If-Match, Authorization",
  "Access-Control-Allow-Methods": "GET, PUT, PATCH, POST, DELETE",
  "Access-Control-Expose-Headers": "ETag",
  "Cache-Control": "private, no-store",
};

// manifest-src and worker-src only spell out what default-src 'self' already
// allows: the web app manifest and the service worker at /_/sw.js.
export const UI_CSP =
  "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' blob: data:; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'";

export const UI_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": UI_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

export const PRIVATE_CACHE = "private, no-store";

/** The web UI's service worker (packages/web/src/sw/). Its scope is /_/, the default for its path. */
export const UI_SERVICE_WORKER = "/_/sw.js";

/**
 * Extra headers for a successful /_/ asset, by path:
 * - /_/assets/*: named by content hash, so cached for good.
 * - /_/sw.js: always revalidated, so a deploy reaches browsers at once.
 * - *.webmanifest: its registered type (ASSETS may not know the extension), revalidated.
 * Everything else keeps ASSETS' own Cache-Control (revalidate with the ETag).
 */
export function uiAssetHeaders(pathname: string): Record<string, string> {
  if (pathname.startsWith("/_/assets/")) return { "Cache-Control": "public, max-age=31536000, immutable" };
  if (pathname === UI_SERVICE_WORKER) return { "Cache-Control": "no-cache" };
  if (pathname.endsWith(".webmanifest")) return { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" };
  return {};
}

/**
 * True for a request fetching a service worker script (Service-Worker: script,
 * or Sec-Fetch-Dest: serviceworker) for anything but the UI's own worker. Such a
 * request is refused, so no artifact file (/c/…/sw.js) or API response can ever
 * become a worker on this origin, whoever tries to register it.
 */
export function isForeignServiceWorkerFetch(request: Request, pathname: string): boolean {
  const sw =
    request.headers.get("Service-Worker") === "script" || request.headers.get("Sec-Fetch-Dest") === "serviceworker";
  return sw && pathname !== UI_SERVICE_WORKER;
}

/**
 * Returns a response carrying `headers` (overwriting same-named ones). Responses
 * from fetch()/RPC have immutable headers, so this copies; a 101 keeps its socket.
 */
export function withHeaders(res: Response, headers: Readonly<Record<string, string>>): Response {
  let out: Response;
  try {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  } catch {
    // Immutable headers: copy.
  }
  if (res.status === 101) {
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(headers)) h.set(k, v);
    // `webSocket` is a Workers extension of ResponseInit.
    out = new Response(null, { status: 101, statusText: res.statusText, headers: h, webSocket: res.webSocket });
    return out;
  }
  out = new Response(res.body, res);
  for (const [k, v] of Object.entries(headers)) out.headers.set(k, v);
  return out;
}

/**
 * Revalidate-every-time caching an artifact response may keep instead of
 * no-store (the home-screen icons, app-routes.ts): still private, still never
 * reused without asking.
 */
export const ARTIFACT_REVALIDATE = "private, no-cache";

/** Applies the artifact sandbox set. Use on every response under /c and /s. */
export function withArtifactHeaders(res: Response): Response {
  if ((res.ok || res.status === 304) && res.headers.get("Cache-Control") === ARTIFACT_REVALIDATE) {
    return withHeaders(res, { ...ARTIFACT_HEADERS, "Cache-Control": ARTIFACT_REVALIDATE });
  }
  return withHeaders(res, ARTIFACT_HEADERS);
}

/** Marks a response private and uncacheable. */
export function withPrivateCache(res: Response): Response {
  return withHeaders(res, { "Cache-Control": PRIVATE_CACHE });
}

/** The answer to an artifact CORS preflight (OPTIONS). */
export function artifactPreflight(): Response {
  return withArtifactHeaders(new Response(null, { status: 204, headers: { "Access-Control-Max-Age": "600" } }));
}

/** True for a path the artifact header policy covers: "/c", "/c/…", "/s", "/s/…". */
export function isArtifactPath(pathname: string): boolean {
  return /^\/[cs](?:\/|$)/.test(pathname);
}
