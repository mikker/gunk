// POST /mcp in workerd: the real Worker, IndexDO, ItemDO and R2.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { LEGACY_VERSIONS, MODERN_VERSION } from "./mcp";
import { KIT_GUIDE } from "@gunk/kit";
import { INSTRUCTIONS, TOOLS } from "./mcp-tools";

const ORIGIN = "https://gunk.test";
const ADMIN = env.BOOTSTRAP_TOKEN;

type RpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: Record<string, unknown> & { content?: { type: string; text: string }[]; isError?: boolean };
  error?: { code: number; message: string; data?: unknown };
};

let seq = 0;
let n = 0;
/** Storage persists across tests in a file: keep slugs unique. */
function uid(p: string): string {
  return `${p}-${Date.now().toString(36)}${n++}`;
}

function post(body: unknown, headers: Record<string, string> = {}, token: string | null = ADMIN): Promise<Response> {
  return SELF.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** A legacy-era request (after initialize), as Claude Code and Codex send today. */
async function rpc(method: string, params?: Record<string, unknown>, token = ADMIN): Promise<RpcResponse> {
  const r = await post(
    { jsonrpc: "2.0", id: ++seq, method, ...(params ? { params } : {}) },
    { "MCP-Protocol-Version": "2025-11-25" },
    token,
  );
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("application/json");
  return (await r.json()) as RpcResponse;
}

/** A modern (2026-07-28) request: version in _meta and headers. */
function modern(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Response> {
  const name: Record<string, string> = typeof params.name === "string" ? { "Mcp-Name": params.name } : {};
  return post(
    {
      jsonrpc: "2.0",
      id: ++seq,
      method,
      params: {
        ...params,
        _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION, "io.modelcontextprotocol/clientCapabilities": {} },
      },
    },
    { "MCP-Protocol-Version": MODERN_VERSION, "Mcp-Method": method, ...name, ...headers },
  );
}

type ToolOut = { isError: boolean; value: Record<string, any> }; // any: tool results are loosely shaped JSON

async function tool(name: string, args: Record<string, unknown>, token = ADMIN): Promise<ToolOut> {
  const r = await rpc("tools/call", { name, arguments: args }, token);
  expect(r.error).toBeUndefined();
  const content = r.result!.content!;
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe("text");
  return { isError: r.result!.isError === true, value: JSON.parse(content[0]!.text) };
}

async function ok(name: string, args: Record<string, unknown>, token = ADMIN): Promise<Record<string, any>> {
  const r = await tool(name, args, token);
  if (r.isError) throw new Error(`${name} failed: ${JSON.stringify(r.value)}`);
  return r.value;
}

async function fails(name: string, args: Record<string, unknown>, code: string, token = ADMIN) {
  const r = await tool(name, args, token);
  expect(r.isError).toBe(true);
  expect(r.value.error.code).toBe(code);
  expect(typeof r.value.error.message).toBe("string");
  return r.value as { error: { code: string; message: string; details?: Record<string, unknown> }; hint?: string };
}

async function makeToken(scope: "ro" | "rw"): Promise<string> {
  const r = await SELF.fetch(`${ORIGIN}/api/tokens`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: uid(scope), scope }),
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { token: string }).token;
}

const ALL_TOOLS = ["item_create", "item_fork", "item_get", "item_links", "item_list", "item_update_data", "item_update_text", "item_put_file", "item_share", "comment_list", "comment_add", "comment_resolve", "ui_guide"];

