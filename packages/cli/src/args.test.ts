import { expect, test } from "bun:test";
import { int, oneOf, parseArgs, strs, UsageError } from "./args";

const spec = {
  json: { type: "boolean" },
  server: { type: "string", short: "s" },
  tag: { type: "strings" },
  ttl: { type: "string" },
  read: { type: "boolean" },
  write: { type: "boolean" },
  limit: { type: "string" },
} as const;

test("positionals and flags in any order", () => {
  const a = parseArgs(["item", "--json", "/a", "--ttl", "7d", '{"x":1}'], spec);
  expect(a.positionals).toEqual(["item", "/a", '{"x":1}']);
  expect(a.flags).toEqual({ json: true, ttl: "7d" });
});

test("--name=value, short aliases and repeatable flags", () => {
  const a = parseArgs(["--ttl=30d", "-s", "prod", "--tag", "a", "--tag=b"], spec);
  expect(a.flags.ttl).toBe("30d");
  expect(a.flags.server).toBe("prod");
  expect(strs(a, "tag")).toEqual(["a", "b"]);
});

test("- and negative numbers are positionals; -- ends flags", () => {
  expect(parseArgs(["x", "-"], spec).positionals).toEqual(["x", "-"]);
  expect(parseArgs(["x", "/n", "-5"], spec).positionals).toEqual(["x", "/n", "-5"]);
  expect(parseArgs(["x", "--", "--json", "-z"], spec).positionals).toEqual(["x", "--json", "-z"]);
});

test("a value can look like a flag when it follows a string flag", () => {
  expect(parseArgs(["--ttl", "--json"], spec).flags.ttl).toBe("--json");
});

test("errors", () => {
  expect(() => parseArgs(["--nope"], spec)).toThrow(UsageError);
  expect(() => parseArgs(["-q"], spec)).toThrow("unknown option -q");
  expect(() => parseArgs(["--ttl"], spec)).toThrow("--ttl needs a value");
  expect(() => parseArgs(["--json=1"], spec)).toThrow("takes no value");
  expect(() => parseArgs(["--ttl", "1d", "--ttl", "2d"], spec)).toThrow("given twice");
});

test("oneOf and int", () => {
  expect(oneOf(parseArgs(["--read"], spec), ["read", "write"])).toBe("read");
  expect(oneOf(parseArgs([], spec), ["read", "write"])).toBeUndefined();
  expect(() => oneOf(parseArgs(["--read", "--write"], spec), ["read", "write"])).toThrow("only one of");
  expect(int(parseArgs(["--limit", "20"], spec), "limit")).toBe(20);
  expect(() => int(parseArgs(["--limit", "x"], spec), "limit")).toThrow(UsageError);
});
