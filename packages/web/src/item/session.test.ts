import { afterEach, beforeEach, expect, test } from "bun:test";
import { ItemSession } from "./session";

// Stand-ins for the browser's WebSocket and fetch: enough for y-websocket and JsonSocket.
class FakeWS {
  static OPEN = 1;
  static all: FakeWS[] = [];
  OPEN = 1;
  readyState = 0;
  binaryType = "";
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeWS.all.push(this);
  }
  send() {}
  close() {}
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
}

type OpenReply = { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
let openReplies: (() => OpenReply)[] = [];
let opens = 0;
const ok = (n: number) => ({ status: 200, body: { url: `http://h/c/cap${n}/`, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), role: "write" } });
const notFound = { status: 404, body: { error: { code: "not_found", message: "gone" } } };

const realWS = globalThis.WebSocket;
const realFetch = globalThis.fetch;
beforeEach(() => {
  FakeWS.all = [];
  opens = 0;
  openReplies = [];
  (globalThis as { WebSocket: unknown }).WebSocket = FakeWS;
  globalThis.fetch = (async () => {
    opens++;
    const r = await (openReplies.shift() ?? (() => ok(opens)))();
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = realWS;
  globalThis.fetch = realFetch;
});

const yjsSockets = () => FakeWS.all.filter((w) => w.url.includes("_yjs"));

test("unmounting during a 4003 refresh doesn't reconnect the destroyed provider", async () => {
  const s = new ItemSession("item1");
  await s.start();
  await Bun.sleep(0);
  expect(yjsSockets()).toHaveLength(1);

  let release!: () => void;
  openReplies.push(() => new Promise((r) => (release = () => r(ok(2)))));
  yjsSockets()[0]!.serverClose(4003);
  await Bun.sleep(0);
  s.destroy();
  release();
  await Bun.sleep(400); // past the provider's reconnect backoff
  expect(yjsSockets()).toHaveLength(1);
});

test("unmounting before start() finishes opens no sockets", async () => {
  const s = new ItemSession("item1");
  const started = s.start();
  s.destroy();
  await started;
  await Bun.sleep(50);
  expect(FakeWS.all).toHaveLength(0);
});

for (const code of [1001, 4004]) {
  test(`a ${code} close on _yjs stops the session as gone`, async () => {
    const s = new ItemSession("item1");
    let gone = 0;
    s.onGone(() => gone++);
    await s.start();
    await Bun.sleep(0);
    yjsSockets()[0]!.serverClose(code);
    expect(gone).toBe(1);
    expect(s.gone).toBe(true);
    await Bun.sleep(400);
    expect(yjsSockets()).toHaveLength(1);
    s.destroy();
  });
}

test("a 404 from /open on a failing reconnect stops the session as gone", async () => {
  const s = new ItemSession("item1");
  let gone = 0;
  s.onGone(() => gone++);
  await s.start();
  await Bun.sleep(0);
  openReplies.push(() => notFound);
  // Refused at the upgrade, as a deleted item's socket is: 1006, three times.
  for (let i = 0; i < 3; i++) {
    yjsSockets().at(-1)!.serverClose(1006);
    if (!gone) await Bun.sleep(900);
  }
  await Bun.sleep(10);
  expect(gone).toBe(1);
  const n = FakeWS.all.length;
  const calls = opens;
  await Bun.sleep(1200);
  expect(FakeWS.all.length).toBe(n);
  expect(opens).toBe(calls);
  s.destroy();
});