describe("transport", () => {
  it("is POST only", async () => {
    for (const method of ["GET", "DELETE", "PUT"]) {
      const r = await SELF.fetch(`${ORIGIN}/mcp`, { method, headers: { Authorization: `Bearer ${ADMIN}` } });
      expect(r.status).toBe(405);
      expect(r.headers.get("allow")).toBe("POST");
    }
  });

  it("needs a valid bearer token", async () => {
    const init = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    for (const token of [null, "gk_nope", "tk_bogus"]) {
      const r = await post(init, {}, token);
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toContain("Bearer");
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
    }
  });

  it("refuses a foreign Origin", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { Origin: "https://evil.test" });
    expect(r.status).toBe(403);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { Origin: ORIGIN })).status).toBe(200);
  });

  it("answers malformed messages with JSON-RPC errors", async () => {
    const parse = await post("{nope");
    expect(parse.status).toBe(400);
    expect(((await parse.json()) as RpcResponse).error!.code).toBe(-32700);
    const batch = await post([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(((await batch.json()) as RpcResponse).error!.code).toBe(-32600);
    const noVersion = await post({ id: 1, method: "ping" });
    expect(((await noVersion.json()) as RpcResponse).error!.code).toBe(-32600);
    expect((await rpc("nope/nope")).error!.code).toBe(-32601);
    expect((await rpc("tools/call", { name: "item_delete", arguments: {} })).error!.code).toBe(-32602);
  });

  it("caps the body in bytes, even when streamed without Content-Length", async () => {
    const stream = (parts: string[]) =>
      new ReadableStream<Uint8Array>({
        start(ctl) {
          for (const p of parts) ctl.enqueue(new TextEncoder().encode(p));
          ctl.close();
        },
      });
    // "€" is one UTF-16 unit but three bytes: 6M of them is 18 MB, over the 16 MB cap.
    const big = '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"' + "€".repeat(6 * 1024 * 1024) + '"}}';
    const r = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN}` },
      body: stream([big.slice(0, 1000), big.slice(1000)]),
    });
    expect(r.headers.get("content-length")).toBeNull();
    expect(r.status).toBe(413);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("too_large");

    // A small streamed body still works.
    const ok = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN}` },
      body: stream(['{"jsonrpc":"2.0",', '"id":1,"method":"ping"}']),
    });
    expect(ok.status).toBe(200);
  });

  it("accepts notifications and responses with 202", async () => {
    const r = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(r.status).toBe(202);
    expect(await r.text()).toBe("");
    expect((await post({ jsonrpc: "2.0", id: 9, result: {} })).status).toBe(202);
  });
});

describe("legacy era (initialize handshake)", () => {
  it("initializes without a session", async () => {
    const r = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("mcp-session-id")).toBeNull();
    const body = (await r.json()) as RpcResponse;
    expect(body.id).toBe(1);
    expect(body.result!.protocolVersion).toBe("2025-06-18");
    expect(body.result!.capabilities).toEqual({ tools: { listChanged: false } });
    expect(body.result!.serverInfo).toMatchObject({ name: "gunk" });
    expect(body.result!.instructions).toContain("oldText");
  });

  it("offers its newest legacy version for one it doesn't know", async () => {
    const body = (await (
      await post({ jsonrpc: "2.0", id: "a", method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {} } })
    ).json()) as RpcResponse;
    expect(body.result!.protocolVersion).toBe(LEGACY_VERSIONS[0]);
  });

  it("answers ping", async () => {
    expect((await rpc("ping")).result).toEqual({});
  });

  it("rejects an unknown MCP-Protocol-Version header", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "MCP-Protocol-Version": "1999-01-01" });
    expect(r.status).toBe(400);
    const body = (await r.json()) as RpcResponse;
    expect(body.error!.code).toBe(-32022);
    expect((body.error!.data as { supported: string[] }).supported).toContain(MODERN_VERSION);
  });

  it("lists all tools, each with a schema and a description", async () => {
    const r = await rpc("tools/list");
    const tools = r.result!.tools as { name: string; description: string; inputSchema: { type: string }; annotations: object }[];
    expect(tools.map((t) => t.name)).toEqual(ALL_TOOLS);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(80);
      expect(t.annotations).toBeDefined();
      expect(t).not.toHaveProperty("write");
    }
    expect(r.result).not.toHaveProperty("resultType");
  });
});

