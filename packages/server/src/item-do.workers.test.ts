// ItemDO in workerd (vitest-pool-workers). IndexDO is the recording stand-in
// from src/testing/entry.ts.

import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  CLOSE,
  deriveLinkSecret,
  signCapability,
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
  LEGACY_OWNER_ID,
} from "@gunk/shared";
import { bodyText, decodeYMessage, encodeAwareness, encodeAwarenessFrame, encodeStep1, encodeStep2, encodeUpdate, decodeAwareness } from "./body";
import type { ItemDO } from "./item-do";
import { SCHEMA_VERSION } from "./store";

const key = await importSigningKey(env.SIGNING_KEY);
/** A personal item of the legacy owner, as every item was before PLAN-AUTH. */
const PRIVATE = { ownerId: LEGACY_OWNER_ID, teamId: null, teamAccess: "none", orgAccess: "none" } as const;
const owner: Caller = { grant: { kind: "user", uid: LEGACY_OWNER_ID, admin: true, teams: {}, scope: "admin" }, by: { actor: "owner", harness: "test" } };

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
    ...PRIVATE,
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
/** A cap's expiry (ms) far enough out that no test outlives it. */
const FAR = Date.now() + 24 * 3600_000;
const capCaller = (role: "read" | "write", accessVersion: number, expiresAt = FAR): Caller => ({
  grant: { kind: "cap", uid: LEGACY_OWNER_ID, role: role === "write" ? "owner" : "view", accessVersion, expiresAt },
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
      code(await stub.create({ id, title: "again", slug: null, tags: [], linkAccess: "none", ...PRIVATE, pinned: false, expiresAt: null, by: owner.by })),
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

  test("guests over the write rate are closed with 4029; oversized frames with 4009", async () => {
    const { id, stub } = await newItem({ linkAccess: "write" });
    const meta = value(await stub.getMeta(owner));
    const edit = linkCaller(meta.editToken!.split(".")[1]!);
    // A low cap, so a slow runner can't spread the burst across one-second windows and stay under it.
    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { guestWritesPerSecond: 2 });
    });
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

  test("a guest's Yjs update over the cap closes the socket with 4009 and isn't applied", async () => {
    const { id, stub } = await newItem({ body: "small", linkAccess: "write" });
    const m = value(await stub.getMeta(owner));
    const sock = await connect(stub, id, linkCaller(m.editToken!.split(".")[1]!), "yjs");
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

  test("rotation closes sockets with 4003 and fences HTTP, owner cap sockets included", async () => {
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

    // The capability was minted for the old accessVersion: its socket is fenced too (the web UI reopens).
    expect((await cap.closed).code).toBe(CLOSE.forbidden);
    const cap2 = await connect(stub, id, capCaller("write", shared.meta.accessVersion), "ws");

    // linkAccess none: the view socket goes too.
    value(await stub.share(owner, { linkAccess: "none" }));
    expect((await view.closed).code).toBe(CLOSE.forbidden);
    expect((await cap2.closed).code).toBe(CLOSE.forbidden);
    expect(code(await stub.getText(linkCaller(viewSecret)))).toBe("forbidden");

    // Back to read: the same (unrotated) view link works again.
    value(await stub.share(owner, { linkAccess: "read" }));
    expect(code(await stub.getText(linkCaller(viewSecret)))).toBe("ok");
  });

  test("role rules: ro tokens and read caps can't write; non-owners can't use owner methods", async () => {
    const { stub } = await newItem({ linkAccess: "write" });
    const m = value(await stub.getMeta(owner));
    const ro: Caller = { grant: { kind: "user", uid: LEGACY_OWNER_ID, admin: true, teams: {}, scope: "ro" } as Grant, by: { actor: "token:ro" } };
    expect(code(await stub.writeData(ro, { op: { op: "set", path: "/a", value: 1 } }))).toBe("read_only");
    expect(code(await stub.openCapability(ro, "write"))).toBe("read_only");
    expect(value(await stub.openCapability(ro, "read")).accessVersion).toBe(m.accessVersion);
    const edit = linkCaller(m.editToken!.split(".")[1]!);
    expect(code(await stub.writeData(edit, { op: { op: "set", path: "/a", value: 1 } }))).toBe("ok");
    // Any role reads the meta, but only those who manage sharing see the links.
    expect(value(await stub.getMeta(edit))).toMatchObject({ viewToken: null, editToken: null });
    expect(code(await stub.delete(edit))).toBe("forbidden");
    expect(code(await stub.patchMeta(edit, { title: "x" }))).toBe("forbidden");
    expect(code(await stub.patchMeta(capCaller("write", m.accessVersion), { title: "x" }))).toBe("forbidden");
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

  test("create takes a manifest (a fork's copied files), within the limits", async () => {
    const f = (path: string, size: number) => ({ path, contentType: "text/plain", size, etag: "e", updatedAt: "t" });
    const { id, stub } = await newItem({ files: [f("index.html", 5), f("a.txt", 7)], forkedFrom: "src" });
    expect(value(await stub.listFiles(owner)).map((x) => x.path)).toEqual(["a.txt", "index.html"]);
    expect(value(await stub.getMeta(owner))).toMatchObject({ fileCount: 2, totalBytes: 12, hasIndexHtml: true, forkedFrom: "src" });
    expect(await index().row(id)).toMatchObject({ fileCount: 2, totalBytes: 12, hasIndexHtml: true });

    const create = async (files: ReturnType<typeof f>[]) => {
      const id = await mintId(key);
      const input: CreateItemInput = { id, title: "T", slug: null, tags: [], linkAccess: "none", ...PRIVATE, pinned: false, expiresAt: null, by: owner.by, files };
      return { r: await stubFor(id).create(input), stub: stubFor(id) };
    };
    const MB = 1024 * 1024;
    const big = await create([f("big", 100 * MB + 1)]);
    expect(code(big.r)).toBe("too_large");
    expect(code(await big.stub.getMeta(owner))).toBe("not_found");
    expect(code((await create(Array.from({ length: 6 }, (_, i) => f(`f${i}`, 100 * MB)))).r)).toBe("too_large");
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

describe("index excerpt", () => {
  /** Polls the recorded index row until `ok` holds. */
  async function rowWhen(id: string, ok: (r: IndexRow) => boolean, ms = 3000): Promise<IndexRow> {
    const end = Date.now() + ms;
    for (;;) {
      const r = await index().row(id);
      if (r && ok(r)) return r;
      if (Date.now() > end) throw new Error(`timed out; row is ${JSON.stringify(r)}`);
      await new Promise((res) => setTimeout(res, 20));
    }
  }
  const outbox = (stub: Stub) =>
    inDO(stub, (_i, state) => state.storage.sql.exec<{ kind: string }>("SELECT kind FROM outbox ORDER BY kind").toArray().map((r) => r.kind));

  test("the row carries the body's opening, from create and on meta pushes", async () => {
    const body = "\n# Plan\n\n" + "Some words here. ".repeat(60) + "\nmore";
    const { id, stub } = await newItem({ body });
    const row = (await index().row(id))!;
    expect(row.excerpt.startsWith("# Plan\n\nSome words here.")).toBe(true);
    expect(row.excerpt.length).toBeLessThanOrEqual(600);
    expect(row.excerpt).toMatch(/(Some|words|here\.)$/); // cut at a space, not mid-word
    value(await stub.patchMeta(owner, { title: "Renamed" }));
    expect(await index().row(id)).toMatchObject({ title: "Renamed", excerpt: row.excerpt, metaVersion: 2 });

    const empty = await newItem();
    expect((await index().row(empty.id))!.excerpt).toBe("");
  });

  test("body edits push the excerpt and updatedAt, throttled, and the last edit lands", async () => {
    const { id, stub } = await newItem({ body: "v0" });
    await inDO(stub, (i) => {
      i.item.indexEditPushMs = 300;
    });
    // Edits right after create's push wait out the interval: nothing yet.
    value(await stub.putText(owner, { text: "v1", ifRev: 0 }));
    expect(await index().row(id)).toMatchObject({ excerpt: "v0", metaVersion: 1 });
    expect(await outbox(stub)).toEqual(["index_body"]);

    // A burst of edits for ~1.2 s: at most one push per 300 ms.
    const t0 = Date.now();
    let n = 1;
    while (Date.now() - t0 < 1200) {
      n += 1;
      value(await stub.patchText(owner, { oldText: `v${n - 1}`, newText: `v${n}` }));
      await new Promise((r) => setTimeout(r, 30));
    }
    const last = await rowWhen(id, (r) => r.excerpt === `v${n}`, 2000);
    const meta = value(await stub.getMeta(owner));
    expect(last.updatedAt).toBe(meta.updatedAt);
    expect(last.metaVersion).toBe(meta.metaVersion);
    const pushes = last.metaVersion - 1;
    expect(pushes).toBeGreaterThanOrEqual(3);
    expect(pushes).toBeLessThanOrEqual(6); // ~1.5 s / 300 ms, plus slack
    expect(n).toBeGreaterThan(pushes * 3);
    expect(await outbox(stub)).toEqual([]);
  });

  test("an edit after a quiet spell pushes at once; _yjs and data edits count", async () => {
    const { id, stub } = await newItem({ body: "start" });
    await inDO(stub, (i) => {
      i.item.indexEditPushMs = 200;
    });
    await new Promise((r) => setTimeout(r, 250));
    const sock = await connect(stub, id, owner, "yjs");
    const doc = yClient(sock);
    await until(() => bodyText(doc).toString() === "start");
    bodyText(doc).insert(0, "# Typed\n\n");
    await rowWhen(id, (r) => r.excerpt === "# Typed\n\nstart", 1000);

    const before = (await index().row(id))!;
    await new Promise((r) => setTimeout(r, 250));
    value(await stub.writeData(owner, { op: { op: "set", path: "/a", value: 1 } }));
    const after = await rowWhen(id, (r) => r.metaVersion > before.metaVersion, 1000);
    expect(after.updatedAt > before.updatedAt).toBe(true);
    expect(after.excerpt).toBe("# Typed\n\nstart");
    sock.ws.close();
  });

  test("a failed push retries with the latest excerpt", async () => {
    const { id, stub } = await newItem({ body: "a" });
    await inDO(stub, (i) => {
      i.item.indexEditPushMs = 100;
    });
    await index().setFailing(true);
    value(await stub.putText(owner, { text: "b", ifRev: 0 }));
    await new Promise((r) => setTimeout(r, 200)); // the push is tried, and fails
    value(await stub.putText(owner, { text: "c", ifRev: 1 }));
    await index().setFailing(false);
    await rowWhen(id, (r) => r.excerpt === "c", 3000);
  });

  test("an item from before excerpts re-pushes its row on the next wake", async () => {
    const { id, stub } = await newItem({ body: "old body" });
    // Make it look like schema 1: the body moved on, nothing queued, and the index has the old row.
    await inDO(stub, (i, state) => {
      value(i.item.putText(owner.by, "new body", 0));
      state.storage.sql.exec("DELETE FROM outbox");
      state.storage.sql.exec("UPDATE schema_info SET version = 1");
    });
    await inDO(stub, (_i, state) => state.storage.deleteAlarm());
    await evictDurableObject(stub);
    expect(await index().row(id)).toMatchObject({ excerpt: "old body", metaVersion: 1 });

    value(await stub.getMeta(owner)); // wakes it
    await runDurableObjectAlarm(stub); // unless it already fired on its own (then it may still be running)
    expect(await rowWhen(id, (r) => r.metaVersion === 2)).toMatchObject({ excerpt: "new body" });
    expect(await inDO(stub, (_i, state) => state.storage.sql.exec<{ version: number }>("SELECT version FROM schema_info").one().version)).toBe(SCHEMA_VERSION);
    expect(await outbox(stub)).toEqual([]);
  });

  test("a deleted item drops a pending edit push", async () => {
    const { id, stub } = await newItem({ body: "a" });
    value(await stub.putText(owner, { text: "b", ifRev: 0 }));
    expect(await outbox(stub)).toEqual(["index_body"]);
    await index().setFailing(true); // hold the deletion at the tombstone step
    value(await stub.delete(owner));
    expect(await outbox(stub)).toEqual(["delete"]);
    await index().setFailing(false);
    expect(await index().row(id)).not.toMatchObject({ excerpt: "b" });
  });
});

describe("deletion and expiry", () => {
  test("delete: 410 everywhere, sockets 4004, then the alarm clears R2, tombstones, deleteAll; no revival", async () => {
    const { id, stub } = await newItem({ body: "bye" });
    await env.FILES.put(`items/${id}/files/a.txt`, "a");
    await env.FILES.put(`items/${id}/files/b/c.txt`, "c");
    value(await stub.putFile(owner, { path: "a.txt", contentType: "text/plain", size: 1, etag: "e", updatedAt: "t" }));
    const sock = await connect(stub, id, owner, "ws");

    // Hold the deletion at the tombstone step, to see the 410 phase.
    await index().setFailing(true);
    const d = value(await stub.delete(owner));
    expect(d.deletingAt).toBeTruthy();
    expect((await sock.closed).code).toBe(CLOSE.notFound);
    expect(code(await stub.getText(owner))).toBe("gone");
    expect(code(await stub.writeData(owner, { op: { op: "set", path: "/x", value: 1 } }))).toBe("gone");
    expect(code(await stub.patchMeta(owner, { pinned: true }))).toBe("gone");
    expect((await facade(stub, id, owner, { kind: "meta" })).status).toBe(410);
    expect(code(await stub.create({ id, title: "again", slug: null, tags: [], linkAccess: "none", ...PRIVATE, pinned: false, expiresAt: null, by: owner.by }))).toBe("conflict");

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
    // Long enough that the pin lands before the expiry on a loaded machine (50 ms didn't); then past it.
    const expiresAt = Date.now() + 2_000;
    const { stub } = await newItem({ expiresAt: new Date(expiresAt).toISOString() });
    value(await stub.patchMeta(owner, { pinned: true }));
    await new Promise((r) => setTimeout(r, Math.max(0, expiresAt - Date.now()) + 50));
    await runDurableObjectAlarm(stub);
    expect(value(await stub.getMeta(owner))).toMatchObject({ pinned: true, expiresAt: null, deletingAt: null });
  });
});

describe("history", () => {
  test("restore writes the old state as a new state and can itself be undone", async () => {
    const { id, stub } = await newItem({ body: "v1 body", data: { v: 1 } });
    // First write snapshots the pre-write state (no history yet).
    value(await stub.putText(owner, { text: "vandalized", ifRev: 0 }));
    value(await stub.writeData(owner, { op: { op: "set", path: "", value: {} }, ifRev: 0 }));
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

// ---------------------------------------------------------------------------
// Review fixes (Wave 1 audit)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function awarenessSeen(s: Sock) {
  return s.messages.flatMap((m) => {
    if (typeof m === "string") return [];
    const msg = decodeYMessage(new Uint8Array(m));
    return msg?.type === "awareness" ? (decodeAwareness(msg.payload) ?? []) : [];
  });
}

describe("review: body storage and validation", () => {
  test("an update too big for one SQLite row goes into the chunked snapshot", async () => {
    const { stub } = await newItem({ body: "start" });
    // workerd doesn't enforce the 2 MB row cap, so shrink the chunk size instead.
    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { chunkBytes: 1000 });
    });
    const big = "x".repeat(5000);
    value(await stub.putText(owner, { text: big, ifRev: 0 }));
    const rows = await inDO(stub, (_i, state) => ({
      updates: state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM yjs_updates").one().n,
      chunks: state.storage.sql.exec<{ n: number; m: number }>("SELECT COUNT(*) AS n, MAX(length(bytes)) AS m FROM yjs_snapshot_chunks").one(),
    }));
    expect(rows.updates).toBe(0);
    expect(rows.chunks.n).toBeGreaterThan(1);
    expect(rows.chunks.m).toBeLessThanOrEqual(1000);
    // A small edit is still appended as a row.
    value(await stub.putText(owner, { text: big + "!", ifRev: value(await stub.getText(owner)).textRev }));
    await evictDurableObject(stub);
    expect(value(await stub.getText(owner)).text).toBe(big + "!");
  });

  test("R3: an embed is refused (4000) and REST indices stay right", async () => {
    const { id, stub } = await newItem({ body: "hello world" });
    const sock = await connect(stub, id, owner, "yjs");
    const doc = yClient(sock);
    await until(() => bodyText(doc).toString() === "hello world");
    bodyText(doc).insertEmbed(0, { img: 1 });
    expect((await sock.closed).code).toBe(CLOSE.unsupported);
    expect(value(await stub.getText(owner)).text).toBe("hello world");
    value(await stub.patchText(owner, { oldText: "world", newText: "there" }));
    expect(value(await stub.getText(owner)).text).toBe("hello there");
  });

  test("formatting and other root types are refused", async () => {
    const { id, stub } = await newItem({ body: "hello" });
    for (const edit of [(d: Y.Doc) => bodyText(d).format(0, 5, { bold: true }), (d: Y.Doc) => d.getMap("m").set("k", "v")]) {
      const sock = await connect(stub, id, owner, "yjs");
      const doc = yClient(sock);
      await until(() => bodyText(doc).toString() === "hello");
      edit(doc);
      expect((await sock.closed).code).toBe(CLOSE.unsupported);
    }
    await evictDurableObject(stub);
    const sock = await connect(stub, id, owner, "yjs");
    const doc = yClient(sock);
    await until(() => bodyText(doc).toString() === "hello");
    expect(bodyText(doc).toDelta()).toEqual([{ insert: "hello" }]);
    expect(doc.getMap("m").size).toBe(0);
  });

  test("R5: an update with missing dependencies closes the socket (4009) and leaves nothing pending", async () => {
    const { id, stub } = await newItem({ body: "" });
    const sock = await connect(stub, id, owner, "yjs");
    const d = new Y.Doc();
    const ups: Uint8Array[] = [];
    d.on("update", (u: Uint8Array) => ups.push(u));
    bodyText(d).insert(0, "a");
    bodyText(d).insert(1, "b".repeat(1000));
    sock.ws.send(encodeUpdate(ups[1]!)); // depends on ups[0], never sent
    expect((await sock.closed).code).toBe(CLOSE.tooLarge);
    const pending = await inDO(stub, (instance) => {
      const store = instance.item.doc().store;
      return store.pendingStructs !== null || store.pendingDs !== null;
    });
    expect(pending).toBe(false);
    // Sending the missing update later doesn't resurrect the dropped one.
    const again = await connect(stub, id, owner, "yjs");
    again.ws.send(encodeUpdate(ups[0]!));
    await until(async () => value(await stub.getText(owner)).text === "a");
    expect(value(await stub.getText(owner)).text).toBe("a");
  });

  test("owners may send Yjs updates over yjsUpdateBytes; the body cap still holds", async () => {
    const { id, stub } = await newItem({ body: "" });
    const sock = await connect(stub, id, owner, "yjs");
    const doc = yClient(sock);
    await sleep(50);
    bodyText(doc).insert(0, "p".repeat(600 * 1024)); // over yjsUpdateBytes and wsMessageBytes
    let text = "";
    for (let i = 0; i < 100 && text.length === 0; i++) {
      text = value(await stub.getText(owner)).text;
      await sleep(10);
    }
    expect(text.length).toBe(600 * 1024);
    expect(sock.closeCode()).toBeNull();

    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { bodyBytes: 700 * 1024 });
    });
    bodyText(doc).insert(0, "q".repeat(200 * 1024));
    expect((await sock.closed).code).toBe(CLOSE.tooLarge);
  });
});

describe("review: access", () => {
  test("an ro token gets the view link but not the edit link", async () => {
    const { stub } = await newItem({ linkAccess: "write" });
    const ro: Caller = { grant: { kind: "user", uid: LEGACY_OWNER_ID, admin: true, teams: {}, scope: "ro" }, by: { actor: "token:ro" } };
    const full = value(await stub.getMeta(owner));
    expect(full.editToken).not.toBeNull();
    const m = value(await stub.getMeta(ro));
    expect(m.viewToken).toBe(full.viewToken);
    expect(m.editToken).toBeNull();
    const item = value(await stub.getItem(ro, { body: false, data: false }));
    expect(item.meta.viewToken).toBe(full.viewToken);
    expect(item.meta.editToken).toBeNull();
  });

  test("facade bodies: access is checked first, and oversized bodies are refused", async () => {
    const { id, stub } = await newItem({ body: "keep", linkAccess: "read" });
    const m = value(await stub.getMeta(owner));
    const view = linkCaller(m.viewToken!.split(".")[1]!);
    let pulled = 0;
    const body = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled += 1;
          if (pulled > 64) c.close();
          else c.enqueue(new Uint8Array(64 * 1024).fill(120));
        },
      });
    const put = (caller: Caller, headers: HeadersInit = {}) =>
      facade(stub, id, caller, { kind: "text" }, { method: "PUT", body: body(), headers: { "If-Match": '"t0"', ...headers }, duplex: "half" } as RequestInit);
    expect((await put(view)).status).toBe(403);
    expect((await facade(stub, id, linkCaller("x".repeat(43)), { kind: "text_patch" }, { method: "POST", body: "{}" })).status).toBe(403);

    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { bodyBytes: 100 * 1024, dataBytes: 1024 });
    });
    pulled = 0;
    expect((await put(owner)).status).toBe(413); // streamed, no Content-Length
    expect((await put(owner, { "Content-Length": String(4 * 1024 * 1024) })).status).toBe(413);
    const data = await facade(stub, id, owner, { kind: "data", pointer: "/x" }, { method: "PUT", body: JSON.stringify("y".repeat(4096)) });
    expect(data.status).toBe(413);
    expect(value(await stub.getText(owner)).text).toBe("keep");
  });

  test("an owner-capability socket is closed when its capability expires", async () => {
    const { id, stub } = await newItem();
    const m = value(await stub.getMeta(owner));
    // Capabilities expire on a whole second: round up, so one never expires
    // sooner than asked (rounding down, a "1 s" capability could expire at once,
    // before the alarm is out of the way, and close the socket early).
    const openCap = async (expiresInMs: number) => {
      const e = Math.ceil((Date.now() + expiresInMs) / 1000);
      const cap = await signCapability(key, { i: id, r: "owner", v: m.accessVersion, e, u: LEGACY_OWNER_ID });
      const req = new Request(`https://gunk.test/c/${cap}/_ws`, { headers: { Upgrade: "websocket" } });
      const res = await stub.fetch(setItemFetchContext(req, { id, caller: capCaller("write", m.accessVersion, e * 1000), target: { kind: "ws" } }));
      expect(res.status).toBe(101);
      const ws = res.webSocket!;
      const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
      const messages: string[] = [];
      ws.addEventListener("message", (e) => messages.push(e.data as string));
      ws.accept();
      return { ws, closed, messages, expiresAt: e * 1000 };
    };
    // Lazily, on the next message (with the alarm out of the way).
    const a = await openCap(1000);
    const far = await openCap(3_600_000);
    await inDO(stub, (_i, state) => state.storage.deleteAlarm());
    await sleep(a.expiresAt - Date.now() + 100);
    a.ws.send(JSON.stringify({ type: "presence", state: {} }));
    expect(await a.closed).toBe(CLOSE.forbidden);

    // And by the alarm, with no message.
    const b = await openCap(1000);
    const alarmAt = await inDO(stub, (_i, state) => state.storage.getAlarm());
    expect(alarmAt).toBe(b.expiresAt);
    await sleep(b.expiresAt - Date.now() + 100);
    await runDurableObjectAlarm(stub); // unless it already fired on its own
    expect(await b.closed).toBe(CLOSE.forbidden);
    far.ws.send(JSON.stringify({ type: "presence", state: { still: true } }));
    await until(() => far.messages.some((x) => x.includes("still")));
  });

  test("guests get at most three quarters of the peer slots", async () => {
    const { id, stub } = await newItem({ linkAccess: "read" });
    await inDO(stub, (instance) => {
      Object.assign(instance.limits, { peersPerItem: 4 });
    });
    const m = value(await stub.getMeta(owner));
    const view = linkCaller(m.viewToken!.split(".")[1]!);
    for (let i = 0; i < 3; i++) await connect(stub, id, view, "ws");
    expect((await facade(stub, id, view, { kind: "yjs" }, { headers: { Upgrade: "websocket" } })).status).toBe(429);
    await connect(stub, id, owner, "yjs");
    expect((await facade(stub, id, owner, { kind: "ws" }, { headers: { Upgrade: "websocket" } })).status).toBe(429);
  });
});

