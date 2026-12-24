// The agent's own state, kept in pi-durable documents beside the transcript so
// it commits atomically with what it describes (a prompt's scope in the commit
// that admits it). Nothing goes through ctx.storage directly: pi-durable owns
// the object's SQLite, and direct writes can be rolled back with its commits.

import { defineDoc, type LiveState } from "@earendil-works/pi-durable";
import type { TokenScope } from "@gunk/shared";

/** The object's user and its conversations, one per item (G2). */
export type AgentUserState = {
  /** Set on the first prompt; AgentDO is idFromName(uid). */
  uid: string | null;
  /** itemId -> conversationId. */
  items: Record<string, string>;
};

export const AgentUserDoc = defineDoc<AgentUserState>({
  kind: "gunk.agent-user",
  version: 1,
  scope: "session",
  initial: () => ({ uid: null, items: {} }),
  checkpointWhen: () => true,
});

/** A conversation's item, and the scope each of its prompts came with. */
export type AgentItemState = {
  itemId: string;
  /** For the system prompt; refreshed on every prompt. */
  title: string;
  kind: ItemKind;
  /** submissionId -> the scope its prompt came with (per submission, not per user). The newest MAX_SCOPES. */
  scopes: Record<string, TokenScope>;
  /** Set once a prompt ran on a key whose base URL isn't Anthropic's API: clients see its model errors cut (agent-live.ts modelError). */
  redactErrors?: true;
};

export type ItemKind = "document" | "app";

/** Most title characters the system prompt quotes (titles are capped at LIMITS.titleMaxLength; older ones may not be). */
export const MAX_PROMPT_TITLE_CHARS = 200;

/**
 * The system prompt's line about the item. The title stays in the system prompt (G2), quoted as
 * JSON (so it can't break out of its quotes) and cut to MAX_PROMPT_TITLE_CHARS.
 */
export function itemLine(s: Pick<AgentItemState, "itemId" | "title" | "kind">): string {
  const title = s.title.length > MAX_PROMPT_TITLE_CHARS ? `${s.title.slice(0, MAX_PROMPT_TITLE_CHARS)}…` : s.title;
  return `The current item is the ${s.kind} titled ${JSON.stringify(title)} (ID ${s.itemId}).`;
}

export const AgentItemDoc = defineDoc<AgentItemState>({
  kind: "gunk.agent-item",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ itemId: "", title: "", kind: "document", scopes: {} }),
  checkpointWhen: () => true,
});

/** Prompts whose scope is kept per conversation. One a run needs that was dropped reads as "ro". */
export const MAX_SCOPES = 64;

/** Records `scope` for a submission, keeping the newest MAX_SCOPES. A retried requestId keeps its first scope. */
export function recordScope(scopes: Record<string, TokenScope>, submissionId: number, scope: TokenScope): void {
  const key = String(submissionId);
  if (!(key in scopes)) scopes[key] = scope;
  const ids = Object.keys(scopes).map(Number).sort((a, b) => b - a);
  for (const id of ids.slice(MAX_SCOPES)) delete scopes[String(id)];
}

const RANK: Record<TokenScope, number> = { ro: 0, rw: 1, admin: 2 };

/**
 * The scope a run's tools act with: the lowest of the prompts it answers (a
 * steer can only lower it), "admin" capped to "rw" (an admin's agent acts as a
 * plain member, G3). "ro" when the run is unknown or a prompt's scope is missing.
 */
export function runScope(live: LiveState | undefined, scopes: Record<string, TokenScope>): TokenScope {
  const inputs = live?.run?.inputs ?? [];
  if (inputs.length === 0) return "ro";
  let scope: TokenScope = "rw";
  for (const id of inputs) {
    const s = scopes[String(id)];
    if (s === undefined) return "ro";
    if (RANK[s] < RANK[scope]) scope = s;
  }
  return scope;
}
