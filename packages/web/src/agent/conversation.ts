// An item's agent conversation in the browser: what the live socket and the
// transcript API sent, merged. Pure: agent/live.ts feeds it; rows.ts turns it
// into what the drawer shows.

import type { AgentEntry, AgentLiveServerMessage, AgentLiveState, AgentTranscript, Json } from "@gunk/shared";

export type Conversation = {
  /** Oldest first, unique by id. */
  entries: AgentEntry[];
  /** Pass as `before` to load the page before `entries` (null: they start the conversation). */
  earlier: number | null;
  live: AgentLiveState;
  /** The answer streaming now. */
  text: string | null;
  /** The first view (or transcript) arrived. */
  loaded: boolean;
};

export const IDLE: AgentLiveState = { busy: false, tools: [], retry: null, runFailure: null, queued: [] };
export const EMPTY: Conversation = { entries: [], earlier: null, live: IDLE, text: null, loaded: false };

export const newest = (c: Conversation): number | undefined => c.entries.at(-1)?.id;

/** `a` and `b` merged by id, oldest first. */
function union(a: readonly AgentEntry[], b: readonly AgentEntry[]): AgentEntry[] {
  if (b.length === 0) return a as AgentEntry[];
  const last = a.at(-1)?.id ?? -1;
  if (b[0]!.id > last) return [...a, ...b];
  const byId = new Map(a.map((e) => [e.id, e]));
  for (const e of b) byId.set(e.id, e);
  return [...byId.values()].sort((x, y) => x.id - y.id);
}

/** A message from the live socket, applied. */
export function applyMessage(c: Conversation, m: AgentLiveServerMessage): Conversation {
  if (m.type === "error") return c;
  if (m.type === "view") {
    const have = newest(c);
    // The window starts past what we have: we missed entries in between. Keep the window; the rest pages in as "earlier".
    const gap = m.before !== null && (have === undefined || m.before > have);
    return {
      entries: gap ? m.entries : union(c.entries, m.entries),
      earlier: gap ? m.before : c.loaded || have !== undefined ? c.earlier : m.before,
      live: m.live,
      text: m.text,
      loaded: true,
    };
  }
  let text = c.text;
  if ("text" in m) text = m.text ?? null;
  if (m.textAppend !== undefined) text = (text ?? "") + m.textAppend;
  return { ...c, entries: m.entries ? union(c.entries, m.entries) : c.entries, live: m.live ?? c.live, text };
}

/** A page from GET …/transcript, merged: the newest page at first, or one before `earlier`. */
export function applyPage(c: Conversation, t: AgentTranscript): Conversation {
  const first = c.entries[0]?.id;
  const older = first !== undefined && (t.entries.at(-1)?.id ?? 0) < first;
  return {
    entries: union(c.entries, t.entries),
    earlier: older || !c.loaded ? t.before : c.earlier,
    live: c.loaded ? c.live : { ...IDLE, busy: t.busy, runFailure: t.runFailure },
    text: c.text,
    loaded: true,
  };
}

export type Block = { type: string; text?: string; id?: string; name?: string; arguments?: Record<string, Json> };
export const blocks = (e: AgentEntry): Block[] => (Array.isArray(e.content) ? (e.content as Block[]) : []);
export const textOf = (content: Json | undefined): string =>
  typeof content === "string" ? content : Array.isArray(content) ? (content as Block[]).filter((b) => b.type === "text").map((b) => b.text ?? "").join("") : "";

/** A prompt sent but not seen yet: `after` is the newest entry when it was sent. */
export type Pending = { key: string; text: string; after: number };

/** The pending prompts the conversation doesn't show yet: one shows once an entry or queued prompt with its text does. */
export function settlePending(pending: readonly Pending[], c: Conversation): Pending[] {
  if (pending.length === 0) return pending as Pending[];
  const used = new Set<string>();
  const seen = [
    ...c.entries.filter((e) => e.role === "user").map((e) => ({ key: `e${e.id}`, id: e.id, text: textOf(e.content) })),
    ...c.live.queued.map((q) => ({ key: `q${q.id}`, id: Number.MAX_SAFE_INTEGER, text: q.text })),
  ];
  const left = pending.filter((p) => {
    const hit = seen.find((s) => !used.has(s.key) && s.id > p.after && s.text === p.text);
    if (hit) used.add(hit.key);
    return !hit;
  });
  return left.length === pending.length ? (pending as Pending[]) : left;
}
