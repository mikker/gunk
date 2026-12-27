// Human output shows control characters others wrote escaped; --json and asked-for content stay exact.

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { CommentThread } from "@gunk/shared";
import { parseArgs } from "./args";
import { describe as describeMessage } from "./commands/watch";
import { Ctx, GLOBAL_FLAGS } from "./context";
import { terminalSafe } from "./format";
import { apiError, type MockServer, mockServer, run } from "./testing";

const ESC = "\x1b";
const EVIL = `${ESC}]8;;https://evil.test${ESC}\\click${ESC}[2J\r\x07\x7f\x9b31m`;

test("terminalSafe escapes C0 (but newline and tab), DEL and C1, and leaves the rest", () => {
  expect(terminalSafe("a\tb\nc")).toBe("a\tb\nc");
  expect(terminalSafe("héllo 💥 ünïcode")).toBe("héllo 💥 ünïcode");
  expect(terminalSafe(EVIL)).toBe("\\u001b]8;;https://evil.test\\u001b\\click\\u001b[2J\\u000d\\u0007\\u007f\\u009b31m");
  expect(terminalSafe(EVIL)).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  // Inside JSON it's the same value: JSON.stringify leaves DEL and C1 as they are.
  const json = JSON.stringify({ s: "a\x9bb\x7f" });
  expect(JSON.parse(terminalSafe(json))).toEqual({ s: "a\x9bb\x7f" });
});

const thread: CommentThread = {
  id: "cmt_1",
  anchor: { from: "", to: "" } as unknown as CommentThread["anchor"], // shape only: the CLI doesn't read it
  quote: `quoted${EVIL}`,
  comments: [{ id: "c1", text: `hello${EVIL}`, by: { actor: "user:x", name: `Mal${ESC}[31lory` }, createdAt: new Date().toISOString() }],
  resolved: null,
  rev: 1,
  range: { from: 0, to: 6 },
} as CommentThread;

let api: MockServer;
let env: Record<string, string>;
beforeEach(() => {
  api = mockServer({
    "GET /api/items/notes/comments": () => ({ threads: [thread] }),
    "GET /api/items/notes/text": () => new Response(`body${EVIL}`, { headers: { ETag: '"t3"' } }),
    "GET /api/items/bad": () => apiError(404, "not_found", `no item ${ESC}[2J`),
  });
  env = { GUNK_URL: api.url, GUNK_TOKEN: "gk_test", GUNK_CONFIG: "/nonexistent/config.json" };
});
afterEach(() => api.stop());

const noControls = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

test("gunk comments shows comment text, quotes and names escaped; --json keeps them exact", async () => {
  const human = await run(["comments", "notes"], env);
  expect(human.code).toBe(0);
  expect(human.out).toContain("hello\\u001b]8;;https://evil.test");
  expect(human.out).toContain("Mal\\u001b[31lory");
  expect(human.out).not.toMatch(noControls);
  const json = await run(["comments", "notes", "--json"], env);
  expect(json.json.threads[0].comments[0].text).toBe(`hello${EVIL}`);
  expect(json.json.threads[0].quote).toBe(`quoted${EVIL}`);
});

test("a body asked for stays exact; server messages in errors are escaped", async () => {
  expect((await run(["text", "notes"], env)).out).toBe(`body${EVIL}\n`);
  const err = await run(["get", "bad"], env);
  expect(err.code).toBe(1);
  expect(err.err).toContain("no item \\u001b[2J");
  expect(err.err).not.toMatch(noControls);
});

test("gunk watch: human lines escaped, --json lines exact", () => {
  const lines = (json: boolean) => {
    let out = "";
    const ctx = new Ctx(parseArgs(json ? ["--json"] : [], GLOBAL_FLAGS), { stdout: (s) => void (out += s), stderr: () => {}, stdin: async () => "", isTTY: false });
    const m = { type: "comment", thread } as const;
    ctx.line(json ? JSON.stringify(m) : describeMessage(m));
    return out;
  };
  expect(lines(false)).toContain("hello\\u001b]8;;");
  expect(lines(false).trimEnd()).not.toMatch(noControls);
  expect(JSON.parse(lines(true)).thread.comments[0].text).toBe(`hello${EVIL}`);
});
