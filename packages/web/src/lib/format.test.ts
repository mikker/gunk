import { expect, test } from "bun:test";
import { actorName, docStamp, formatBytes, hueIndex, relativeTime, shortAgo, shortUntil } from "./format";

test("formatBytes", () => {
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(2048)).toBe("2.0 KB");
  expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
});

test("relativeTime", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  expect(relativeTime("2026-01-10T11:59:50Z", now)).toBe("just now");
  expect(relativeTime("2026-01-10T11:57:00Z", now)).toBe("3 minutes ago");
  expect(relativeTime("2026-01-12T12:00:00Z", now)).toBe("in 2 days");
});

test("shortUntil", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  expect(shortUntil("2026-01-10T12:00:30Z", now)).toBe("soon");
  expect(shortUntil("2026-01-10T12:20:00Z", now)).toBe("20m");
  expect(shortUntil("2026-01-10T17:00:00Z", now)).toBe("5h");
  expect(shortUntil("2026-01-17T12:00:00Z", now)).toBe("7d");
});

test("hueIndex is stable and in range", () => {
  expect(hueIndex("owner", 8)).toBe(hueIndex("owner", 8));
  for (const s of ["a", "token:x", "guest:1234"]) expect(hueIndex(s, 8)).toBeLessThan(8);
});

test("docStamp", () => {
  const t0 = Date.parse("2026-12-01T10:00:00Z");
  const at = (ms: number) => new Date(t0 + ms).toISOString();
  const owner = { actor: "owner" };
  expect(docStamp({ createdAt: at(0), updatedAt: at(5_000), createdBy: owner, updatedBy: owner }, t0 + 10_000)).toBe("Created just now");
  expect(docStamp({ createdAt: at(0), updatedAt: at(0), createdBy: { actor: "token:codex" }, updatedBy: owner }, t0 + 2 * 3_600_000)).toBe("Created 2 hours ago by codex");
  expect(docStamp({ createdAt: at(0), updatedAt: at(3_600_000), createdBy: owner, updatedBy: { actor: "guest:3fa2" } }, t0 + 3_780_000)).toBe("Updated 3 minutes ago by Guest 3fa2");
  expect(docStamp({ createdAt: at(0), updatedAt: at(3_600_000), createdBy: owner, updatedBy: owner }, t0 + 3_780_000)).toBe("Updated 3 minutes ago");
});

test("docStamp names other users", () => {
  const t0 = Date.parse("2026-12-01T10:00:00Z");
  const at = (ms: number) => new Date(t0 + ms).toISOString();
  const ada = { actor: "user:usr_ada", name: "Ada" };
  const m = { createdAt: at(0), updatedAt: at(3_600_000), createdBy: ada, updatedBy: ada };
  expect(docStamp(m, t0 + 3_780_000, "usr_bob")).toBe("Updated 3 minutes ago by Ada");
  expect(docStamp(m, t0 + 3_780_000, "usr_ada")).toBe("Updated 3 minutes ago");
});

test("actorName", () => {
  expect(actorName("owner")).toBe("You");
  expect(actorName("owner", null, "usr_bob")).toBe("Owner");
  expect(actorName("user:usr_ada", "Ada", "usr_bob")).toBe("Ada");
  expect(actorName("user:usr_ada", "Ada", "usr_ada")).toBe("You");
  expect(actorName("user:usr_ada")).toBe("Someone");
  expect(actorName("token:ci")).toBe("ci");
  expect(actorName("guest:3fa2")).toBe("Guest 3fa2");
});

test("shortAgo", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  expect(shortAgo("2026-01-10T11:59:30Z", now)).toBe("now");
  expect(shortAgo("2026-01-10T12:00:30Z", now)).toBe("now");
  expect(shortAgo("2026-01-10T11:55:00Z", now)).toBe("5m");
  expect(shortAgo("2026-01-10T09:00:00Z", now)).toBe("3h");
  expect(shortAgo("2026-01-08T12:00:00Z", now)).toBe("2d");
  expect(shortAgo("2025-12-20T12:00:00Z", now)).toBe("3w");
  expect(shortAgo("2025-09-01T12:00:00Z", now)).toBe("4mo");
  expect(shortAgo("2024-12-01T12:00:00Z", now)).toBe("1y");
});
