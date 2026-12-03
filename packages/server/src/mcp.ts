// The MCP endpoint, POST /mcp (PLAN §5.4, D9): Streamable HTTP with JSON
// responses only. No SSE, no sessions, no GET stream. Hand-rolled JSON-RPC 2.0.
//
// It speaks both eras of the protocol on one endpoint (a "dual-era" server):
//
//   modern  2026-07-28. Stateless: no handshake. Each request carries
//           `_meta["io.modelcontextprotocol/protocolVersion"]`, mirrored in the
//           MCP-Protocol-Version header, with Mcp-Method (and Mcp-Name for
//           tools/call) headers that must match the body. server/discover
//           advertises versions. Results carry `resultType: "complete"`.
//   legacy  2025-11-25, 2025-06-18, 2025-03-26. An `initialize` handshake, then
//           requests with an optional MCP-Protocol-Version header. We never
//           mint an Mcp-Session-Id, which those versions allow.
//
// Auth is the /api bearer token, required here (no cookie). Tools run as that
// token, through the API itself (mcp-tools.ts), so `ro` tokens can only read.
//
// Transport errors (401, 403, 405, 413) use the API error envelope; protocol
// errors are JSON-RPC errors.

import { errorResponse, parseBearer, type TokenScope, ToiletError } from "@toilet/shared";
import { authenticate } from "./api";
import { type Ctx, json } from "./context";
import { callTool, INSTRUCTIONS, isTool, listTools } from "./mcp-tools";

export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [MODERN_VERSION, ...LEGACY_VERSIONS];

export const SERVER_INFO = { name: "toilet-store", title: "Toilet Store", version: "0.1.0" } as const;

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** Largest JSON-RPC message read: enough for a base64 file of about 12 MB. */
const MAX_BODY = 16 * 1024 * 1024;

// JSON-RPC and MCP error codes.
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

type Id = string | number;
type Era = "modern" | "legacy";

export async function handleMcp(c: Ctx): Promise<Response> {
  if (c.request.method !== "POST") {
    return errorResponse("method_not_allowed", "MCP here is POST only: JSON responses, no SSE stream or sessions", {
      headers: { Allow: "POST" },
    });
  }
  // DNS-rebinding and cross-site guard (Streamable HTTP "Security"). Non-browser clients send no Origin.
  const origin = c.request.headers.get("Origin");
  if (origin !== null && origin !== c.origin) return errorResponse("forbidden", "cross-origin MCP requests are refused");

  const scope = await bearerScope(c);
  if (scope instanceof Response) return scope;

  const len = Number(c.request.headers.get("Content-Length") ?? "0");
  if (len > MAX_BODY) return errorResponse("too_large", "request body too large");
  const bytes = await readCapped(c.request, MAX_BODY);
  if (!bytes) return errorResponse("too_large", "request body too large");

  let msg: unknown;
  try {
    msg = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return rpcError(null, PARSE_ERROR, "Parse error: the body must be one JSON-RPC message", 400);
  }
  if (Array.isArray(msg)) return rpcError(null, INVALID_REQUEST, "JSON-RPC batches are not supported", 400);
  if (!isObject(msg) || msg.jsonrpc !== "2.0") return rpcError(null, INVALID_REQUEST, 'Invalid Request: expected jsonrpc "2.0"', 400);

  if (typeof msg.method !== "string") {
    // A JSON-RPC response from the client: we never send requests, so there is nothing to match it to.
    if ("result" in msg || "error" in msg) return accepted();
    return rpcError(idOf(msg), INVALID_REQUEST, "Invalid Request: method is required", 400);
  }
  // Notifications (notifications/initialized, notifications/cancelled, …) need no answer.
  if (!("id" in msg)) return accepted();
  const id = msg.id;
  if (typeof id !== "string" && typeof id !== "number") return rpcError(null, INVALID_REQUEST, "Invalid Request: id must be a string or number", 400);
  if (msg.params !== undefined && !isObject(msg.params)) return rpcError(id, INVALID_PARAMS, "params must be an object", 400);

  const method = msg.method;
  const params = msg.params ?? {};
  const era = selectEra(c.request, method, params);
  if (typeof era !== "string") return rpcError(id, era.code, era.message, 400, era.data);

  try {
    return await dispatch(c, scope, era, id, method, params);
  } catch (e) {
    console.error("mcp request failed", method, e);
    return rpcError(id, INTERNAL_ERROR, "Internal error");
  }
}

/**
 * The request body, or null once it passes `max` bytes. Reads the stream and
 * stops there, so a body without (or lying about) Content-Length can't make us
 * buffer more.
 */
export async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const ch of chunks) {
    out.set(ch, at);
    at += ch.byteLength;
  }
  return out;
}

