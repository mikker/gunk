// The agent (AgentDO on pi-durable) in workerd, with the real Worker, IndexDO
// and ItemDO, and pi-ai's faux model (testing/agent-entry.ts). Runs in the
// `agent` vitest project.

import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { AgentEntry, AgentTranscript, RpcResult, TokenScope } from "@gunk/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import { AgentUserDoc } from "./agent-state";
import type { Env } from "./env";
import type { AgentDO, Step } from "./testing/agent-entry";
import { admin, body, call, createItem, newUser, post } from "./testing/http";

const agents = (env as unknown as Env).AGENTS;
const agentOf = (uid: string) => agents.get(agents.idFromName(uid)) as unknown as DurableObjectStub<AgentDO>;
const inAgent = <T>(uid: string, fn: (agent: AgentDO, state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(agentOf(uid), fn) as Promise<T>;

async function script(uid: string, steps: Step[]): Promise<void> {
  await inAgent(uid, (agent) => agent.script(steps));
}

const prompt = (item: string, content: string, headers: Record<string, string>, extra: Record<string, unknown> = {}) =>
  post(`/api/agent/items/${item}/prompt`, { content, ...extra }, headers);

/** Prompts and waits for the run to settle. */
async function ask(uid: string, item: string, content: string, headers: Record<string, string>): Promise<{ status: string; reason?: string } | null> {
  const { submissionId } = await body<{ submissionId: number }>(await prompt(item, content, headers), 202);
  return inAgent(uid, (agent) => agent.settled(submissionId));
}

/** Admits a prompt straight through the RPC, with any scope (the Worker only sends rw and admin). */
async function admitAs(uid: string, itemId: string, scope: TokenScope, content: string): Promise<number> {
  const r = (await agentOf(uid).prompt({ uid, itemId, scope, content })) as RpcResult<{ submissionId: number }>;
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value.submissionId;
}

async function bodyOf(id: string, headers: Record<string, string>): Promise<string> {
  return (await body<{ body: string }>(await call(`/api/items/${id}?body=1&data=0`, { headers }))).body;
}

async function transcript(item: string, headers: Record<string, string>, query = ""): Promise<AgentTranscript> {
  return body(await call(`/api/agent/items/${item}/transcript${query}`, { headers }));
}

async function alarmCleared(stub: DurableObjectStub<AgentDO>): Promise<void> {
  const alarm = () => runInDurableObject(stub, (_a: AgentDO, s) => s.storage.getAlarm());
  for (let i = 0; i < 100 && (await alarm()) !== null; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await alarm()).toBeNull();
}

const toolResults = (entries: AgentEntry[]) => entries.filter((e) => e.role === "toolResult");
const errorsOf = (entries: AgentEntry[]) => toolResults(entries).map((e) => e.isError ?? false);
const lastText = (entries: AgentEntry[]) => {
  const answer = entries.filter((e) => e.role === "assistant").at(-1);
  return (answer?.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text;
};

describe("the agent", () => {
  it("runs a turn that reads its item and edits the body, as the user", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { title: "Greeting", body: "Hello world" });
    await script(u.user.id, [{ tool: "read_item", args: {} }, { tool: "edit_body", args: { oldText: "world", newText: "Gunk" } }, { text: "Done." }]);

    expect(await ask(u.user.id, item.id, "Say hello to Gunk", u.cookie)).toEqual({ status: "done" });

    expect(await bodyOf(item.id, u.cookie)).toBe("Hello Gunk");
    const t = await transcript(item.id, u.cookie);
    expect(t).toMatchObject({ itemId: item.id, busy: false, runFailure: null, before: null });
    expect(errorsOf(t.entries)).toEqual([false, false]);
    expect(toolResults(t.entries).map((e) => e.toolName)).toEqual(["read_item", "edit_body"]);
    expect(JSON.stringify(toolResults(t.entries)[0]!.content)).toContain("Hello world");
    expect(toolResults(t.entries)[1]!.details).toEqual({ itemId: item.id, textRev: expect.any(Number), undo: { kind: "text", oldText: "Hello Gunk", newText: "Hello world", atStart: true, atEnd: true } });
    expect(lastText(t.entries)).toBe("Done.");

    // The item's title and kind are in the system prompt.
    const requests = await inAgent(u.user.id, (agent) => agent.requests);
    expect(requests[0]).toContain(`the document titled \\"Greeting\\" (ID ${item.id})`);

    // Recorded as the user, through the agent harness, in the item's history.
    const meta = await body<{ item: { updatedBy: { actor: string; harness?: string } } }>(await call(`/api/items/${item.id}`, { headers: u.cookie }));
    expect(meta.item.updatedBy).toMatchObject({ actor: `user:${u.user.id}`, harness: "agent" });
  });

  it("reads a big item in windows, and sends clients a stub of each read", async () => {
    const u = await newUser();
    const big = "a".repeat(100_000) + "MARKER" + "b".repeat(100_000);
    const item = await createItem(u.cookie, { body: big, data: { notes: "n".repeat(30_000), todos: [{ t: "milk" }] } });
    await script(u.user.id, [
      { tool: "read_item", args: {} },
      { tool: "read_item", args: { offset: 80_000 } },
      { tool: "read_item", args: { offset: 160_000, dataPath: "/todos" } },
      { text: "Read it." },
    ]);
    expect(await ask(u.user.id, item.id, "Read it all", u.cookie)).toEqual({ status: "done" });

    // What the model got: windows of the body, pointing at the next, and the data outlined, then narrowed.
    const requests = await inAgent(u.user.id, (agent) => agent.requests);
    const results = (r: string) => (JSON.parse(r) as { messages: { role: string; content: { text?: string }[] }[] }).messages.filter((m) => m.role === "toolResult").map((m) => JSON.parse(m.content[0]!.text!) as Record<string, unknown>);
    const [first, second, third] = results(requests.at(-1)!);
    expect(first).toMatchObject({ bodyLength: big.length, offset: 0, truncated: true, next: 80_000, dataTruncated: true, dataOutline: { keys: { notes: "string of 30000 characters", todos: "array of 1" } } });
    expect(first!.body).toHaveLength(80_000);
    expect(second).toMatchObject({ offset: 80_000, truncated: true, next: 160_000 });
    expect(second).not.toHaveProperty("dataOutline");
    expect(second!.body).toContain("MARKER");
    expect(third).toMatchObject({ offset: 160_000, truncated: false, dataPath: "/todos", data: [{ t: "milk" }] });
    expect(requests.at(-1)!.length).toBeLessThan(400_000);

    // What clients get: a stub for each read; the drawer only words it.
    const reads = toolResults((await transcript(item.id, u.cookie)).entries);
    expect(reads.map((e) => e.isError ?? false)).toEqual([false, false, false]);
    for (const r of reads.slice(0, 2)) expect(r.content).toEqual([{ type: "text", text: expect.stringMatching(/^\(\d+ characters, not sent\)$/) }]);
  });

  it("updates data with the data ops", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { data: { todos: [] } });
    await script(u.user.id, [
      { tool: "update_data", args: { op: "push", path: "/todos", value: { text: "milk" } } },
      { tool: "update_data", args: { op: "set", path: "/title", value: "Shopping" } },
      { tool: "update_data", args: { op: "merge", path: "", value: { done: false } } },
      { tool: "update_data", args: { op: "set", path: "/x" } }, // no value
      { tool: "update_data", args: { op: "del", path: "/done" } },
      { text: "ok" },
    ]);
    expect(await ask(u.user.id, item.id, "Add milk", u.cookie)).toEqual({ status: "done" });
    const data = await body<{ data: unknown }>(await call(`/api/items/${item.id}?body=0`, { headers: u.cookie }));
    expect(data.data).toEqual({ todos: [{ text: "milk" }], title: "Shopping" });
    expect(errorsOf((await transcript(item.id, u.cookie)).entries)).toEqual([false, false, false, true, false]);
  });

  it("changes an app's text files, each with its Undo, and refuses binaries", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { title: "Counter" });
    const put = (path: string, b: string | Uint8Array, headers: Record<string, string> = {}) =>
      call(`/api/items/${item.id}/files/${path}`, { method: "PUT", headers: { ...u.cookie, ...headers }, body: b });
    expect((await put("index.html", '<script src="app.js"></script>')).status).toBe(200);
    expect((await put("app.js", "let n = 0;\nshow(n);\n")).status).toBe(200);
    expect((await put("logo.png", new Uint8Array([137, 80, 78, 71]))).status).toBe(200);
    await script(u.user.id, [
      { tool: "list_files", args: {} },
      { tool: "read_file", args: { path: "app.js" } },
      { tool: "edit_file", args: { path: "app.js", oldText: "let n = 0;", newText: "let n = 10;\nlet step = 2;" } },
      { tool: "write_file", args: { path: "style.css", content: "body { margin: 0 }\n" } },
      { tool: "delete_file", args: { path: "index.html" } },
      { tool: "read_file", args: { path: "logo.png" } },
      { tool: "write_file", args: { path: "logo.png", content: "nope" } },
      { tool: "write_file", args: { path: "_data/x.js", content: "nope" } },
      { tool: "edit_file", args: { path: "app.js", oldText: "missing", newText: "x" } },
      { tool: "ui_guide", args: {} },
      { text: "Done." },
    ]);
    expect(await ask(u.user.id, item.id, "Count from ten", u.cookie)).toEqual({ status: "done" });

    const files = async () => (await body<{ files: { path: string; etag: string }[] }>(await call(`/api/items/${item.id}`, { headers: u.cookie }))).files;
    expect((await files()).map((f) => f.path)).toEqual(["app.js", "logo.png", "style.css"]);
    expect(await (await env.FILES.get(`items/${item.id}/files/app.js`))!.text()).toBe("let n = 10;\nlet step = 2;\nshow(n);\n");
    const t = await transcript(item.id, u.cookie);
    const results = toolResults(t.entries);
    expect(errorsOf(t.entries)).toEqual([false, false, false, false, false, true, true, true, true, false]);
    expect(JSON.stringify(results[0]!.content)).toContain('\\"path\\":\\"logo.png\\"');
    for (const i of [5, 6]) expect(JSON.stringify(results[i]!.content)).toContain("binary file");
    expect(JSON.stringify(results[7]!.content)).toContain("reserved");
    const etag = (p: string) => files().then((fs) => fs.find((f) => f.path === p)!.etag);
    expect(results[2]!.details).toEqual({
      itemId: item.id,
      file: { path: "app.js", added: 2, removed: 1 },
      undo: { kind: "file", path: "app.js", etag: await etag("app.js"), before: { text: "let n = 0;\nshow(n);\n" } },
    });
    expect(results[3]!.details).toEqual({ itemId: item.id, file: { path: "style.css", added: 1, removed: 0, created: true }, undo: { kind: "file", path: "style.css", etag: await etag("style.css") } });
    expect(results[4]!.details).toEqual({ itemId: item.id, file: { path: "index.html", added: 0, removed: 1, deleted: true }, undo: { kind: "file", path: "index.html", before: { text: '<script src="app.js"></script>' } } });
    // The kit's guide, as MCP's ui_guide hands it out.
    const requests = await inAgent(u.user.id, (agent) => agent.requests);
    expect(requests.at(-1)).toContain("Building a Gunk app");

    // Each Undo, as the drawer applies it: conditional on the file as the agent left it.
    const undo = results[2]!.details as { undo: { etag: string; before: { text: string } } };
    expect((await put("app.js", undo.undo.before.text, { "If-Match": '"stale"' })).status).toBe(409);
    expect((await put("app.js", undo.undo.before.text, { "If-Match": `"${undo.undo.etag}"` })).status).toBe(200);
    expect(await (await env.FILES.get(`items/${item.id}/files/app.js`))!.text()).toBe("let n = 0;\nshow(n);\n");
    expect((await put("index.html", '<script src="app.js"></script>', { "If-None-Match": "*" })).status).toBe(200);

    // The item was an app at the prompt: the system prompt says so, with the SDK and the kit.
    const owner = await newUser();
    const app = await createItem(owner.cookie, { title: "App" });
    await call(`/api/items/${app.id}/files/index.html`, { method: "PUT", headers: owner.cookie, body: "<p>hi</p>" });
    await script(owner.user.id, [{ text: "hi" }]);
    expect(await ask(owner.user.id, app.id, "Hi", owner.cookie)).toEqual({ status: "done" });
    const system = (await inAgent(owner.user.id, (agent) => agent.requests))[0]!;
    expect(system).toContain("the app titled");
    expect(system).toContain("/_sdk.js");
    expect(system).toContain("call ui_guide");
  });

  it("can't change the files of an item the user can only read", async () => {
    const owner = await newUser();
    const reader = await newUser();
    const item = await createItem(owner.cookie, { orgAccess: "read" });
    await call(`/api/items/${item.id}/files/app.js`, { method: "PUT", headers: owner.cookie, body: "ok();" });
    await script(reader.user.id, [
      { tool: "read_file", args: { path: "app.js" } },
      { tool: "edit_file", args: { path: "app.js", oldText: "ok", newText: "pwned" } },
      { tool: "write_file", args: { path: "evil.js", content: "x" } },
      { tool: "delete_file", args: { path: "app.js" } },
      { text: "I couldn't." },
    ]);
    expect(await ask(reader.user.id, item.id, "Change it", reader.cookie)).toEqual({ status: "done" });
    const results = toolResults((await transcript(item.id, reader.cookie)).entries);
    expect(results.map((e) => e.isError ?? false)).toEqual([false, true, true, true]);
    for (const r of results.slice(1)) expect(JSON.stringify(r.content)).toContain("read_only");
    expect(await (await env.FILES.get(`items/${item.id}/files/app.js`))!.text()).toBe("ok();");
    expect(await env.FILES.head(`items/${item.id}/files/evil.js`)).toBeNull();
  });

  it("keeps one conversation per item, and its tools touch only that item", async () => {
    const u = await newUser();
    const a = await createItem(u.cookie, { title: "A", body: "alpha" });
    const b = await createItem(u.cookie, { title: "B", body: "beta" });
    await script(u.user.id, [
      // No tool takes an item: naming another is refused as invalid arguments.
      { tool: "read_item", args: { item: b.id } },
      { tool: "edit_body", args: { item: b.id, oldText: "beta", newText: "pwned" } },
      { tool: "edit_body", args: { oldText: "alpha", newText: "ALPHA" } },
      { text: "A done." },
      { text: "B done." },
    ]);
    expect(await ask(u.user.id, a.id, "Work on A", u.cookie)).toEqual({ status: "done" });
    expect(await ask(u.user.id, b.id, "Work on B", u.cookie)).toEqual({ status: "done" });

    expect(await bodyOf(a.id, u.cookie)).toBe("ALPHA");
    expect(await bodyOf(b.id, u.cookie)).toBe("beta");
    const ta = await transcript(a.id, u.cookie);
    expect(errorsOf(ta.entries)).toEqual([true, true, false]);
    expect(lastText(ta.entries)).toBe("A done.");
    const tb = await transcript(b.id, u.cookie);
    expect(tb.entries.filter((e) => e.role === "user")).toHaveLength(1);
    expect(lastText(tb.entries)).toBe("B done.");
    const requests = await inAgent(u.user.id, (agent) => agent.requests);
    expect(requests.at(-1)).toContain(`titled \\"B\\" (ID ${b.id})`);
    expect(requests.at(-1)).not.toContain("alpha");

    // A slug addresses the same conversation.
    const slugged = await createItem(u.cookie, { slug: `s-${a.id.slice(0, 8).toLowerCase()}` });
    await script(u.user.id, [{ text: "hi" }]);
    expect(await ask(u.user.id, slugged.slug!, "hi", u.cookie)).toEqual({ status: "done" });
    expect((await transcript(slugged.id, u.cookie)).entries.filter((e) => e.role === "user")).toHaveLength(1);
  });

  it("acts with each prompt's own scope, not the user's latest", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "A" });
    await script(u.user.id, [
      { gate: { tool: "edit_body", args: { oldText: "A", newText: "B" } } },
      { text: "first" },
      { tool: "edit_body", args: { oldText: "A", newText: "C" } },
      { text: "second" },
    ]);
    // A read-only prompt's run is waiting on the model when a read-write prompt queues behind it.
    const first = await admitAs(u.user.id, item.id, "ro", "Make it B");
    await inAgent(u.user.id, (agent) => agent.gated.promise);
    const second = await admitAs(u.user.id, item.id, "rw", "Make it C");
    await inAgent(u.user.id, (agent) => agent.release());

    expect(await inAgent(u.user.id, (agent) => agent.settled(first))).toEqual({ status: "done" });
    expect(await inAgent(u.user.id, (agent) => agent.settled(second))).toEqual({ status: "done" });
    // The first run stayed read-only although a read-write prompt arrived meanwhile; the second could write.
    expect(await bodyOf(item.id, u.cookie)).toBe("C");
    const results = toolResults((await transcript(item.id, u.cookie)).entries);
    expect(results.map((e) => e.isError ?? false)).toEqual([true, false]);
    expect(JSON.stringify(results[0]!.content)).toContain("read_only");
  });

  it("resumes a turn cut off by an eviction from its alarm, and finishes it", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "status: draft" });
    await script(u.user.id, ["hang", { tool: "edit_body", args: { oldText: "draft", newText: "final" } }, { text: "recovered" }]);

    const { submissionId } = await body<{ submissionId: number }>(await prompt(item.id, "Finalize it", u.cookie, { requestId: "turn-1" }), 202);
    const stub = agentOf(u.user.id);
    await runInDurableObject(stub, async (agent: AgentDO, state) => {
      await agent.hanging.promise;
      expect(agent.harness.wake().active).toBe(true);
      // The heartbeat alarm was armed before the input was admitted.
      expect(await state.storage.getAlarm()).not.toBeNull();
    });

    await evictDurableObject(stub);
    // The alarm starts a new instance, which resumes the run at its last checkpoint.
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await runInDurableObject(stub, (agent: AgentDO) => agent.settled(submissionId))).toEqual({ status: "done" });
    expect(await bodyOf(item.id, u.cookie)).toBe("status: final");
    expect(lastText((await transcript(item.id, u.cookie)).entries)).toBe("recovered");
    // The hung request was retried: the script went on past it (hang, edit, answer).
    expect(await runInDurableObject(stub, async (_a: AgentDO, s) => (await s.storage.get<{ next: number }>("script"))?.next)).toBe(3);
    // Nothing left to do: the alarm is cleared.
    await alarmCleared(stub);

    // The same requestId finds the submission admitted before the eviction.
    const again = await body<{ submissionId: number }>(await prompt(item.id, "Finalize it", u.cookie, { requestId: "turn-1" }), 202);
    expect(again.submissionId).toBe(submissionId);
    // A prompt that starts nothing leaves no heartbeat behind,
    await alarmCleared(stub);
    // and neither does an alarm that finds no work.
    await runInDurableObject(stub, (_a: AgentDO, s) => s.storage.setAlarm(Date.now() + 60_000));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await alarmCleared(stub);
  });

  it("stops a run on abort", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    await script(u.user.id, ["hang"]);
    const { submissionId } = await body<{ submissionId: number }>(await prompt(item.id, "Wait", u.cookie), 202);
    await inAgent(u.user.id, (agent) => agent.hanging.promise);
    expect((await transcript(item.id, u.cookie)).busy).toBe(true);
    expect(await body(await post(`/api/agent/items/${item.id}/abort`, {}, u.cookie))).toEqual({ withdrawn: 0 });
    expect(await inAgent(u.user.id, (agent) => agent.settled(submissionId))).toEqual({ status: "unanswered", reason: "aborted" });
    expect(await transcript(item.id, u.cookie)).toMatchObject({ busy: false, runFailure: { reason: "aborted" } });
    await alarmCleared(agentOf(u.user.id));
    // Nothing to abort on an item without a conversation.
    const other = await createItem(u.cookie);
    expect(await body(await post(`/api/agent/items/${other.id}/abort`, {}, u.cookie))).toEqual({ withdrawn: 0 });
  });

  it("can't write an item the user can only read", async () => {
    const owner = await newUser();
    const reader = await newUser();
    const item = await createItem(owner.cookie, { body: "owner's words", orgAccess: "read" });
    await script(reader.user.id, [
      { tool: "read_item", args: {} },
      { tool: "edit_body", args: { oldText: "owner's", newText: "my" } },
      { tool: "update_data", args: { op: "set", path: "/hacked", value: true } },
      { text: "I couldn't." },
    ]);
    expect(await ask(reader.user.id, item.id, "Change it", reader.cookie)).toEqual({ status: "done" });

    expect(await bodyOf(item.id, owner.cookie)).toBe("owner's words");
    const results = toolResults((await transcript(item.id, reader.cookie)).entries);
    expect(results.map((e) => e.isError ?? false)).toEqual([false, true, true]);
    expect(JSON.stringify(results[0]!.content)).toContain('\\"canWrite\\":false');
    expect(JSON.stringify(results[1]!.content)).toContain("read_only");
    expect(JSON.stringify(results[2]!.content)).toContain("read_only");
  });

  it("loses access the moment the user does", async () => {
    const owner = await newUser();
    const member = await newUser();
    const item = await createItem(owner.cookie, { body: "shared", orgAccess: "write" });
    await script(member.user.id, [{ gate: { tool: "edit_body", args: { oldText: "shared", newText: "mine" } } }, { text: "hm" }]);
    const { submissionId } = await body<{ submissionId: number }>(await prompt(item.id, "Edit", member.cookie), 202);
    await inAgent(member.user.id, (agent) => agent.gated.promise);
    await body(await post(`/api/items/${item.id}/share`, { orgAccess: "none" }, owner.cookie));
    await inAgent(member.user.id, (agent) => agent.release());
    expect(await inAgent(member.user.id, (agent) => agent.settled(submissionId))).toEqual({ status: "done" });
    expect(await bodyOf(item.id, owner.cookie)).toBe("shared");
    const t = await inAgent(member.user.id, (agent) => agent.transcript(member.user.id, item.id));
    expect(t).toMatchObject({ ok: false, error: { code: "not_found" } });
    // Nor can they read the conversation over HTTP any more.
    expect((await call(`/api/agent/items/${item.id}/transcript`, { headers: member.cookie })).status).toBe(404);
  });

  it("drops an item's conversation once the item is deleted, or no longer the user's", async () => {
    const owner = await newUser();
    const member = await newUser();
    const conversationOf = (uid: string, itemId: string) =>
      inAgent(uid, async (agent) => (await agent.harness.snapshot(AgentUserDoc, BACKGROUND_CONTEXT))?.items[itemId]);

    // Deleted: the transcript answers gone, and the conversation is dropped.
    const doomed = await createItem(owner.cookie, { body: "secret plans" });
    await script(owner.user.id, [{ tool: "read_item", args: {} }, { text: "read" }]);
    expect(await ask(owner.user.id, doomed.id, "Read", owner.cookie)).toEqual({ status: "done" });
    expect(await conversationOf(owner.user.id, doomed.id)).toBeDefined();
    expect((await call(`/api/items/${doomed.id}`, { method: "DELETE", headers: owner.cookie })).status).toBe(202);
    expect([404, 410]).toContain((await call(`/api/agent/items/${doomed.id}/transcript`, { headers: owner.cookie })).status);
    expect(await conversationOf(owner.user.id, doomed.id)).toBeUndefined();

    // Unshared: dropped at the next check, and shared again it starts afresh.
    const item = await createItem(owner.cookie, { body: "shared", orgAccess: "write" });
    await script(member.user.id, [{ text: "one" }, { text: "two" }]);
    expect(await ask(member.user.id, item.id, "1", member.cookie)).toEqual({ status: "done" });
    const first = await conversationOf(member.user.id, item.id);
    await body(await post(`/api/items/${item.id}/share`, { orgAccess: "none" }, owner.cookie));
    expect((await prompt(item.id, "again", member.cookie)).status).toBe(404);
    expect(await conversationOf(member.user.id, item.id)).toBeUndefined();
    await body(await post(`/api/items/${item.id}/share`, { orgAccess: "write" }, owner.cookie));
    expect((await transcript(item.id, member.cookie)).entries).toEqual([]);
    expect(await ask(member.user.id, item.id, "2", member.cookie)).toEqual({ status: "done" });
    expect(await conversationOf(member.user.id, item.id)).not.toBe(first);
    expect((await transcript(item.id, member.cookie)).entries.filter((e) => e.role === "user").map((e) => e.content)).toEqual(["2"]);
  });

  it("refuses an item the user can't see, and acts for an admin as a plain member", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const boss = await newUser({ role: "admin" });
    const item = await createItem(owner.cookie, { body: "private" });
    for (const who of [stranger, boss]) {
      const r = await prompt(item.id, "Read it", who.cookie);
      expect(r.status).toBe(404);
      expect((await call(`/api/agent/items/${item.id}/transcript`, { headers: who.cookie })).status).toBe(404);
    }
    // A forged ID never reaches a Durable Object.
    expect((await prompt("0".repeat(32), "hi", owner.cookie)).status).toBe(404);
  });

  it("answers agent_no_key without a key, and starts nothing", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    await inAgent(u.user.id, (agent) => agent.setNoKey(true));
    const r = await prompt(item.id, "Hello", u.cookie);
    expect(await body(r, 403)).toEqual({ error: { code: "forbidden", message: expect.any(String), details: { reason: "agent_no_key" } } });
    expect(await transcript(item.id, u.cookie)).toEqual({ itemId: item.id, busy: false, entries: [], before: null, runFailure: null });
    await alarmCleared(agentOf(u.user.id));

    // A key removed while a prompt waits on the model: the run ends with agent_no_key.
    await inAgent(u.user.id, (agent) => agent.setNoKey(false));
    await script(u.user.id, [{ gate: { text: "never" } }]);
    const { submissionId } = await body<{ submissionId: number }>(await prompt(item.id, "Hello", u.cookie), 202);
    await inAgent(u.user.id, async (agent) => {
      await agent.gated.promise;
      await agent.setNoKey(true);
    });
    await script(u.user.id, [{ text: "never" }, { text: "never" }, { text: "never" }, { text: "never" }]);
    await inAgent(u.user.id, (agent) => agent.release());
    expect(await inAgent(u.user.id, (agent) => agent.settled(submissionId))).toEqual({ status: "unanswered", reason: "model_error" });
    expect((await transcript(item.id, u.cookie)).runFailure).toEqual({ reason: "agent_no_key", detail: expect.stringContaining("agent_no_key") });
  });

  it("shows clients only the status of a model error from a base URL other than Anthropic's", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    const page = "401 <html>internal admin panel: secret</html>";
    await inAgent(u.user.id, (agent) => agent.setBaseUrl("http://10.0.0.5:8080"));
    await script(u.user.id, [{ error: page }]);
    expect(await ask(u.user.id, item.id, "hi", u.cookie)).toMatchObject({ status: "unanswered" });
    const t = await transcript(item.id, u.cookie);
    expect(JSON.stringify(t)).not.toContain("secret");
    expect(t.entries.find((e) => e.error)?.error).toBe("The model provider answered HTTP 401.");
    expect(t.runFailure).toEqual({ reason: "model_error", detail: "The model provider answered HTTP 401." });

    // On Anthropic's own API, the whole error.
    const other = await createItem(u.cookie, { body: "y" });
    await inAgent(u.user.id, (agent) => agent.setBaseUrl(null));
    await script(u.user.id, [{ error: page }]);
    await ask(u.user.id, other.id, "hi", u.cookie);
    expect((await transcript(other.id, u.cookie)).entries.find((e) => e.error)?.error).toContain("secret");
  });

  it("pages the transcript", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie);
    await script(u.user.id, [{ text: "one" }, { text: "two" }]);
    expect(await ask(u.user.id, item.id, "1", u.cookie)).toEqual({ status: "done" });
    expect(await ask(u.user.id, item.id, "2", u.cookie)).toEqual({ status: "done" });
    const all = await transcript(item.id, u.cookie);
    const page = await transcript(item.id, u.cookie, "?limit=2");
    expect(page.entries).toEqual(all.entries.slice(-2));
    expect(page.before).toBe(all.entries.at(-2)!.id);
    const older = await transcript(item.id, u.cookie, `?before=${page.before}`);
    expect(older.entries).toEqual(all.entries.slice(0, -2));
    expect(older.before).toBeNull();
    expect((await call(`/api/agent/items/${item.id}/transcript?limit=x`, { headers: u.cookie })).status).toBe(400);
  });

  it("needs a person with write scope to prompt", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie);
    expect((await call(`/api/agent/items/${item.id}/transcript`)).status).toBe(401);
    expect((await prompt(item.id, "hi", {})).status).toBe(401);

    const ro = await body<{ token: string }>(await post("/api/tokens", { name: "ro", scope: "ro" }, u.cookie), 201);
    const roAuth = { Authorization: `Bearer ${ro.token}` };
    expect(await body(await prompt(item.id, "Edit", roAuth), 403)).toMatchObject({ error: { code: "read_only" } });
    expect((await call(`/api/agent/items/${item.id}/transcript`, { headers: roAuth })).status).toBe(200);

    const team = await body<{ team: { id: string } }>(await post("/api/teams", { slug: `t${Date.now().toString(36)}`, name: "T" }, admin), 201);
    const teamToken = await body<{ token: string }>(await post("/api/tokens", { name: "svc", scope: "rw", team: team.team.id }, admin), 201);
    expect((await prompt(item.id, "hi", { Authorization: `Bearer ${teamToken.token}` })).status).toBe(403);

    for (const bad of [{}, { content: "" }, { content: "  " }, { content: 1 }, { content: "x", requestId: "" }]) {
      expect((await post(`/api/agent/items/${item.id}/prompt`, bad, u.cookie)).status).toBe(400);
    }
    expect((await prompt(item.id, "x".repeat(32_001), u.cookie)).status).toBe(413);
  });

  it("leaves signals to the next lane", async () => {
    const u = await newUser();
    expect((await post("/api/agent/signal", {}, u.cookie)).status).toBe(501);
  });

  it("refuses a prompt once the user's monthly budget on the org key is spent", async () => {
    const settings = (method: string, json?: unknown) =>
      call("/api/settings/agent", { method, headers: { ...admin, "Content-Type": "application/json" }, ...(json ? { body: JSON.stringify(json) } : {}) });
    await body(await settings("PUT", { apiKey: "sk-ant-api03-orgkeyorgkeyorgkey-WXYZ" }));
    await body(await settings("PATCH", { orgKeyForAll: true, monthlyBudgetUsd: 1 }));
    try {
      const u = await newUser();
      const item = await createItem(u.cookie, { body: "x" });
      await inAgent(u.user.id, async (agent) => {
        await agent.useRealKeys(true);
        await agent.setSpent(0);
      });
      await script(u.user.id, [{ text: "one" }]);
      expect(await ask(u.user.id, item.id, "1", u.cookie)).toEqual({ status: "done" });
      // That run cost $1.50 (on the org key, which it ran on).
      await inAgent(u.user.id, (agent) => agent.setSpent(1.5));
      const r = await prompt(item.id, "2", u.cookie);
      expect(await body(r, 403)).toMatchObject({ error: { code: "forbidden", details: { reason: "agent_budget", limitUsd: 1, spentUsd: 1.5 } } });
      expect((await transcript(item.id, u.cookie)).busy).toBe(false);
    } finally {
      await settings("DELETE");
      await settings("PATCH", { orgKeyForAll: false, monthlyBudgetUsd: null });
    }
  });

  it("limits prompts a minute", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    const { PROMPTS_PER_MINUTE } = await import("./agent-do");
    // Neither refusals nor a retried requestId count.
    const stranger = await createItem((await newUser()).cookie, { body: "theirs" });
    for (let i = 0; i <= PROMPTS_PER_MINUTE; i++) {
      expect((await prompt(stranger.id, "no", u.cookie)).status).toBe(404);
      await body(await prompt(item.id, "same", u.cookie, { requestId: "r1" }), 202);
    }
    for (let i = 1; i < PROMPTS_PER_MINUTE; i++) await admitAs(u.user.id, item.id, "rw", `p${i}`);
    expect(await body(await prompt(item.id, "one too many", u.cookie), 429)).toMatchObject({
      error: { code: "rate_limited", details: { reason: "agent_rate_limited" } },
    });
  });
});
