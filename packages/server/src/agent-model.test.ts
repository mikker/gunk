import { afterAll, expect, test } from "bun:test";
import type { AgentKey } from "@gunk/shared";
import { anthropicModels, DEFAULT_MODEL, modelFor } from "./agent-model";

// A fake Messages API: records each request, answers one text block.
const seen: { auth: string | null; body: { model: string } }[] = [];
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    seen.push({ auth: req.headers.get("x-api-key"), body: (await req.json()) as { model: string } });
    const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const stream = [
      ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "hi" } }),
      ev("content_block_stop", { index: 0 }),
      ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }),
      ev("message_stop", {}),
    ].join("");
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  },
});
// An endpoint that redirects every request to the fake above (an allowed proxy pointing somewhere else).
const redirector = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => Response.redirect(`http://127.0.0.1:${fake.port}${new URL(req.url).pathname}`, 307),
});
afterAll(() => {
  fake.stop(true);
  redirector.stop(true);
});

const context = { messages: [{ role: "user" as const, content: "hello", timestamp: Date.now() }] };

test("a request without a key fails with agent_no_key, before any network", async () => {
  const models = anthropicModels(async () => null);
  const msg = await models.completeSimple(models.getModel(DEFAULT_MODEL.provider, DEFAULT_MODEL.modelId)!, context);
  expect(msg.stopReason).toBe("error");
  expect(msg.errorMessage).toContain("agent_no_key");
  expect(seen).toHaveLength(0);
});

test("the key and base URL are read at each request", async () => {
  let key: AgentKey | null = { source: "user", provider: "anthropic", apiKey: "sk-one", baseUrl: `http://127.0.0.1:${fake.port}`, model: null };
  const models = anthropicModels(async () => key);
  const model = models.getModel(DEFAULT_MODEL.provider, DEFAULT_MODEL.modelId)!;
  expect((await models.completeSimple(model, context)).stopReason).toBe("stop");
  key = { ...key, apiKey: "sk-two" };
  await models.completeSimple(model, context);
  expect(seen.map((s) => s.auth)).toEqual(["sk-one", "sk-two"]);
  expect(seen[0]!.body.model).toBe(DEFAULT_MODEL.modelId);
});

test("a key's model replaces the default", () => {
  expect(modelFor(null)).toEqual(DEFAULT_MODEL);
  expect(modelFor({ source: "org", provider: "anthropic", apiKey: "k", baseUrl: null, model: "claude-opus-4-7" })).toEqual({ provider: "anthropic", modelId: "claude-opus-4-7" });
});

test("a redirect isn't followed: the key goes only where its owner named", async () => {
  const before = seen.length;
  const key: AgentKey = { source: "user", provider: "anthropic", apiKey: "sk-three", baseUrl: `http://127.0.0.1:${redirector.port}`, model: null };
  const models = anthropicModels(async () => key);
  const msg = await models.completeSimple(models.getModel(DEFAULT_MODEL.provider, DEFAULT_MODEL.modelId)!, context);
  expect(msg.stopReason).toBe("error");
  expect(msg.errorMessage).toContain("redirect");
  expect(seen.length).toBe(before);
});