describe("modern era (2026-07-28, stateless)", () => {
  it("answers server/discover", async () => {
    const r = await modern("server/discover");
    expect(r.status).toBe(200);
    const body = (await r.json()) as RpcResponse;
    expect(body.result).toMatchObject({
      resultType: "complete",
      supportedVersions: [MODERN_VERSION, ...LEGACY_VERSIONS],
      capabilities: { tools: { listChanged: false } },
      cacheScope: "public",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "gunk" } },
    });
    expect(typeof body.result!.ttlMs).toBe("number");
  });

  it("lists tools and calls one without a handshake", async () => {
    const list = (await (await modern("tools/list")).json()) as RpcResponse;
    expect((list.result!.tools as { name: string }[]).map((t) => t.name)).toEqual(ALL_TOOLS);
    expect(list.result).toMatchObject({ resultType: "complete", cacheScope: "private" });

    const call = (await (await modern("tools/call", { name: "item_list", arguments: { limit: 1 } })).json()) as RpcResponse;
    expect(call.result!.resultType).toBe("complete");
    expect(call.result!.isError).toBeUndefined();
  });

  it("checks the mirrored headers against the body", async () => {
    const cases: Record<string, string>[] = [
      { "MCP-Protocol-Version": LEGACY_VERSIONS[0] },
      { "Mcp-Method": "ping" },
      { "Mcp-Name": "item_get" },
    ];
    for (const headers of cases) {
      const r = await modern("tools/call", { name: "item_list", arguments: {} }, headers);
      expect(r.status).toBe(400);
      expect(((await r.json()) as RpcResponse).error!.code).toBe(-32020);
    }
    const b64 = await modern("tools/call", { name: "item_list", arguments: {} }, { "Mcp-Name": `=?base64?${btoa("item_list")}?=` });
    expect(b64.status).toBe(200);
  });

  it("rejects an unsupported version with the supported list", async () => {
    const r = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      { "MCP-Protocol-Version": "2099-01-01", "Mcp-Method": "tools/list" },
    );
    expect(r.status).toBe(400);
    const body = (await r.json()) as RpcResponse;
    expect(body.id).toBe(1);
    expect(body.error).toMatchObject({ code: -32022, data: { requested: "2099-01-01" } });
  });

  it("answers an unknown method with 404", async () => {
    const r = await modern("resources/list");
    expect(r.status).toBe(404);
    expect(((await r.json()) as RpcResponse).error!.code).toBe(-32601);
  });
});

