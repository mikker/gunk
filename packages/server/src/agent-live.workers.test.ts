// The agent's live socket, GET /api/agent/ws (shared/agent-live.ts), in workerd
// with the real Worker, IndexDO and ItemDO and the faux model (testing/agent-entry.ts).
// Runs in the `agent` vitest project.

import { env, runInDurableObject } from "cloudflare:test";
import { type AgentEditDetails, type AgentEntry, type AgentLiveServerMessage, type AgentUndo, applyTextUndo } from "@gunk/shared";
import { describe, expect, it } from "vitest";
import type { Env } from "./env";
import type { AgentDO, Step } from "./testing/agent-entry";
import { admin, body, call, createItem, newUser, post } from "./testing/http";

const agents = (env as unknown as Env).AGENTS;
const agentOf = (uid: string) => agents.get(agents.idFromName(uid)) as unknown as DurableObjectStub<AgentDO>;
const inAgent = <T>(uid: string, fn: (agent: AgentDO) => T | Promise<T>) => runInDurableObject(agentOf(uid), fn) as Promise<T>;
const script = (uid: string, steps: Step[]) => inAgent(uid, (a) => a.script(steps));

type Live = {
  ws: WebSocket;
  messages: AgentLiveServerMessage[];
  closed: Promise<number>;
  send(m: unknown): void;
  /** Waits for a message after the `from`th that satisfies `pred`. */
  until(pred: (m: AgentLiveServerMessage) => boolean, from?: number): Promise<AgentLiveServerMessage>;
};

