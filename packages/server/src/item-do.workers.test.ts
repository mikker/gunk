// ItemDO in workerd (vitest-pool-workers). IndexDO is the recording stand-in
// from src/testing/entry.ts.

import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  CLOSE,
  deriveLinkSecret,
  importSigningKey,
  mintId,
  setItemFetchContext,
  type Caller,
  type CreateItemInput,
  type Grant,
  type IndexRow,
  type ItemDORpc,
  type ItemFetchTarget,
  type RpcResult,
  type ServerMessage,
} from "@toilet/shared";
import { bodyText, decodeYMessage, encodeAwareness, encodeAwarenessFrame, encodeStep1, encodeStep2, encodeUpdate, decodeAwareness } from "./body";
import type { ItemDO } from "./item-do";

const key = await importSigningKey("test-signing-key");
const owner: Caller = { grant: { kind: "owner", scope: "admin" }, by: { actor: "owner", harness: "test" } };

// ItemDORpc rather than DurableObjectStub<ItemDO>: the Rpc type mapping over the
// recursive Json type trips TS2589 ("excessively deep") on writeData.
type Stub = ItemDORpc & DurableObjectStub;
type InDO = <R>(stub: Stub, fn: (instance: ItemDO, state: DurableObjectState) => R | Promise<R>) => Promise<R>;
const inDO = runInDurableObject as unknown as InDO;
type IndexStub = DurableObjectStub & {
  row(id: string): Promise<IndexRow | null>;
  tombstoned(id: string): Promise<string | null>;
  setFailing(f: boolean): Promise<void>;
};
const index = () => env.INDEX.get(env.INDEX.idFromName("index")) as unknown as IndexStub;

function stubFor(id: string): Stub {
  return env.ITEMS.get(env.ITEMS.idFromName(id)) as unknown as Stub;
}

async function newItem(over: Partial<CreateItemInput> = {}): Promise<{ id: string; stub: Stub }> {
  const id = await mintId(key);
  const stub = stubFor(id);
  const r = await stub.create({
    id,
    title: "Test",
    slug: null,
    tags: [],
    linkAccess: "none",
    pinned: false,
    expiresAt: null,
    by: owner.by,
    ...over,
  });
  expect(r.ok).toBe(true);
  return { id, stub };
}

function value<T>(r: RpcResult<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
}
function code(r: RpcResult<unknown>): string {
  return r.ok ? "ok" : r.error.code;
}

const linkCaller = (secret: string): Caller => ({ grant: { kind: "link", secret }, by: { actor: "guest:abcd" } });
const capCaller = (role: "read" | "write", accessVersion: number): Caller => ({
  grant: { kind: "cap", role, accessVersion },
  by: { actor: "owner" },
});

function facade(stub: Stub, id: string, caller: Caller, target: ItemFetchTarget, init: RequestInit = {}, query = ""): Promise<Response> {
  const req = new Request(`https://gunk.test/s/x/_${target.kind}${query}`, init);
  return stub.fetch(setItemFetchContext(req, { id, caller, target }));
}

// ---------------------------------------------------------------------------
// Sockets

type Sock = {
  ws: WebSocket;
  messages: (string | ArrayBuffer)[];
  closed: Promise<{ code: number; reason: string }>;
  closeCode: () => number | null;
};

async function connect(stub: Stub, id: string, caller: Caller, kind: "ws" | "yjs", query = ""): Promise<Sock> {
  const res = await facade(stub, id, caller, { kind }, { headers: { Upgrade: "websocket" } }, query);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const messages: (string | ArrayBuffer)[] = [];
  let code: number | null = null;
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener("close", (e) => {
      code = e.code;
      resolve({ code: e.code, reason: e.reason });
    }),
  );
  ws.binaryType = "arraybuffer";
  ws.addEventListener("message", (e) => messages.push(e.data as string | ArrayBuffer));
  ws.accept();
  return { ws, messages, closed, closeCode: () => code };
}

async function until<T>(fn: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function json(sock: Sock): ServerMessage[] {
  return sock.messages.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m) as ServerMessage);
}