describe("review: presence and awareness", () => {
  test("awareness: at most 16 client IDs per socket, none left behind, none stolen", async () => {
    const { id, stub } = await newItem();
    const a = await connect(stub, id, owner, "yjs");
    const entries = Array.from({ length: 20 }, (_, i) => ({ clientId: 1000 + i, clock: 1, state: JSON.stringify({ user: i }) }));
    a.ws.send(encodeAwarenessFrame(encodeAwareness(entries)));
    await until(() => awarenessSeen(a).length > 0);
    expect(new Set(awarenessSeen(a).map((e) => e.clientId)).size).toBe(16);

    // Another socket can't take over (or remove) one of a's IDs.
    const b = await connect(stub, id, owner, "yjs");
    b.ws.send(encodeAwarenessFrame(encodeAwareness([{ clientId: 1000, clock: 9, state: '{"user":"evil"}' }, { clientId: 7, clock: 1, state: '{"user":"b"}' }])));
    await until(() => awarenessSeen(a).some((e) => e.clientId === 7));
    expect(awarenessSeen(a).some((e) => e.state.includes("evil"))).toBe(false);
    // Oversized state is ignored.
    b.ws.send(encodeAwarenessFrame(encodeAwareness([{ clientId: 8, clock: 1, state: JSON.stringify({ x: "z".repeat(5000) }) }])));

    a.ws.close(1000);
    await a.closed;
    await until(() => awarenessSeen(b).filter((e) => e.state === "null").length >= 16);
    const c = await connect(stub, id, owner, "yjs");
    await until(() => c.messages.length >= 2);
    await sleep(50);
    const live = awarenessSeen(c).filter((e) => e.state !== "null").map((e) => e.clientId);
    expect(live).toEqual([7]);
  });

  test("presence: frames past the per-second rate are dropped; big states are refused", async () => {
    const { id, stub } = await newItem();
    const a = await connect(stub, id, owner, "ws", "?subscribe=presence");
    const b = await connect(stub, id, owner, "ws", "?subscribe=presence");
    await until(() => json(b).length > 0);
    await sleep(1000 - (Date.now() % 1000) + 20); // start of a second, so the burst lands in one
    const before = json(b).filter((m) => m.type === "presence").length;
    for (let i = 0; i < 50; i++) a.ws.send(JSON.stringify({ type: "presence", state: { i } }));
    await sleep(200);
    const relayed = json(b).filter((m) => m.type === "presence").length - before;
    expect(relayed).toBeGreaterThan(0);
    expect(relayed).toBeLessThanOrEqual(20);

    await sleep(1000);
    a.ws.send(JSON.stringify({ type: "presence", state: { big: "z".repeat(5000) } }));
    await until(() => json(a).some((m) => m.type === "error" && m.code === "too_large"));
  });
});

