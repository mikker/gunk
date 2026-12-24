import { afterAll, afterEach, expect, test } from "bun:test";
import { AGENT_CLOSE } from "@gunk/shared";
import { Api } from "../lib/api";
import { setAvailable } from "./available";
import { conversation, isReplacedClose, reconnect, resetAgentLive, sendPrompt, watchConversation } from "./live";

// A socket that never opens on its own: the test closes it.
class FakeSocket {
  static OPEN = 1;
  static made: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.made.push(this);
  }
  send(): void {}
  close(): void {}
}
// Globals for this file only: other files' tests run in the same process.
const g = globalThis as unknown as Record<string, unknown>;
const saved = { WebSocket: g.WebSocket, location: g.location };
g.WebSocket = FakeSocket;
g.location = { protocol: "https:", host: "gunk.test" };
afterAll(() => Object.assign(g, saved));

afterEach(() => {
  resetAgentLive();
  FakeSocket.made = [];
});

const signOut = () => FakeSocket.made.at(-1)!.onclose!({ code: AGENT_CLOSE.unauthorized, reason: "" });
const replace = (code = 1008, reason = "at most 8 live sockets") => FakeSocket.made.at(-1)!.onclose!({ code, reason });

test("signed out (4001): no reconnecting until a prompt goes through", async () => {
  const stop = watchConversation("itm_a");
  expect(FakeSocket.made).toHaveLength(1);
  signOut();
  expect(conversation("itm_a").problem).toEqual({ kind: "signed_out" });
  const stopB = watchConversation("itm_b");
  expect(FakeSocket.made).toHaveLength(1);

  // Signed in again (in another tab, say): the next accepted prompt connects.
  const prompt = Api.agentPrompt;
  Api.agentPrompt = async () => ({ conversationId: 1, submissionId: 1 });
  try {
    expect(await sendPrompt("itm_a", "hi")).toBe(true);
  } finally {
    Api.agentPrompt = prompt;
  }
  expect(FakeSocket.made).toHaveLength(2);
  expect(conversation("itm_a").problem).toBeNull();
  stop();
  stopB();
});

test("signed out (4001): a fresh availability check lets it connect again", () => {
  const stop = watchConversation("itm_c");
  signOut();
  stop();
  setAvailable("usr_1", true);
  const again = watchConversation("itm_c");
  expect(FakeSocket.made).toHaveLength(2);
  again();
});

test("replaced by another tab (1008, or 1000 \"replaced\"): quiet, and no reconnecting on its own", () => {
  expect(isReplacedClose(1008, "")).toBe(true);
  expect(isReplacedClose(1000, "replaced")).toBe(true);
  expect(isReplacedClose(1000, "")).toBe(false);
  expect(isReplacedClose(1012, "restart")).toBe(false);

  const stop = watchConversation("itm_d");
  replace();
  expect(conversation("itm_d").problem).toEqual({ kind: "replaced" });
  // Another drawer in this tab doesn't connect either; it says the same.
  const stopE = watchConversation("itm_e");
  expect(FakeSocket.made).toHaveLength(1);
  expect(conversation("itm_e").problem).toEqual({ kind: "replaced" });

  // The drawer's Reconnect takes it back.
  reconnect();
  expect(FakeSocket.made).toHaveLength(2);
  expect(conversation("itm_d").problem).toBeNull();
  expect(conversation("itm_e").problem).toBeNull();

  // Replaced again, on a runtime that closes with 1000: focus on this tab takes it back.
  replace(1000, "replaced");
  expect(conversation("itm_d").problem).toEqual({ kind: "replaced" });
  globalThis.dispatchEvent(new Event("focus"));
  expect(FakeSocket.made).toHaveLength(3);
  // Focus with nothing replaced does nothing.
  globalThis.dispatchEvent(new Event("focus"));
  expect(FakeSocket.made).toHaveLength(3);
  stop();
  stopE();
});

test("replaced, then a prompt from this tab: it takes the socket back", async () => {
  const stop = watchConversation("itm_f");
  replace();
  const prompt = Api.agentPrompt;
  Api.agentPrompt = async () => ({ conversationId: 1, submissionId: 1 });
  try {
    expect(await sendPrompt("itm_f", "hi")).toBe(true);
  } finally {
    Api.agentPrompt = prompt;
  }
  expect(FakeSocket.made).toHaveLength(2);
  stop();
});
