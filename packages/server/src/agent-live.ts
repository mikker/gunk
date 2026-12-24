// What the agent's live socket sends (shared/agent-live.ts), from pi-durable's
// conversation view: its entries flattened to AgentEntry, and the parts of
// `pi.live` and `pi.inbox` a drawer shows, as AgentLiveState. Pure: AgentDO
// (agent-do.ts) owns the sockets and the watches.
//
// The browser never sees pi-durable's own shapes (they are experimental, G9):
// each watch call's value is compared with what this socket last sent, and only
// the difference goes out: entries past the newest sent, the live state when it
// changed, and the streamed answer as an append while it only grows.

import type { EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import type { AgentEntry, AgentLiveServerMessage, AgentLiveState, AgentTranscript, Json } from "@gunk/shared";
import { AGENT_BUDGET, AGENT_NO_KEY } from "./agent-keys";

/**
 * Most characters of a tool result's content sent to clients. The drawer shows a result in
 * words ("Read the document") and only an error's message from its content, so a longer one
 * (a read_item window can be 100k characters) goes out as a stub; the transcript keeps it whole
 * for the model.
 */
export const MAX_CLIENT_RESULT_CHARS = 2_000;

/**
 * A model error as clients may see it. A provider other than Anthropic's own API (a base URL the
 * key points elsewhere) could answer anything, an internal service's page included: for those,
 * only the HTTP status, if the error leads with one. The transcript keeps the error whole.
 */
export function modelError(message: string, redact: boolean): string {
  if (!redact) return message;
  const status = /^\s*([1-5]\d\d)(?!\d)/.exec(message)?.[1];
  return status ? `The model provider answered HTTP ${status}.` : "The model request failed.";
}

/** Whether a conversation's model errors are cut to their status: its key's base URL isn't Anthropic's API. */
export function redactsErrors(baseUrl: string | null): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    return !(url.protocol === "https:" && url.hostname === "api.anthropic.com");
  } catch {
    return true;
  }
}

/** A transcript entry, flattened for clients (AgentEntry). `redact`: cut model errors (modelError). */
export function flatten(e: EntryRecord, redact = false): AgentEntry {
  const m = e.model?.[0];
  const out: AgentEntry = { id: e.id, kind: e.kind };
  if (!m) return out;
  out.role = m.role;
  out.content = m.content as unknown as Json;
  if ("timestamp" in m && typeof m.timestamp === "number") out.timestamp = m.timestamp;
  if (m.role === "toolResult") {
    const chars = JSON.stringify(m.content).length;
    if (chars > MAX_CLIENT_RESULT_CHARS) out.content = [{ type: "text", text: `(${chars} characters, not sent)` }];
    out.toolName = m.toolName;
    out.toolCallId = m.toolCallId;
    if (m.isError) out.isError = true;
    if (m.details !== undefined) out.details = m.details as Json;
  }
  if (m.role === "assistant" && m.errorMessage) out.error = modelError(m.errorMessage, redact);
  return out;
}

/**
 * Why a run failed, for clients: a model error from a missing key reads as `agent_no_key`, a spent
 * budget as `agent_budget` (our own errors, whole); another's detail is cut when `redact`.
 */
export function runFailure(reason: string, detail: string | undefined, redact = false): AgentTranscript["runFailure"] {
  if (reason === "model_error" && detail?.includes(AGENT_NO_KEY)) return { reason: AGENT_NO_KEY, detail };
  if (reason === "model_error" && detail?.includes(AGENT_BUDGET)) return { reason: AGENT_BUDGET, detail };
  return detail ? { reason, detail: modelError(detail, redact) } : { reason };
}

/** The view, as far as this module reads it (pi-durable's ConversationView). */
export type ViewLike = { entries: readonly EntryRecord[]; before?: number; docs: Readonly<Record<string, JsonObject>> };

type LiveDocLike = {
  run?: unknown;
  generation?: { message?: { content?: unknown }; retry?: { at: number; error: string } };
  tools?: { callId: string; name: string; status: AgentLiveState["tools"][number]["status"] }[];
  runFailure?: { reason: string; detail?: string };
};
type InboxLike = { items?: { id: number; mode: string; content?: unknown }[] };

/** The live state and the streamed answer's text, from the view's documents. */
export function liveOf(docs: Readonly<Record<string, JsonObject>>, redact = false): { live: AgentLiveState; text: string | null } {
  const l = (docs["pi.live"] ?? {}) as unknown as LiveDocLike;
  const inbox = (docs["pi.inbox"] ?? {}) as unknown as InboxLike;
  const live: AgentLiveState = {
    busy: l.run !== undefined,
    tools: (l.tools ?? []).map((t) => ({ callId: t.callId, name: t.name, status: t.status })),
    retry: l.generation?.retry ? { at: l.generation.retry.at, error: modelError(l.generation.retry.error, redact) } : null,
    runFailure: l.runFailure ? runFailure(l.runFailure.reason, l.runFailure.detail, redact) : null,
    queued: (inbox.items ?? []).filter((i) => i.mode !== "write").map((i) => ({ id: i.id, text: textOf(i.content) })),
  };
  const message = l.generation?.message;
  return { live, text: message ? textOf(message.content) : null };
}

/** The text of message content: a string, or its text blocks joined. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: "text"; text: string } => typeof b === "object" && b !== null && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
}

/** What one watch last sent its socket. */
export type Sent = { entry: number; live: string; text: string | null };

/** The first message of a watch, and what it sent. `after`: the newest entry the client has. */
export function firstMessage(item: string, view: ViewLike, after: number | undefined, redact = false): { msg: AgentLiveServerMessage; sent: Sent } {
  const entries = view.entries.filter((e) => after === undefined || e.id > after).map((e) => flatten(e, redact));
  const { live, text } = liveOf(view.docs, redact);
  const newest = entries.at(-1)?.id ?? Math.max(after ?? 0, view.before ?? 0);
  return {
    msg: { type: "view", item, entries, before: view.before ?? null, live, text },
    sent: { entry: newest, live: JSON.stringify(live), text },
  };
}

/** What changed since `sent`, or null when nothing a client shows did. */
export function nextMessage(item: string, view: ViewLike, sent: Sent, redact = false): { msg: AgentLiveServerMessage; sent: Sent } | null {
  const fresh = view.entries.filter((e) => e.id > sent.entry).map((e) => flatten(e, redact));
  const { live, text } = liveOf(view.docs, redact);
  const liveJson = JSON.stringify(live);
  const msg: Extract<AgentLiveServerMessage, { type: "update" }> = { type: "update", item };
  if (fresh.length) msg.entries = fresh;
  if (liveJson !== sent.live) msg.live = live;
  if (text !== sent.text) {
    if (text !== null && sent.text !== null && text.startsWith(sent.text)) msg.textAppend = text.slice(sent.text.length);
    else msg.text = text;
  }
  if (!msg.entries && !msg.live && !("text" in msg) && !("textAppend" in msg)) return null;
  return { msg, sent: { entry: fresh.at(-1)?.id ?? sent.entry, live: liveJson, text } };
}
