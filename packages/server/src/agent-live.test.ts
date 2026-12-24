import { describe, expect, test } from "bun:test";
import type { EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { firstMessage, flatten, liveOf, MAX_CLIENT_RESULT_CHARS, modelError, nextMessage, redactsErrors, runFailure, type ViewLike } from "./agent-live";

const user = (id: number, text: string) => ({ id, conversationId: 1, kind: "pi.user", model: [{ role: "user", content: text, timestamp: 5 }] }) as unknown as EntryRecord;
const view = (entries: EntryRecord[], live: JsonObject = {}, inbox: JsonObject = {}, before?: number): ViewLike => ({
  entries,
  ...(before !== undefined ? { before } : {}),
  docs: { "pi.live": live, "pi.inbox": inbox },
});

describe("liveOf", () => {
  test("reads the run, tools, retry, failure, queue and the streamed text", () => {
    const { live, text } = liveOf({
      "pi.live": {
        run: { taskId: 1, inputs: [1], turns: 0 },
        generation: { attempt: 1, message: { role: "assistant", content: [{ type: "text", text: "Hel" }, { type: "toolCall", id: "x" }, { type: "text", text: "lo" }] }, retry: { from: 1, at: 9, error: "overloaded" } },
        tools: [{ callId: "c1", name: "read_item", status: "running", output: "…" }],
        runFailure: { taskId: 1, inputs: [], reason: "model_error", detail: "agent_no_key: no model key" },
      },
      "pi.inbox": { items: [{ id: 7, mode: "followUp", content: "next" }, { id: 8, mode: "write", entry: {} }] },
    });
    expect(text).toBe("Hello");
    expect(live).toEqual({
      busy: true,
      tools: [{ callId: "c1", name: "read_item", status: "running" }],
      retry: { at: 9, error: "overloaded" },
      runFailure: { reason: "agent_no_key", detail: "agent_no_key: no model key" },
      queued: [{ id: 7, text: "next" }],
    });
    expect(liveOf({}).live).toEqual({ busy: false, tools: [], retry: null, runFailure: null, queued: [] });
  });
});

describe("messages", () => {
  test("a view, then only what changed", () => {
    const first = firstMessage("I", view([user(1, "a"), user(2, "b")]), undefined);
    expect(first.msg).toMatchObject({ type: "view", item: "I", before: null, text: null, entries: [{ id: 1 }, { id: 2 }] });
    expect(nextMessage("I", view([user(1, "a"), user(2, "b")]), first.sent)).toBeNull();

    const busy = { run: { taskId: 1, inputs: [], turns: 0 }, generation: { attempt: 1, message: { content: [{ type: "text", text: "Hi" }] } } };
    const a = nextMessage("I", view([user(1, "a"), user(2, "b"), user(4, "c")], busy), first.sent)!;
    expect(a.msg).toEqual({ type: "update", item: "I", entries: [expect.objectContaining({ id: 4, role: "user", content: "c" })], live: expect.objectContaining({ busy: true }), text: "Hi" });

    // The answer grows: an append, and nothing else.
    const more = { ...busy, generation: { attempt: 1, message: { content: [{ type: "text", text: "Hi there" }] } } };
    const b = nextMessage("I", view([user(4, "c")], more), a.sent)!;
    expect(b.msg).toEqual({ type: "update", item: "I", textAppend: " there" });

    // It ends: the text goes, the run too.
    const c = nextMessage("I", view([user(4, "c")]), b.sent)!;
    expect(c.msg).toEqual({ type: "update", item: "I", live: expect.objectContaining({ busy: false }), text: null });
  });

  test("resumes after `after`, and reports the window's start", () => {
    const m = firstMessage("I", view([user(5, "x"), user(6, "y")], {}, {}, 3), 5);
    expect(m.msg).toMatchObject({ type: "view", before: 3, entries: [{ id: 6 }] });
    expect(m.sent.entry).toBe(6);
    // Nothing new: the client's own newest stands.
    expect(firstMessage("I", view([], {}, {}, 9), 9).sent.entry).toBe(9);
  });
});

describe("flatten", () => {
  const result = (text: string, isError = false) =>
    ({ id: 3, conversationId: 1, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "c", toolName: "read_item", content: [{ type: "text", text }], isError, timestamp: 1 }] }) as unknown as EntryRecord;

  test("sends a short tool result whole", () => {
    expect(flatten(result('{"body":"hi"}'))).toEqual({ id: 3, kind: "pi.tool-result", role: "toolResult", toolName: "read_item", toolCallId: "c", content: [{ type: "text", text: '{"body":"hi"}' }], timestamp: 1 });
  });

  test("sends a stub for a long one", () => {
    const e = flatten(result("x".repeat(MAX_CLIENT_RESULT_CHARS)));
    expect(e.content).toEqual([{ type: "text", text: expect.stringMatching(/^\(\d+ characters, not sent\)$/) }]);
    expect(e).toMatchObject({ toolName: "read_item", toolCallId: "c" });
  });
});

describe("model errors", () => {
  test("from a base URL other than Anthropic's API, only the status reaches clients", () => {
    expect(redactsErrors(null)).toBe(false);
    expect(redactsErrors("https://api.anthropic.com")).toBe(false);
    expect(redactsErrors("https://api.anthropic.com/v1")).toBe(false);
    for (const url of ["http://api.anthropic.com", "https://proxy.example", "https://api.anthropic.com.evil.test", "http://10.0.0.5:8080", "nonsense"]) {
      expect(redactsErrors(url)).toBe(true);
    }
    const body = '401 <html><title>Internal admin</title>secret</html>';
    expect(modelError(body, false)).toBe(body);
    expect(modelError(body, true)).toBe("The model provider answered HTTP 401.");
    expect(modelError("Connection error. (cause: connect ECONNREFUSED 10.0.0.5:8080)", true)).toBe("The model request failed.");
    expect(modelError("4012 things", true)).toBe("The model request failed.");
  });

  test("are cut in entries, retries and failures, but our own refusals stay whole", () => {
    const assistant = { id: 2, conversationId: 1, kind: "pi.assistant", model: [{ role: "assistant", content: [], errorMessage: "500 internal page" }] } as unknown as EntryRecord;
    expect(flatten(assistant, true).error).toBe("The model provider answered HTTP 500.");
    expect(flatten(assistant).error).toBe("500 internal page");
    const { live } = liveOf({ "pi.live": { generation: { retry: { at: 1, error: "503 upstream body" } }, runFailure: { reason: "model_error", detail: "502 body" } } }, true);
    expect(live.retry).toEqual({ at: 1, error: "The model provider answered HTTP 503." });
    expect(live.runFailure).toEqual({ reason: "model_error", detail: "The model provider answered HTTP 502." });
    expect(runFailure("model_error", "agent_no_key: no model key", true)).toEqual({ reason: "agent_no_key", detail: "agent_no_key: no model key" });
  });
});
