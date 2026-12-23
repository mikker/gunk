// What ⌘K lists for a query here. Empty: what applies here (this document's
// actions first, then the rest that aren't `quiet`), then recent documents.
// Typing: actions and documents ranked together (rank.ts). `>`: actions only.

import type { DocumentHit } from "../lib/documentSearch";
import { ACTIONS } from "./index";
import { combine, parseQuery, score } from "./rank";
import { type Action, type ActionContext, offered, titleOf } from "./registry";

export type Row = { key: string; kind: "action"; action: Action } | { key: string; kind: "doc"; hit: DocumentHit };

const GROUPS = ["item", "create", "view", "go", undefined];
const byGroup = (a: Action, b: Action) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group);

export function paletteRows(raw: string, ctx: ActionContext, hits: readonly DocumentHit[], actions: readonly Action[] = ACTIONS): Row[] {
  const { q, actionsOnly } = parseQuery(raw);
  const available = actions.filter((a) => !a.hidden && offered(a, ctx)).sort(byGroup);
  const act = (action: Action): Row => ({ key: `a:${action.id}`, kind: "action", action });
  const doc = (hit: DocumentHit): Row => ({ key: `d:${hit.id}`, kind: "doc", hit });
  if (!q) return actionsOnly ? available.map(act) : [...available.filter((a) => !a.quiet).map(act), ...hits.map(doc)];
  const scored = available.map((a) => ({ item: a, score: score(titleOf(a, ctx), q, a.keywords) }));
  const docs = actionsOnly ? [] : hits.map((hit) => ({ hit, title: hit.title || "Untitled" }));
  return combine(scored, docs, q).map((r) => (r.kind === "action" ? act(r.item) : doc(r.item.hit)));
}