/** A y-websocket client over a socket from connect(). */
function yClient(sock: Sock): Y.Doc {
  const doc = new Y.Doc();
  let seen = 0;
  const pump = () => {
    for (; seen < sock.messages.length; seen++) {
      const m = sock.messages[seen];
      if (typeof m === "string") continue;
      const msg = decodeYMessage(new Uint8Array(m!));
      if (msg?.type === "step1") sock.ws.send(encodeStep2(doc, msg.stateVector));
      else if (msg?.type === "step2" || msg?.type === "update") Y.applyUpdate(doc, msg.update, "remote");
    }
  };
  sock.ws.addEventListener("message", () => queueMicrotask(pump));
  pump();
  doc.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== "remote" && sock.ws.readyState === 1) sock.ws.send(encodeUpdate(u));
  });
  sock.ws.send(encodeStep1(doc));
  return doc;
}

// ---------------------------------------------------------------------------

describe("D7: no creation on reads", () => {
  test("every path on a never-created item is not_found and writes nothing", async () => {
    const id = await mintId(key);
    const stub = stubFor(id);
    expect(code(await stub.getMeta(owner))).toBe("not_found");
    expect(code(await stub.getData(owner, ""))).toBe("not_found");
    expect(code(await stub.writeData(owner, { op: { op: "set", path: "/a", value: 1 } }))).toBe("not_found");
    expect(code(await stub.putText(owner, { text: "x", ifRev: 0 }))).toBe("not_found");
    expect(code(await stub.authorize({ kind: "link", secret: "x".repeat(43) }))).toBe("not_found");
    expect(code(await stub.delete(owner))).toBe("not_found");
    expect(code(await stub.putFile(owner, { path: "a", contentType: "text/plain", size: 1, etag: "e", updatedAt: "" }))).toBe("not_found");
    expect((await facade(stub, id, owner, { kind: "data", pointer: "" })).status).toBe(404);
    expect((await facade(stub, id, owner, { kind: "ws" }, { headers: { Upgrade: "websocket" } })).status).toBe(404);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    await inDO(stub, (_i, state) => {
      const tables = state.storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .filter((t) => !t.name.startsWith("_cf_") && t.name !== "sqlite_sequence");
      expect(tables).toEqual([]);
    });
  });

  test("create twice is a conflict", async () => {
    const { id, stub } = await newItem();
    expect(
      code(await stub.create({ id, title: "again", slug: null, tags: [], linkAccess: "none", pinned: false, expiresAt: null, by: owner.by })),
    ).toBe("conflict");
  });
});

describe("persistence", () => {
  test("body, data, revs and files survive eviction", async () => {
    const { id, stub } = await newItem({ body: "hello", data: { a: 1 } });
    value(await stub.writeData(owner, { op: { op: "merge", path: "", value: { b: 2 } } }));
    value(await stub.patchText(owner, { oldText: "hello", newText: "hello world" }));
    const sock = await connect(stub, id, owner, "yjs");
    const doc = yClient(sock);
    await until(() => bodyText(doc).toString() === "hello world");
    bodyText(doc).insert(0, "> ");
    let text = "";
    for (let i = 0; i < 100 && text !== "> hello world"; i++) {
      text = value(await stub.getText(owner)).text;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(text).toBe("> hello world");
    value(await stub.putFile(owner, { path: "index.html", contentType: "text/html", size: 10, etag: "e1", updatedAt: "t" }));
    const before = value(await stub.getItem(owner, { body: true, data: true }));
    sock.ws.close();

    await evictDurableObject(stub, { webSockets: "close" });
    const after = value(await stub.getItem(owner, { body: true, data: true }));
    expect(after.body).toBe("> hello world");
    expect(after.data).toEqual({ a: 1, b: 2 });
    expect(after.textRev).toBe(before.textRev);
    expect(after.dataRev).toBe(1);
    expect(after.meta.hasIndexHtml).toBe(true);
    expect(after.files.map((f) => f.path)).toEqual(["index.html"]);
  });

  test("compaction folds updates into the snapshot and keeps the text", async () => {
    const { stub } = await newItem({ body: "" });
    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { compactAfterUpdates: 5 });
    });
    let rev = 0;
    for (let i = 0; i < 12; i++) rev = value(await stub.putText(owner, { text: `${i}.`, ifRev: rev })).textRev;
    const rows = await inDO(stub, (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM yjs_updates").one().n);
    expect(rows).toBeLessThanOrEqual(5);
    await evictDurableObject(stub);
    expect(value(await stub.getText(owner)).text).toBe("11.");
  });
});

