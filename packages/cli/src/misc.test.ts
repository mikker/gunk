import { expect, test } from "bun:test";
import { attributionHeaders, filePath, pointerPath } from "./client";
import { describeDelta } from "./commands/watch";
import { itemRef } from "./context";
import { jsonArg, pointerArg, revFromEtag } from "./json-arg";
import { COMMANDS, main } from "./main";

test("attribution headers", () => {
  expect(attributionHeaders({})).toEqual({ "Toilet-Harness": "cli" });
  expect(attributionHeaders({ SUPEREGO_THREAD: "t123" })).toEqual({ "Toilet-Harness": "cli", "Toilet-Thread": "t123" });
  expect(attributionHeaders({ TOILET_THREAD: "a", SUPEREGO_THREAD: "b" })["Toilet-Thread"]).toBe("a");
  expect(attributionHeaders({ SUPEREGO_THREAD: "has space" })["Toilet-Thread"]).toBeUndefined();
});

test("pointer and file paths in URLs", () => {
  expect(pointerPath("")).toBe("");
  expect(pointerPath("/todos/t 1")).toBe("/todos/t%201");
  expect(pointerPath("/a~1b/c~0d")).toBe("/a~1b/c~0d");
  expect(filePath("img/a b#.png")).toBe("img/a%20b%23.png");
  expect(pointerArg("todos")).toBe("/todos");
  expect(pointerArg("/")).toBe("");
});

test("json args and etags", async () => {
  const stdin = async () => '{"from":"stdin"}';
  expect(await jsonArg('{"a":[1,2]}', "v", stdin)).toEqual({ a: [1, 2] });
  expect(await jsonArg("-", "v", stdin)).toEqual({ from: "stdin" });
  expect(await jsonArg("-3", "v", stdin)).toBe(-3);
  await expect(jsonArg("hello", "the value", stdin)).rejects.toThrow(`a string needs quotes: '"hello"'`);
  expect(revFromEtag('"d12"')).toBe(12);
  expect(revFromEtag('"t0"')).toBe(0);
  expect(revFromEtag(null)).toBeNull();
});

test("itemRef accepts dashboard URLs", () => {
  expect(itemRef("my-slug")).toBe("my-slug");
  expect(itemRef("https://gunk.work/_/items/01ABC?x=1")).toBe("01ABC");
});

test("describeDelta", () => {
  expect(describeDelta([{ retain: 10 }, { insert: "hi" }, { delete: 3 }])).toBe('@10 +"hi" @12 -3');
});

test("every PLAN §7 command exists, and help works", async () => {
  const names = COMMANDS.map((c) => c.name).sort();
  expect(names).toEqual(
    ["login", "new", "push", "ls", "get", "set", "merge", "append", "del", "text", "watch", "share", "open", "pin", "history", "restore", "export", "import", "rm"].sort(),
  );
  let out = "";
  let err = "";
  const io = { stdout: (s: string) => void (out += s), stderr: (s: string) => void (err += s), stdin: async () => "", isTTY: false };
  expect(await main(["help"], io)).toBe(0);
  expect(out).toContain("append");
  out = "";
  expect(await main(["text", "--help"], io)).toBe(0);
  expect(out).toContain("--replace");
  expect(await main(["nope"], io)).toBe(2);
  expect(await main(["get", "--json"], io)).toBe(2);
  expect(JSON.parse(err.trim().split("\n").at(-1)!).error.code).toBe("usage");
  err = "";
  expect(await main(["ls"], io, { TOILET_CONFIG: "/nonexistent/c.json" })).toBe(1);
  expect(err).toContain("not logged in");
});
