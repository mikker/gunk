// A fake Anthropic Messages API for the e2e tests: the agent (AgentDO, through
// pi-ai's real Anthropic provider) talks to it instead of api.anthropic.com, so
// no real key and no network are needed. run.ts starts it and stores a fake org
// key whose base URL is this server (`storeOrgKey`, as Settings does).
//
//   POST /v1/messages   streams the next scripted reply (SSE) for the item named in the system prompt
//   POST /_script       { item, replies }: what the model answers on that item's next requests
//   GET  /_requests     ?item=…: how many requests that item's conversation made
//
// Scripts are per item (the system prompt says "(ID <item>)"), so tests in
// parallel don't share one. An item with no script left answers "unscripted".
// Tests in another process (Playwright) use `fakeAnthropicClient(url)`, fetch only.
// `startFakeAnthropic` needs Bun.

export type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> };
/**
 * One model reply: content blocks (text streams in a few pieces, `delayMs` apart), or "hang": a stream
 * that never ends, until the server aborts the request (Stop).
 */
export type Reply = { blocks: Block[]; delayMs?: number } | "hang";

export type FakeAnthropicControl = {
  script(item: string, replies: Reply[]): Promise<void>;
  requests(item: string): Promise<number>;
};

export type FakeAnthropic = FakeAnthropicControl & {
  url: string;
  stop(): Promise<void>;
};

export const text = (t: string, delayMs?: number): Reply => ({ blocks: [{ type: "text", text: t }], ...(delayMs ? { delayMs } : {}) });
export const tool = (name: string, input: Record<string, unknown> = {}): Reply => ({ blocks: [{ type: "tool_use", name, input }] });

const ITEM = /\(ID ([0-9A-Za-z_-]{20,})\)/;

export async function startFakeAnthropic(): Promise<FakeAnthropic> {
  const scripts = new Map<string, Reply[]>();
  const counts = new Map<string, number>();
  let n = 0;

  const control: FakeAnthropicControl = {
    async script(item, replies) {
      scripts.set(item, [...replies]);
    },
    async requests(item) {
      return counts.get(item) ?? 0;
    },
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname === "/_script") {
        const b = (await req.json()) as { item: string; replies: Reply[] };
        await control.script(b.item, b.replies);
        return Response.json({ ok: true });
      }
      if (req.method === "GET" && url.pathname === "/_requests") return Response.json({ count: await control.requests(url.searchParams.get("item") ?? "") });
      if (req.method !== "POST" || !url.pathname.endsWith("/v1/messages")) return new Response("not found", { status: 404 });
      const body = await req.text();
      const item = ITEM.exec(body)?.[1] ?? "";
      counts.set(item, (counts.get(item) ?? 0) + 1);
      const reply = scripts.get(item)?.shift() ?? text("unscripted");
      if (reply === "hang") return new Response(new ReadableStream({}), { headers: { "content-type": "text/event-stream" } });
      return new Response(sse(reply, `msg_${++n}`), { headers: { "content-type": "text/event-stream" } });
    },
  });

  const base = `http://127.0.0.1:${server.port}`;
  return {
    ...control,
    url: base,
    stop: async () => void (await server.stop(true)),
  };
}

function sse(reply: Exclude<Reply, "hang">, id: string): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const ev = (type: string, data: object) => enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const tool = reply.blocks.some((b) => b.type === "tool_use");
  const wait = () => new Promise((r) => setTimeout(r, reply.delayMs ?? 0));
  return new ReadableStream({
    async start(c) {
      try {
        c.enqueue(ev("message_start", { message: { id, type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }));
        for (const [index, b] of reply.blocks.entries()) {
          if (b.type === "text") {
            c.enqueue(ev("content_block_start", { index, content_block: { type: "text", text: "" } }));
            // A few pieces, so a slow reply streams.
            const pieces = reply.delayMs ? b.text.match(/\S+\s*/g) ?? [b.text] : [b.text];
            for (const piece of pieces) {
              c.enqueue(ev("content_block_delta", { index, delta: { type: "text_delta", text: piece } }));
              if (reply.delayMs) await wait();
            }
          } else {
            c.enqueue(ev("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${id}_${index}`, name: b.name, input: {} } }));
            c.enqueue(ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } }));
          }
          c.enqueue(ev("content_block_stop", { index }));
        }
        c.enqueue(ev("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }));
        c.enqueue(ev("message_stop", {}));
        c.close();
      } catch {
        // The request was aborted (Stop): nothing more to send.
      }
    },
  });
}

/** Programs a fake in another process (run.ts passes its URL in GUNK_E2E_ANTHROPIC). */
export function fakeAnthropicClient(url: string): FakeAnthropicControl {
  return {
    async script(item, replies) {
      const r = await fetch(`${url}/_script`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item, replies }), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`fake Anthropic: ${r.status}`);
    },
    async requests(item) {
      const r = await fetch(`${url}/_requests?item=${encodeURIComponent(item)}`, { signal: AbortSignal.timeout(5000) });
      return ((await r.json()) as { count: number }).count;
    },
  };
}

/** Stores the org's model key as Settings → Organization does: a fake key for requests to the fake at `fakeUrl`. */
export async function storeOrgKey(server: string, bootstrapToken: string, fakeUrl: string): Promise<void> {
  const r = await fetch(`${server}/api/settings/agent`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${bootstrapToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey: "sk-ant-fake-e2e-0123456789abcdef", baseUrl: fakeUrl }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`PUT /api/settings/agent -> ${r.status} ${await r.text()}`);
}
