import { afterAll, afterEach, expect, test } from "bun:test";
import { AGENT_CLOSE } from "@gunk/shared";
import { Api } from "../lib/api";
import { setAvailable } from "./available";
import { conversation, resetAgentLive, sendPrompt, watchConversation } from "./live";

// A socket that never opens on its own: the test closes it.
class FakeSocket {
  static OPEN = 1;
  static made: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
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

const signOut = () => FakeSocket.made.at(-1)!.onclose!({ code: AGENT_CLOSE.unauthorized });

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
