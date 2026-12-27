import { expect, test } from "bun:test";
import { KIT_CSS, KIT_GUIDE, KIT_VERSION } from "@gunk/kit";
import { attributionHeaders, filePath, pointerPath } from "./client";
import { describeDelta } from "./commands/watch";
import { itemRef } from "./context";
import { jsonArg, pointerArg, revFromEtag } from "./json-arg";
import { COMMANDS, main } from "./main";

test("attribution headers", () => {
  expect(attributionHeaders({})).toEqual({ "Gunk-Harness": "cli" });
  expect(attributionHeaders({ GUNK_THREAD: "t123" })).toEqual({ "Gunk-Harness": "cli", "Gunk-Thread": "t123" });
  expect(attributionHeaders({ GUNK_THREAD: "has space" })["Gunk-Thread"]).toBeUndefined();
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
    ["login", "new", "fork", "push", "ls", "get", "links", "backlinks", "set", "merge", "append", "del", "text", "watch", "comments", "share", "open", "pin", "history", "restore", "export", "import", "rm", "update", "templates", "kit", "whoami", "teams", "invite", "tokens", "config"].sort(),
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
  expect(await main(["ls"], io, { GUNK_CONFIG: "/nonexistent/c.json" })).toBe(1);
  expect(err).toContain("not logged in");
  err = "";
  // From source no server is built in: with none logged in, update says so rather than guess one.
  expect(await main(["update", "--check"], io, { GUNK_CONFIG: "/nonexistent/c.json" })).toBe(1);
  expect(err).toContain("no server to update from: run `gunk login <url>` first");
});

test("kit prints the bundled guide or stylesheet, offline", async () => {
  let out = "";
  const io = { stdout: (s: string) => void (out += s), stderr: () => {}, stdin: async () => "", isTTY: false };
  const env = { GUNK_CONFIG: "/nonexistent/c.json" };
  expect(await main(["kit"], io, env)).toBe(0);
  expect(out).toBe(KIT_GUIDE.endsWith("\n") ? KIT_GUIDE : KIT_GUIDE + "\n");
  expect(out).toContain('<link rel="stylesheet" href="/_kit.css">');
  out = "";
  expect(await main(["kit", "--css"], io, env)).toBe(0);
  expect(out).toBe(KIT_CSS);
  out = "";
  expect(await main(["kit", "--json"], io, env)).toBe(0);
  expect(JSON.parse(out)).toEqual({ version: KIT_VERSION, guide: KIT_GUIDE });
  out = "";
  expect(await main(["kit", "--css", "--json"], io, env)).toBe(0);
  expect(JSON.parse(out)).toEqual({ version: KIT_VERSION, css: KIT_CSS });
  expect(await main(["kit", "extra"], io, env)).toBe(2);
});

test("templates are listed without a server, and an unknown one is a usage error", async () => {
  let out = "";
  let err = "";
  const io = { stdout: (s: string) => void (out += s), stderr: (s: string) => void (err += s), stdin: async () => "", isTTY: false };
  const env = { GUNK_CONFIG: "/nonexistent/c.json" };
  expect(await main(["templates", "--json"], io, env)).toBe(0);
  expect(JSON.parse(out).templates.map((t: { name: string }) => t.name)).toContain("canvas");
  out = "";
  expect(await main(["new", "--template", "LIST"], io, env)).toBe(0);
  expect(out).toContain("canvas");
  expect(await main(["new", "--template", "nope"], io, env)).toBe(2);
  expect(err).toContain('no template called "nope"');
  err = "";
  expect(await main(["new", "--template", "canvas", "--data", "[1]"], io, env)).toBe(2);
  expect(err).toContain("JSON object");
});

test("watch: which failures reconnect and which end it", async () => {
  const { afterClose, mintFailure } = await import("./commands/watch");
  const { ApiError } = await import("./client");
  expect(afterClose(4003)).toBe("reconnect"); // share change or expired capability: mint a new one
  expect(afterClose(1006)).toBe("reconnect");
  expect(afterClose(1012)).toBe("reconnect");
  expect(afterClose(4004)).toBe("exit");
  expect(afterClose(1001)).toBe("reconnect"); // a proxy or runtime going away, not the item
  expect(mintFailure(new ApiError(0, "network", "ECONNREFUSED"))).toBe("retry");
  expect(mintFailure(new ApiError(503, "unavailable", "x"))).toBe("retry");
  expect(mintFailure(new ApiError(429, "rate_limited", "x"))).toBe("retry");
  for (const s of [401, 403, 404, 410]) expect(mintFailure(new ApiError(s, "x", "x"))).toBe("fatal");
});

test("login: --token-stdin is exclusive with --token and --password-stdin, and needs a token", async () => {
  let err = "";
  const io = { stdout: () => {}, stderr: (s: string) => void (err += s), stdin: async () => "  \n", isTTY: false };
  const env = { GUNK_CONFIG: "/nonexistent/c.json" };
  expect(await main(["login", "http://127.0.0.1:1", "--token-stdin", "--token", "x"], io, env)).toBe(2);
  expect(err).toContain("use only one of --token, --token-stdin");
  err = "";
  expect(await main(["login", "http://127.0.0.1:1", "--token-stdin"], io, env)).toBe(2);
  expect(err).toContain("empty token");
  let out = "";
  await main(["login", "--help"], { ...io, stdout: (s: string) => void (out += s) }, env);
  expect(out).toContain("prefer --token-stdin");
});

test("--skill prints the embedded SKILL.md", async () => {
  let out = "";
  const io = { stdout: (s: string) => void (out += s), stderr: () => {}, stdin: async () => "", isTTY: false };
  expect(await main(["--skill"], io)).toBe(0);
  const file = await Bun.file(new URL("../SKILL.md", import.meta.url)).text();
  expect(out.trimEnd()).toBe(file.trimEnd());
  expect(out).toStartWith("---\nname: gunk\n");
  out = "";
  expect(await main(["skill"], io)).toBe(0);
  expect(out.trimEnd()).toBe(file.trimEnd());
});