describe("review: index outbox and data root", () => {
  test("a meta write doesn't wake the alarm; the queued push retries in 30 s", async () => {
    const { stub } = await newItem();
    value(await stub.patchMeta(owner, { title: "Pushed inline" }));
    expect(await inDO(stub, (_i, state) => state.storage.getAlarm())).toBeNull();

    // Queue one without pushing it: its retry is 30 s out, not now.
    const t0 = Date.now();
    const nextAt = await inDO(stub, (instance, state) => {
      value(instance.item.patchMeta(owner.by, { title: "Queued" }, Date.now()));
      return state.storage.sql.exec<{ next_at: number }>("SELECT next_at FROM outbox WHERE kind = 'index'").one().next_at;
    });
    expect(nextAt).toBeGreaterThanOrEqual(t0 + 29_000);
  });

  test("a data set at the root needs ifRev on every surface", async () => {
    const { id, stub } = await newItem({ data: { keep: 1 } });
    expect(code(await stub.writeData(owner, { op: { op: "set", path: "", value: {} } }))).toBe("precondition_required");
    expect(code(await stub.writeData(owner, { op: { op: "set", path: "/new", value: { a: 1 } } }))).toBe("ok");

    const sock = await connect(stub, id, owner, "ws");
    sock.ws.send(JSON.stringify({ type: "op", id: "r1", op: "set", path: "", value: {} }));
    await until(() => json(sock).some((m) => m.type === "error"));
    expect(json(sock).find((m) => m.type === "error")).toMatchObject({ id: "r1", code: "bad_request" });
    expect(value(await stub.getData(owner, "")).value).toEqual({ keep: 1, new: { a: 1 } });

    sock.ws.send(JSON.stringify({ type: "op", id: "r2", op: "set", path: "", value: { fresh: true }, ifRev: 1 }));
    await until(() => json(sock).some((m) => m.type === "ack"));
    expect(value(await stub.getData(owner, "")).value).toEqual({ fresh: true });
  });
});

