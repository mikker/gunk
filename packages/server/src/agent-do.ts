// AgentDO (PLAN-AGENT G1, G2): one per user, env.AGENTS.idFromName(uid),
// hosting a pi-durable Harness on the object's own SQLite storage, with one
// conversation per item. Every model turn and tool call is committed before
// anything is shown; a run the object loses (eviction, deploy, crash) resumes
// from its alarm. This is pi-durable's "Sleeping and Waking Up" pattern.
//
// The alarm is a heartbeat: while work can run it stays armed a minute out
// (HEARTBEAT_MS), otherwise at the earliest sleep, or not at all. An object that
// dies mid-run is started again within a minute and `resume()` picks the run up
// at its last checkpoint.
//
// pi-durable is experimental (G9, pinned): only the agent-*.ts modules touch it.

import { DurableObject } from "cloudflare:workers";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  AgentDoc,
  type Conversation,
  type ConversationId,
  configure,
  createRegistry,
  type EntryId,
  type EntryRecord,
  Harness,
  type HarnessSettings,
  LiveDoc,
  type ModelRef,
  type SubmissionId,
  type Wake,
} from "@earendil-works/pi-durable";
import type { WatchHandle } from "@earendil-works/chord/watch";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import {
  AGENT_REFUSAL,
  AGENT_CLOSE,
  AGENT_MAX_WATCHES,
  type AgentDORpc,
  type AgentKey,
  type AgentLiveServerMessage,
  type AgentLiveState,
  type AgentPromptInput,
  type AgentPromptResult,
  type AgentSignalInput,
  type AgentSignalResult,
  type AgentTranscript,
  err,
  errorResponse,
  getAgentFetchContext,
  GunkError,
  ok,
  parseAgentLiveMessage,
  type RpcResult,
  type TokenScope,
  verifyId,
} from "@gunk/shared";
import { AGENT_NO_KEY, type AgentKeyResolver, agentKeyResolver } from "./agent-keys";
import { signingKey } from "./auth";
import { firstMessage, flatten, nextMessage, redactsErrors, runFailure, type Sent, type ViewLike } from "./agent-live";
import { anthropicModels, modelFor } from "./agent-model";
import { openWithBackoff } from "./agent-open";
import { AgentItemDoc, AgentUserDoc, type ItemKind, recordScope } from "./agent-state";
import { callerFor } from "./agent-call";
import { itemTools } from "./agent-tools";
import { itemStub } from "./context";
import type { Env } from "./env";

const context = BACKGROUND_CONTEXT;

/** How often a running object's alarm fires, to restart work it lost. */
export const HEARTBEAT_MS = 60_000;
/** Tool rounds one run may take. */
const MAX_TURNS = 20;
/** Transcript page bounds. */
const PAGE = 100;
const MAX_PAGE = 500;

/** Bounded, so a waiting caller can't hold the object forever. */
const SETTLE_TIMEOUT_MS = 30_000;

/** Prompts one user may submit in a minute (all items together); more answer rate_limited. */
export const PROMPTS_PER_MINUTE = 30;

/** What a live socket keeps across hibernation: its user, and per watched item the newest entry it was sent. */
type LiveAttachment = { uid: string; scope: TokenScope; items: Record<string, number | null>; opened?: number };

/** Live sockets one user's object keeps (a tab has one); a new one past this closes the oldest. */
export const MAX_LIVE_SOCKETS = 8;
/** The close code for a socket a newer one replaced: policy violation. */
const CLOSE_REPLACED = 1008;

/** One item a socket watches. `handle` is null until the conversation exists (its first prompt). */
type LiveWatch = {
  item: string;
  after: number | undefined;
  handle: WatchHandle<ViewLike> | null;
  starting: boolean;
  stopped: boolean;
  sent: Sent | null;
  checkedAt: number;
};

