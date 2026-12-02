// The artifact-local HTTP facade (PLAN §5.2) that ItemDO.fetch serves: `_meta`,
// `_data[/*ptr]`, `_text`, `_text/patch`, and the `_ws` / `_yjs` upgrades.
//
// Parsing (which awaits the request body) is split from executing, so ItemDO can
// read the body first and then check access and write in one synchronous turn.

import {
  ARTIFACT_METHODS,
  errorResponse,
  isJson,
  isJsonObject,
  parseIfMatch,
  parseSubscribe,
  type DataWrite,
  type HttpMethod,
  type ItemFetchTarget,
  type Json,
  type Subscription,
} from "@toilet/shared";

export type FacadeOp =
  | { kind: "meta"; head: boolean }
  | { kind: "data_get"; pointer: string; head: boolean }
  | { kind: "data_write"; write: DataWrite }
  | { kind: "text_get"; head: boolean }
  | { kind: "text_put"; text: string; ifRev: number }
  | { kind: "text_patch"; oldText: string; newText: string }
  | { kind: "upgrade"; protocol: "yjs" | "json"; subscribe: Subscription[] };

/** Turns a request into a FacadeOp, or an error Response for a malformed one. Touches no state. */
export async function parseFacadeRequest(request: Request, target: ItemFetchTarget): Promise<FacadeOp | Response> {
  const method = request.method.toUpperCase() as HttpMethod;
  if (!ARTIFACT_METHODS[target.kind].includes(method)) {
    return errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: ARTIFACT_METHODS[target.kind].join(", ") } });
  }
  const head = method === "HEAD";
  switch (target.kind) {
    case "meta":
      return { kind: "meta", head };
    case "ws":
    case "yjs": {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return errorResponse("bad_request", "expected a WebSocket upgrade");
      const subscribe = parseSubscribe(new URL(request.url).searchParams.get("subscribe"));
      return { kind: "upgrade", protocol: target.kind === "yjs" ? "yjs" : "json", subscribe };
    }
    case "text":
      if (method !== "PUT") return { kind: "text_get", head };
      {
        const ifRev = parseIfMatch(request.headers.get("If-Match"), "t");
        if (ifRev === null) return errorResponse("precondition_required", 'PUT on the text needs If-Match: "t<textRev>"');
        if (ifRev === "invalid") return errorResponse("bad_request", 'If-Match must be "t<textRev>"');
        return { kind: "text_put", text: await request.text(), ifRev };
      }
    case "text_patch": {
      const body = await readJson(request);
      if (body instanceof Response) return body;
      if (!isJsonObject(body) || typeof body.oldText !== "string" || typeof body.newText !== "string") {
        return errorResponse("bad_request", "expected { oldText, newText }");
      }
      return { kind: "text_patch", oldText: body.oldText, newText: body.newText };
    }
    case "data": {
      const path = target.pointer;
      if (method === "GET" || method === "HEAD") return { kind: "data_get", pointer: path, head };
      const ifMatch = parseIfMatch(request.headers.get("If-Match"), "d");
      if (ifMatch === "invalid") return errorResponse("bad_request", 'If-Match must be "d<dataRev>"');
      const ifRev = ifMatch ?? undefined;
      const withRev = (w: DataWrite): FacadeOp => ({ kind: "data_write", write: ifRev === undefined ? w : { ...w, ifRev } });
      if (method === "DELETE") return withRev({ op: { op: "del", path } });
      const body = await readJson(request);
      if (body instanceof Response) return body;
      if (method === "PUT") return withRev({ op: { op: "set", path, value: body }, put: true });
      if (method === "PATCH") return withRev({ op: { op: "merge", path, value: body } });
      // POST appends { value } to the array at the pointer.
      if (!isJsonObject(body) || !("value" in body)) return errorResponse("bad_request", "expected { value }");
      return withRev({ op: { op: "push", path, value: body.value! } });
    }
  }
}

async function readJson(request: Request): Promise<Json | Response> {
  let v: unknown;
  try {
    v = JSON.parse(await request.text());
  } catch {
    return errorResponse("bad_request", "body must be JSON");
  }
  return isJson(v) ? v : errorResponse("bad_request", "body must be JSON");
}

export function jsonResponse(value: unknown, init: { etag?: string; head?: boolean; status?: number } = {}): Response {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
  if (init.etag) headers.set("ETag", init.etag);
  return new Response(init.head ? null : JSON.stringify(value), { status: init.status ?? 200, headers });
}

export function textResponse(text: string, etag: string, head: boolean): Response {
  return new Response(head ? null : text, { headers: { "Content-Type": "text/markdown; charset=utf-8", ETag: etag } });
}
