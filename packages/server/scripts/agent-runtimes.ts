#!/usr/bin/env bun
// The agent (AgentDO) on a real runtime, end to end, with the real
// Anthropic provider (pi-ai, the Anthropic SDK) talking to a fake Messages API
// served here, through a fake org key stored as Settings does (PUT
// /api/settings/agent, sealed under AGENT_KEY_SECRET). No real key, no network.
//
//   bun scripts/agent-runtimes.ts [--wrangler | --workerd | --celld]
//
// 1. A run that reads an item and edits its body through the agent's tools.
// 2. A run whose model request hangs; the server is SIGKILLed mid-request and
//    started again on the same state, and nothing touches /api/agent after.
//    The AgentDO's heartbeat alarm (≤ 60 s) must start it and finish the run:
//    the fake sees the retried request and the item's body changes.
//
// workerd serve refuses outbound connections to loopback and private
// addresses ("connecting to 127.0.0.1:… is not allowed"), so the fake is out
// of its reach. There the script uses public addresses instead, with a fake key:
// 1. a request to https://api.anthropic.com, which answers 401: the SDK reached
//    the network and the run ends as a model error;
// 2. a request to https://203.0.113.1 (TEST-NET-3, never answers) hangs; SIGKILL,
//    restart pointed at api.anthropic.com, and wait 80 s touching only the item
//    API: the run must have ended (401 again) before the transcript is first
//    read, so AgentDO's alarm started it without anyone asking for it.
//
// Part of CI (.github/workflows/deploy.yml, --wrangler). Needs no real key.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEntry, AgentTranscript } from "@gunk/shared";
import { parseDevVars, serveArgs, WORKERD_READY, workerdBin, workerdEnv, writeWorkerdProject } from "./workerd";

const runtime = process.argv.includes("--celld") ? "celld" : process.argv.includes("--workerd") ? "workerd" : "wrangler";
const serverDir = `${import.meta.dir}/..`;
const port = 19000 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;

// ---------------------------------------------------------------------------
// The fake Anthropic Messages API

type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> };
type Reply = Block[] | "hang";
const replies: Reply[] = [];
const seen: { at: number; body: string }[] = [];
let hungAt: number | null = null;

function sse(blocks: Block[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const ev = (type: string, data: object) => enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const tool = blocks.some((b) => b.type === "tool_use");
  return new ReadableStream({
    start(c) {
      c.enqueue(ev("message_start", { message: { id: `msg_${seen.length}`, type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }));
      blocks.forEach((b, index) => {
        if (b.type === "text") {
          c.enqueue(ev("content_block_start", { index, content_block: { type: "text", text: "" } }));
          c.enqueue(ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } }));
        } else {
          c.enqueue(ev("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${seen.length}_${index}`, name: b.name, input: {} } }));
          c.enqueue(ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } }));
        }
        c.enqueue(ev("content_block_stop", { index }));
      });
      c.enqueue(ev("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }));
      c.enqueue(ev("message_stop", {}));
      c.close();
    },
  });
}

const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method !== "POST" || !url.pathname.endsWith("/v1/messages")) return new Response("not found", { status: 404 });
    seen.push({ at: Date.now(), body: await req.text() });
    const reply = replies.shift() ?? [{ type: "text", text: "unscripted" }];
    if (reply === "hang") {
      hungAt = Date.now();
      return new Response(new ReadableStream({}), { headers: { "content-type": "text/event-stream" } }); // never ends
    }
    return new Response(sse(reply), { headers: { "content-type": "text/event-stream" } });
  },
});
const fakeUrl = `http://127.0.0.1:${fake.port}`;

// ---------------------------------------------------------------------------
// The server, started and killed

