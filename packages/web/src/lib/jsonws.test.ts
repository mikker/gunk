import { afterEach, beforeEach, expect, test } from "bun:test";
import { JsonSocket } from "./jsonws";

class FakeWS {
  static OPEN = 1;
  static last: FakeWS | null = null;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWS.last = this;
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {}
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  recv(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const real = globalThis.WebSocket;
beforeEach(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = FakeWS;
});
afterEach(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = real;
});

async function connected(): Promise<{ sock: JsonSocket; ws: FakeWS }> {
  const sock = new JsonSocket(async () => "ws://h/c/cap/_ws");
  await Bun.sleep(0);
  const ws = FakeWS.last!;
  ws.open();
  return { sock, ws };
}

test("hello seeds data and peers; ops apply in order", async () => {
  const { sock, ws } = await connected();
  ws.recv({ type: "hello", role: "owner", dataRev: 3, textRev: 1, data: { a: 1 }, text: null, peers: [] });
  expect(sock.data).toEqual({ data: { a: 1 }, dataRev: 3, tooLarge: false });
  ws.recv({ type: "op", dataRev: 4, op: "set", path: "/b", value: [1], actor: "owner" });
  ws.recv({ type: "op", dataRev: 5, op: "push", path: "/b", value: 2, actor: "owner" });
  ws.recv({ type: "op", dataRev: 6, op: "del", path: "/a", actor: "owner" });
  ws.recv({ type: "op", dataRev: 5, op: "set", path: "/stale", value: 1, actor: "owner" });
  expect(sock.data.data).toEqual({ b: [1, 2] });
  expect(sock.data.dataRev).toBe(6);
  sock.close();
});

test("op resolves on ack, rejects on error", async () => {
  const { sock, ws } = await connected();
  const ok = sock.op({ op: "set", path: "/x", value: 1 });
  const sent = JSON.parse(ws.sent.at(-1)!) as { id: string; type: string };
  expect(sent.type).toBe("op");
  ws.recv({ type: "ack", id: sent.id, dataRev: 9 });
  expect(await ok).toBe(9);

  const bad = sock.op({ op: "del", path: "/nope" });
  const id = (JSON.parse(ws.sent.at(-1)!) as { id: string }).id;
  ws.recv({ type: "error", id, code: "conflict", message: "nope" });
  await expect(bad).rejects.toThrow("nope");
  sock.close();
});

test("presence goes out, peers come in", async () => {
  const { sock, ws } = await connected();
  sock.setPresence({ name: "Otter" });
  expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ type: "presence", state: { name: "Otter" } });
  ws.recv({ type: "presence", peers: [{ id: "p1", actor: "owner", role: "owner", state: {} }] });
  expect(sock.peers).toHaveLength(1);
  sock.close();
});

test("a root set carries ifRev; other ops don't", async () => {
  const { sock, ws } = await connected();
  ws.recv({ type: "hello", role: "owner", dataRev: 7, textRev: 1, data: {}, text: null, peers: [] });
  void sock.op({ op: "set", path: "", value: { a: 1 } }).catch(() => {});
  expect(JSON.parse(ws.sent.at(-1)!)).toMatchObject({ op: "set", path: "", ifRev: 7 });
  void sock.op({ op: "set", path: "/a", value: 1 }).catch(() => {});
  expect(JSON.parse(ws.sent.at(-1)!).ifRev).toBeUndefined();
  sock.close();
});

test("a 4003 close asks for a fresh capability and reconnects", async () => {
  const failures: [number, number | null][] = [];
  let n = 0;
  const sock = new JsonSocket(async () => `ws://h/c/cap${++n}/_ws`, (a, code) => failures.push([a, code]));
  await Bun.sleep(0);
  const first = FakeWS.last!;
  first.open();
  first.onclose?.({ code: 4003 });
  expect(failures).toEqual([[1, 4003]]);
  await Bun.sleep(600);
  expect(FakeWS.last).not.toBe(first);
  expect(FakeWS.last!.url).toBe("ws://h/c/cap2/_ws");
  sock.close();
});

for (const code of [1001, 4004]) {
  test(`a ${code} close means the item is gone: report it, never reconnect`, async () => {
    const failures: [number, number | null][] = [];
    const sock = new JsonSocket(async () => "ws://h/c/cap/_ws", (a, c) => failures.push([a, c]));
    await Bun.sleep(0);
    const first = FakeWS.last!;
    first.open();
    first.onclose?.({ code });
    expect(failures).toEqual([[1, code]]);
    await Bun.sleep(600);
    expect(FakeWS.last).toBe(first);
    sock.close();
  });
}
