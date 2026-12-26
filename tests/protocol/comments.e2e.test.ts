// Comments on an item's text through the CLI and MCP, live to a link visitor's `_ws`.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Api, wsUrl } from "../lib/api";
import { SECRETS, type Server, useServer } from "../lib/server";
import { JsonSocket } from "../lib/sockets";

let server: Server;
let api: Api;
let work: string;

beforeAll(async () => {
  server = await useServer();
  api = new Api(server.base);
  work = await mkdtemp(join(tmpdir(), "gunk-e2e-comments-"));
}, 120_000);

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
  await server?.stop();
});

async function gunk(...args: string[]): Promise<any> {
  // any: CLI JSON output is probed field by field
  const p = Bun.spawn(["bun", join(import.meta.dir, "../../packages/cli/src/main.ts"), ...args, "--json"], {
    cwd: work,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: work, GUNK_CONFIG: join(work, "config.json"), GUNK_URL: server.base, GUNK_TOKEN: SECRETS.BOOTSTRAP_TOKEN, GUNK_HARNESS: "e2e-agent" },
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`gunk ${args.join(" ")} -> ${code}\n${err}\n${out}`);
  return JSON.parse(out);
}

async function mcp(name: string, args: Record<string, unknown>): Promise<any> {
  // any: tool results are loosely shaped JSON
  const res = await fetch(`${server.base}/mcp`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${SECRETS.BOOTSTRAP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json();
  expect(body.result.isError ?? false).toBe(false);
  return JSON.parse(body.result.content[0].text);
}

describe("comments", () => {
  test("CLI and MCP comment, reply and resolve; a link visitor watches them live and can't post", async () => {
    const created = await api.create({ title: "Review me", body: "We ship on Friday unless the tests fail.", linkAccess: "read" });
    const id = created.item.id;
    const sock = await JsonSocket.open(wsUrl(created.viewUrl!, "_ws?subscribe=comments"));
    const hello = await sock.next((m) => m.type === "hello");
    expect(hello.comments).toEqual([]);

    const t = await gunk("comments", id, "add", "Which Friday?", "--quote", "on Friday");
    expect(t).toMatchObject({ quote: "on Friday", range: { from: 8, to: 17 }, comments: [{ text: "Which Friday?", by: { harness: "e2e-agent" } }] });
    const live = await sock.next((m) => m.type === "comment" && m.thread.id === t.id);
    expect(live.thread.comments[0].text).toBe("Which Friday?");

    const replied = await mcp("comment_add", { item: id, thread: t.id, text: "The 14th." });
    expect(replied.comments.map((c: { by: { harness: string } }) => c.by.harness)).toEqual(["e2e-agent", "mcp"]);
    await sock.next((m) => m.type === "comment" && m.thread.comments.length === 2);

    // The text moves; the anchor follows it.
    await api.json("POST", `/api/items/${id}/text/patch`, { oldText: "We ship", newText: "We will ship" });
    const listed = await gunk("comments", id);
    expect(listed.threads).toHaveLength(1);
    expect(listed.threads[0].range).toEqual({ from: 13, to: 22 });

    const resolved = await gunk("comments", id, "resolve", t.id);
    expect(resolved.resolved).toMatchObject({ by: { harness: "e2e-agent" } });
    await sock.next((m) => m.type === "comment" && m.thread.resolved !== null);
    expect((await gunk("comments", id)).threads).toEqual([]);
    expect((await mcp("comment_list", { item: id, resolved: true })).threads).toHaveLength(1);
    expect((await mcp("comment_list", { item: id })).threads).toEqual([]);

    // Without a sign-in there is no posting: the link only reads.
    const anon = await fetch(`${server.base}/api/items/${id}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi", quote: "tests" }),
    });
    expect(anon.status).toBe(401);
    sock.ws.close();
  });
});
