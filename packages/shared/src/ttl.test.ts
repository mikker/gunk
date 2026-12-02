import { expect, test } from "bun:test";
import { expiresAtFromTtl, parseTtl } from "./ttl";

test("parses s, m, h, d, w", () => {
  expect(parseTtl("30d")).toBe(30 * 86_400_000);
  expect(parseTtl("7d")).toBe(7 * 86_400_000);
  expect(parseTtl("2h")).toBe(7_200_000);
  expect(parseTtl("15m")).toBe(900_000);
  expect(parseTtl("90s")).toBe(90_000);
  expect(parseTtl("2w")).toBe(14 * 86_400_000);
});

test("rejects junk, zero and too long", () => {
  for (const s of ["", "d", "0d", "-1d", "1.5h", "1y", "1 d", "01d", "30D", "366d", "1000000d"]) expect(parseTtl(s)).toBeNull();
  expect(parseTtl("365d")).not.toBeNull();
  expect(parseTtl("2d", 86_400_000)).toBeNull();
});

test("expiresAtFromTtl", () => {
  expect(expiresAtFromTtl("1h", Date.UTC(2026, 0, 1))).toBe("2026-01-01T01:00:00.000Z");
  expect(expiresAtFromTtl("nope")).toBeNull();
});
