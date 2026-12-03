import { expect, test } from "bun:test";
import { CLOSE } from "@toilet/shared";
import { closeSocket } from "./sockets";

/** A socket that refuses protocol codes the way celld 0.6.3 does (only 1000 or 3000-4999). */
function browserRuleSocket() {
  const sent: number[] = [];
  const ws = {
    close(code: number) {
      if (code !== 1000 && (code < 3000 || code > 4999)) throw new DOMException("not permitted", "InvalidAccessError");
      sent.push(code);
    },
  } as unknown as WebSocket;
  return { ws, sent };
}

test("closeSocket sends the code when the runtime takes it", () => {
  const sent: number[] = [];
  closeSocket({ close: (c: number) => void sent.push(c) } as unknown as WebSocket, CLOSE.goingAway, "deleted");
  expect(sent).toEqual([CLOSE.goingAway]);
});

test("closeSocket falls back to an app-range code where the runtime refuses a protocol code", () => {
  for (const [code, want] of [[CLOSE.goingAway, CLOSE.notFound], [CLOSE.tooLarge, 4009], [1003, 4000], [1002, 1000], [CLOSE.forbidden, CLOSE.forbidden]]) {
    const { ws, sent } = browserRuleSocket();
    closeSocket(ws, code!, "r");
    expect(sent).toEqual([want!]);
  }
  const { ws, sent } = browserRuleSocket();
  closeSocket(ws, CLOSE.goingAway, "client left", 1000);
  expect(sent).toEqual([1000]);
});

test("closeSocket swallows a close on an already-closed socket", () => {
  const ws = { close() { throw new Error("closed"); } } as unknown as WebSocket;
  expect(() => closeSocket(ws, CLOSE.goingAway, "x")).not.toThrow();
  expect(() => closeSocket(ws, CLOSE.forbidden, "x")).not.toThrow();
});