const exampleVars = await Bun.file(`${serverDir}/.dev.vars.example`).text();
const devVarsPath = `${serverDir}/.dev.vars`;
const hadDevVars = await Bun.file(devVarsPath).exists();
const vars: Record<string, string> = parseDevVars(hadDevVars ? await Bun.file(devVarsPath).text() : exampleVars);
const stateDir = await mkdtemp(join(tmpdir(), `gunk-agent-${runtime}-`));
// wrangler dev and celld dev read .dev.vars beside the config; put ours there for the run.
const restoreDevVars = hadDevVars ? await Bun.file(devVarsPath).text() : null;
await Bun.write(devVarsPath, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
if (runtime === "celld") await rm(join(serverDir, ".celld/dev"), { recursive: true, force: true });

async function command(): Promise<{ cmd: string[]; cwd: string; ready: RegExp }> {
  if (runtime === "celld") return { cmd: ["celld", "dev", ".", "--port", String(port), "--no-watch"], cwd: serverDir, ready: /ready\s+http/ };
  if (runtime === "workerd") {
    const config = await writeWorkerdProject(stateDir, { vars });
    return { cmd: [workerdBin(), ...serveArgs(config, { listen: `127.0.0.1:${port}`, dataDir: join(stateDir, "state") })], cwd: stateDir, ready: WORKERD_READY };
  }
  return {
    cmd: ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", join(stateDir, "wrangler")],
    cwd: serverDir,
    ready: /Ready on/,
  };
}

let proc: ReturnType<typeof Bun.spawn> | null = null;
let output = "";

async function start(): Promise<void> {
  const { cmd, cwd, ready } = await command();
  output = "";
  // setsid: its own process group, so a SIGKILL takes wrangler's workerd child with it.
  proc = Bun.spawn(["setsid", ...cmd], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", ...workerdEnv() } });
  const read = async (s: ReadableStream<Uint8Array>) => {
    const d = new TextDecoder();
    for await (const chunk of s) output += d.decode(chunk);
  };
  void read(proc.stdout as ReadableStream<Uint8Array>);
  void read(proc.stderr as ReadableStream<Uint8Array>);
  const t0 = Date.now();
  while (!ready.test(output)) {
    if (Date.now() - t0 > 90_000) throw new Error(`server not ready:\n${output}`);
    if (proc.exitCode !== null) throw new Error(`server exited:\n${output}`);
    await Bun.sleep(100);
  }
}

async function kill(): Promise<void> {
  if (!proc) return;
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    proc.kill("SIGKILL");
  }
  await proc.exited;
  proc = null;
  await Bun.sleep(500);
}

// ---------------------------------------------------------------------------
// The checks

let failed = false;
function step(label: string, ok: boolean, detail = ""): void {
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` ${detail}` : ""}`);
  if (!ok) throw new Error(`failed: ${label}`);
}

async function login(): Promise<Record<string, string>> {
  const browser = { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const r = await fetch(`${base}/api/session`, { method: "POST", headers: browser, body: JSON.stringify({ password: vars.OWNER_PASSWORD }) });
  return { ...browser, Cookie: (r.headers.get("set-cookie") ?? "").split(";")[0]! };
}

/** Stores the org's model key (Settings → Organization), a fake one, for requests to `baseUrl`. */
async function orgKey(auth: Record<string, string>, baseUrl: string): Promise<void> {
  const r = await fetch(`${base}/api/settings/agent`, { method: "PUT", headers: auth, body: JSON.stringify({ apiKey: "sk-ant-fake-0123456789abcdef", baseUrl }) });
  if (!r.ok) throw new Error(`PUT /api/settings/agent -> ${r.status} ${await r.text()}`);
  // Shared with members who have no key of their own (off by default).
  const p = await fetch(`${base}/api/settings/agent`, { method: "PATCH", headers: auth, body: JSON.stringify({ orgKeyForAll: true }) });
  if (!p.ok) throw new Error(`PATCH /api/settings/agent -> ${p.status} ${await p.text()}`);
}

async function itemBody(auth: Record<string, string>, id: string): Promise<string> {
  return ((await (await fetch(`${base}/api/items/${id}?data=0`, { headers: auth })).json()) as { body: string }).body;
}

async function newItem(auth: Record<string, string>, body: string): Promise<string> {
  const r = await fetch(`${base}/api/items`, { method: "POST", headers: auth, body: JSON.stringify({ title: "agent", body }) });
  return ((await r.json()) as { item: { id: string } }).item.id;
}

const promptTo = (auth: Record<string, string>, id: string, content: string, requestId?: string) =>
  fetch(`${base}/api/agent/items/${id}/prompt`, { method: "POST", headers: auth, body: JSON.stringify({ content, ...(requestId ? { requestId } : {}) }) });

const transcriptOf = async (auth: Record<string, string>, id: string) =>
  (await (await fetch(`${base}/api/agent/items/${id}/transcript`, { headers: auth })).json()) as AgentTranscript;

/** Polls the transcript until the run that answers `content` has ended (an answer, or a failure). */
async function settle(auth: Record<string, string>, id: string, content: string, timeoutMs = 60_000): Promise<AgentTranscript> {
  const t0 = Date.now();
  for (;;) {
    const t = await transcriptOf(auth, id);
    const asked = t.entries.map((e) => e.role === "user" && JSON.stringify(e.content).includes(content)).lastIndexOf(true);
    if (!t.busy && asked >= 0 && (t.runFailure || t.entries.slice(asked + 1).some((e) => e.role === "assistant" && !e.error && lastTextOf([e]) !== undefined))) return t;
    if (Date.now() - t0 > timeoutMs) return t;
    await Bun.sleep(200);
  }
}

function lastTextOf(entries: AgentEntry[]): string | undefined {
  const answer = entries.filter((e) => e.role === "assistant").at(-1);
  return (answer?.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text;
}

const is401 = (e: AgentEntry) => /401|authentication|x-api-key/i.test(e.error ?? "");

/** workerd: public endpoints only (see the top). */
async function publicFlow(): Promise<void> {
  await start();
  console.log(`${runtime}: up on ${base}, model requests to api.anthropic.com with a fake key`);
  let auth = await login();
  await orgKey(auth, "https://api.anthropic.com");
  const item = await newItem(auth, "Hello world");
  const first = await promptTo(auth, item, "Hello");
  step("a prompt is admitted", first.status === 202, `-> ${first.status}`);
  const t1 = await settle(auth, item, "Hello");
  step(
    "the Anthropic SDK reached api.anthropic.com and the run ended as a model error",
    !t1.busy && t1.runFailure?.reason === "model_error" && t1.entries.some(is401),
    JSON.stringify(t1.entries.find((e) => e.error)?.error ?? t1.runFailure).slice(0, 160),
  );

  await orgKey(auth, "https://203.0.113.1");
  await kill();
  await start();
  auth = await login();
  const r2 = await promptTo(auth, item, "Again", "again");
  step("a prompt whose model request hangs is admitted", r2.status === 202, `-> ${r2.status}`);
  await Bun.sleep(3000);
  step("it is still running after 3 s", (await transcriptOf(auth, item)).busy);
  const before = (await transcriptOf(auth, item)).entries.length;
  await kill();
  const killedAt = Date.now();
  console.log("     SIGKILLed the server mid-request; restarting on the same state");
  await start();
  auth = await login();
  // Only IndexDO: the AgentDO must be started by its own alarm.
  await orgKey(auth, "https://api.anthropic.com");
  // Touch only the item API until the heartbeat (≤ 60 s after the last arm) must have fired:
  // a request to /api/agent would start the AgentDO itself.
  while (Date.now() - killedAt < 80_000) {
    await fetch(`${base}/api/items?limit=1`, { headers: auth });
    await Bun.sleep(2000);
  }
  const lookedAt = Date.now();
  const t = await transcriptOf(auth, item);
  const ended = t.entries.slice(before).filter(is401);
  // The run ended (a 401 with the fake key) before anyone asked: only AgentDO's alarm can have started it.
  step(
    "AgentDO's alarm resumed the run after the restart, and it went on to its end",
    !t.busy && ended.some((e) => e.timestamp !== undefined && e.timestamp > killedAt && e.timestamp < lookedAt),
    ended[0]?.timestamp ? `${((ended[0].timestamp - killedAt) / 1000).toFixed(1)} s after the kill` : `${t.entries.length - before} new entries`,
  );
}

/** wrangler dev and celld dev: the fake Messages API (see the top). */
async function fakeFlow(): Promise<void> {
  await start();
  console.log(`${runtime}: up on ${base}, fake Anthropic on ${fake.port}`);
  let auth = await login();
  await orgKey(auth, fakeUrl);
  const item = await newItem(auth, "Hello world");

  // 1. A full run through the real Anthropic provider. The tools act on the prompt's item; they take no ID.
  replies.push(
    [{ type: "tool_use", name: "read_item", input: {} }],
    [{ type: "text", text: "Editing." }, { type: "tool_use", name: "edit_body", input: { oldText: "world", newText: "Gunk" } }],
    [{ type: "text", text: "Done." }],
  );
  const run = await promptTo(auth, item, "Greet Gunk");
  step("a prompt is admitted", run.status === 202, `-> ${run.status}`);
  const t1 = await settle(auth, item, "Greet Gunk");
  if (lastTextOf(t1.entries) !== "Done.") console.log(`     fake saw ${seen.length} requests; transcript:`, JSON.stringify(t1).slice(0, 3000));
  step("a run reads and edits through the Anthropic provider", !t1.busy && t1.runFailure === null && lastTextOf(t1.entries) === "Done.");
  step("the body changed", (await itemBody(auth, item)) === "Hello Gunk");
  step("the tool result went back to the model", seen.length === 3 && seen[1]!.body.includes("Hello world"), `${seen.length} requests`);
  step("the system prompt names the item", seen[0]!.body.includes(`(ID ${item})`));

  // 2. Killed mid-request; the alarm brings it back.
  replies.push("hang", [{ type: "tool_use", name: "edit_body", input: { oldText: "Hello", newText: "Goodbye" } }], [{ type: "text", text: "recovered" }]);
  const before = seen.length;
  const r2 = await promptTo(auth, item, "Say goodbye", "bye");
  step("a second prompt is admitted", r2.status === 202, `-> ${r2.status}`);
  for (let i = 0; i < 100 && hungAt === null; i++) await Bun.sleep(100);
  step("its model request hangs", hungAt !== null);
  await kill();
  const killedAt = Date.now();
  console.log(`     SIGKILLed the server mid-request; restarting on the same state`);
  await start();
  auth = await login();
  // Touch only the item API: a request to /api/agent would start the AgentDO itself.
  let resumed = false;
  while (Date.now() - killedAt < 100_000) {
    if ((await itemBody(auth, item)) === "Goodbye Gunk") {
      resumed = true;
      break;
    }
    await Bun.sleep(1000);
  }
  const retried = seen.slice(before + 1);
  step(
    "the alarm resumed the run after the kill and it finished",
    resumed,
    resumed ? `in ${((Date.now() - killedAt) / 1000).toFixed(1)} s, first retried request ${(((retried[0]?.at ?? 0) - killedAt) / 1000).toFixed(1)} s after the kill` : `requests after the hang: ${retried.length}`,
  );
  const t = await settle(auth, item, "Say goodbye");
  step("the transcript ends with the answer", lastTextOf(t.entries) === "recovered" && !t.busy, JSON.stringify(lastTextOf(t.entries)));
}

try {
  await (runtime === "workerd" ? publicFlow() : fakeFlow());
} catch (e) {
  failed = true;
  console.error(String(e));
  console.error(output.slice(-4000));
} finally {
  await kill();
  fake.stop(true);
  if (restoreDevVars === null) await rm(devVarsPath, { force: true });
  else await Bun.write(devVarsPath, restoreDevVars);
  if (runtime === "celld") await rm(join(serverDir, ".celld/dev"), { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
}
console.log(failed ? `agent on ${runtime}: FAILED` : `agent on ${runtime}: ok`);
process.exit(failed ? 1 : 0);