describe("text", () => {
  test("PUT needs the current textRev (D6): stale is 409, missing is 428", async () => {
    const { id, stub } = await newItem({ body: "one" });
    const { textRev } = value(await stub.getText(owner));
    expect(value(await stub.putText(owner, { text: "two", ifRev: textRev })).textRev).toBe(textRev + 1);
    expect(code(await stub.putText(owner, { text: "three", ifRev: textRev }))).toBe("conflict");

    const put = (headers: HeadersInit) => facade(stub, id, owner, { kind: "text" }, { method: "PUT", body: "x", headers });
    expect((await put({})).status).toBe(428);
    expect((await put({ "If-Match": `"t${textRev}"` })).status).toBe(409);
    const ok = await put({ "If-Match": `"t${textRev + 1}"` });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("ETag")).toBe(`"t${textRev + 2}"`);
    const get = await facade(stub, id, owner, { kind: "text" });
    expect(await get.text()).toBe("x");
    expect(get.headers.get("Content-Type")).toContain("text/markdown");
  });

  test("patch needs exactly one match", async () => {
    const { id, stub } = await newItem({ body: "a b a" });
    expect(code(await stub.patchText(owner, { oldText: "a", newText: "x" }))).toBe("conflict");
    expect(code(await stub.patchText(owner, { oldText: "zzz", newText: "x" }))).toBe("conflict");
    const res = await facade(stub, id, owner, { kind: "text_patch" }, { method: "POST", body: JSON.stringify({ oldText: "a", newText: "x" }) });
    expect(res.status).toBe(409);
    value(await stub.patchText(owner, { oldText: "b", newText: "B" }));
    expect(value(await stub.getText(owner)).text).toBe("a B a");
  });

  test("concurrent _yjs and REST edits converge", async () => {
    const { id, stub } = await newItem({ body: "start\n" });
    const a = await connect(stub, id, owner, "yjs");
    const b = await connect(stub, id, owner, "yjs");
    const da = yClient(a);
    const db = yClient(b);
    await until(() => bodyText(da).toString() === "start\n" && bodyText(db).toString() === "start\n");
    for (let i = 0; i < 20; i++) {
      bodyText(da).insert(0, "A");
      bodyText(db).insert(bodyText(db).length, "B");
      if (i % 5 === 0) await stub.patchText(owner, { oldText: "start", newText: `start${i}` }).catch(() => undefined);
    }
    const r = await stub.patchText(owner, { oldText: "\n", newText: "\nREST\n" });
    expect(r.ok).toBe(true);
    const server = async () => value(await stub.getText(owner)).text;
    let s = "";
    for (let i = 0; i < 200; i++) {
      s = await server();
      if (s === bodyText(da).toString() && s === bodyText(db).toString() && s.includes("REST") && (s.match(/A/g)?.length ?? 0) === 20 && (s.match(/B/g)?.length ?? 0) === 20) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(bodyText(da).toString()).toBe(s);
    expect(bodyText(db).toString()).toBe(s);
    expect(s.match(/A/g)?.length).toBe(20);
    expect(s.match(/B/g)?.length).toBe(20);
    expect(s).toContain("REST");
  });

  test("read-only _yjs sockets get the doc but their writes are dropped", async () => {
    const { id, stub } = await newItem({ body: "read me", linkAccess: "read" });
    const meta = value(await stub.getMeta(owner));
    const viewSecret = meta.viewToken!.split(".")[1]!;
    const sock = await connect(stub, id, linkCaller(viewSecret), "yjs");
    const doc = yClient(sock);
    await until(() => bodyText(doc).toString() === "read me");
    bodyText(doc).insert(0, "HACKED ");
    // Also an explicit step2 with the whole state.
    sock.ws.send(encodeStep2(doc, new Uint8Array([0])));
    await new Promise((r) => setTimeout(r, 100));
    expect(value(await stub.getText(owner)).text).toBe("read me");
    expect(sock.closeCode()).toBeNull();
    // A read cap too.
    const cap = await connect(stub, id, capCaller("read", meta.accessVersion), "yjs");
    const d2 = yClient(cap);
    await until(() => bodyText(d2).toString() === "read me");
    bodyText(d2).insert(0, "X");
    await new Promise((r) => setTimeout(r, 50));
    expect(value(await stub.getText(owner)).text).toBe("read me");
  });

  test("awareness is relayed to everyone including the sender, and removed on close", async () => {
    const { id, stub } = await newItem();
    const a = await connect(stub, id, owner, "yjs");
    const b = await connect(stub, id, owner, "yjs");
    const frame = encodeAwarenessFrame(encodeAwareness([{ clientId: 42, clock: 3, state: '{"user":"a"}' }]));
    a.ws.send(frame);
    const awareness = (s: Sock) =>
      s.messages.flatMap((m) => {
        if (typeof m === "string") return [];
        const msg = decodeYMessage(new Uint8Array(m));
        return msg?.type === "awareness" ? decodeAwareness(msg.payload) ?? [] : [];
      });
    await until(() => awareness(a).length === 1 && awareness(b).length === 1);
    a.ws.close(1000);
    await until(() => awareness(b).some((e) => e.clientId === 42 && e.clock === 4 && e.state === "null"));
  });
});

