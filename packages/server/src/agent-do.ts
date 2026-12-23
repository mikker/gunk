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
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import {
  AGENT_REFUSAL,
  type AgentDORpc,
  type AgentEntry,
  type AgentKey,
  type AgentPromptInput,
  type AgentPromptResult,
  type AgentSignalInput,
  type AgentSignalResult,
  type AgentTranscript,
  err,
  errorResponse,
  GunkError,
  type Json,
  ok,
  type RpcResult,
} from "@gunk/shared";
import { AGENT_BUDGET, AGENT_NO_KEY, type AgentKeyResolver, agentKeyResolver } from "./agent-keys";
import { anthropicModels, modelFor } from "./agent-model";
import { AgentItemDoc, AgentUserDoc, type ItemKind, recordScope } from "./agent-state";
import { callerFor, itemTools } from "./agent-tools";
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

export class AgentDO extends DurableObject<Env> implements AgentDORpc {
  #harness!: Harness;
  /** Item conversations being created, so two prompts for a new item make one. */
  #creating = new Map<string, Promise<Conversation>>();
  /** When this instance admitted its recent prompts (ms), for PROMPTS_PER_MINUTE. In memory: a new instance starts afresh. */
  #recent: number[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      // A fallback before anything can throw: an object whose open or recovery fails is started again.
      const fallback = Date.now() + HEARTBEAT_MS;
      const current = await ctx.storage.getAlarm();
      if (current === null || current > fallback) await ctx.storage.setAlarm(fallback);

      const registry = createRegistry();
      registry.install(itemTools(env));
      this.#harness = await Harness.open(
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
      );
      // Armed before resume() runs anything, as for any call that can start work.
      await this.#arm(this.#harness.wake());
      this.#harness.resume();
      await this.#settleAlarm();
    });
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
      const now = Date.now();
      this.#recent = this.#recent.filter((t) => t > now - 60_000);
      if (this.#recent.length >= PROMPTS_PER_MINUTE) {
        return err("rate_limited", `at most ${PROMPTS_PER_MINUTE} prompts a minute`, { reason: AGENT_REFUSAL.rate });
      }
      this.#recent.push(now);
      const key = await this.keys()(input.uid);
      if (!key) return err("forbidden", "no model key is set for you or your organization", { reason: AGENT_NO_KEY });
      // The item, as the user sees it now: any role may ask; the tools need write to change it.
      const caller = await callerFor(this.env, input.uid, input.scope);
      const r = await itemStub(this.env, input.itemId).getItem(caller, { body: false, data: false });
      if (!r.ok) return r;
      const item = { itemId: input.itemId, title: r.value.meta.title, kind: (r.value.meta.hasIndexHtml ? "app" : "document") as ItemKind };

      const conversation = await this.#conversationFor(input.uid, item.itemId, key);
      // Arm before admitting work: an object that dies after the commit is still woken.
      await this.#arm({ ...this.#harness.wake(), active: true });
      const model = this.model(key);
      const submissionId = await this.#harness.commit(async (tx) => {
        const id = await conversation.admit(tx, {
          type: "input",
          content: input.content,
          ...(input.requestId ? { requestId: input.requestId } : {}),
        });
        const doc = await tx.doc(AgentItemDoc, conversation.id);
        doc.title = item.title;
        doc.kind = item.kind;
        recordScope(doc.scopes, id, input.scope);
        // A key's model changed since: the next request uses it.
        const agent = await tx.doc(AgentDoc, conversation.id);
        if (agent.model?.provider !== model.provider || agent.model?.modelId !== model.modelId) await configure(tx, conversation.id, { model });
        return id;
      }, context);
      await this.#settleAlarm();
      return ok({ conversationId: conversation.id, submissionId });
    });
  }

  async transcript(uid: string, itemId: string, page: { limit?: number; before?: number } = {}): Promise<RpcResult<AgentTranscript>> {
    return this.#guard(uid, async () => {
      const r = await this.#canRead(uid, itemId);
      if (!r.ok) return r;
      const conversation = await this.#existing(itemId);
      if (!conversation) return ok({ itemId, busy: false, entries: [], before: null, runFailure: null });
      const limit = Math.min(Math.max(1, Math.floor(page.limit ?? PAGE)), MAX_PAGE);
      const query = page.before !== undefined ? { order: "descending" as const, maxEntryId: (page.before - 1) as EntryId } : { order: "descending" as const };
      const entries = await conversation.entries(query, limit, undefined, context);
      const live = await this.#harness.snapshot(LiveDoc, conversation.id, context);
      const items = entries.items.map(flatten).reverse();
      const oldest = items[0]?.id;
      return ok({
        itemId,
        busy: live?.run !== undefined,
        entries: items,
        before: entries.items.length === limit && oldest !== undefined ? oldest : null,
        runFailure: live?.runFailure ? runFailure(live.runFailure.reason, live.runFailure.detail) : null,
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

  /** SEAM (Doc agent lane, PLAN-AGENT §2): the live socket, `/api/agent/ws` (getAgentFetchContext). */
  override async fetch(_request: Request): Promise<Response> {
    return errorResponse("not_implemented", "the agent's live socket is not implemented yet");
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
  async #guard<T>(uid: string, fn: () => Promise<RpcResult<T>>): Promise<RpcResult<T>> {
    if (this.ctx.id.toString() !== this.env.AGENTS.idFromName(uid).toString()) {
      // A Worker bug, never a client error: the object is addressed by its user.
      throw new Error("AgentDO called for another user");
    }
    try {
      return await fn();
    } catch (e) {
      if (e instanceof GunkError) return err(e.code, e.message, e.details);
      throw e;
    }
  }

  async #canRead(uid: string, itemId: string): Promise<RpcResult<unknown>> {
    // ro is enough to read; the transcript holds what the tools read from the item.
    return itemStub(this.env, itemId).getMeta(await callerFor(this.env, uid, "ro"));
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
      this.#creating.set(itemId, creating);
    }
    return creating;
  }
}

/** Why a run failed, for clients: a model error from a missing key reads as `agent_no_key`. */
function runFailure(reason: string, detail: string | undefined): AgentTranscript["runFailure"] {
  if (reason === "model_error" && detail?.includes(AGENT_NO_KEY)) return { reason: AGENT_NO_KEY, detail };
  if (reason === "model_error" && detail?.includes(AGENT_BUDGET)) return { reason: AGENT_BUDGET, detail };
  return detail ? { reason, detail } : { reason };
}

/** A transcript entry, flattened for clients (AgentEntry). */
function flatten(e: EntryRecord): AgentEntry {
  const m = e.model?.[0];
  const out: AgentEntry = { id: e.id, kind: e.kind };
  if (!m) return out;
  out.role = m.role;
  out.content = m.content as unknown as Json;
  if ("timestamp" in m && typeof m.timestamp === "number") out.timestamp = m.timestamp;
  if (m.role === "toolResult") {
    out.toolName = m.toolName;
    out.toolCallId = m.toolCallId;
    if (m.isError) out.isError = true;
    if (m.details !== undefined) out.details = m.details as Json;
  }
  if (m.role === "assistant" && m.errorMessage) out.error = m.errorMessage;
  return out;
}
