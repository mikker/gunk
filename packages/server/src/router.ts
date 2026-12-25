// Request routing (PLAN §4, §5). Matches with the shared route table, then
// dispatches. Kept free of DO class imports so it can be unit-tested.
//
// Header policy, applied here on the way out:
//   /c, /s     the artifact sandbox set on every response (errors, redirects, preflights too)
//   /_/…       the trusted UI CSP (and uiAssetHeaders: caching for the installable app)
//   a service worker script fetch for anything but /_/sw.js: 403
//   /_sdk.js, /_kit.css, /_kit.md   public, long cache
//   /install.sh, /cli/…   public CLI releases (cli-release.ts)
//   the rest   Cache-Control: private, no-store

import { errorResponse, INTERNAL_HEADER_PREFIX, matchRoute, relaunchItem, type Route, GunkError } from "@gunk/shared";
import { handleApi } from "./api";
import { handleArtifact } from "./artifact";
import { serveCliFile, serveInstallScript } from "./cli-release";
import { type Ctx, makeCtx } from "./context";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import {
  isArtifactPath,
  isForeignServiceWorkerFetch,
  uiAssetHeaders,
  UI_HEADERS,
  withArtifactHeaders,
  withHeaders,
  withPrivateCache,
} from "./headers";
import { serveRelaunch } from "./open";
import { kitResponse } from "./kit";
import { sdkResponse } from "./sdk";

export async function handle(request: Request, env: Env, exec: ExecutionContext): Promise<Response> {
  request = stripInternalHeaders(request);
  const url = new URL(request.url);
  const artifact = isArtifactPath(url.pathname);
  let res: Response;
  try {
    if (isForeignServiceWorkerFetch(request, url.pathname)) throw new GunkError("forbidden", "not a service worker");
    const route = matchRoute(request.method, url.pathname);
    res = await respond(route, makeCtx(request, env, exec));
  } catch (e) {
    res = toErrorResponse(e);
  }
  if (artifact) return withArtifactHeaders(res);
  return res;
}

/** Removes every `x-gunk-*` header a client sent: the ItemDO context header is internal (rpc.ts). */
export function stripInternalHeaders(request: Request): Request {
  const internal = [...request.headers.keys()].filter((k) => k.toLowerCase().startsWith(INTERNAL_HEADER_PREFIX));
  if (internal.length === 0) return request;
  const r = new Request(request);
  for (const k of internal) r.headers.delete(k);
  return r;
}

async function respond(route: Route, c: Ctx): Promise<Response> {
  switch (route.kind) {
    case "redirect":
      return withPrivateCache(new Response(null, { status: route.status, headers: { Location: route.location + c.url.search } }));
    case "not_found":
      return withPrivateCache(errorResponse("not_found", "not found"));
    case "bad_request":
      return withPrivateCache(errorResponse("bad_request", route.reason));
    case "method_not_allowed":
      return withPrivateCache(
        errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: route.allow.join(", ") } }),
      );
    case "sdk":
      return c.request.method === "GET" || c.request.method === "HEAD"
        ? sdkResponse(c.request.method)
        : errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: "GET, HEAD" } });
    case "kit":
      return c.request.method === "GET" || c.request.method === "HEAD"
        ? kitResponse(route.file, c.request)
        : errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: "GET, HEAD" } });
    case "ui":
      return serveUi(c);
    case "install":
      return serveInstallScript(c);
    case "cli":
      return serveCliFile(c, route.key);
    case "mcp":
      return withPrivateCache(await handleMcp(c));
    case "api":
      return withPrivateCache(await handleApi(route.route, c));
    case "artifact":
      return handleArtifact(c, route);
  }
}

/**
 * /_/*: the built web UI from ASSETS, with the trusted CSP. `/_/open/<id>`
 * (relaunching an app, open.ts) answers with a 302 when it can, else is the SPA too. A path ending in `/`
 * is its `index.html`; paths without a file extension that ASSETS doesn't have
 * fall back to /_/index.html (the SPA).
 *
 * ASSETS runs with `html_handling: "none"` (wrangler.jsonc), so we name
 * `index.html` ourselves: the default `auto-trailing-slash` 307s
 * `/_/index.html` to `/_/`, and celld can't serve `/_/` (it refuses every
 * asset path with a trailing slash but `/`).
 */
async function serveUi(c: Ctx): Promise<Response> {
  const m = c.request.method;
  if (m !== "GET" && m !== "HEAD") {
    return errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: "GET, HEAD" } });
  }
  const path = c.url.pathname;
  const relaunch = relaunchItem(path.slice("/_".length));
  if (relaunch !== null) {
    const r = await serveRelaunch(c, relaunch);
    if (r) return withHeaders(r, UI_HEADERS);
  }
  let res = await fetchAsset(c, path.endsWith("/") ? path + "index.html" : path);
  const last = path.split("/").pop() ?? "";
  if (res.status === 404 && !last.includes(".")) res = await fetchAsset(c, "/_/index.html");
  else if (res.status === 200) res = withHeaders(res, uiAssetHeaders(path));
  return withHeaders(res, UI_HEADERS);
}

/** ASSETS.fetch for `path`, keeping the request's method and headers (conditional, Range). */
function fetchAsset(c: Ctx, path: string): Promise<Response> {
  const url = new URL(c.url);
  url.pathname = path;
  return c.env.ASSETS.fetch(new Request(url, { method: c.request.method, headers: c.request.headers }));
}

function toErrorResponse(e: unknown): Response {
  if (e instanceof GunkError) {
    return withPrivateCache(errorResponse(e.code, e.message, e.details ? { details: e.details } : undefined));
  }
  console.error("unhandled error", e);
  return withPrivateCache(errorResponse("internal", "internal error"));
}
