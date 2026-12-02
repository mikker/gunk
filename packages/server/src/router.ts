// Request routing (PLAN §4, §5). Matches with the shared route table, then
// dispatches. Kept free of DO class imports so it can be unit-tested.
//
// Header policy, applied here on the way out:
//   /c, /s     the artifact sandbox set on every response (errors, redirects, preflights too)
//   /_/…       the trusted UI CSP
//   /_sdk.js   public, long cache
//   the rest   Cache-Control: private, no-store

import { errorResponse, INTERNAL_HEADER_PREFIX, matchRoute, type Route, ToiletError } from "@toilet/shared";
import { handleApi } from "./api";
import { handleArtifact } from "./artifact";
import { type Ctx, makeCtx } from "./context";
import type { Env } from "./env";
import { isArtifactPath, UI_HEADERS, withArtifactHeaders, withHeaders, withPrivateCache } from "./headers";
import { sdkResponse } from "./sdk";

export async function handle(request: Request, env: Env, exec: ExecutionContext): Promise<Response> {
  request = stripInternalHeaders(request);
  const url = new URL(request.url);
  const artifact = isArtifactPath(url.pathname);
  let res: Response;
  try {
    const route = matchRoute(request.method, url.pathname);
    res = await respond(route, await makeCtx(request, env, exec));
  } catch (e) {
    res = toErrorResponse(e);
  }
  if (artifact) return withArtifactHeaders(res);
  return res;
}

/** Removes every `x-toilet-*` header a client sent: the ItemDO context header is internal (rpc.ts). */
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
    case "ui":
      return serveUi(c);
    case "mcp":
      return withPrivateCache(errorResponse("not_implemented", "MCP is not implemented yet"));
    case "api":
      return withPrivateCache(await handleApi(route.route, c));
    case "artifact":
      return handleArtifact(c, route);
  }
}

/**
 * /_/*: the built web UI from ASSETS, with the trusted CSP. Paths without a file
 * extension that ASSETS doesn't have fall back to /_/ (the SPA's index.html).
 */
async function serveUi(c: Ctx): Promise<Response> {
  const m = c.request.method;
  if (m !== "GET" && m !== "HEAD") {
    return errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: "GET, HEAD" } });
  }
  let res = await c.env.ASSETS.fetch(c.request);
  const last = c.url.pathname.split("/").pop() ?? "";
  if (res.status === 404 && !last.includes(".")) {
    res = await c.env.ASSETS.fetch(new Request(new URL("/_/", c.url), { method: m }));
  }
  return withHeaders(res, UI_HEADERS);
}

function toErrorResponse(e: unknown): Response {
  if (e instanceof ToiletError) {
    return withPrivateCache(errorResponse(e.code, e.message, e.details ? { details: e.details } : undefined));
  }
  console.error("unhandled error", e);
  return withPrivateCache(errorResponse("internal", "internal error"));
}