describe("data", () => {
  test("facade PUT/PATCH/POST/DELETE with ETags and preconditions", async () => {
    const { id, stub } = await newItem({ data: { todos: {} } });
    const call = (method: string, pointer: string, body?: unknown, headers: HeadersInit = {}) =>
      facade(stub, id, owner, { kind: "data", pointer }, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect((await call("PUT", "", {})).status).toBe(428);
    expect((await call("PUT", "", {}, { "If-Match": '"d5"' })).status).toBe(409);
    const put = await call("PUT", "/todos/t1", { done: false });
    expect(put.status).toBe(200);
    expect(put.headers.get("ETag")).toBe('"d1"');
    expect((await call("PATCH", "/todos/t1", { done: true })).status).toBe(200);
    const push = await call("POST", "/log", { value: "hi" });
    expect(await push.json()).toEqual({ dataRev: 3, index: 0 });
    expect((await call("DELETE", "/todos/t1")).status).toBe(200);
    expect((await call("DELETE", "/todos/t1")).status).toBe(404);
    expect((await call("PUT", "/log/0/x", 1)).status).toBe(409);
    const get = await call("GET", "");
    expect(get.headers.get("ETag")).toBe('"d4"');
    expect(await get.json()).toEqual({ todos: {}, log: ["hi"] });
    expect((await call("GET", "/nope")).status).toBe(404);
    expect((await call("PUT", "", { replaced: true }, { "If-Match": '"d4"' })).status).toBe(200);
    expect(value(await stub.getData(owner, "")).value).toEqual({ replaced: true });
  });

  test("_ws: hello, op broadcast and ack, text_delta, presence, read-only errors", async () => {
    const { id, stub } = await newItem({ body: "hi", data: { n: 0 }, linkAccess: "write" });
    const meta = value(await stub.getMeta(owner));
    const edit = linkCaller(meta.editToken!.split(".")[1]!);
    const view = linkCaller(meta.viewToken!.split(".")[1]!);
    const a = await connect(stub, id, edit, "ws");
    const v = await connect(stub, id, view, "ws", "?subscribe=data");
    await until(() => json(a).length > 0 && json(v).length > 0);
    const hello = json(a)[0]!;
    expect(hello).toMatchObject({ type: "hello", role: "edit", data: { n: 0 }, text: "hi", dataRev: 0 });
    expect(json(v)[0]).toMatchObject({ type: "hello", role: "view", data: { n: 0 }, text: null });
    // a hears about v joining.
    await until(() => json(a).some((m) => m.type === "presence" && m.peers.length === 2));

    a.ws.send(JSON.stringify({ type: "op", id: "c1", op: "set", path: "/n", value: 1 }));
    await until(() => json(a).some((m) => m.type === "ack"));
    const opIdx = json(a).findIndex((m) => m.type === "op");
    const ackIdx = json(a).findIndex((m) => m.type === "ack");
    expect(json(a)[ackIdx]).toEqual({ type: "ack", id: "c1", dataRev: 1 });
    expect(opIdx).toBeGreaterThan(-1);
    expect(opIdx).toBeLessThan(ackIdx);
    await until(() => json(v).some((m) => m.type === "op"));
    expect(json(v).find((m) => m.type === "op")).toEqual({ type: "op", dataRev: 1, op: "set", path: "/n", value: 1, actor: "guest:abcd" });

    v.ws.send(JSON.stringify({ type: "op", id: "c2", op: "set", path: "/n", value: 2 }));
    await until(() => json(v).some((m) => m.type === "error"));
    expect(json(v).find((m) => m.type === "error")).toMatchObject({ id: "c2", code: "read_only" });

    a.ws.send(JSON.stringify({ type: "op", id: "c3", op: "set", path: "/n", value: 5, ifRev: 0 }));
    await until(() => json(a).some((m) => m.type === "error"));
    expect(json(a).find((m) => m.type === "error")).toMatchObject({ id: "c3", code: "conflict" });

    a.ws.send(JSON.stringify({ type: "text_patch", id: "c4", oldText: "hi", newText: "hi there" }));
    await until(() => json(a).some((m) => m.type === "text_delta"));
    const delta = json(a).find((m) => m.type === "text_delta");
    expect(delta).toMatchObject({ type: "text_delta", actor: "guest:abcd", delta: [{ retain: 2 }, { insert: " there" }] });
    expect(json(v).some((m) => m.type === "text_delta")).toBe(false);

    a.ws.send(JSON.stringify({ type: "presence", state: { name: "Ann" } }));
    await until(() => json(a).some((m) => m.type === "presence" && m.peers.some((p) => p.state.name === "Ann")));
    expect(json(v).some((m) => m.type === "presence")).toBe(false);

    // and about v leaving.
    v.ws.close(1000);
    await until(() => {
      const last = json(a).filter((m) => m.type === "presence").at(-1);
      return last?.type === "presence" && last.peers.length === 1;
    });
  });

  test("hello sets tooLarge instead of inlining big data", async () => {
    const { id, stub } = await newItem({ data: { big: "x".repeat(300 * 1024) } });
    const s = await connect(stub, id, owner, "ws");
    await until(() => json(s).length > 0);
    expect(json(s)[0]).toMatchObject({ type: "hello", data: null, tooLarge: { data: true }, text: "" });
  });

  test("guests over the write rate are closed with 4029; oversized frames with 1009", async () => {
    const { id, stub } = await newItem({ linkAccess: "write" });
    const meta = value(await stub.getMeta(owner));
    const edit = linkCaller(meta.editToken!.split(".")[1]!);
    const s = await connect(stub, id, edit, "ws");
    for (let i = 0; i < 40; i++) s.ws.send(JSON.stringify({ type: "op", id: `o${i}`, op: "set", path: "/n", value: i }));
    expect((await s.closed).code).toBe(CLOSE.rateLimited);

    const t = await connect(stub, id, owner, "ws");
    t.ws.send("x".repeat(600 * 1024));
    expect((await t.closed).code).toBe(CLOSE.tooLarge);
  });
});

describe("socket limits and hibernation", () => {
  test("a hibernated _ws socket keeps its role and subscriptions across eviction", async () => {
    const { id, stub } = await newItem({ data: { n: 0 }, linkAccess: "write" });
    const m = value(await stub.getMeta(owner));
    const edit = await connect(stub, id, linkCaller(m.editToken!.split(".")[1]!), "ws", "?subscribe=data");
    await until(() => json(edit).length > 0);
    await evictDurableObject(stub); // hibernates the socket
    edit.ws.send(JSON.stringify({ type: "op", id: "h1", op: "set", path: "/n", value: 7 }));
    await until(() => json(edit).some((x) => x.type === "ack"));
    expect(json(edit).find((x) => x.type === "ack")).toEqual({ type: "ack", id: "h1", dataRev: 1 });
    expect(json(edit).find((x) => x.type === "op")).toMatchObject({ actor: "guest:abcd", value: 7 });
    expect(value(await stub.getData(owner, "/n")).value).toBe(7);
  });

  test("the peer cap refuses new sockets with 429", async () => {
    const { id, stub } = await newItem();
    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { peersPerItem: 2 });
    });
    await connect(stub, id, owner, "ws");
    await connect(stub, id, owner, "yjs");
    const res = await facade(stub, id, owner, { kind: "ws" }, { headers: { Upgrade: "websocket" } });
    expect(res.status).toBe(429);
  });

  test("a Yjs update over the cap closes the socket with 1009 and isn't applied", async () => {
    const { id, stub } = await newItem({ body: "small" });
    const sock = await connect(stub, id, owner, "yjs");
    const doc = new Y.Doc();
    bodyText(doc).insert(0, "y".repeat(300 * 1024));
    sock.ws.send(encodeUpdate(Y.encodeStateAsUpdate(doc)));
    expect((await sock.closed).code).toBe(CLOSE.tooLarge);
    expect(value(await stub.getText(owner)).text).toBe("small");
  });
});