/** Bearer only: /mcp is for agents, so the owner cookie doesn't count here. 401s carry WWW-Authenticate. */
async function bearerScope(c: Ctx): Promise<TokenScope | Response> {
  const unauthorized = (message: string) =>
    errorResponse("unauthorized", message, { headers: { "WWW-Authenticate": 'Bearer realm="toilet"' } });
  if (!parseBearer(c.request.headers.get("Authorization"))) return unauthorized("a bearer API token is required");
  try {
    return (await authenticate(c)).scope;
  } catch (e) {
    if (e instanceof ToiletError) return e.code === "unauthorized" ? unauthorized(e.message) : errorResponse(e.code, e.message);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Protocol era and version checks

/**
 * Which era a request belongs to, or a version or header problem.
 * `initialize` is always legacy; `_meta` with a protocol version is modern;
 * otherwise the MCP-Protocol-Version header decides (absent means 2025-03-26).
 */
export function selectEra(request: Request, method: string, params: Record<string, unknown>): Era | VersionError {
  if (method === "initialize") return "legacy";
  const header = request.headers.get("MCP-Protocol-Version");
  const meta = isObject(params._meta) ? params._meta : undefined;
  const version = meta?.[META_VERSION];

  if (version === undefined) {
    if (header === null || (LEGACY_VERSIONS as readonly string[]).includes(header)) return "legacy";
    if (header === MODERN_VERSION) return mismatch(`_meta["${META_VERSION}"] is required with MCP-Protocol-Version ${header}`);
    return unsupported(header);
  }
  if (typeof version !== "string") return mismatch(`_meta["${META_VERSION}"] must be a string`);
  if (header !== version) {
    return mismatch(`MCP-Protocol-Version header ${JSON.stringify(header)} does not match _meta version ${JSON.stringify(version)}`);
  }
  if (version !== MODERN_VERSION) return unsupported(version);
  if (request.headers.get("Mcp-Method") !== method) {
    return mismatch(`Mcp-Method header ${JSON.stringify(request.headers.get("Mcp-Method"))} does not match method ${JSON.stringify(method)}`);
  }
  if (method === "tools/call") {
    const name = decodeHeaderValue(request.headers.get("Mcp-Name"));
    if (name !== params.name) return mismatch(`Mcp-Name header ${JSON.stringify(name)} does not match params.name`);
  }
  return "modern";
}

/** A version or header problem, answered with HTTP 400. */
export type VersionError = { code: number; message: string; data?: unknown };

function mismatch(message: string): VersionError {
  return { code: HEADER_MISMATCH, message: `Header mismatch: ${message}` };
}

function unsupported(requested: string): VersionError {
  return { code: UNSUPPORTED_PROTOCOL_VERSION, message: "Unsupported protocol version", data: { supported: SUPPORTED_VERSIONS, requested } };
}

/** Decodes the `=?base64?…?=` sentinel form of an Mcp-Name / Mcp-Param-* header value. */
export function decodeHeaderValue(v: string | null): string | null {
  if (v === null) return null;
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v);
  if (!m) return v;
  try {
    const bin = atob(m[1]!);
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Methods

async function dispatch(
  c: Ctx,
  scope: TokenScope,
  era: Era,
  id: Id,
  method: string,
  params: Record<string, unknown>,
): Promise<Response> {
  const done = (result: Record<string, unknown>) => rpcResult(id, era, result);
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const legacy = LEGACY_VERSIONS as readonly string[];
      const protocolVersion = typeof asked === "string" && legacy.includes(asked) ? asked : LEGACY_VERSIONS[0];
      return done({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "server/discover":
      return done({
        supportedVersions: SUPPORTED_VERSIONS,
        capabilities: { tools: { listChanged: false } },
        instructions: INSTRUCTIONS,
        ...cacheHint(era, "public"),
      });
    case "ping":
      return done({});
    case "tools/list":
      // The list depends on the token's scope, so it may only be cached per token.
      return done({ tools: listTools(scope), ...cacheHint(era, "private") });
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string") return rpcError(id, INVALID_PARAMS, "params.name must be a string");
      if (!isTool(name)) return rpcError(id, INVALID_PARAMS, `Unknown tool: ${name}`);
      const args = params.arguments ?? {};
      if (!isObject(args)) return rpcError(id, INVALID_PARAMS, "params.arguments must be an object");
      return done(await callTool(c, name, args));
    }
  }
  // Modern servers answer an unknown method with 404 (Streamable HTTP, "Protocol Version Header").
  return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${method}`, era === "modern" ? 404 : 200);
}

function cacheHint(era: Era, cacheScope: "public" | "private"): Record<string, unknown> {
  return era === "modern" ? { ttlMs: 60 * 60 * 1000, cacheScope } : {};
}

// ---------------------------------------------------------------------------
// JSON-RPC responses

function rpcResult(id: Id, era: Era, result: Record<string, unknown>): Response {
  const r = era === "modern" ? { ...result, resultType: "complete", _meta: { [META_SERVER_INFO]: SERVER_INFO } } : result;
  return json({ jsonrpc: "2.0", id, result: r });
}

function rpcError(id: Id | null, code: number, message: string, status = 200, data?: unknown): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } }, status);
}

function accepted(): Response {
  return new Response(null, { status: 202 });
}

function idOf(msg: Record<string, unknown>): Id | null {
  return typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