async function connect(headers: Record<string, string>): Promise<Live> {
  const r = await call("/api/agent/ws", { headers: { ...headers, Upgrade: "websocket" } });
  expect(r.status).toBe(101);
  const ws = r.webSocket!;
  const messages: AgentLiveServerMessage[] = [];
  const waiters = new Set<() => void>();
  ws.addEventListener("message", (e) => {
    messages.push(JSON.parse(e.data as string) as AgentLiveServerMessage);
    for (const w of waiters) w();
  });
  const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
  ws.accept();
  return {
    ws,
    messages,
    closed,
    send: (m) => ws.send(JSON.stringify(m)),
    until: (pred, from = 0) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(messages)}`)), 15_000);
        const check = () => {
          const hit = messages.slice(from).find(pred);
          if (hit) {
            clearTimeout(timer);
            waiters.delete(check);
            resolve(hit);
          }
        };
        waiters.add(check);
        check();
      }),
  };
}

/** Every entry the socket sent for `item`, in order, but the system prompts (pi.system) a run records. */
const allOf = (live: Live, item: string): AgentEntry[] =>
  live.messages.flatMap((m) => (m.type !== "error" && m.item === item ? (m.type === "view" ? m.entries : (m.entries ?? [])) : []));
const entriesOf = (live: Live, item: string) => allOf(live, item).filter((e) => e.role !== "system");
const idle = (m: AgentLiveServerMessage) => m.type === "update" && m.live?.busy === false;

describe("the agent's live socket", () => {
  it("needs a signed-in person and a WebSocket upgrade", async () => {
    const u = await newUser();
    expect((await call("/api/agent/ws", { headers: { Upgrade: "websocket" } })).status).toBe(401);
    expect((await call("/api/agent/ws", { headers: u.cookie })).status).toBe(400);
    // A cookie from another site's page is refused.
    const cross = { ...u.cookie, Origin: "https://evil.test", "Sec-Fetch-Site": "cross-site", Upgrade: "websocket" };
    expect((await call("/api/agent/ws", { headers: cross })).status).toBe(403);
  });

  it("watches a conversation from its first prompt: entries, the run, and an edit with its undo", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "Hello world" });
    const live = await connect(u.cookie);
    // No conversation yet: the watch waits for one.
    live.send({ type: "watch", item: item.id });
    await script(u.user.id, [{ tool: "edit_body", args: { oldText: "world", newText: "Gunk" } }, { text: "Done." }]);
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "Greet Gunk" }, u.cookie), 202);

    // An empty view at once, then the conversation's when its first prompt makes it.
    expect(await live.until((m) => m.type === "view")).toMatchObject({ type: "view", item: item.id, entries: [], before: null, live: { busy: false } });
    await live.until((m) => idle(m) && entriesOf(live, item.id).some((e) => e.role === "assistant" && JSON.stringify(e.content).includes("Done.")));
    const entries = entriesOf(live, item.id);
    const all = allOf(live, item.id);
    expect(entries.map((e) => e.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    expect(entries[0]!.content).toBe("Greet Gunk");
    const details = entries[2]!.details as AgentEditDetails;
    expect(details).toEqual({ itemId: item.id, textRev: expect.any(Number), undo: { kind: "text", oldText: "Hello Gunk", newText: "Hello world", atStart: true, atEnd: true } });
    expect(live.messages.some((m) => m.type === "update" && m.live?.busy === true)).toBe(true);

    // The same as the transcript says.
    const t = await body<{ entries: AgentEntry[] }>(await call(`/api/agent/items/${item.id}/transcript`, { headers: u.cookie }));
    expect(t.entries).toEqual(all);

    // The undo puts it back (as the drawer does: the text, checked, then PUT with If-Match).
    const now = await call(`/api/items/${item.id}/text`, { headers: u.cookie });
    const back = applyTextUndo(await now.text(), details.undo as Extract<AgentUndo, { kind: "text" }>);
    expect(back).toBe("Hello world");
    const put = await call(`/api/items/${item.id}/text`, { method: "PUT", headers: { ...u.cookie, "If-Match": now.headers.get("ETag")! }, body: back });
    expect(put.status).toBe(200);
    expect(await (await call(`/api/items/${item.id}/text`, { headers: u.cookie })).text()).toBe("Hello world");
    live.ws.close(1000);
  });

  it("resumes after the newest entry a client has, and reports only what's new", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { data: { n: 1 } });
    await script(u.user.id, [{ text: "one" }, { tool: "update_data", args: { op: "set", path: "/n", value: 2 } }, { text: "two" }]);
    const first = await connect(u.cookie);
    first.send({ type: "watch", item: item.id });
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "1" }, u.cookie), 202);
    await first.until((m) => idle(m) && entriesOf(first, item.id).length === 2);
    const newest = allOf(first, item.id).at(-1)!.id;
    first.ws.close(1000);

    // Missed while away:
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "2" }, u.cookie), 202);
    const again = await connect(u.cookie);
    again.send({ type: "watch", item: item.id, after: newest });
    const view = await again.until((m) => m.type === "view");
    if (view.type !== "view") throw new Error("not a view");
    expect(view.entries.every((e) => e.id > newest)).toBe(true);
    await again.until((m) => entriesOf(again, item.id).some((e) => e.role === "assistant" && JSON.stringify(e.content).includes("two")));
    const got = entriesOf(again, item.id);
    expect(got.map((e) => e.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect((got[2]!.details as AgentEditDetails).undo).toEqual({ kind: "data", path: "/n", before: { value: 1 }, after: { value: 2 } });
    again.ws.close(1000);
  });

  it("keeps one watch when the wake's rewatch races a client's watch", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    await script(u.user.id, [{ text: "first" }, { text: "second" }]);
    const live = await connect(u.cookie);
    live.send({ type: "watch", item: item.id });
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "1" }, u.cookie), 202);
    await live.until((m) => idle(m) && entriesOf(live, item.id).some((e) => JSON.stringify(e.content).includes("first")));

    // As on a wake: the attachments' watches are made again while the client's own watch arrives.
    await runInDurableObject(agentOf(u.user.id), async (a: AgentDO, state) => {
      const ws = state.getWebSockets()[0]!;
      a.holdReads(3);
      await Promise.all([a.rewatch(), a.webSocketMessage(ws, JSON.stringify({ type: "watch", item: item.id })), a.rewatch()]);
    });
    const at = live.messages.length;
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "2" }, u.cookie), 202);
    await live.until((m) => idle(m) && JSON.stringify(m).includes("second"), at);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // One watch: each entry and each change once.
    const updates = live.messages.slice(at).filter((m) => m.type === "update");
    const ids = updates.flatMap((m) => (m.type === "update" ? (m.entries ?? []).map((e) => e.id) : []));
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect(updates.filter((m) => m.type === "update" && m.live?.busy === true)).toHaveLength(1);
    live.ws.close(1000);
  });

  it("keeps at most MAX_LIVE_SOCKETS sockets a user, closing the oldest", async () => {
    const { MAX_LIVE_SOCKETS } = await import("./agent-do");
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    const sockets: Live[] = [];
    for (let i = 0; i <= MAX_LIVE_SOCKETS; i++) {
      const live = await connect(u.cookie);
      live.send({ type: "watch", item: item.id });
      await live.until((m) => m.type === "view");
      sockets.push(live);
    }
    expect(await sockets[0]!.closed).toBe(1008);
    // The rest still work.
    const last = sockets.at(-1)!;
    last.send({ type: "watch", item: "0".repeat(32) });
    await last.until((m) => m.type === "error" && m.item === "0".repeat(32));
    expect(await runInDurableObject(agentOf(u.user.id), (_a: AgentDO, state) => state.getWebSockets().length)).toBe(MAX_LIVE_SOCKETS);
    for (const s of sockets.slice(1)) s.ws.close(1000);
  });

  it("refuses an item the user can't read, and malformed frames", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const item = await createItem(owner.cookie);
    const live = await connect(stranger.cookie);
    live.send({ type: "watch", item: item.id });
    expect(await live.until((m) => m.type === "error")).toMatchObject({ item: item.id, code: "not_found" });
    live.send({ type: "watch", item: "0".repeat(32) });
    await live.until((m) => m.type === "error" && m.item === "0".repeat(32));
    live.send({ type: "nope" });
    await live.until((m) => m.type === "error" && m.code === "bad_request");
    live.ws.close(1000);
  });

  it("stops a watch the moment the user loses the item", async () => {
    const owner = await newUser();
    const member = await newUser();
    const item = await createItem(owner.cookie, { body: "shared", orgAccess: "write" });
    await script(member.user.id, [{ gate: { text: "late" } }]);
    const live = await connect(member.cookie);
    live.send({ type: "watch", item: item.id });
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "hi" }, member.cookie), 202);
    await inAgent(member.user.id, (a) => a.gated.promise);
    await live.until((m) => m.type === "view");
    const at = live.messages.length;
    await body(await post(`/api/items/${item.id}/share`, { orgAccess: "none" }, owner.cookie));
    await inAgent(member.user.id, (a) => a.release());
    expect(await live.until((m) => m.type === "error", at)).toEqual({ type: "error", item: item.id, code: "not_found", message: expect.any(String) });
    // Nothing of the answer reached them.
    expect(JSON.stringify(live.messages.slice(at))).not.toContain("late");
    live.ws.close(1000);
  });

  it("closes the socket when the user is disabled", async () => {
    const u = await newUser();
    const item = await createItem(u.cookie, { body: "x" });
    await script(u.user.id, [{ gate: { text: "never seen" } }]);
    const live = await connect(u.cookie);
    live.send({ type: "watch", item: item.id });
    await body(await post(`/api/agent/items/${item.id}/prompt`, { content: "hi" }, u.cookie), 202);
    await inAgent(u.user.id, (a) => a.gated.promise);
    await live.until((m) => m.type === "view");
    const r = await call(`/api/users/${u.user.id}`, { method: "PATCH", headers: { ...admin, "Content-Type": "application/json" }, body: JSON.stringify({ status: "disabled" }) });
    expect(r.status).toBe(200);
    await inAgent(u.user.id, (a) => a.release());
    expect(await live.closed).toBe(4001);
  });
});