describe("access and fencing", () => {
  test("owner meta carries active link tokens; secrets are derived from SIGNING_KEY", async () => {
    const { id, stub } = await newItem({ linkAccess: "read" });
    const m = value(await stub.getMeta(owner));
    expect(m.viewToken).toBe(`${id}.${await deriveLinkSecret(key, id, "view", 0)}`);
    expect(m.editToken).toBeNull();
    expect("viewTokenGen" in m).toBe(false);
    const pub = value(await stub.getPublicMeta(linkCaller(m.viewToken!.split(".")[1]!)));
    expect(pub.role).toBe("view");
    expect(JSON.stringify(pub)).not.toContain(m.viewToken!.split(".")[1]!);
  });

  test("rotation closes sockets with 4003 and fences HTTP; owner cap sockets stay", async () => {
    const { id, stub } = await newItem({ body: "x", linkAccess: "write" });
    const m = value(await stub.getMeta(owner));
    const editSecret = m.editToken!.split(".")[1]!;
    const viewSecret = m.viewToken!.split(".")[1]!;
    const edit = await connect(stub, id, linkCaller(editSecret), "ws");
    const view = await connect(stub, id, linkCaller(viewSecret), "yjs");
    const cap = await connect(stub, id, capCaller("write", m.accessVersion), "ws");

    const shared = value(await stub.share(owner, { linkAccess: "write", rotate: "edit" }));
    expect(shared.meta.accessVersion).toBe(m.accessVersion + 1);
    expect(shared.tokens.editToken).not.toBe(m.editToken);
    expect((await edit.closed).code).toBe(CLOSE.forbidden);
    expect(code(await stub.getText(linkCaller(editSecret)))).toBe("forbidden");
    expect(code(await stub.getText(linkCaller(shared.tokens.editToken!.split(".")[1]!)))).toBe("ok");
    expect(code(await stub.getText(capCaller("write", m.accessVersion)))).toBe("forbidden");
    expect((await facade(stub, id, linkCaller(editSecret), { kind: "text" })).status).toBe(403);

    // linkAccess none: the view socket goes too; the owner's cap socket stays.
    value(await stub.share(owner, { linkAccess: "none" }));
    expect((await view.closed).code).toBe(CLOSE.forbidden);
    await new Promise((r) => setTimeout(r, 50));
    expect(cap.closeCode()).toBeNull();
    cap.ws.send(JSON.stringify({ type: "op", id: "k", op: "set", path: "/ok", value: true }));
    await until(() => json(cap).some((m) => m.type === "ack"));
    expect(code(await stub.getText(linkCaller(viewSecret)))).toBe("forbidden");

    // Back to read: the same (unrotated) view link works again.
    value(await stub.share(owner, { linkAccess: "read" }));
    expect(code(await stub.getText(linkCaller(viewSecret)))).toBe("ok");
  });

  test("role rules: ro tokens and read caps can't write; non-owners can't use owner methods", async () => {
    const { stub } = await newItem({ linkAccess: "write" });
    const m = value(await stub.getMeta(owner));
    const ro: Caller = { grant: { kind: "owner", scope: "ro" } as Grant, by: { actor: "token:ro" } };
    expect(code(await stub.writeData(ro, { op: { op: "set", path: "/a", value: 1 } }))).toBe("read_only");
    expect(code(await stub.openCapability(ro, "write"))).toBe("read_only");
    expect(value(await stub.openCapability(ro, "read")).accessVersion).toBe(m.accessVersion);
    const edit = linkCaller(m.editToken!.split(".")[1]!);
    expect(code(await stub.writeData(edit, { op: { op: "set", path: "/a", value: 1 } }))).toBe("ok");
    expect(code(await stub.getMeta(edit))).toBe("forbidden");
    expect(code(await stub.delete(edit))).toBe("forbidden");
    expect(code(await stub.writeData(capCaller("read", m.accessVersion), { op: { op: "set", path: "/a", value: 1 } }))).toBe("read_only");
    const auth = value(await stub.authorize(edit.grant));
    expect(auth).toMatchObject({ role: "edit", write: true, fileCount: 0, hasIndexHtml: false });
  });
});

