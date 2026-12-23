// How ⌘K orders what it finds: actions and documents ranked together. An action
// wins on a strong title match ("share", "new"); documents otherwise.

/** At or above this an action comes before documents that aren't an exact title match. */
export const STRONG = 60;
const DOC = 50;
const DOC_EXACT = 95;

/** `>` narrows to actions (as in VS Code). */
export function parseQuery(raw: string): { q: string; actionsOnly: boolean } {
  const t = raw.trimStart();
  return t.startsWith(">") ? { q: t.slice(1).trim(), actionsOnly: true } : { q: raw.trim(), actionsOnly: false };
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How well `query` matches an action's title (0: not at all), or its keywords (weaker). */
export function score(title: string, query: string, keywords: readonly string[] = []): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = title.toLowerCase();
  if (t === q) return 100;
  if (t.startsWith(q)) return 90;
  const ws = words(title);
  if (ws.some((w) => w.startsWith(q))) return 70;
  // "copy link" for "Copy view link": every word of the query starts one of the title's.
  const qs = words(q);
  if (qs.length > 1 && qs.every((x) => ws.some((w) => w.startsWith(x)))) return STRONG;
  if (keywords.some((k) => k.toLowerCase().startsWith(q))) return 45;
  if (t.includes(q)) return 40;
  return 0;
}

export type Ranked<A, D> = { kind: "action"; item: A } | { kind: "doc"; item: D };

/**
 * Scored actions and documents (in the order search returned them), as one list. Ties go to the action
 * when it's a strong match and to the document otherwise.
 */
export function combine<A, D extends { title: string }>(
  actions: readonly { item: A; score: number }[],
  docs: readonly D[],
  query: string,
): Ranked<A, D>[] {
  const q = query.trim().toLowerCase();
  const all = [
    ...actions.filter((a) => a.score > 0).map((a, i) => ({ r: { kind: "action", item: a.item } as Ranked<A, D>, s: a.score, tie: a.score >= STRONG ? 0 : 2, i })),
    ...docs.map((d, i) => ({ r: { kind: "doc", item: d } as Ranked<A, D>, s: d.title.toLowerCase() === q ? DOC_EXACT : DOC, tie: 1, i })),
  ];
  return all.sort((a, b) => b.s - a.s || a.tie - b.tie || a.i - b.i).map((x) => x.r);
}
