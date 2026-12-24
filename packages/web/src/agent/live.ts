// The agent's live socket (/api/agent/ws, shared/agent-live.ts) for this tab:
// one socket for the user, watching the conversations of the items whose
// drawers are open. It reconnects with backoff and resumes each watch after the
// newest entry it has, so a drop costs only what was missed. Prompts, Stop and
// older pages go over HTTP.

import { AGENT_CLOSE, AGENT_REFUSAL, type AgentLiveClientMessage, type AgentLiveServerMessage } from "@gunk/shared";
import { Api, ApiError } from "../lib/api";
import { subscribeAvailability } from "./available";
import { applyMessage, applyPage, type Conversation, EMPTY, newest, type Pending, settlePending } from "./conversation";

export type AgentProblem =
  | { kind: "no_key" }
  /** The monthly budget on the org key is spent. */
  | { kind: "budget"; spentUsd: number | null; limitUsd: number | null }
  /** Too many prompts in a minute. */
  | { kind: "rate_limited" }
  | { kind: "signed_out" }
  /** This tab's socket was closed for a newer one (another tab); it waits for a click or focus. */
  | { kind: "replaced" }
  | { kind: "gone" }
  | { kind: "failed"; message: string };

export type ConversationStore = {
  state: Conversation;
  pending: Pending[];
  problem: AgentProblem | null;
  /** The socket is open and this conversation's view has arrived. */
  live: boolean;
};

type Entry = ConversationStore & { refs: number; listeners: Set<() => void> };

const IDLE_CLOSE_MS = 30_000;

let ws: WebSocket | null = null;
let attempts = 0;
let retry: ReturnType<typeof setTimeout> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
/** Set when the socket closed 4001; cleared once the server answers us as signed in again (below). */
let signedOut = false;
/** Set when AgentDO closed this socket for a newer one (too many tabs); cleared by reconnect(). */
let replaced = false;
let seq = 0;
const stores = new Map<string, Entry>();

// A fresh GET /api/agent/key answered (the item page asks on load and every half minute): signed in again.
subscribeAvailability(() => {
  signedOut = false;
});

function entry(item: string): Entry {
  let e = stores.get(item);
  if (!e) stores.set(item, (e = { state: EMPTY, pending: [], problem: null, live: false, refs: 0, listeners: new Set() }));
  return e;
}

function update(item: string, f: (e: Entry) => Partial<ConversationStore>): void {
  const e = entry(item);
  Object.assign(e, f(e));
  e.pending = settlePending(e.pending, e.state);
  for (const l of e.listeners) l();
}

function send(m: AgentLiveClientMessage): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

function watchMessage(item: string): AgentLiveClientMessage {
  const after = newest(entry(item).state);
  return after === undefined ? { type: "watch", item } : { type: "watch", item, after };
}

/**
 * AgentDO keeps a few sockets per user and closes the oldest with 1008, or 1000 "replaced" on a runtime that
 * refuses 1008 from a server (agent-do.ts). Reconnecting on our own would knock the newer tab off in turn.
 */
export function isReplacedClose(code: number, reason: string): boolean {
  return code === 1008 || (code === 1000 && reason === "replaced");
}