describe("files manifest", () => {
  test("totals, index.html, the per-item limit", async () => {
    const { stub } = await newItem();
    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { itemBytes: 100 });
    });
    const f = (path: string, size: number) => ({ path, contentType: "text/plain", size, etag: "e", updatedAt: "t" });
    expect(value(await stub.putFile(owner, f("a.txt", 40)))).toEqual({ fileCount: 1, totalBytes: 40, hasIndexHtml: false });
    expect(value(await stub.putFile(owner, f("index.html", 50)))).toEqual({ fileCount: 2, totalBytes: 90, hasIndexHtml: true });
    expect(code(await stub.checkFileUpload(owner, { path: "b.txt", size: 20 }))).toBe("too_large");
    expect(code(await stub.checkFileUpload(owner, { path: "a.txt", size: 50 }))).toBe("ok"); // replaces 40
    expect(code(await stub.putFile(owner, f("b.txt", 20)))).toBe("too_large");
    expect(value(await stub.deleteFile(owner, "index.html"))).toEqual({ fileCount: 1, totalBytes: 40, hasIndexHtml: false });
    expect(code(await stub.deleteFile(owner, "index.html"))).toBe("not_found");
  });
});

describe("index outbox", () => {
  test("pushes on create and indexed changes only, with metaVersion; retries via the alarm", async () => {
    const { id, stub } = await newItem({ title: "One" });
    expect(await index().row(id)).toMatchObject({ title: "One", metaVersion: 1 });
    value(await stub.writeData(owner, { op: { op: "set", path: "/a", value: 1 } }));
    expect(value(await stub.getMeta(owner)).metaVersion).toBe(1);

    await index().setFailing(true);
    value(await stub.patchMeta(owner, { title: "Two" }));
    expect(await index().row(id)).toMatchObject({ title: "One" });
    await index().setFailing(false);
    await new Promise((r) => setTimeout(r, 1100)); // the first retry's backoff
    await runDurableObjectAlarm(stub); // may already have fired on its own
    expect(await index().row(id)).toMatchObject({ title: "Two", metaVersion: 2 });
    const pending = await inDO(stub, (_i, state) => state.storage.sql.exec("SELECT * FROM outbox").toArray().length);
    expect(pending).toBe(0);
  });
});

