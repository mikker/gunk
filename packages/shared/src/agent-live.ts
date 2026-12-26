// The agent's live socket, GET /api/agent/ws (PLAN-AGENT §2): what the browser
// and AgentDO say to each other. The socket is the user's own (one AgentDO per
// user); it watches item conversations. Prompts, aborts and older pages go over
// HTTP (/api/agent/items/:item/…); the socket only reports.
//
// Client → server:
//   { type: "watch", item, after? }  watch the item's conversation (a verified item ID).
//                                    `after`: the newest entry the client has, to resume
//                                    after a drop; without it, the newest entries.
//   { type: "unwatch", item }
//
// Server → client, per watched item:
//   view    the first value of a watch: a window of entries (oldest first) and the
//           live state. `before` is the entry just before the window (null: the window
//           starts the conversation). A client whose newest entry is older than `before`
//           missed some: it pages them with GET …/transcript?before=.
//   update  what each commit (or batch of commits) changed: new entries, the live state
//           when it changed, the streamed answer's text (`text` whole, or `textAppend`).
//   error   a watch was refused or ended: not_found (no such item, or access lost),
//           bad_request (a malformed message).
// A watch on an item without a conversation yet starts once its first prompt creates one.
//
// Close codes: AGENT_CLOSE.unauthorized when the user is disabled or gone (don't
// reconnect without signing in again); 1012 on a restart (reconnect and resume).

import type { ErrorCode } from "./errors";
import type { Json } from "./json";
import type { AgentEntry, AgentTranscript } from "./rpc";

/** What is happening in a conversation now, beyond its committed entries. */
export type AgentLiveState = {
  /** A run is going. */
  busy: boolean;
  /** The current tool round, in call order. */
  tools: { callId: string; name: string; status: "pending" | "running" | "sleeping" | "waiting" | "done" }[];
  /** A model request failed and is retried `at` (ms since the epoch). */
  retry: { at: number; error: string } | null;
  /** Why the newest run ended without an answer, until the next starts. */
  runFailure: AgentTranscript["runFailure"];
  /** Prompts waiting for the run to finish, oldest first. */
  queued: { id: number; text: string }[];
};

export type AgentLiveClientMessage = { type: "watch"; item: string; after?: number } | { type: "unwatch"; item: string };

export type AgentLiveServerMessage =
  | { type: "view"; item: string; entries: AgentEntry[]; before: number | null; live: AgentLiveState; text: string | null }
  | { type: "update"; item: string; entries?: AgentEntry[]; live?: AgentLiveState; text?: string | null; textAppend?: string }
  | { type: "error"; item?: string; code: ErrorCode; message: string };

export const AGENT_CLOSE = {
  /** The user is disabled or no longer exists. Final until they sign in again. */
  unauthorized: 4001,
} as const;

/** The most items one socket watches at once. */
export const AGENT_MAX_WATCHES = 16;

/** Parses a client frame; null for anything malformed. */
export function parseAgentLiveMessage(raw: string | ArrayBuffer): AgentLiveClientMessage | null {
  if (typeof raw !== "string" || raw.length > 1024) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  const o = m as Record<string, unknown>;
  if (typeof o.item !== "string" || o.item === "" || o.item.length > 100) return null;
  if (o.type === "unwatch") return { type: "unwatch", item: o.item };
  if (o.type !== "watch") return null;
  if (o.after === undefined) return { type: "watch", item: o.item };
  if (typeof o.after !== "number" || !Number.isSafeInteger(o.after) || o.after < 0) return null;
  return { type: "watch", item: o.item, after: o.after };
}

/**
 * What an edit tool (edit_body, update_data, and the file tools) reports in its result's `details`:
 * the revision it made (or, for a file, which file and how many lines it added and removed), and,
 * when it could work one out, how to take the edit back without touching anything else (the
 * drawer's Undo).
 */
export type AgentEditDetails = { itemId: string; textRev?: number; dataRev?: number; file?: AgentFileChange; undo?: AgentUndo };

/** A file the agent wrote or deleted: its path, and lines added and removed (whole lines, after trimming what's common). */
export type AgentFileChange = { path: string; added: number; removed: number; created?: true; deleted?: true };

export type AgentUndo =
  /**
   * The edit's span with a little context around it (`oldText`, as it is after the edit), unique in the
   * body, and what it was before (`newText`). Undo replaces it while it is still there exactly once, at
   * the body's start (`atStart`) or end (`atEnd`) when its context reached them.
   */
  | { kind: "text"; oldText: string; newText: string; atStart?: true; atEnd?: true }
  /**
   * The value at `path` right before and right after the edit (absent: no value there). Undo
   * puts `before` back only while the value is still `after`.
   */
  | { kind: "data"; path: string; before?: { value: Json }; after?: { value: Json } }
  /**
   * A file the agent wrote or deleted. `etag`: the file's R2 etag as the agent left it (absent: it
   * deleted the file); `before`: its text before (absent: there was no such file). Undo writes
   * `before` back (or deletes the file) only while the file is still at `etag` (still absent),
   * with If-Match (If-None-Match: *) on the file API.
   */
  | { kind: "file"; path: string; etag?: string; before?: { text: string } };

/** `text` with the edit `u` describes taken back, or null when that edit isn't there as it was any more. */
export function applyTextUndo(text: string, u: Extract<AgentUndo, { kind: "text" }>): string | null {
  const at = text.indexOf(u.oldText);
  if (u.oldText === "" || at === -1 || text.indexOf(u.oldText, at + 1) !== -1) return null;
  if (u.atStart && at !== 0) return null;
  if (u.atEnd && at + u.oldText.length !== text.length) return null;
  return text.slice(0, at) + u.newText + text.slice(at + u.oldText.length);
}
