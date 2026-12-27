// The JSON WebSocket protocol at `<root>/_ws?subscribe=data,text,presence` (PLAN §5.3).
// FROZEN: changing it needs the Lead's sign-off.

import type { CommentThread } from "./comments";
import { isJson, type Json } from "./json";
import type { Role } from "./types";

export type Subscription = "data" | "text" | "presence" | "comments";
/** What an absent `subscribe` means. */
export const ALL_SUBSCRIPTIONS: readonly Subscription[] = ["data", "text", "presence"];
/** Only when named: `comments` (threads in hello, then `comment` frames). */
export const OPT_IN_SUBSCRIPTIONS: readonly Subscription[] = ["comments"];

/** Parses `?subscribe=data,text`. Absent means ALL_SUBSCRIPTIONS; unknown names are ignored. */
export function parseSubscribe(param: string | null): Subscription[] {
  if (param === null) return [...ALL_SUBSCRIPTIONS];
  const want = new Set(param.split(",").map((s) => s.trim()));
  return [...ALL_SUBSCRIPTIONS, ...OPT_IN_SUBSCRIPTIONS].filter((s) => want.has(s));
}

/** A connected peer, as shown in `hello` and `presence`. */
export type Peer = {
  /** Per-socket ID, stable for the socket's life. */
  id: string;
  /** Attribution.actor. */
  actor: string;
  /** Attribution.name: the display name of a signed-in person, when known. */
  name?: string;
  role: Role;
  /** Whatever the client last sent in `presence` (bounded by wsMessageBytes). */
  state: Record<string, Json>;
};

// ---------------------------------------------------------------------------
// client -> server

export type ClientOp =
  | { type: "op"; id: string; op: "set" | "merge" | "push"; path: string; value: Json; ifRev?: number }
  | { type: "op"; id: string; op: "del"; path: string; ifRev?: number };

export type ClientTextPatch = { type: "text_patch"; id: string; oldText: string; newText: string };

export type ClientPresence = { type: "presence"; state: Record<string, Json> };

export type ClientMessage = ClientOp | ClientTextPatch | ClientPresence;

// ---------------------------------------------------------------------------
// server -> client

export type HelloMessage = {
  type: "hello";
  role: Role;
  dataRev: number;
  textRev: number;
  /** null when not subscribed, or when too large to inline (then tooLarge.data is true). */
  data: Json | null;
  /** null when not subscribed, or when too large to inline (then tooLarge.text is true). */
  text: string | null;
  /** Set when data or text exceeded LIMITS.helloInlineBytes; fetch it over HTTP instead. */
  tooLarge?: { data?: true; text?: true };
  peers: Peer[];
  /** With the `comments` subscription: every thread, resolved ones included. */
  comments?: CommentThread[];
};

export type AckMessage = { type: "ack"; id: string; dataRev?: number; textRev?: number; index?: number };

/** A committed op, broadcast to `data` subscribers. Restore and PUT on the root arrive as `set` at path "". */
export type OpBroadcast =
  | { type: "op"; dataRev: number; op: "set" | "merge" | "push"; path: string; value: Json; actor: string }
  | { type: "op"; dataRev: number; op: "del"; path: string; actor: string };

/** A Quill-style delta over the body, coalesced from Yjs (never the full body). */
export type TextDelta = Array<{ retain: number } | { insert: string } | { delete: number }>;

export type TextDeltaMessage = { type: "text_delta"; textRev: number; delta: TextDelta; actor: string };

export type PresenceMessage = { type: "presence"; peers: Peer[] };

/** A thread was made or changed (a reply, a resolve, an edit): its whole new state, to `comments` subscribers. */
export type CommentMessage = { type: "comment"; thread: CommentThread };

export type ProtocolErrorCode = "read_only" | "conflict" | "bad_request" | "too_large" | "rate_limited";

export type ErrorMessage = { type: "error"; id?: string; code: ProtocolErrorCode; message: string };

export type ServerMessage = HelloMessage | AckMessage | OpBroadcast | TextDeltaMessage | PresenceMessage | CommentMessage | ErrorMessage;

// ---------------------------------------------------------------------------
// Close codes
//
// The server closes sockets only with 1000 or an app code (3000-4999), never
// another protocol code: clients get a small fixed set, and a reserved code
// (1005, 1006: no code was sent) is never echoed back, which runtimes refuse.

export const CLOSE = {
  /** Unsupported frame: a Yjs update that isn't plain text in the body (an embed). */
  unsupported: 4000,
  /** Access revoked (fencing: linkAccess or token change). Do not reconnect with the same credential. */
  forbidden: 4003,
  /** Item not found, deleted or expired: deletion and TTL expiry close every socket with it. Final. */
  notFound: 4004,
  /** Message or update over its size cap. */
  tooLarge: 4009,
  /** Guest exceeded LIMITS.guestWritesPerSecond. */
  rateLimited: 4029,
  /** Sent by the runtime, never by us: a server restart. Clients reconnect. */
  restart: 1012,
} as const;

// ---------------------------------------------------------------------------
// Validation

export type ParseResult = { ok: true; message: ClientMessage } | { ok: false; id?: string; message: string };

const OP_NAMES = new Set(["set", "merge", "del", "push"]);

/** Parses and validates one inbound text frame. Never throws. */
export function parseClientMessage(raw: string): ParseResult {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ok: false, message: "invalid JSON" };
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, message: "expected an object" };
  const o = v as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id : undefined;
  const fail = (message: string): ParseResult => (id === undefined ? { ok: false, message } : { ok: false, id, message });

  switch (o.type) {
    case "op": {
      if (id === undefined || id.length === 0 || id.length > 128) return fail("op needs an id (1-128 chars)");
      if (typeof o.op !== "string" || !OP_NAMES.has(o.op)) return fail("op must be set, merge, del or push");
      if (typeof o.path !== "string" || (o.path !== "" && !o.path.startsWith("/"))) return fail("path must be a JSON pointer");
      if (o.ifRev !== undefined && !(Number.isSafeInteger(o.ifRev) && (o.ifRev as number) >= 0)) return fail("ifRev must be a non-negative integer");
      const ifRev = o.ifRev as number | undefined;
      if (o.op === "del") {
        return { ok: true, message: { type: "op", id, op: "del", path: o.path, ...(ifRev !== undefined ? { ifRev } : {}) } };
      }
      if (!("value" in o) || !isJson(o.value)) return fail("value must be JSON");
      return {
        ok: true,
        message: { type: "op", id, op: o.op as "set" | "merge" | "push", path: o.path, value: o.value, ...(ifRev !== undefined ? { ifRev } : {}) },
      };
    }
    case "text_patch":
      if (id === undefined || id.length === 0 || id.length > 128) return fail("text_patch needs an id (1-128 chars)");
      if (typeof o.oldText !== "string" || typeof o.newText !== "string") return fail("oldText and newText must be strings");
      if (o.oldText.length === 0) return fail("oldText must not be empty");
      return { ok: true, message: { type: "text_patch", id, oldText: o.oldText, newText: o.newText } };
    case "presence":
      if (typeof o.state !== "object" || o.state === null || Array.isArray(o.state) || !isJson(o.state)) {
        return fail("presence state must be a JSON object");
      }
      return { ok: true, message: { type: "presence", state: o.state as Record<string, Json> } };
    default:
      return fail("unknown message type");
  }
}