describe("tools", () => {
  it("item_create and item_get", async () => {
    const slug = uid("notes");
    const created = await ok("item_create", { title: "Notes", slug, tags: ["a"], body: "# Hi\n\nhello world", data: { todos: {} } });
    expect(created).toMatchObject({ slug, title: "Notes", tags: ["a"], linkAccess: "none", viewUrl: null, editUrl: null });
    expect(created.url).toBe(`${ORIGIN}/_/items/${created.id}`);

    const got = await ok("item_get", { item: slug });
    expect(got).toMatchObject({ id: created.id, body: "# Hi\n\nhello world", data: { todos: {} }, files: [], url: created.url });
    expect(typeof got.textRev).toBe("number");

    const lean = await ok("item_get", { item: created.id, body: false, data: false });
    expect(lean).not.toHaveProperty("body");
    expect(lean).not.toHaveProperty("data");

    // Attributed to the token, with harness "mcp".
    const api = await SELF.fetch(`${ORIGIN}/api/items/${created.id}?body=0&data=0`, { headers: { Authorization: `Bearer ${ADMIN}` } });
    const meta = ((await api.json()) as { item: { createdBy: { actor: string; harness?: string } } }).item;
    expect(meta.createdBy).toEqual({ actor: "token:bootstrap", harness: "mcp" });
  });

  it("item_get with a pointer", async () => {
    const { id } = await ok("item_create", { body: "text", data: { a: { "b/c": [1, 2] } } });
    const v = await ok("item_get", { item: id, pointer: "/a/b~1c/1" });
    expect(v).toMatchObject({ item: id, pointer: "/a/b~1c/1", value: 2 });
    expect(typeof v.dataRev).toBe("number");
    expect(v).not.toHaveProperty("body");
    const withBody = await ok("item_get", { item: id, pointer: "/a", body: true });
    expect(withBody).toMatchObject({ value: { "b/c": [1, 2] }, body: "text" });
    expect(typeof withBody.textRev).toBe("number");
    await fails("item_get", { item: id, pointer: "no-slash" }, "bad_request");
  });

  it("item_get on a missing item is a tool error", async () => {
    const e = await fails("item_get", { item: uid("missing") }, "not_found");
    expect(e.hint).toContain("item_list");
    await fails("item_get", {}, "bad_request");
  });

  it("pages item_links with read-only access and direction-bound cursors", async () => {
    const ro = await makeToken("ro");
    const ids = [(await ok("item_create", {})).id, (await ok("item_create", {})).id].sort();
    const { id: item } = await ok("item_create", { body: ids.map(id => `[x](gunk:${id})`).join(" ") });
    const source = await ok("item_create", { body: `[root](gunk:${item})` });
    const page = await ok("item_links", { item, limit: 1 }, ro);
    expect(page.outgoing).toEqual([expect.objectContaining({ id: ids[0] })]);
    expect(page.backlinks).toEqual([expect.objectContaining({ id: source.id })]);
    expect(page.outgoingCursor).toBeTruthy();
    const next = await ok("item_links", { item, outgoingCursor: page.outgoingCursor }, ro);
    expect(next.outgoing).toEqual([expect.objectContaining({ id: ids[1] })]);
    expect(next.backlinks).toEqual([]);
    expect(next.outgoingCursor).toBeUndefined();
    await fails("item_links", { item, backlinksCursor: page.outgoingCursor }, "bad_request", ro);
    await fails("item_links", { item, limit: 21 }, "bad_request", ro);
  });

  it("item_list", async () => {
    const tag = uid("tag");
    const { id } = await ok("item_create", { title: "Listed", tags: [tag] });
    const list = await ok("item_list", { tag });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id, title: "Listed", tags: [tag], url: `${ORIGIN}/_/items/${id}` });
    expect(list).toHaveProperty("cursor");
    await fails("item_list", { limit: 0 }, "bad_request");
  });

  it("item_update_data: merge, set, push, del and ifRev", async () => {
    const { id } = await ok("item_create", { data: { todos: {} } });
    const r1 = await ok("item_update_data", { item: id, op: "merge", path: "/todos", value: { t1: { text: "milk" } } });
    expect(typeof r1.dataRev).toBe("number");
    await ok("item_update_data", { item: id, op: "set", path: "/todos/t1/done", value: true });
    const pushed = await ok("item_update_data", { item: id, op: "push", path: "/log", value: "x" });
    expect(pushed.index).toBe(0);
    await ok("item_update_data", { item: id, op: "del", path: "/todos/t1/text" });
    const got = await ok("item_get", { item: id, body: false });
    expect(got.data).toEqual({ todos: { t1: { done: true } }, log: ["x"] });

    // Replacing an object needs ifRev; a stale one is a conflict.
    const pre = await fails("item_update_data", { item: id, op: "set", path: "", value: {} }, "precondition_required");
    expect(pre.hint).toContain("merge");
    const stale = await fails("item_update_data", { item: id, op: "set", path: "", value: {}, ifRev: got.dataRev - 1 }, "conflict");
    expect(stale.hint).toContain("item_get");
    await ok("item_update_data", { item: id, op: "set", path: "", value: { fresh: 1 }, ifRev: got.dataRev });
    expect((await ok("item_get", { item: id, pointer: "" })).value).toEqual({ fresh: 1 });

    await fails("item_update_data", { item: id, op: "merge", path: "/x" }, "bad_request");
    await fails("item_update_data", { item: id, op: "nope", path: "/x", value: 1 }, "bad_request");
    for (const op of ["bogus", "constructor"]) {
      const unknown = await fails("item_update_data", { item: id, op, path: "/x" }, "bad_request");
      expect(unknown.error.message).toContain("unknown op");
    }
  });

  it("item_update_text: patch, full body with ifRev, and conflicts", async () => {
    const { id, textRev } = await ok("item_create", { body: "one two three" });
    const patched = await ok("item_update_text", { item: id, oldText: "two", newText: "2" });
    expect(patched.textRev).toBeGreaterThan(textRev);
    expect((await ok("item_get", { item: id })).body).toBe("one 2 three");

    const missing = await fails("item_update_text", { item: id, oldText: "two", newText: "x" }, "conflict");
    expect(missing.hint).toContain("exactly once");

    const noRev = await fails("item_update_text", { item: id, body: "new" }, "precondition_required");
    expect(noRev.hint).toContain("oldText");
    const stale = await fails("item_update_text", { item: id, body: "new", ifRev: textRev }, "conflict");
    expect(stale.error.message).toContain("revision");
    expect(stale.hint).toContain("Re-read");
    expect(stale.hint).toContain("{ oldText, newText }");

    const put = await ok("item_update_text", { item: id, body: "all new", ifRev: patched.textRev });
    expect(typeof put.textRev).toBe("number");
    expect((await ok("item_get", { item: id })).body).toBe("all new");

    await fails("item_update_text", { item: id, oldText: "a" }, "bad_request");
    await fails("item_update_text", { item: id, oldText: "a", newText: "b", body: "c", ifRev: 1 }, "bad_request");

    // A patch takes no ifRev: refused rather than silently ignored, and nothing is written.
    const now = (await ok("item_get", { item: id })).textRev;
    const withRev = await fails("item_update_text", { item: id, oldText: "all", newText: "ALL", ifRev: now }, "bad_request");
    expect(withRev.error.message).toContain("ifRev applies only to a whole-body");
    expect(await ok("item_get", { item: id })).toMatchObject({ body: "all new", textRev: now });
    expect(INSTRUCTIONS).toContain("A { oldText, newText } patch takes no ifRev");
  });

  it("item_put_file: text and base64", async () => {
    const { id } = await ok("item_create", { title: "App" });
    const html = await ok("item_put_file", { item: id, path: "index.html", text: "<h1>hi</h1>" });
    expect(html).toMatchObject({ path: "index.html", contentType: "text/html; charset=utf-8", size: 11, fileCount: 1, hasIndexHtml: true });

    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const bin = await ok("item_put_file", {
      item: id,
      path: "blob.weird",
      base64: btoa(String.fromCharCode(...bytes)),
      contentType: "application/x-weird",
    });
    expect(bin).toMatchObject({ path: "blob.weird", contentType: "application/x-weird", size: 5, fileCount: 2 });

    const got = await ok("item_get", { item: id, body: false, data: false });
    expect(got.files.map((f: { path: string }) => f.path).sort()).toEqual(["blob.weird", "index.html"]);

    // The bytes made it to R2 intact.
    const shared = await ok("item_share", { item: id, linkAccess: "read" });
    const r = await SELF.fetch(new URL("blob.weird", shared.viewUrl));
    expect(r.status).toBe(200);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);

    // Only the reserved names at the root are refused; other "_" paths are fine.
    const desc = TOOLS.find((t) => t.name === "item_put_file")!.description;
    expect(desc).not.toContain('not starting with "_"');
    expect(desc).toContain("_data, _text, _ws, _yjs, _meta, _manifest and _icon");
    await ok("item_put_file", { item: id, path: "_app/x.js", text: "1" });
    await ok("item_put_file", { item: id, path: "img/_data", text: "1" });
    for (const path of ["_data", "_text/x", "_ws", "_yjs", "_meta", "_manifest", "_icon/192"]) await fails("item_put_file", { item: id, path, text: "x" }, "bad_request");

    await fails("item_put_file", { item: id, path: "../x", text: "x" }, "bad_request");
    await fails("item_put_file", { item: id, path: "x.txt" }, "bad_request");
    await fails("item_put_file", { item: id, path: "x.bin", base64: "not base64!" }, "bad_request");
  });

  it("item_fork: a private copy with the body, data and files", async () => {
    const { id } = await ok("item_create", { title: "App", body: "notes", data: { n: 1 }, tags: ["x"], linkAccess: "read" });
    await ok("item_put_file", { item: id, path: "index.html", text: "<h1>hi</h1>" });
    const f = await ok("item_fork", { item: id });
    expect(f).toMatchObject({ title: "App (fork)", tags: ["x"], forkedFrom: id, linkAccess: "none", viewUrl: null, fileCount: 1, hasIndexHtml: true });
    expect(f.url).toBe(`${ORIGIN}/_/items/${f.id}`);
    expect(await ok("item_get", { item: f.id })).toMatchObject({ body: "notes", data: { n: 1 } });
    expect(await ok("item_fork", { item: id, title: "Mine", linkAccess: "read" })).toMatchObject({ title: "Mine", linkAccess: "read" });
    await fails("item_fork", { item: "no-such-item" }, "not_found");
  });

  it("item_share returns links for the human", async () => {
    const { id } = await ok("item_create", { body: "shared" });
    const write = await ok("item_share", { item: id, linkAccess: "write" });
    expect(write).toMatchObject({ id, linkAccess: "write", url: `${ORIGIN}/_/items/${id}` });
    expect(write.viewUrl).toMatch(new RegExp(`^${ORIGIN}/s/`));
    expect(write.editUrl).toMatch(new RegExp(`^${ORIGIN}/s/`));
    const text = await SELF.fetch(new URL("_text", write.viewUrl));
    expect(await text.text()).toBe("shared");

    const rotated = await ok("item_share", { item: id, linkAccess: "write", rotate: "edit" });
    expect(rotated.viewUrl).toBe(write.viewUrl);
    expect(rotated.editUrl).not.toBe(write.editUrl);

    const none = await ok("item_share", { item: id, linkAccess: "none" });
    expect(none).toMatchObject({ viewUrl: null, editUrl: null });
    await fails("item_share", { item: id, linkAccess: "public" }, "bad_request");
  });

  it("team and org access: item_create, item_share and item_list take them", async () => {
    const slug = uid("team").toLowerCase();
    const t = await SELF.fetch(`${ORIGIN}/api/teams`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify({ slug, name: "MCP team" }),
    });
    expect(t.status).toBe(201);
    const created = await ok("item_create", { title: "Team doc", team: slug, orgAccess: "read" });
    expect(created).toMatchObject({ ownerId: "usr_owner", teamAccess: "write", orgAccess: "read" });
    expect(created.teamId).toMatch(/^team_/);
    const shared = await ok("item_share", { item: created.id, teamAccess: "read", orgAccess: "none" });
    expect(shared).toMatchObject({ id: created.id, teamId: created.teamId, teamAccess: "read", orgAccess: "none", linkAccess: "none" });
    const listed = await ok("item_list", { team: slug, scope: "team" });
    expect(listed.items).toMatchObject([{ id: created.id, team: slug, owner: "Owner", teamAccess: "read" }]);
    await fails("item_create", { title: "x", team: "no-such-team" }, "not_found");
    await fails("item_share", { item: created.id, orgAccess: "everyone" }, "bad_request");
  });
});

