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

/** The most body bytes a request may send: the text for `_text` and `_text/patch`, the data for `_data`. */
export type BodyCaps = { textBytes: number; dataBytes: number };

/** Turns a request into a FacadeOp, or an error Response for a malformed one. Touches no state. */
export async function parseFacadeRequest(request: Request, target: ItemFetchTarget, caps: BodyCaps): Promise<FacadeOp | Response> {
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
        const text = await readText(request, caps.textBytes);
        if (text instanceof Response) return text;
        return { kind: "text_put", text, ifRev };
      }
    case "text_patch": {
      // oldText and newText, JSON-escaped: allow for both at full size.
      const body = await readJson(request, 2 * caps.textBytes + 1024);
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
      const body = await readJson(request, caps.dataBytes + 1024);
      if (body instanceof Response) return body;
      if (method === "PUT") return withRev({ op: { op: "set", path, value: body }, put: true });
      if (method === "PATCH") return withRev({ op: { op: "merge", path, value: body } });
      // POST appends { value } to the array at the pointer.
      if (!isJsonObject(body) || !("value" in body)) return errorResponse("bad_request", "expected { value }");
      return withRev({ op: { op: "push", path, value: body.value! } });
    }
  }
}

/** The body as text, or 413 once it passes `max` bytes (by Content-Length, or while streaming). */
export async function readText(request: Request, max: number): Promise<string | Response> {
  const tooLarge = () => errorResponse("too_large", `request body is over ${max} bytes`);
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > max) return tooLarge();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel();
      return tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

async function readJson(request: Request, max: number): Promise<Json | Response> {
  const text = await readText(request, max);
  if (text instanceof Response) return text;
  let v: unknown;
  try {
    v = JSON.parse(text);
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
