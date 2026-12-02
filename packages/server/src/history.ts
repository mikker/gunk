// The history ring (PLAN §3.1, D8): which snapshots to keep. Pure.

const DAY_MS = 86_400_000;

export type HistoryStamp = { id: string; createdAt: number };

/**
 * Keeps the newest `keepRecent` entries, plus the newest entry of each UTC day
 * in the last `days` days (today included). Returns the IDs to delete.
 */
export function historyToPrune(entries: readonly HistoryStamp[], nowMs: number, keepRecent: number, days: number): string[] {
  const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  const keep = new Set(sorted.slice(0, keepRecent).map((e) => e.id));
  const today = Math.floor(nowMs / DAY_MS);
  const seenDays = new Set<number>();
  for (const e of sorted) {
    const day = Math.floor(e.createdAt / DAY_MS);
    if (today - day >= days || seenDays.has(day)) continue;
    seenDays.add(day);
    keep.add(e.id);
  }
  return sorted.filter((e) => !keep.has(e.id)).map((e) => e.id);
}

/** First ~200 characters of the body, for listings. Never splits a surrogate pair. */
export function preview(text: string, max = 200): string {
  if (text.length <= max) return text;
  let end = max;
  const c = text.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return text.slice(0, end);
}