describe("ui_guide", () => {
  it("returns the kit's guide as Markdown, to any token, and the app tools point to it", async () => {
    for (const token of [ADMIN, await makeToken("ro")]) {
      const r = await rpc("tools/call", { name: "ui_guide", arguments: {} }, token);
      expect(r.result!.isError).toBeUndefined();
      expect(r.result!.content).toEqual([{ type: "text", text: KIT_GUIDE }]);
    }
    expect(KIT_GUIDE).toContain('<link rel="stylesheet" href="/_kit.css">');
    const list = (await rpc("tools/list")).result!.tools as { name: string; description: string; annotations: { readOnlyHint: boolean } }[];
    expect(list.find((t) => t.name === "ui_guide")!.annotations.readOnlyHint).toBe(true);
    for (const name of ["item_create", "item_put_file"]) expect(list.find((t) => t.name === name)!.description).toContain("Call ui_guide first");
  });
});

describe("comments", () => {
  it("adds, replies, lists and resolves, with the harness in the attribution", async () => {
    const { id } = await ok("item_create", { body: "The plan is fine." });
    const t = await ok("comment_add", { item: id, quote: "plan", text: "Which plan?" });
    expect(t).toMatchObject({ quote: "plan", range: { from: 4, to: 8 }, resolved: null, comments: [{ text: "Which plan?", by: { harness: "mcp" } }] });
    const replied = await ok("comment_add", { item: id, thread: t.id, text: "This one." });
    expect(replied.comments.map((c: { text: string }) => c.text)).toEqual(["Which plan?", "This one."]);
    expect((await ok("comment_list", { item: id })).threads).toHaveLength(1);
    expect((await ok("comment_resolve", { item: id, thread: t.id })).resolved).toBeTruthy();
    expect((await ok("comment_list", { item: id })).threads).toEqual([]);
    expect((await ok("comment_list", { item: id, resolved: true })).threads).toHaveLength(1);
    expect((await fails("comment_add", { item: id, quote: "nowhere", text: "x" }, "conflict")).hint).toContain("copied exactly");
    expect((await fails("comment_resolve", { item: id, thread: "missing-thread" }, "not_found")).hint).toContain("comment_list");
    await fails("comment_add", { item: id, text: "x" }, "bad_request");
  });
});

