import { expect, test } from "bun:test";
import { GunkError } from "@gunk/shared";
import { expiresAtField, oneOf, optionalOneOf, parseTtlField, teamRefField } from "./fields";

const DAY = 86_400_000;

function message(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof GunkError && e.code === "bad_request") return e.message;
    throw e;
  }
  throw new Error("expected bad_request");
}

test("oneOf names the field and its options", () => {
  expect(oneOf("rw", ["admin", "rw", "ro"] as const, "scope")).toBe("rw");
  expect(message(() => oneOf("root", ["admin", "rw", "ro"] as const, "scope"))).toBe('scope must be "admin", "rw" or "ro"');
  expect(message(() => oneOf(1, ["read", "write"] as const, "role"))).toBe('role must be "read" or "write"');
  expect(optionalOneOf(undefined, ["read", "write"] as const, "role")).toBeUndefined();
});

test("parseTtlField: milliseconds under the cap; null and undefined are left out", () => {
  expect(parseTtlField("2h", 30 * DAY)).toBe(2 * 3_600_000);
  expect(parseTtlField(undefined, DAY)).toBeUndefined();
  expect(parseTtlField(null, DAY)).toBeUndefined();
  expect(message(() => parseTtlField("31d", 30 * DAY))).toBe("ttl must look like 30m, 2h, 7d or 4w (at most 30d)");
  expect(message(() => parseTtlField(7, 30 * DAY))).toContain("ttl must look like");
});

test("expiresAtField: an ISO time, or null", () => {
  const at = Date.parse(expiresAtField("1d")!);
  expect(Math.abs(at - (Date.now() + DAY))).toBeLessThan(5_000);
  expect(expiresAtField(null)).toBeNull();
  expect(message(() => expiresAtField("400d"))).toContain("at most 365d");
});

test("teamRefField: teamId wins, an explicit null included; empty is left out", () => {
  expect(teamRefField({ team: "eng" })).toBe("eng");
  expect(teamRefField({ teamId: "team_1", team: "eng" })).toBe("team_1");
  expect(teamRefField({ teamId: null, team: "eng" })).toBeNull();
  expect(teamRefField({})).toBeUndefined();
  expect(teamRefField({ team: "" })).toBeUndefined();
  expect(message(() => teamRefField({ team: 5 }))).toBe("team must be a team ID or slug, or null");
});