export class AgentDO extends DurableObject<Env> implements AgentDORpc {
  #harness!: Harness;
  /** Item conversations being created, so two prompts for a new item make one. */
  #creating = new Map<string, Promise<Conversation>>();
  /** When this instance admitted its recent prompts (ms), for PROMPTS_PER_MINUTE. In memory: a new instance starts afresh. */
  #recent: number[] = [];
  /** Prompts being admitted now, not yet in #recent. */
  #admitting = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      // A fallback before anything can throw: an object whose open or recovery fails is started again
      // (later and later while the open keeps failing: agent-open.ts).
      const fallback = Date.now() + HEARTBEAT_MS;
      const current = await ctx.storage.getAlarm();
      if (current === null || current > fallback) await ctx.storage.setAlarm(fallback);

      const registry = createRegistry();
      registry.install(itemTools(env));
      this.#harness = await openWithBackoff(ctx.storage, async () => Harness.open(
        await openDurableObjectSqliteStorage(ctx.storage, { prefix: "pi_" }),
        {
          models: this.models(),
          registry,
          identity: { attribution: { name: "gunk", url: "https://gunk.work" } },
          settings: this.settings(),
          onWake: (wake) => {
            // A failed alarm write resets the object; it arms again when it next starts.
            void this.#arm(wake).catch(() => ctx.abort("alarm write failed"));
          },
          onReport: (report) => console.error("agent report", report.kind, String(report.error)),
        },
        context,
      ));
      // Armed before resume() runs anything, as for any call that can start work.
      await this.#arm(this.#harness.wake());
      this.#harness.resume();
      await this.#settleAlarm();
    }).then(() => this.rewatchAll()).catch((e) => console.error("agent rewatch failed", String(e)));
  }

  // -------------------------------------------------------------------------
  // Seams the tests override (testing/agent-entry.ts)

  /** How the key is found for every model request, metered against the org key's budget by what this object has spent. */
  protected keys(): AgentKeyResolver {
    return agentKeyResolver(this.env, () => this.spentUsd());
  }

  /** What this user's agent has spent so far, in USD: every conversation's pi.usage. */
  protected async spentUsd(): Promise<number> {
    const usage = await this.#harness.usage(context);
    let total = 0;
    for (const u of [...Object.values(usage.models), ...Object.values(usage.tools)]) total += u.cost.total;
    return total;
  }

  /** The model catalog: Anthropic, keyed by keys() for this object's user. */
  protected models(): Models {
    return anthropicModels(async () => {
      const uid = await this.#uid();
      return uid ? this.keys()(uid) : null;
    });
  }

  /** The model a conversation runs on with `key`. */
  protected model(key: AgentKey | null): ModelRef {
    return modelFor(key);
  }

  protected settings(): HarnessSettings {
    return { retry: { enabled: true, maxRetries: 3 } };
  }

  /** How long a live watch trusts its last access check before checking again on the next commit. */
  protected accessCheckMs(): number {
    return 5_000;
  }

  get harness(): Harness {
    return this.#harness;
  }

  // -------------------------------------------------------------------------
  // The alarm

  override async alarm(): Promise<void> {
    await this.#arm({ ...this.#harness.wake(), active: true });
    this.#harness.resume(); // due sleeps and work a lost instance left
    await this.#settleAlarm();
  }

  /**
   * Re-arms from what the Harness says now. Not in pi-durable's pattern: there
   * the heartbeat armed before a call that turns out to start nothing (an alarm
   * with no work left, a duplicate requestId) stays, since onWake only reports
   * changes, and an idle object is woken every minute for good.
   */
  async #settleAlarm(): Promise<void> {
    await Promise.resolve();
    await this.#arm(this.#harness.wake());
  }

  /** The alarm for `wake`: the earliest sleep, or the heartbeat while work can run. */
  async #arm(wake: Wake): Promise<void> {
    const heartbeat = wake.active ? Date.now() + HEARTBEAT_MS : undefined;
    const at = heartbeat === undefined || wake.at === undefined ? (heartbeat ?? wake.at) : Math.min(heartbeat, wake.at);
    if (at === undefined) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  // -------------------------------------------------------------------------
  // AgentDORpc

  async prompt(input: AgentPromptInput): Promise<RpcResult<AgentPromptResult>> {
    return this.#guard(input.uid, async () => {
      // Counted once admitted (below); prompts still being admitted hold a place meanwhile.
      const now = Date.now();
      this.#recent = this.#recent.filter((t) => t > now - 60_000);
      if (this.#recent.length + this.#admitting >= PROMPTS_PER_MINUTE) {
        return err("rate_limited", `at most ${PROMPTS_PER_MINUTE} prompts a minute`, { reason: AGENT_REFUSAL.rate });
      }
      this.#admitting++;
      try {
        return await this.#admit(input);
      } finally {
        this.#admitting--;
      }
    });
  }

  /**
   * Admits a prompt: refusals (no key, no access) and a retried requestId aren't counted against
   * PROMPTS_PER_MINUTE, only new submissions. The key (and so the org key's budget) is checked
   * here and again at every model request; a request already under way when the budget runs out
   * finishes, so each conversation can go past it by at most that one request.
   */
  async #admit(input: AgentPromptInput): Promise<RpcResult<AgentPromptResult>> {
    const key = await this.keys()(input.uid);
    if (!key) return err("forbidden", "no model key is set for you or your organization", { reason: AGENT_NO_KEY });
    // The item, as the user sees it now: any role may ask; the tools need write to change it.
    const caller = await callerFor(this.env, input.uid, input.scope);
    const r = await itemStub(this.env, input.itemId).getItem(caller, { body: false, data: false });
    if (!r.ok) return this.#lost(input.itemId, r);
    const item = { itemId: input.itemId, title: r.value.meta.title, kind: (r.value.meta.hasIndexHtml ? "app" : "document") as ItemKind };

    const conversation = await this.#conversationFor(input.uid, item.itemId, key);
    // Arm before admitting work: an object that dies after the commit is still woken.
    await this.#arm({ ...this.#harness.wake(), active: true });
    const model = this.model(key);
    const submission = await this.#harness.commit(async (tx) => {
      const id = await conversation.admit(tx, {
        type: "input",
        content: input.content,
        ...(input.requestId ? { requestId: input.requestId } : {}),
      });
      const doc = await tx.doc(AgentItemDoc, conversation.id);
      doc.title = item.title;
      doc.kind = item.kind;
      if (redactsErrors(key.baseUrl)) doc.redactErrors = true;
      // A requestId seen before answers with its submission: its scope is recorded already.
      const fresh = !(String(id) in doc.scopes);
      recordScope(doc.scopes, id, input.scope);
      // A key's model changed since: the next request uses it.
      const agent = await tx.doc(AgentDoc, conversation.id);
      if (agent.model?.provider !== model.provider || agent.model?.modelId !== model.modelId) await configure(tx, conversation.id, { model });
      return { id, fresh };
    }, context);
    if (submission.fresh) this.#recent.push(Date.now());
    await this.#settleAlarm();
    return ok({ conversationId: conversation.id, submissionId: submission.id });
  }

  async transcript(uid: string, itemId: string, page: { limit?: number; before?: number } = {}): Promise<RpcResult<AgentTranscript>> {
    return this.#guard(uid, async () => {
      const r = await this.canRead(uid, itemId);
      if (!r.ok) return this.#lost(itemId, r);
      const conversation = await this.#existing(itemId);
      if (!conversation) return ok({ itemId, busy: false, entries: [], before: null, runFailure: null });
      const limit = Math.min(Math.max(1, Math.floor(page.limit ?? PAGE)), MAX_PAGE);
      const query = page.before !== undefined ? { order: "descending" as const, maxEntryId: (page.before - 1) as EntryId } : { order: "descending" as const };
      const entries = await conversation.entries(query, limit, undefined, context);
      const live = await this.#harness.snapshot(LiveDoc, conversation.id, context);
      const redact = await this.#redacts(conversation.id);
      const items = entries.items.map((e) => flatten(e, redact)).reverse();
      const oldest = items[0]?.id;
      return ok({
        itemId,
        busy: live?.run !== undefined,
        entries: items,
        before: entries.items.length === limit && oldest !== undefined ? oldest : null,
        runFailure: live?.runFailure ? runFailure(live.runFailure.reason, live.runFailure.detail, redact) : null,
      });
    });
  }

  async abort(uid: string, itemId: string): Promise<RpcResult<{ withdrawn: number }>> {
    return this.#guard(uid, async () => {
      const conversation = await this.#existing(itemId);
      if (!conversation) return ok({ withdrawn: 0 });
      await this.#arm({ ...this.#harness.wake(), active: true });
      const r = await conversation.abort(context);
      await this.#settleAlarm();
      return ok({ withdrawn: r.withdrawn.length });
    });
  }

  /** SEAM (Doc agent lane, PLAN-AGENT §4): parked tools aren't in v1. */
  async signal(input: AgentSignalInput): Promise<RpcResult<AgentSignalResult>> {
    return this.#guard(input.uid, async () => err("not_implemented", "parked tools are not implemented yet"));
  }

  /**
   * GET /api/agent/ws (PLAN-AGENT §2; the protocol is shared/agent-live.ts): a hibernatable socket that
   * watches item conversations. The Worker authenticated the user; each watch checks the item access.
   */
  override async fetch(request: Request): Promise<Response> {
    const who = getAgentFetchContext(request);
    if (!who || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return errorResponse("bad_request", "expected a WebSocket upgrade");
    this.#ownUser(who.uid);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ uid: who.uid, scope: who.scope, items: {}, opened: Date.now() } satisfies LiveAttachment);
    await this.#closeOldest();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Past MAX_LIVE_SOCKETS, closes the oldest sockets, so one user can't hold watches without bound. */
  async #closeOldest(): Promise<void> {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length <= MAX_LIVE_SOCKETS) return;
    const opened = (ws: WebSocket) => (ws.deserializeAttachment() as LiveAttachment | null)?.opened ?? 0;
    const oldest = sockets.sort((a, b) => opened(a) - opened(b)).slice(0, sockets.length - MAX_LIVE_SOCKETS);
    for (const ws of oldest) {
      await this.#drop(ws);
      try {
        ws.close(CLOSE_REPLACED, `at most ${MAX_LIVE_SOCKETS} live sockets`);
      } catch {
        try {
          ws.close(1000, "replaced"); // a runtime that refuses 1008 from a server socket (celld takes 1000 and 3000-4999)
        } catch {
          // already closed
        }
      }
    }
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const m = parseAgentLiveMessage(raw);
    if (!m) return send(ws, { type: "error", code: "bad_request", message: "expected { type: \"watch\" | \"unwatch\", item, after? }" });
    if (m.type === "unwatch") return this.#unwatch(ws, m.item);
    const watches = this.#watchesOf(ws);
    if (!watches.has(m.item) && watches.size >= AGENT_MAX_WATCHES) {
      return send(ws, { type: "error", item: m.item, code: "too_large", message: `a socket watches at most ${AGENT_MAX_WATCHES} items` });
    }
    await this.#watch(ws, m.item, m.after);
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.#drop(ws);
    try {
      // Complete the close handshake; celld refuses protocol codes other than 1000 from a server socket.
      ws.close(code >= 3000 && code <= 4999 ? code : 1000, reason);
    } catch {
      // already closed
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.#drop(ws);
  }

  /** Waits (bounded) for a submission to settle. For tests and the runtime check. */
  async settled(submissionId: number, timeoutMs = SETTLE_TIMEOUT_MS): Promise<{ status: string; reason?: string } | null> {
    const submission = await this.#harness.submission(submissionId as SubmissionId, context);
    if (!submission) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)));
    const settled = await Promise.race([submission.wait(context), timeout]).finally(() => clearTimeout(timer));
    if (!settled) return null;
    return settled.status === "done" ? { status: "done" } : { status: settled.status, reason: settled.reason };
  }

  // -------------------------------------------------------------------------

  /** Refuses another user's call, and turns GunkErrors (a disabled user) into results. */
  #ownUser(uid: string): void {
    if (this.ctx.id.toString() !== this.env.AGENTS.idFromName(uid).toString()) {
      // A Worker bug, never a client error: the object is addressed by its user.
      throw new Error("AgentDO called for another user");
    }
  }

  async #guard<T>(uid: string, fn: () => Promise<RpcResult<T>>): Promise<RpcResult<T>> {
    this.#ownUser(uid);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof GunkError) return err(e.code, e.message, e.details);
      throw e;
    }
  }

  /** Whether `uid` may read the item now. Protected for the tests. */
  protected async canRead(uid: string, itemId: string): Promise<RpcResult<unknown>> {
    // ro is enough to read; the transcript holds what the tools read from the item.
    return itemStub(this.env, itemId).getMeta(await callerFor(this.env, uid, "ro"));
  }

  /**
   * An access check failed: when the item is deleted or expired (gone), or no longer the user's
   * to read (not_found), its conversation is dropped first (#forget). Returns `r`.
   */
  async #lost<T>(itemId: string, r: Extract<RpcResult<T>, { ok: false }>): Promise<typeof r> {
    if (r.error.code === "gone" || r.error.code === "not_found") await this.#forget(itemId);
    return r;
  }

  /**
   * Drops the item's conversation: its run stops, and nothing reaches it again (a later prompt
   * on the item, once the user may read it again, starts a new one). pi-durable 1.11 can't
   * delete a conversation, and a reset only changes what the model sees, so its entries, with
   * the copies of the item they hold, stay in this object's storage, unreachable, until a sweep
   * deletes them; its usage stays in the budget (spentUsd()).
   */
  async #forget(itemId: string): Promise<void> {
    const id = (await this.#harness.snapshot(AgentUserDoc, context))?.items[itemId];
    if (id === undefined) return;
    const conversationId = Number(id) as ConversationId;
    await this.#harness.commit(async (tx) => {
      const user = await tx.doc(AgentUserDoc);
      if (user.items[itemId] === id) delete user.items[itemId];
      const doc = await tx.doc(AgentItemDoc, conversationId);
      doc.title = "";
      doc.scopes = {};
    }, context);
    const conversation = await this.#harness.conversation(conversationId, context);
    if (!conversation) return;
    await this.#arm({ ...this.#harness.wake(), active: true });
    await conversation.abort(context);
    await this.#settleAlarm();
  }

  /** Whether clients see this conversation's model errors cut to their status (AgentItemState.redactErrors). */
  async #redacts(id: ConversationId): Promise<boolean> {
    return (await this.#harness.snapshot(AgentItemDoc, id, context))?.redactErrors === true;
  }

  async #uid(): Promise<string | null> {
    return (await this.#harness.snapshot(AgentUserDoc, context))?.uid ?? null;
  }

  async #existing(itemId: string): Promise<Conversation | undefined> {
    const id = (await this.#harness.snapshot(AgentUserDoc, context))?.items[itemId];
    return id === undefined ? undefined : this.#harness.conversation(Number(id) as ConversationId, context);
  }

  /** The item's conversation, created on its first prompt. */
  async #conversationFor(uid: string, itemId: string, key: AgentKey): Promise<Conversation> {
    const found = await this.#existing(itemId);
    if (found) return found;
    let creating = this.#creating.get(itemId);
    if (!creating) {
      creating = this.#harness
        .createConversation(
          {
            ownership: { kind: "ownerless" },
            agent: { model: this.model(key), maxTurns: MAX_TURNS },
            init: async (tx, id) => {
              const user = await tx.doc(AgentUserDoc);
              user.uid = uid;
              user.items[itemId] = String(id);
              (await tx.doc(AgentItemDoc, id)).itemId = itemId;
            },
          },
          context,
        )
        .finally(() => this.#creating.delete(itemId));
      void creating.then((c) => this.#startPending(itemId, c), () => {});
      this.#creating.set(itemId, creating);
    }
    return creating;
  }

  // -------------------------------------------------------------------------
  // The live socket's watches. In memory: a hibernated object loses them, and
  // rewatchAll() makes them again from the sockets' attachments when it wakes.

  #live = new Map<WebSocket, Map<string, LiveWatch>>();
  #key: ReturnType<typeof signingKey> | undefined;

  #watchesOf(ws: WebSocket): Map<string, LiveWatch> {
    let m = this.#live.get(ws);
    if (!m) this.#live.set(ws, (m = new Map()));
    return m;
  }

  /** Makes the watches again from the sockets' attachments, when the object wakes. Protected for the tests. */
  protected async rewatchAll(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as LiveAttachment | null;
      for (const [item, sent] of Object.entries(att?.items ?? {})) {
        await this.#watch(ws, item, sent ?? undefined).catch((e) => console.error("agent rewatch failed", String(e)));
      }
    }
  }

  /**
   * Watches `item` on `ws`, replacing any watch of it there. Calls for one item on one socket
   * can overlap (a client's watch while the wake's rewatchAll() runs, or a quick unwatch): only
   * the newest call counts, and the swap is synchronous, so a socket never has two watches of an
   * item (which would send each entry and each streamed append twice).
   */
  async #watch(ws: WebSocket, item: string, after: number | undefined): Promise<void> {
    const turn = this.#nextTurn(ws, item);
    const att = ws.deserializeAttachment() as LiveAttachment;
    const allowed = await this.#access(att.uid, item);
    if (!this.#isTurn(ws, item, turn)) return; // a newer watch or unwatch of it came meanwhile
    if (allowed !== "ok") return this.#refuse(ws, item, allowed);
    this.#stopWatch(ws, item);
    const w: LiveWatch = { item, after, handle: null, starting: false, stopped: false, sent: null, checkedAt: Date.now() };
    this.#watchesOf(ws).set(item, w);
    this.#remember(ws, item, after ?? null);
    const conversation = await this.#existing(item);
    if (w.stopped) return;
    if (conversation) return this.#start(ws, w, conversation);
    // None yet: an empty view now, so the client knows; the watch starts with the item's first prompt (#startPending).
    send(ws, { type: "view", item, entries: [], before: null, live: IDLE, text: null });
  }

  /** Watch and unwatch calls per socket and item, so an older one still in flight gives way. */
  #turns = new Map<WebSocket, Map<string, number>>();

  #nextTurn(ws: WebSocket, item: string): number {
    let m = this.#turns.get(ws);
    if (!m) this.#turns.set(ws, (m = new Map()));
    const turn = (m.get(item) ?? 0) + 1;
    m.set(item, turn);
    return turn;
  }

  #isTurn(ws: WebSocket, item: string, turn: number): boolean {
    return this.#turns.get(ws)?.get(item) === turn;
  }

  /** Stops `item`'s watch on `ws`, if any, at once: it sends nothing more. */
  #stopWatch(ws: WebSocket, item: string): void {
    const watches = this.#live.get(ws);
    const w = watches?.get(item);
    if (!w) return;
    w.stopped = true;
    watches!.delete(item);
    void w.handle?.stop().catch((e) => console.error("agent unwatch failed", String(e)));
  }

  async #start(ws: WebSocket, w: LiveWatch, conversation: Conversation): Promise<void> {
    if (w.starting || w.handle || w.stopped) return;
    w.starting = true;
    const window = w.after !== undefined ? { from: (w.after + 1) as EntryId } : undefined;
    const handle = (await conversation.watch(context, window)) as unknown as WatchHandle<ViewLike>;
    w.starting = false;
    if (w.stopped) return void (await handle.stop());
    w.handle = handle;
    const first = firstMessage(w.item, handle.value, w.after, await this.#redacts(conversation.id));
    if (w.stopped) return void (await handle.stop());
    w.sent = first.sent;
    send(ws, first.msg);
    this.#remember(ws, w.item, first.sent.entry || null);
    handle.start(async (call) => {
      if (call.kind !== "value" || w.stopped || !w.sent) return;
      if (!(await this.#recheck(ws, w))) return;
      const redact = await this.#redacts(conversation.id);
      const next = w.stopped ? null : nextMessage(w.item, call.value, w.sent, redact);
      if (!next) return;
      w.sent = next.sent;
      send(ws, next.msg);
      this.#remember(ws, w.item, next.sent.entry || null);
    });
  }

  #startPending(item: string, conversation: Conversation): void {
    for (const [ws, watches] of this.#live) {
      const w = watches.get(item);
      if (w && !w.handle) void this.#start(ws, w, conversation).catch((e) => console.error("agent watch failed", String(e)));
    }
  }

  #unwatch(ws: WebSocket, item: string): void {
    this.#nextTurn(ws, item); // a watch of it still in flight gives way
    this.#stopWatch(ws, item);
    this.#remember(ws, item, undefined);
  }

  async #drop(ws: WebSocket): Promise<void> {
    const watches = this.#live.get(ws);
    this.#live.delete(ws);
    this.#turns.delete(ws);
    for (const w of watches?.values() ?? []) {
      w.stopped = true;
      await w.handle?.stop();
    }
  }

  /** Records the newest entry `ws` has of `item` (undefined: not watched), for rewatchAll. */
  #remember(ws: WebSocket, item: string, entry: number | null | undefined): void {
    try {
      const att = ws.deserializeAttachment() as LiveAttachment;
      if (entry === undefined) delete att.items[item];
      else att.items[item] = entry;
      ws.serializeAttachment(att);
    } catch {
      // closed
    }
  }

  /** Whether the user may still read `item`: "user" when they're disabled or gone. */
  async #access(uid: string, item: string): Promise<"ok" | "item" | "user"> {
    // An ID from the client: checked by its tag before any Durable Object is addressed (D7).
    this.#key ??= signingKey(this.env.SIGNING_KEY);
    if (!(await verifyId(await this.#key, item))) return "item";
    try {
      const r = await this.canRead(uid, item);
      if (r.ok) return "ok";
      await this.#lost(item, r);
      return "item";
    } catch (e) {
      if (e instanceof GunkError && e.code === "unauthorized") return "user";
      throw e;
    }
  }

  /** Checks access again before a commit goes out, at most every accessCheckMs(). */
  async #recheck(ws: WebSocket, w: LiveWatch): Promise<boolean> {
    if (Date.now() - w.checkedAt < this.accessCheckMs()) return true;
    const att = ws.deserializeAttachment() as LiveAttachment;
    const allowed = await this.#access(att.uid, w.item);
    w.checkedAt = Date.now();
    if (allowed === "ok") return true;
    await this.#refuse(ws, w.item, allowed);
    return false;
  }

  async #refuse(ws: WebSocket, item: string, why: "item" | "user"): Promise<void> {
    if (why === "user") {
      await this.#drop(ws);
      try {
        ws.close(AGENT_CLOSE.unauthorized, "the user is disabled or no longer exists");
      } catch {
        // already closed
      }
      return;
    }
    this.#unwatch(ws, item);
    send(ws, { type: "error", item, code: "not_found", message: "no such item" });
  }
}

const IDLE = { busy: false, tools: [], retry: null, runFailure: null, queued: [] } as const satisfies AgentLiveState;

function send(ws: WebSocket, msg: AgentLiveServerMessage): void {
  const json = JSON.stringify(msg);
  try {
    ws.send(json);
  } catch (e) {
    // Closed meanwhile; otherwise say so, as a drawer that missed this waits for it.
    if (ws.readyState === WebSocket.OPEN) console.error("agent live send failed", json.length, String(e));
  }
}