function connect(): void {
  if (ws || signedOut || replaced) return;
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/agent/ws`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    attempts = 0;
    for (const [item, e] of stores) if (e.refs > 0) send(watchMessage(item));
  };
  sock.onmessage = (ev) => {
    let m: AgentLiveServerMessage;
    try {
      m = JSON.parse(String(ev.data)) as AgentLiveServerMessage;
    } catch {
      return;
    }
    if (m.type === "error") {
      if (m.item) update(m.item, () => ({ problem: m.code === "not_found" ? { kind: "gone" } : { kind: "failed", message: m.message }, live: false }));
      return;
    }
    update(m.item, (e) => ({ state: applyMessage(e.state, m), live: true, ...(e.problem?.kind === "gone" ? { problem: null } : {}) }));
  };
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    ws = null;
    for (const [item] of stores) update(item, () => ({ live: false }));
    if (isReplacedClose(ev.code, ev.reason)) {
      replaced = true;
      for (const [item, e] of stores) if (e.refs > 0) update(item, () => ({ problem: { kind: "replaced" } }));
      return;
    }
    if (ev.code === AGENT_CLOSE.unauthorized) {
      signedOut = true;
      for (const [item, e] of stores) if (e.refs > 0) update(item, () => ({ problem: { kind: "signed_out" } }));
      return;
    }
    if (![...stores.values()].some((e) => e.refs > 0)) return;
    // 1 s, 2 s, 4 s … 15 s, with jitter.
    const delay = Math.min(15_000, 1000 * 2 ** attempts++) * (0.75 + Math.random() * 0.5);
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, delay);
  };
}

/** Starts watching `item`'s conversation; returns the stop. */
export function watchConversation(item: string): () => void {
  const e = entry(item);
  e.refs++;
  if (idle) clearTimeout(idle);
  idle = null;
  if (e.refs === 1) {
    if (ws?.readyState === WebSocket.OPEN) send(watchMessage(item));
    else if (replaced) update(item, () => ({ problem: { kind: "replaced" } }));
    else connect();
  }
  return () => {
    e.refs--;
    if (e.refs > 0) return;
    send({ type: "unwatch", item });
    update(item, () => ({ live: false }));
    if ([...stores.values()].some((x) => x.refs > 0)) return;
    if (retry) clearTimeout(retry);
    retry = null;
    idle = setTimeout(() => {
      idle = null;
      const s = ws;
      ws = null;
      s?.close(1000);
    }, IDLE_CLOSE_MS);
  };
}

export function conversation(item: string): ConversationStore {
  return entry(item);
}

export function subscribeConversation(item: string, l: () => void): () => void {
  const e = entry(item);
  e.listeners.add(l);
  return () => void e.listeners.delete(l);
}

/** The page before the oldest entry held. */
export async function loadEarlier(item: string): Promise<void> {
  const before = entry(item).state.earlier;
  if (before === null) return;
  const page = await Api.agentTranscript(item, { before });
  update(item, (e) => ({ state: applyPage(e.state, page) }));
}

/** Takes the socket back after another tab replaced it: on the drawer's Reconnect, or when this tab gets focus. */
export function reconnect(): void {
  if (!replaced) return;
  replaced = false;
  for (const [item, e] of stores) if (e.problem?.kind === "replaced") update(item, () => ({ problem: null }));
  if ([...stores.values()].some((e) => e.refs > 0)) connect();
}

// Focus says this is the tab in use: take the socket back if another tab had it.
globalThis.addEventListener?.("focus", () => reconnect());

/** Sends a prompt to the item's conversation. False when it was refused (the problem says why). */
export async function sendPrompt(item: string, text: string): Promise<boolean> {
  const content = text.trim();
  if (!content) return false;
  const key = `p${++seq}`;
  update(item, (e) => ({ pending: [...e.pending, { key, text: content, after: newest(e.state) ?? 0 }], problem: null }));
  const requestId = crypto.randomUUID();
  try {
    try {
      await Api.agentPrompt(item, content, requestId);
    } catch (e) {
      // A dropped connection: the same requestId again can't make a second prompt.
      if (e instanceof ApiError) throw e;
      await Api.agentPrompt(item, content, requestId);
    }
    // Accepted, so signed in (again, after a 4001 maybe), and this is the tab in use.
    signedOut = false;
    if (replaced) reconnect();
    else if (!ws) connect();
    return true;
  } catch (e) {
    update(item, (x) => ({ pending: x.pending.filter((p) => p.key !== key), problem: problemOf(e) }));
    return false;
  }
}

export async function stopRun(item: string): Promise<void> {
  try {
    await Api.agentAbort(item);
  } catch (e) {
    update(item, () => ({ problem: problemOf(e) }));
  }
}

export function clearProblem(item: string): void {
  update(item, () => ({ problem: null }));
}

export function problemOf(e: unknown): AgentProblem {
  const reason = e instanceof ApiError ? e.details?.reason : undefined;
  if (reason === AGENT_REFUSAL.noKey) return { kind: "no_key" };
  if (reason === AGENT_REFUSAL.budget) {
    const d = (e as ApiError).details!;
    return { kind: "budget", spentUsd: typeof d.spentUsd === "number" ? d.spentUsd : null, limitUsd: typeof d.limitUsd === "number" ? d.limitUsd : null };
  }
  if (reason === AGENT_REFUSAL.rate || (e instanceof ApiError && e.status === 429)) return { kind: "rate_limited" };
  if (e instanceof ApiError && e.status === 401) return { kind: "signed_out" };
  if (e instanceof ApiError && e.status === 404) return { kind: "gone" };
  return { kind: "failed", message: e instanceof Error ? e.message : String(e) };
}

/** For tests. */
export function resetAgentLive(): void {
  stores.clear();
  ws = null;
  signedOut = false;
  replaced = false;
  attempts = 0;
}
