import { expect, test } from "bun:test";
import { historyToPrune, preview } from "./history";

const DAY = 86_400_000;
const now = Date.UTC(2026, 5, 10, 12);

test("keeps the newest N", () => {
  const entries = Array.from({ length: 30 }, (_, i) => ({ id: `h${i}`, createdAt: now - i * 60_000 }));
  const pruned = historyToPrune(entries, now, 20, 7);
  expect(pruned).toEqual(entries.slice(20).map((e) => e.id));
});

test("plus the newest of each of the last 7 days", () => {
  const entries = [];
  // 25 entries today, then 3 per day going back 10 days.
  for (let i = 0; i < 25; i++) entries.push({ id: `t${i}`, createdAt: now - i * 60_000 });
  for (let d = 1; d <= 10; d++) for (let k = 0; k < 3; k++) entries.push({ id: `d${d}-${k}`, createdAt: now - d * DAY - k * 3_600_000 });
  const pruned = new Set(historyToPrune(entries, now, 20, 7));
  const kept = entries.filter((e) => !pruned.has(e.id)).map((e) => e.id);
  expect(kept).toEqual([...entries.slice(0, 20).map((e) => e.id), "d1-0", "d2-0", "d3-0", "d4-0", "d5-0", "d6-0"]);
});

test("nothing to prune when small", () => {
  expect(historyToPrune([{ id: "a", createdAt: now - 30 * DAY }], now, 20, 7)).toEqual([]);
});

test("preview", () => {
  expect(preview("short")).toBe("short");
  expect(preview("a".repeat(199) + "😀")).toBe("a".repeat(199));
});