describe("token scopes", () => {
  it("gives ro tokens only the read tools", async () => {
    const ro = await makeToken("ro");
    const tools = (await rpc("tools/list", undefined, ro)).result!.tools as { name: string }[];
    expect(tools.map((t) => t.name)).toEqual(["item_get", "item_links", "item_list", "comment_list", "ui_guide"]);

    const { id } = await ok("item_create", { body: "readable" });
    expect((await ok("item_get", { item: id }, ro)).body).toBe("readable");
    await ok("item_list", {}, ro);

    const writes: [string, Record<string, unknown>][] = [
      ["item_create", { title: "x" }],
      ["item_update_data", { item: id, op: "merge", path: "", value: { a: 1 } }],
      ["item_update_text", { item: id, oldText: "readable", newText: "x" }],
      ["item_put_file", { item: id, path: "a.txt", text: "a" }],
      ["item_share", { item: id, linkAccess: "read" }],
      ["comment_add", { item: id, quote: "readable", text: "x" }],
    ];
    for (const [name, args] of writes) {
      const e = await fails(name, args, "read_only", ro);
      expect(e.hint).toContain("read-only");
    }
    expect((await ok("item_get", { item: id })).body).toBe("readable");
  });

  it("gives rw tokens every tool", async () => {
    const rw = await makeToken("rw");
    const tools = (await rpc("tools/list", undefined, rw)).result!.tools as { name: string }[];
    expect(tools.map((t) => t.name)).toEqual(ALL_TOOLS);
    const { id } = await ok("item_create", { title: "by rw" }, rw);
    expect(id).toBeTruthy();
  });
});