// ---------------------------------------------------------------------------
// Users and teams (PLAN-AUTH)

describe("users and teams", () => {
  const T = "team_01jzzzzzzzzzzzzzzzzzzzzzzz";
  const user = (uid: string | null, teams: Record<string, "owner" | "member"> = {}, scope: "rw" | "ro" = "rw", name?: string): Caller => ({
    grant: { kind: "user", uid, admin: false, teams, scope },
    by: { actor: uid ? `user:${uid}` : "token:bot", ...(name ? { name } : {}) },
  });
  const alice = user("usr_0aaaaaaaaaaaaaaaaaaaaaaaaa", {}, "rw", "Alice");
  const member = user("usr_0mmmmmmmmmmmmmmmmmmmmmmmmm", { [T]: "member" }, "rw", "Mo");
  const teamOwner = user("usr_0ccccccccccccccccccccccccc", { [T]: "owner" }, "rw", "Lee");
  const stranger = user("usr_0sssssssssssssssssssssssss", {}, "rw", "Sam");
  const bot = user(null, { [T]: "member" });
  const outbox = (stub: Stub) =>
    inDO(stub, (_i, state) => state.storage.sql.exec<{ kind: string }>("SELECT kind FROM outbox ORDER BY kind").toArray().map((r) => r.kind));
  const aliceItem = (over: Partial<CreateItemInput> = {}) =>
    newItem({ ownerId: "usr_0aaaaaaaaaaaaaaaaaaaaaaaaa", teamId: null, teamAccess: "none", orgAccess: "none", by: alice.by, ...over });

  test("a private item is not_found to other members, and to team owners", async () => {
    const { stub } = await aliceItem({ teamId: T });
    expect(code(await stub.getMeta(stranger))).toBe("not_found");
    expect(code(await stub.getMeta(member))).toBe("not_found");
    expect(code(await stub.getMeta(teamOwner))).toBe("not_found");
    expect(code(await stub.openCapability(stranger, "read"))).toBe("not_found");
    expect(value(await stub.getItem(alice, { body: false, data: false })).access).toMatchObject({ role: "owner", write: true, member: true });
  });

  test("method needs: members write but don't share or delete; read access can't write", async () => {
    const { stub } = await aliceItem({ teamId: T, teamAccess: "write", orgAccess: "read" });
    const snap = value(await stub.getItem(member, { body: false, data: false }));
    expect(snap.access).toMatchObject({ role: "edit", write: true, member: true });
    expect(snap.meta).toMatchObject({ viewToken: null, editToken: null });
    expect(code(await stub.patchMeta(member, { title: "by Mo" }))).toBe("ok");
    expect(code(await stub.putText(member, { text: "hi", ifRev: 0 }))).toBe("ok");
    expect(code(await stub.share(member, { orgAccess: "write" }))).toBe("forbidden");
    expect(code(await stub.delete(member))).toBe("forbidden");
    expect(code(await stub.putText(stranger, { text: "no", ifRev: 1 }))).toBe("read_only");
    expect(code(await stub.patchMeta(stranger, { title: "no" }))).toBe("read_only");
    // The team owner manages it (U3): shares, and sees the links.
    expect(code(await stub.share(teamOwner, { linkAccess: "read" }))).toBe("ok");
    expect(value(await stub.getMeta(teamOwner)).viewToken).not.toBeNull();
  });

  test("team service tokens act in their team only and can't open capabilities", async () => {
    const { stub } = await newItem({ ownerId: null, teamId: T, teamAccess: "write", orgAccess: "write", by: bot.by });
    expect(value(await stub.getItem(bot, { body: false, data: false })).access.role).toBe("edit");
    expect(code(await stub.openCapability(bot, "read"))).toBe("forbidden");
    const other = user(null, { team_01jyyyyyyyyyyyyyyyyyyyyyyy: "member" });
    expect(code(await stub.getMeta(other))).toBe("not_found");
  });

  test("team service tokens share their team's items by link, and nothing more", async () => {
    const { stub } = await newItem({ ownerId: null, teamId: T, teamAccess: "write", orgAccess: "none", linkAccess: "write", by: bot.by });
    // It sees the links of its team's items, and sets and rotates them.
    const meta = value(await stub.getMeta(bot));
    expect(meta.viewToken).not.toBeNull();
    expect(meta.editToken).not.toBeNull();
    const shared = value(await stub.share(bot, { linkAccess: "read" }));
    expect(shared.meta.linkAccess).toBe("read");
    expect(shared.tokens.viewToken).not.toBeNull();
    expect(shared.tokens.editToken).toBeNull();
    const rotated = value(await stub.share(bot, { rotate: "view" }));
    expect(rotated.tokens.viewToken).not.toBe(shared.tokens.viewToken);
    // The values it already has are no change.
    expect(code(await stub.share(bot, { linkAccess: "none", teamId: T, teamAccess: "write", ownerId: null }))).toBe("ok");
    // Not the item's team, team or org access, or owner; nor delete it.
    for (const input of [{ teamAccess: "read" as const }, { orgAccess: "read" as const }, { teamId: null }, { ownerId: "usr_0aaaaaaaaaaaaaaaaaaaaaaaaa" }])
      expect(code(await stub.share(bot, { linkAccess: "read", ...input }))).toBe("forbidden");
    expect(value(await stub.getMeta(bot)).linkAccess).toBe("none");
    expect(code(await stub.delete(bot))).toBe("forbidden");
    // A read-only team token sees the view link but changes nothing.
    expect(code(await stub.share(bot, { linkAccess: "write" }))).toBe("ok");
    const ro = user(null, { [T]: "member" }, "ro");
    expect(value(await stub.getMeta(ro))).toMatchObject({ editToken: null });
    expect(value(await stub.getMeta(ro)).viewToken).not.toBeNull();
    expect(code(await stub.share(ro, { linkAccess: "none" }))).toBe("read_only");
  });

  test("team service tokens can't share items their team doesn't own", async () => {
    // A member's item shared with the team: the token edits it, but it isn't the team's.
    const { stub: personal } = await aliceItem({ teamId: T, teamAccess: "write", linkAccess: "read" });
    expect(value(await personal.getMeta(bot))).toMatchObject({ viewToken: null, editToken: null });
    expect(code(await personal.share(bot, { linkAccess: "write" }))).toBe("forbidden");
    // The team's, but read-only to the team.
    const { stub: readOnly } = await newItem({ ownerId: null, teamId: T, teamAccess: "read", orgAccess: "none", linkAccess: "read", by: bot.by });
    expect(value(await readOnly.getMeta(bot))).toMatchObject({ viewToken: null, editToken: null });
    expect(code(await readOnly.share(bot, { linkAccess: "write" }))).toBe("forbidden");
    // Another team's: not even there.
    const other = user(null, { team_01jyyyyyyyyyyyyyyyyyyyyyyy: "member" });
    const { stub: theirs } = await newItem({ ownerId: null, teamId: T, teamAccess: "write", orgAccess: "write", by: bot.by });
    expect(code(await theirs.share(other, { linkAccess: "read" }))).toBe("not_found");
  });

  test("openCapability returns the caller's role, lowered to view for read, and the rule that gave it", async () => {
    const { stub } = await aliceItem({ teamId: T, teamAccess: "write" });
    expect(value(await stub.openCapability(member, "write"))).toMatchObject({ role: "edit", rule: "team" });
    expect(value(await stub.openCapability(member, "read"))).toMatchObject({ role: "view", rule: "team" });
    expect(value(await stub.openCapability(alice, "write"))).toMatchObject({ role: "owner", rule: "owner" });
    const { stub: ro } = await aliceItem({ orgAccess: "read" });
    expect(code(await ro.openCapability(stranger, "write"))).toBe("read_only");
    expect(value(await ro.openCapability(stranger, "read")).rule).toBe("org");
  });

  test("share: invariants, one accessVersion bump, cap sockets fenced, link sockets kept", async () => {
    const { id, stub } = await aliceItem({ linkAccess: "read" });
    const m = value(await stub.getMeta(alice));
    expect(code(await stub.share(alice, { ownerId: null }))).toBe("bad_request");
    expect(code(await stub.share(alice, { teamAccess: "read" }))).toBe("bad_request");

    const cap = await connect(stub, id, { grant: { kind: "cap", uid: "usr_0aaaaaaaaaaaaaaaaaaaaaaaaa", role: "owner", accessVersion: m.accessVersion, expiresAt: FAR }, by: { actor: "user:usr_0aaaaaaaaaaaaaaaaaaaaaaaaa" } }, "ws");
    const link = await connect(stub, id, linkCaller(m.viewToken!.split(".")[1]!), "ws");
    const r = value(await stub.share(alice, { teamId: T, teamAccess: "read", orgAccess: "read" }));
    expect(r.meta).toMatchObject({ teamId: T, teamAccess: "read", orgAccess: "read", accessVersion: m.accessVersion + 1, metaVersion: m.metaVersion + 1 });
    expect((await cap.closed).code).toBe(CLOSE.forbidden);
    await new Promise((res) => setTimeout(res, 50));
    expect(link.closeCode()).toBeNull();
    expect(value(await stub.getItem(member, { body: false, data: false })).access.role).toBe("view");

    // The same values again: no change, no bump.
    expect(value(await stub.share(alice, { teamAccess: "read" })).meta.accessVersion).toBe(m.accessVersion + 1);

    // Hand it to the team: Alice loses it (no team membership), the team owner manages it.
    const handed = value(await stub.share(alice, { ownerId: null }));
    expect(handed.meta.ownerId).toBeNull();
    expect(handed.tokens).toEqual({ viewToken: null, editToken: null });
    expect(code(await stub.getMeta(alice))).toBe("ok"); // org read
    expect(value(await stub.getItem(teamOwner, { body: false, data: false })).access.role).toBe("owner");

    // Leaving the team drops team access with it; a team-owned item can't leave.
    expect(code(await stub.share(teamOwner, { teamId: null }))).toBe("bad_request");
    const back = value(await stub.share(teamOwner, { ownerId: "usr_0ccccccccccccccccccccccccc", teamId: null }));
    expect(back.meta).toMatchObject({ ownerId: "usr_0ccccccccccccccccccccccccc", teamId: null, teamAccess: "none" });
    expect((await index().row(id))).toMatchObject({ ownerId: "usr_0ccccccccccccccccccccccccc", teamId: null, teamAccess: "none", orgAccess: "read" });
  });

  test("names: users' names are remembered and fill in caps, history and presence", async () => {
    const { id, stub } = await aliceItem({ teamId: T, teamAccess: "write" });
    const opened = value(await stub.openCapability(member, "write"));
    const capMo: Caller = { grant: { kind: "cap", uid: "usr_0mmmmmmmmmmmmmmmmmmmmmmmmm", role: opened.role, accessVersion: opened.accessVersion, expiresAt: FAR }, by: { actor: "user:usr_0mmmmmmmmmmmmmmmmmmmmmmmmm" } };
    const sock = await connect(stub, id, capMo, "ws", "?subscribe=presence");
    const hello = await until(() => json(sock).find((x) => x.type === "hello"));
    expect(hello.type === "hello" && hello.peers).toEqual([expect.objectContaining({ actor: "user:usr_0mmmmmmmmmmmmmmmmmmmmmmmmm", name: "Mo", role: "edit" })]);
    value(await stub.putText(capMo, { text: "from Mo", ifRev: 0 }));
    const m = value(await stub.getMeta(alice));
    expect(m.updatedBy).toMatchObject({ actor: "user:usr_0mmmmmmmmmmmmmmmmmmmmmmmmm", name: "Mo" });
    // Force a snapshot attributed to Mo, then read the names back.
    await inDO(stub, (i) => {
      Object.assign(i.limits, { historyIntervalMs: 0 });
      value(i.item.putText({ actor: "user:usr_0mmmmmmmmmmmmmmmmmmmmmmmmm" }, "again", 1));
    });
    const h = value(await stub.listHistory(alice));
    expect(h.some((e) => e.actor === "user:usr_0mmmmmmmmmmmmmmmmmmmmmmmmm" && e.actorName === "Mo")).toBe(true);
    sock.ws.close();
  });

  test("a schema 2 item gets the people table and queues reference indexing on wake", async () => {
    const { stub } = await aliceItem();
    await inDO(stub, (_i, state) => {
      state.storage.sql.exec("DROP TABLE people");
      state.storage.sql.exec("UPDATE schema_info SET version = 2");
      state.storage.sql.exec("DELETE FROM outbox");
    });
    await evictDurableObject(stub);
    expect(value(await stub.openCapability(alice, "read")).role).toBe("view");
    expect(await inDO(stub, (_i, state) => state.storage.sql.exec<{ version: number }>("SELECT version FROM schema_info").one().version)).toBe(SCHEMA_VERSION);
    // An alarm already in flight can return control before the index acknowledges it.
    await runDurableObjectAlarm(stub);
    await expect.poll(() => outbox(stub)).toEqual([]);
    expect(await inDO(stub, (i) => i.item.personName("usr_0aaaaaaaaaaaaaaaaaaaaaaaaa"))).toBe("Alice");
  });

  test("a legacy meta (no ownerId) reads as the legacy owner's private item", async () => {
    const { stub } = await newItem();
    await inDO(stub, (_i, state) => {
      const row = state.storage.sql.exec<{ json: string }>("SELECT json FROM meta").one();
      const { ownerId: _o, teamId: _t, teamAccess: _a, orgAccess: _g, ...legacy } = JSON.parse(row.json);
      state.storage.sql.exec("UPDATE meta SET json = ?", JSON.stringify(legacy));
    });
    await evictDurableObject(stub);
    expect(value(await stub.getMeta(owner))).toMatchObject(PRIVATE);
    expect(code(await stub.getMeta(stranger))).toBe("not_found");
    const legacyOwner = user(LEGACY_OWNER_ID);
    expect(value(await stub.getItem(legacyOwner, { body: false, data: false })).access.role).toBe("owner");
  });
});
