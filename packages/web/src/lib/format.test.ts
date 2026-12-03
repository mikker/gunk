import { expect, test } from "bun:test";
import { formatBytes, hueIndex, initials, relativeTime, shortUntil } from "./format";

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

test("initials", () => {
  expect(initials("Otter")).toBe("OT");
  expect(initials("token:ci-bot")).toBe("CB");
  expect(initials("guest:4f2a")).toBe("4F");
});

test("hueIndex is stable and in range", () => {
  expect(hueIndex("owner", 8)).toBe(hueIndex("owner", 8));
  for (const s of ["a", "token:x", "guest:1234"]) expect(hueIndex(s, 8)).toBeLessThan(8);
});