describe("deletion and expiry", () => {
  test("delete: 410 everywhere, sockets 1001, then the alarm clears R2, tombstones, deleteAll; no revival", async () => {
    const { id, stub } = await newItem({ body: "bye" });
    await env.FILES.put(`items/${id}/files/a.txt`, "a");
    await env.FILES.put(`items/${id}/files/b/c.txt`, "c");
    value(await stub.putFile(owner, { path: "a.txt", contentType: "text/plain", size: 1, etag: "e", updatedAt: "t" }));
    const sock = await connect(stub, id, owner, "ws");

    // Hold the deletion at the tombstone step, to see the 410 phase.
    await index().setFailing(true);
    const d = value(await stub.delete(owner));
    expect(d.deletingAt).toBeTruthy();
    expect((await sock.closed).code).toBe(CLOSE.goingAway);
    expect(code(await stub.getText(owner))).toBe("gone");
    expect(code(await stub.writeData(owner, { op: { op: "set", path: "/x", value: 1 } }))).toBe("gone");
    expect(code(await stub.patchMeta(owner, { pinned: true }))).toBe("gone");
    expect((await facade(stub, id, owner, { kind: "meta" })).status).toBe(410);
    expect(code(await stub.create({ id, title: "again", slug: null, tags: [], linkAccess: "none", pinned: false, expiresAt: null, by: owner.by }))).toBe("conflict");

    await index().setFailing(false);
    await new Promise((r) => setTimeout(r, 1100)); // the retry's backoff
    await runDurableObjectAlarm(stub);
    expect((await env.FILES.list({ prefix: `items/${id}/` })).objects).toEqual([]);
    expect(await index().tombstoned(id)).toBe(d.deletingAt);
    expect(await index().row(id)).toBeNull();
    // Storage is gone; late writes don't bring anything back.
    expect(code(await stub.writeData(owner, { op: { op: "set", path: "/x", value: 1 } }))).toBe("not_found");
    expect(code(await stub.getMeta(owner))).toBe("not_found");
    await inDO(stub, (_i, state) => {
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'meta'").toArray()).toEqual([]);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  test("TTL expiry takes the same path", async () => {
    const { id, stub } = await newItem({ expiresAt: new Date(Date.now() + 50).toISOString() });
    await new Promise((r) => setTimeout(r, 80));
    await runDurableObjectAlarm(stub); // unless it already fired on its own
    // The expiry tombstoned and (with nothing else in the way) finished deleting in one run.
    expect(await index().tombstoned(id)).toBeTruthy();
    expect(code(await stub.getMeta(owner))).toBe("not_found");
  });

  test("pinning clears the TTL", async () => {
    const { stub } = await newItem({ expiresAt: new Date(Date.now() + 50).toISOString() });
    value(await stub.patchMeta(owner, { pinned: true }));
    await new Promise((r) => setTimeout(r, 80));
    await runDurableObjectAlarm(stub);
    expect(value(await stub.getMeta(owner))).toMatchObject({ pinned: true, expiresAt: null, deletingAt: null });
  });
});

describe("history", () => {
  test("restore writes the old state as a new state and can itself be undone", async () => {
    const { id, stub } = await newItem({ body: "v1 body", data: { v: 1 } });
    // First write snapshots the pre-write state (no history yet).
    value(await stub.putText(owner, { text: "vandalized", ifRev: 0 }));
    value(await stub.writeData(owner, { op: { op: "set", path: "", value: {} } }));
    const list = value(await stub.listHistory(owner));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ preview: "v1 body", textRev: 0, dataRev: 0, actor: "owner" });

    const watcher = await connect(stub, id, owner, "ws");
    await until(() => json(watcher).length > 0);
    const before = value(await stub.getItem(owner, { body: false, data: false }));
    const r = value(await stub.restore(owner, list[0]!.id));
    expect(r.textRev).toBeGreaterThan(before.textRev);
    expect(r.dataRev).toBe(before.dataRev + 1);
    const after = value(await stub.getItem(owner, { body: true, data: true }));
    expect(after.body).toBe("v1 body");
    expect(after.data).toEqual({ v: 1 });
    await until(() => json(watcher).some((m) => m.type === "op" && m.op === "set" && m.path === ""));
    expect(value(await stub.listHistory(owner))).toHaveLength(2);
    expect(code(await stub.restore(owner, "nope"))).toBe("not_found");
  });
});
