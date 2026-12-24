// What ⌘K lists for a query here. Empty: a few of this document's actions,
// the making ones (New note, …), then recent documents; the rest wait for a
// query or `>`, so jumping stays a keystroke away.
// Typing: actions and documents ranked together (rank.ts). `>`: actions only.

import type { DocumentHit } from "../lib/documentSearch";
import { ACTIONS } from "./index";
import { combine, parseQuery, score } from "./rank";
import { type Action, type ActionContext, offered, titleOf } from "./registry";

export type Row =
  | { key: string; kind: "action"; action: Action }
  | { key: string; kind: "doc"; hit: DocumentHit }
  /** "Ask: <query>": the query to this item's agent (agent.ask), always last. */
  | { key: string; kind: "ask"; action: Action; query: string };

const GROUPS = ["item", "create", "view", "go", undefined];
/** How many of this document's actions an empty ⌘K shows, in registry order. */
const EMPTY_ITEM_ACTIONS = 3;
const byGroup = (a: Action, b: Action) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group);

export function paletteRows(raw: string, ctx: ActionContext, hits: readonly DocumentHit[], actions: readonly Action[] = ACTIONS): Row[] {
  const { q, actionsOnly } = parseQuery(raw);
  const available = actions.filter((a) => !a.hidden && offered(a, ctx)).sort(byGroup);
  const act = (action: Action): Row => ({ key: `a:${action.id}`, kind: "action", action });
  const doc = (hit: DocumentHit): Row => ({ key: `d:${hit.id}`, kind: "doc", hit });
  if (!q && actionsOnly) return available.map(act);
  if (!q) {
    const loud = available.filter((a) => !a.quiet);
    const item = loud.filter((a) => a.group === "item").slice(0, EMPTY_ITEM_ACTIONS);
    const create = loud.filter((a) => a.group === "create");
    return [...item.map(act), ...create.map(act), ...hits.map(doc)];
  }
  const scored = available.map((a) => ({ item: a, score: score(titleOf(a, ctx), q, a.keywords) }));
  const docs = actionsOnly ? [] : hits.map((hit) => ({ hit, title: hit.title || "Untitled" }));
  const found = combine(scored, docs, q).map((r) => (r.kind === "action" ? act(r.item) : doc(r.item.hit)));
  return actionsOnly ? found : [...found, ...askRow(q, ctx, actions)];
}

/** The agent's "Ask: <query>", where it's on (agent.ask's `when`). */
function askRow(q: string, ctx: ActionContext, actions: readonly Action[]): Row[] {
  const ask = actions.find((a) => a.id === "agent.ask");
  if (!ask || !offered(ask, { ...ctx, ask: q })) return [];
  return [{ key: "ask", kind: "ask", action: ask, query: q }];
}
