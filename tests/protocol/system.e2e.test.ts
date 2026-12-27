// The system as a whole, over the wire (PLAN §9 Wave 3): one real server, the
// public HTTP and WebSocket surfaces, MCP and the CLI. No browser here; the
// sandbox is tests/browser/.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Api, until, wsUrl } from "../lib/api";
import { useServer, type Server, SECRETS } from "../lib/server";
import { closedWithin, JsonSocket, YjsClient } from "../lib/sockets";
import { cookieFrom, loginResponse } from "../lib/auth";
import { importSigningKey, signCapability } from "@gunk/shared";

let server: Server;
let api: Api;

beforeAll(async () => {
  server = await useServer();
  api = new Api(server.base);
}, 120_000);

afterAll(async () => {
  await server?.stop();
});

describe("the UI kit", () => {
  test("/_kit.css and /_kit.md answer publicly, cached, and revalidate with their ETag", async () => {
    for (const [path, type, needle] of [
      ["/_kit.css", "text/css; charset=utf-8", ".toolbar"],
      ["/_kit.md", "text/markdown; charset=utf-8", '<link rel="stylesheet" href="/_kit.css">'],
    ] as const) {
      const r = await fetch(server.base + path);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe(type);
      expect(r.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
      expect(r.headers.get("access-control-allow-origin")).toBe("*");
      expect(await r.text()).toContain(needle);
      const etag = r.headers.get("etag");
      expect(etag).toMatch(/^"kit-[\d.]+-[0-9a-z]+"$/);
      const again = await fetch(server.base + path, { headers: { "If-None-Match": etag! } });
      expect(again.status).toBe(304);
      const head = await fetch(server.base + path, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("etag")).toBe(etag);
    }
  });
});

describe("an HTML app with live multiplayer", () => {
  let id: string;
  let editUrl: string;

  test("create and push an app with assets", async () => {
    const created = await api.create({ title: "E2E app", body: "# App\n\nhello", data: { todos: {} }, linkAccess: "write" });
    id = created.item.id;
    editUrl = created.editUrl!;
    expect(editUrl).toStartWith(`${server.base}/s/`);
    await api.putFile(id, "index.html", '<!doctype html><script src="/_sdk.js"></script><script type="module" src="./app.js"></script><h1>E2E app</h1>', "text/html");
    await api.putFile(id, "app.js", "export const x = 1;", "text/javascript");
    await api.putFile(id, "img/dot.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', "image/svg+xml");

    const page = await fetch(editUrl);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toStartWith("sandbox allow-scripts");
    expect(await page.text()).toContain("E2E app");
    const js = await fetch(editUrl + "app.js");
    expect(js.headers.get("content-type")).toStartWith("text/javascript");
    expect(js.headers.get("access-control-allow-origin")).toBe("*");
    expect(await js.text()).toBe("export const x = 1;");
    const svg = await fetch(editUrl + "img/dot.svg");
    expect(svg.headers.get("content-security-policy")).toStartWith("sandbox");
    const meta = await (await fetch(editUrl + "_meta")).json();
    expect(meta.files.map((f: { path: string }) => f.path).sort()).toEqual(["app.js", "img/dot.svg", "index.html"]);
  });

  test("two _ws clients see each other's ops and presence", async () => {
    const a = await JsonSocket.open(wsUrl(editUrl, "_ws"));
    const b = await JsonSocket.open(wsUrl(editUrl, "_ws"));
    try {
      const hello = await a.next((m) => m.type === "hello");
      expect(hello).toMatchObject({ role: "edit", data: { todos: {} }, text: "# App\n\nhello" });
      await b.next((m) => m.type === "hello");

      const ack = await a.request({ type: "op", op: "set", path: "/todos/t1", value: { title: "milk" } });
      expect(ack).toMatchObject({ type: "ack", dataRev: hello.dataRev + 1 });
      const seen = await b.next((m) => m.type === "op" && m.path === "/todos/t1");
      expect(seen).toMatchObject({ op: "set", value: { title: "milk" }, dataRev: ack.dataRev });
      expect(seen.actor).toStartWith("guest:");

      await b.request({ type: "op", op: "merge", path: "/todos/t1", value: { done: true } });
      await a.next((m) => m.type === "op" && m.op === "merge");

      b.send({ type: "presence", state: { name: "Bea" } });
      const pres = await a.next((m) => m.type === "presence" && m.peers.some((p: any) => p.state?.name === "Bea"));
      expect(pres.peers.length).toBe(2);

      await b.request({ type: "text_patch", oldText: "hello", newText: "hello there" });
      const delta = await a.next((m) => m.type === "text_delta");
      expect(delta.delta).toContainEqual({ insert: " there" });

      expect(await api.data(id)).toEqual({ todos: { t1: { title: "milk", done: true } } });
      expect(await api.text(id)).toBe("# App\n\nhello there");
    } finally {
      a.close();
      b.close();
    }
  });
});

describe("collaborative text", () => {
  test("a _yjs client typing while REST text/patch lands converges", async () => {
    const { item } = await api.create({ title: "yjs", body: "START middle END" });
    const root = await api.open(item.id, "write");
    const y = await YjsClient.open(wsUrl(root, "_yjs"));
    try {
      await until(() => y.synced && y.text.toString() === "START middle END", 5000, "sync");
      const typed = "abcdefghijklmnopqrst";
      const patches: Promise<Response>[] = [];
      for (let i = 0; i < typed.length; i++) {
        y.text.insert(y.text.length, typed[i]!); // type at the end
        if (i === 5) patches.push(api.fetch(`/api/items/${item.id}/text/patch`, { method: "POST", body: JSON.stringify({ oldText: "START", newText: "BEGIN" }) }));
        if (i === 12) patches.push(api.fetch(`/api/items/${item.id}/text/patch`, { method: "POST", body: JSON.stringify({ oldText: "middle", newText: "MIDDLE" }) }));
        await Bun.sleep(15);
      }
      for (const r of await Promise.all(patches)) expect(r.status).toBe(200);
      const want = `BEGIN MIDDLE END${typed}`;
      await until(() => y.text.toString() === want, 5000, "the client to see the REST patches");
      await until(async () => (await api.text(item.id)) === want, 5000, "the server to hold every keystroke");
    } finally {
      y.close();
    }
  });

  test("body edits reach the list's excerpt (throttled) and its search", async () => {
    const word = `wombat${Date.now().toString(36)}`;
    const { item } = await api.create({ title: "excerpt", body: `# Card\n\nAbout the ${word}.` });
    type Row = { id: string; excerpt: string; updatedAt: string };
    const row = async (q = "") =>
      ((await api.json("GET", `/api/items?limit=200${q ? `&q=${q}` : ""}`)) as { items: Row[] }).items.find((r) => r.id === item.id);
    const first = await row();
    expect(first?.excerpt).toBe(`# Card\n\nAbout the ${word}.`);
    expect(await row(word)).toBeTruthy();

    await api.json("POST", `/api/items/${item.id}/text/patch`, { oldText: "About", newText: "All about" });
    const root = await api.open(item.id, "write");
    const y = await YjsClient.open(wsUrl(root, "_yjs"));
    try {
      await until(() => y.synced && y.text.toString().includes("All about"), 5000, "sync");
      for (const ch of "\n\nTyped.") {
        y.text.insert(y.text.length, ch);
        await Bun.sleep(15);
      }
      const want = `# Card\n\nAll about the ${word}.\n\nTyped.`;
      await until(async () => (await api.text(item.id)) === want, 5000, "the server to hold the edits");
      // One push per ~5 s while edited; the last edit lands.
      const latest = await until(async () => {
        const r = await row();
        return r?.excerpt === want ? r : null;
      }, 15_000, "the list to show the edited excerpt");
      expect(Date.parse(latest.updatedAt)).toBeGreaterThan(Date.parse(first!.updatedAt));
    } finally {
      y.close();
    }
  }, 30_000);

  test("a stale PUT on the text gets 409", async () => {
    const created = await api.create({ title: "stale", body: "one" });
    const id = created.item.id;
    const res = await api.fetch(`/api/items/${id}/text`);
    const etag = res.headers.get("etag")!;
    expect(etag).toMatch(/^"t\d+"$/);
    await api.json("POST", `/api/items/${id}/text/patch`, { oldText: "one", newText: "two" });
    const stale = await api.fetch(`/api/items/${id}/text`, { method: "PUT", body: "clobber", headers: { "If-Match": etag, "Content-Type": "text/markdown" } });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe("conflict");
    const none = await api.fetch(`/api/items/${id}/text`, { method: "PUT", body: "clobber", headers: { "Content-Type": "text/markdown" } });
    expect(none.status).toBe(428);
    const fresh = (await api.fetch(`/api/items/${id}/text`)).headers.get("etag")!;
    const ok = await api.fetch(`/api/items/${id}/text`, { method: "PUT", body: "three", headers: { "If-Match": fresh, "Content-Type": "text/markdown" } });
    expect(ok.status).toBe(200);
    expect(await api.text(id)).toBe("three");
  });

  test("a read-only _yjs socket can't write", async () => {
    const created = await api.create({ title: "ro", body: "keep me", linkAccess: "read" });
    const view = await YjsClient.open(wsUrl(created.viewUrl!, "_yjs"));
    const capView = await YjsClient.open(wsUrl(await api.open(created.item.id, "read"), "_yjs"));
    try {
      await until(() => view.synced && capView.synced, 5000, "sync");
      expect(view.text.toString()).toBe("keep me");
      view.text.insert(0, "VANDAL ");
      capView.text.insert(0, "OWNER-RO ");
      await Bun.sleep(500);
      expect(await api.text(created.item.id)).toBe("keep me");
      // and the socket still works as a reader
      await api.json("POST", `/api/items/${created.item.id}/text/patch`, { oldText: "keep", newText: "kept" });
      let closedWith = "";
      void view.closed.then((e) => (closedWith = ` (socket closed ${e.code} ${e.reason})`));
      await until(() => view.text.toString().includes("kept me"), 5000, "the reader to see the owner's edit").catch((e) => {
        throw new Error(`${e.message}; reader has ${JSON.stringify(view.text.toString())}${closedWith}`);
      });
    } finally {
      view.close();
      capView.close();
    }
  });
});

describe("sharing and fencing", () => {
  test("none/read/write and rotate close sockets (4003) and stop old HTTP links", async () => {
    const created = await api.create({ title: "fence", body: "secret", linkAccess: "write" });
    const id = created.item.id;
    const view1 = created.viewUrl!;
    const edit1 = created.editUrl!;
    const cap1 = await api.open(id, "write");

    const status = async (url: string) => (await fetch(url + "_text")).status;
    expect(await status(view1)).toBe(200);
    expect(await status(edit1)).toBe(200);
    expect(await status(cap1)).toBe(200);

    // write -> read: the edit link dies, the view link lives; owner capabilities are fenced on any change.
    let viewWs = await JsonSocket.open(wsUrl(view1, "_ws"));
    const editWs = await JsonSocket.open(wsUrl(edit1, "_ws"));
    const capWs = await JsonSocket.open(wsUrl(cap1, "_ws"));
    const editY = await YjsClient.open(wsUrl(edit1, "_yjs"));
    await viewWs.next((m) => m.type === "hello");
    await editWs.next((m) => m.type === "hello");
    await capWs.next((m) => m.type === "hello");
    const read = await api.share(id, "read");
    expect(read.editUrl).toBeNull();
    expect(read.viewUrl).toBe(view1);
    expect((await closedWithin(editWs)).code).toBe(4003);
    expect((await closedWithin(editY)).code).toBe(4003);
    expect((await closedWithin(capWs)).code).toBe(4003);
    expect(await status(edit1)).toBe(403);
    expect(await status(cap1)).toBe(403);
    expect(await status(view1)).toBe(200);
    expect(viewWs.ws.readyState).toBe(1);
    // a stale edit link can't write over HTTP either
    const w = await fetch(edit1 + "_data/x", { method: "PUT", body: "1", headers: { "Content-Type": "application/json" } });
    expect(w.status).toBe(403);

    // read -> none: every link dies
    await api.share(id, "none");
    expect((await closedWithin(viewWs)).code).toBe(4003);
    expect(await status(view1)).toBe(403);
    expect((await fetch(view1)).status).toBe(403);

    // none -> read: the same view token works again (no rotation)
    await api.share(id, "read");
    expect(await status(view1)).toBe(200);

    // rotate view: the old link stops, the new one works, and its socket closes
    viewWs = await JsonSocket.open(wsUrl(view1, "_ws"));
    await viewWs.next((m) => m.type === "hello");
    const rotated = await api.share(id, "read", "view");
    const view2 = rotated.viewUrl!;
    expect(view2).not.toBe(view1);
    expect((await closedWithin(viewWs)).code).toBe(4003);
    expect(await status(view1)).toBe(403);
    expect(await status(view2)).toBe(200);
    await expect(JsonSocket.open(wsUrl(view1, "_ws"))).rejects.toThrow();

    // read -> write -> rotate edit
    const write = await api.share(id, "write");
    const edit2 = write.editUrl!;
    expect(await status(edit2)).toBe(200);
    const edit2Ws = await JsonSocket.open(wsUrl(edit2, "_ws"));
    await edit2Ws.next((m) => m.type === "hello");
    const edit3 = (await api.share(id, "write", "edit")).editUrl!;
    expect((await closedWithin(edit2Ws)).code).toBe(4003);
    expect(await status(edit2)).toBe(403);
    expect(await status(edit3)).toBe(200);
    expect(await status(view2)).toBe(200);

    // a fresh owner capability works after all that
    expect(await status(await api.open(id))).toBe(200);
  });
});

describe("file preconditions", () => {
  test("If-None-Match: * creates once, and of writers racing with one If-Match exactly one lands", async () => {
    const { item } = await api.create({ title: "preconditions" });
    const put = (body: string, headers: Record<string, string>) =>
      api.fetch(`/api/items/${item.id}/files/app.js`, { method: "PUT", body, headers: { "Content-Type": "text/javascript", ...headers } });
    const etagOf = async (r: Response) => ((await r.json()) as { file: { etag: string } }).file.etag;

    const created = await Promise.all(["a", "b", "c"].map((b) => put(b, { "If-None-Match": "*" })));
    expect(created.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const first = await etagOf(created.find((r) => r.status === 200)!);

    const bodies = ["one", "two", "three", "four"];
    const raced = await Promise.all(bodies.map((b) => put(b, { "If-Match": `"${first}"` })));
    expect(raced.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    const i = raced.findIndex((r) => r.status === 200);
    const etag = await etagOf(raced[i]!);
    // The manifest names the bytes R2 holds: the winner's.
    const served = await fetch((await api.open(item.id)) + "app.js");
    expect(await served.text()).toBe(bodies[i]!);
    expect(served.headers.get("etag")).toBe(`"${etag}"`);
    const meta = await api.json<{ files: { path: string; etag: string }[] }>("GET", `/api/items/${item.id}?body=0&data=0`);
    expect(meta.files.find((f) => f.path === "app.js")?.etag).toBe(etag);
  });
});

describe("lifecycle", () => {
  test("a short TTL expires: the alarm deletes it, and it answers 410 or 404", async () => {
    const created = await api.create({ title: "ephemeral", body: "bye", ttl: "2s", linkAccess: "read" });
    const id = created.item.id;
    expect(created.item.expiresAt).not.toBeNull();
    const gone = await until(async () => {
      const s = (await api.fetch(`/api/items/${id}`)).status;
      return s === 410 || s === 404 ? s : null;
    }, 15_000, "the item to be gone");
    expect([404, 410]).toContain(gone);
    expect([403, 404, 410]).toContain((await fetch(created.viewUrl!)).status);
    expect([403, 404, 410]).toContain((await fetch(created.viewUrl! + "_data")).status);
    // and the alarm finishes the delete: the index forgets it
    await until(async () => {
      const list = await api.json<{ items: { id: string }[] }>("GET", "/api/items?limit=200");
      return !list.items.some((i) => i.id === id);
    }, 10_000, "the index to drop it");
  }, 30_000);

  test("deletion and TTL expiry close live sockets with 4004", async () => {
    const expiring = await api.create({ title: "expiring", ttl: "2s", linkAccess: "read" });
    const deleted = await api.create({ title: "deleted", linkAccess: "read" });
    const a = await JsonSocket.open(wsUrl(expiring.viewUrl!, "_ws"));
    const b = await JsonSocket.open(wsUrl(deleted.viewUrl!, "_ws"));
    await a.next((m) => m.type === "hello");
    await b.next((m) => m.type === "hello");
    expect((await api.fetch(`/api/items/${deleted.item.id}`, { method: "DELETE" })).status).toBe(202);
    expect((await closedWithin(b, 3000)).code).toBe(4004);
    expect((await closedWithin(a, 8000)).code).toBe(4004);
  }, 15_000);

  test("an oversized frame closes the socket with 4009", async () => {
    const created = await api.create({ title: "big", linkAccess: "write" });
    const ws = await JsonSocket.open(wsUrl(created.editUrl!, "_ws"));
    await ws.next((m) => m.type === "hello");
    ws.send({ type: "set", path: "/x", value: "x".repeat(600 * 1024) });
    expect((await closedWithin(ws, 3000)).code).toBe(4009);
  });

  test("history restore brings back a destroyed body and data", async () => {
    const created = await api.create({ title: "undo", body: "precious words", data: { keep: [1, 2, 3] } });
    const id = created.item.id;
    const ws = await JsonSocket.open(wsUrl(await api.open(id), "_ws"));
    await ws.next((m) => m.type === "hello");
    // the agent PUT {} and clobbers the body
    const etag = (await api.fetch(`/api/items/${id}/data`)).headers.get("etag")!;
    expect((await api.fetch(`/api/items/${id}/data`, { method: "PUT", body: "{}", headers: { "If-Match": etag } })).status).toBe(200);
    const tetag = (await api.fetch(`/api/items/${id}/text`)).headers.get("etag")!;
    await api.fetch(`/api/items/${id}/text`, { method: "PUT", body: "oops", headers: { "If-Match": tetag, "Content-Type": "text/markdown" } });
    expect(await api.data(id)).toEqual({});

    const history = await api.json<{ id: string; preview: string; dataRev: number }[]>("GET", `/api/items/${id}/history`);
    const before = history.find((h) => h.preview === "precious words");
    expect(before).toBeDefined();
    const restored = await api.json("POST", `/api/items/${id}/restore`, { historyId: before!.id });
    expect(restored.dataRev).toBeGreaterThan(0);
    expect(await api.text(id)).toBe("precious words");
    expect(await api.data(id)).toEqual({ keep: [1, 2, 3] });
    // live clients see the restore as a root set
    const op = await ws.next((m) => m.type === "op" && m.path === "" && m.op === "set" && m.value?.keep);
    expect(op.value).toEqual({ keep: [1, 2, 3] });
    ws.close();
    // the restore itself can be undone
    const after = await api.json<{ preview: string }[]>("GET", `/api/items/${id}/history`);
    expect(after.some((h) => h.preview === "oops")).toBe(true);
  });
});

describe("MCP", () => {
  test("initialize, then tool calls create and read an item", async () => {
    const headers = { Authorization: `Bearer ${SECRETS.BOOTSTRAP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const rpc = async (id: number | null, method: string, params?: unknown, extra: Record<string, string> = {}) => {
      const res = await fetch(`${server.base}/mcp`, {
        method: "POST",
        headers: { ...headers, ...extra },
        body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) }),
      });
      return res;
    };
    const init = await rpc(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "e2e", version: "0" } });
    expect(init.status).toBe(200);
    const initBody = await init.json();
    expect(initBody.result.protocolVersion).toBe("2025-11-25");
    expect(initBody.result.capabilities.tools).toBeDefined();
    const v = { "MCP-Protocol-Version": "2025-11-25" };
    expect((await rpc(null, "notifications/initialized", undefined, v)).status).toBe(202);

    const call = async (name: string, args: unknown) => {
      const res = await rpc(2, "tools/call", { name, arguments: args }, v);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.result.isError ?? false).toBe(false);
      return body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
    };
    const made = await call("item_create", { title: "from MCP", body: "agent wrote this", data: { n: 1 } });
    const id = made.id ?? made.item?.id;
    expect(typeof id).toBe("string");
    await call("item_update_data", { item: id, op: "merge", path: "", value: { m: 2 } });
    await call("item_update_text", { item: id, oldText: "agent", newText: "an agent" });
    const got = await call("item_get", { item: id });
    expect(JSON.stringify(got)).toContain("an agent wrote this");
    expect(await api.data(id)).toEqual({ n: 1, m: 2 });
    expect(await api.text(id)).toBe("an agent wrote this");
  });
});

describe("CLI", () => {
  let work: string;
  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), "gunk-e2e-cli-"));
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  async function gunk(...args: string[]): Promise<any> {
    // any: CLI JSON output is probed field by field
    const p = Bun.spawn(["bun", join(import.meta.dir, "../../packages/cli/src/main.ts"), ...args, "--json"], {
      cwd: work,
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", HOME: work, GUNK_CONFIG: join(work, "config.json"), GUNK_URL: server.base, GUNK_TOKEN: SECRETS.BOOTSTRAP_TOKEN },
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`gunk ${args.join(" ")} -> ${code}\n${err}\n${out}`);
    return JSON.parse(out);
  }

  test("export and import round-trip body, data and files", async () => {
    const created = await api.create({ title: "Round trip", body: "# Trip\n\nthere and back", data: { a: { b: [1, "two", null] } }, tags: ["e2e"] });
    const id = created.item.id;
    const bytes = new Uint8Array(256).map((_, i) => i);
    await api.putFile(id, "index.html", "<h1>trip</h1>", "text/html");
    await api.putFile(id, "bin/all-bytes.bin", bytes, "application/octet-stream");

    const tar = join(work, "trip.tar");
    const exported = await gunk("export", id, tar);
    expect(exported.files).toBe(2);
    const imported = await gunk("import", tar);
    const copy: string = imported.id;
    expect(copy).not.toBe(id);

    const a = await api.json("GET", `/api/items/${id}`);
    const b = await api.json("GET", `/api/items/${copy}`);
    expect(b.item.title).toBe("Round trip");
    expect(b.item.tags).toEqual(["e2e"]);
    expect(b.body).toBe(a.body);
    expect(b.data).toEqual(a.data);
    const files = (x: { files: { path: string; size: number }[] }) => x.files.map((f) => [f.path, f.size]).sort();
    expect(files(b)).toEqual(files(a));
    const root = await api.open(copy, "read");
    expect(new Uint8Array(await (await fetch(root + "bin/all-bytes.bin")).arrayBuffer())).toEqual(bytes);
    expect(await (await fetch(root + "index.html")).text()).toBe("<h1>trip</h1>");
    // The root serves it with the home-screen tags added in front (it has no <head>).
    expect(await (await fetch(root)).text()).toEndWith("><h1>trip</h1>");
  });

  test("fork copies body, data and files into a private item that changes apart", async () => {
    const created = await api.create({ title: "Original", body: "keep me", data: { n: 1 }, tags: ["e2e"], linkAccess: "read" });
    const id = created.item.id;
    const bytes = new Uint8Array(256).map((_, i) => 255 - i);
    await api.putFile(id, "index.html", "<h1>orig</h1>", "text/html");
    await api.putFile(id, "bin/bytes.bin", bytes, "application/octet-stream");

    const r = await gunk("fork", id, "--title", "Mine");
    const copy: string = r.item.id;
    expect(r.item).toMatchObject({ title: "Mine", forkedFrom: id, tags: ["e2e"], linkAccess: "none", hasIndexHtml: true, fileCount: 2 });
    expect(r.viewUrl).toBeNull();
    const b = await api.json("GET", `/api/items/${copy}`);
    expect([b.body, b.data]).toEqual(["keep me", { n: 1 }]);
    const root = await api.open(copy, "read");
    expect(new Uint8Array(await (await fetch(root + "bin/bytes.bin")).arrayBuffer())).toEqual(bytes);

    await api.putFile(copy, "index.html", "<h1>mine</h1>", "text/html");
    await api.json("PUT", `/api/items/${copy}/data/n`, 2);
    const a = await api.json("GET", `/api/items/${id}`);
    expect(a.data).toEqual({ n: 1 });
    expect(await (await fetch((await api.open(id, "read")) + "index.html")).text()).toBe("<h1>orig</h1>");
  });
});

describe("an expired private link", () => {
  const NAV = { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none", Accept: "text/html" };
  let id: string;
  let expired: string;

  beforeAll(async () => {
    const created = await api.create({ title: "Relaunch" });
    id = created.item.id;
    await api.putFile(id, "index.html", "<h1>Relaunch</h1>", "text/html");
    await api.putFile(id, "games/level.html", "<h1>Level</h1>", "text/html");
    const { item } = await api.json("GET", `/api/items/${id}?body=0&data=0`);
    const key = await importSigningKey(SECRETS.SIGNING_KEY);
    expired = await signCapability(key, { i: id, r: "owner", v: item.accessVersion, e: Math.floor(Date.now() / 1000) - 60, u: "usr_owner" });
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(server.base + path, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });

  test("a page navigation goes to the relaunch page, keeping the sub-path", async () => {
    const r = await get(`/c/${expired}/games/level.html?x=1`, NAV);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`/_/open/${id}?path=${encodeURIComponent("/games/level.html?x=1")}`);
    expect(r.headers.get("content-security-policy")).toStartWith("sandbox");
  });

  test("fetches, frames, data and sockets keep the 403", async () => {
    for (const [path, headers] of [
      ["/", { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors" }],
      ["/", { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Mode": "navigate", Accept: "text/html" }],
      ["/", {}],
      ["/_data", NAV],
      ["/_meta", {}],
      ["/_ws", { Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" }],
    ] as const) {
      const r = await get(`/c/${expired}${path}`, headers);
      expect([path, r.status]).toEqual([path, 403]);
      expect((await r.json()).error.code).toBe("forbidden");
    }
  });

  test("a bad signature stays an error, whatever the request", async () => {
    const forged = await signCapability(await importSigningKey("not-the-key"), { i: id, r: "owner", v: 0, e: 1, u: "usr_owner" });
    for (const headers of [NAV, {}]) {
      const r = await get(`/c/${forged}/`, headers);
      expect(r.status).toBe(404);
      expect(r.headers.get("location")).toBeNull();
    }
  });

  test("the relaunch page: a fresh capability at the same sub-path when signed in, the web UI when not", async () => {
    const path = `/_/open/${id}?path=${encodeURIComponent("/games/level.html?x=1")}`;
    const ui = await get(path, NAV);
    expect(ui.status).toBe(200);
    expect(ui.headers.get("content-type")).toStartWith("text/html");

    const login = await loginResponse(server.base, undefined, SECRETS.OWNER_PASSWORD);
    const cookie = cookieFrom(login, "gunk_session")!;
    const r = await get(path, { ...NAV, Cookie: cookie });
    expect(r.status).toBe(302);
    const to = r.headers.get("location")!;
    expect(to).toMatch(/^\/c\/[^/]+\/games\/level\.html\?x=1$/);
    expect(to).not.toContain(expired);
    expect(await (await get(to)).text()).toBe("<h1>Level</h1>");
    // Never out of the item's root.
    const out = await get(`/_/open/${id}?path=${encodeURIComponent("/../../api/items")}`, { Cookie: cookie });
    expect(out.headers.get("location")).toMatch(/^\/c\/[^/]+\/$/);
  });
});
