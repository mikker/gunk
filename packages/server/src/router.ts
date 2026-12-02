// Request routing (PLAN §4, §5). Lane C fills in the handlers; until then every
// matched route answers 501. Kept free of DO imports so it can be unit-tested.

import { errorResponse, ITEM_FETCH_CONTEXT_HEADER, matchRoute, type Route } from "@toilet/shared";
import type { Env } from "./env";

export async function handle(request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
  // Never let a client forge the internal ItemDO context (rpc.ts).
  if (request.headers.has(ITEM_FETCH_CONTEXT_HEADER)) {
    request = new Request(request);
    request.headers.delete(ITEM_FETCH_CONTEXT_HEADER);
  }
  const url = new URL(request.url);
  const route = matchRoute(request.method, url.pathname);
  return respond(route, url);
}

function respond(route: Route, url: URL): Response {
  switch (route.kind) {
    case "redirect":
      return new Response(null, { status: route.status, headers: { Location: route.location + url.search } });
    case "not_found":
      return errorResponse("not_found", "not found");
    case "bad_request":
      return errorResponse("bad_request", route.reason);
    case "method_not_allowed":
      return errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: route.allow.join(", ") } });
    case "ui":
    case "sdk":
    case "mcp":
    case "api":
    case "artifact":
      return errorResponse("not_implemented", `${describe(route)} is not implemented yet`);
  }
}

function describe(route: Route): string {
  switch (route.kind) {
    case "api":
      return route.route.name;
    case "artifact":
      return `artifact ${route.target.kind}`;
    default:
      return route.kind;
  }
}
