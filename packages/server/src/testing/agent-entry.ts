// Worker entry for the agent tests (agent.workers.test.ts): the real Worker,
// ItemDO and IndexDO, and AgentDO with pi-ai's faux provider in place of
// Anthropic. The faux model follows a script kept in the object's storage, so
// an instance that replaces an evicted one continues it. A test key stands in
// for the key store unless a test takes it away (noKey) or asks for the real
// store (useRealKeys).

import { type FauxResponseStep, createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import type { HarnessSettings, JsonObject, ModelRef } from "@earendil-works/pi-durable";
import type { AgentKey } from "@gunk/shared";
import { AgentDO as RealAgentDO } from "../agent-do";
import { type AgentKeyResolver, AgentNoKeyError } from "../agent-keys";
import type { Env } from "../env";
import { handle } from "../router";

export { IndexDO } from "../index-do";
export { ItemDO } from "../item-do";

/**
 * One scripted model response: a text answer, a tool call, a request that
 * hangs until aborted, or one that waits for release() and then answers.
 */
export type Answer = { text: string } | { tool: string; args: JsonObject };
export type Step = Answer | "hang" | { gate: Answer } | { error: string };
type Script = { steps: Step[]; next: number };

const TEST_KEY: AgentKey = { source: "org", provider: "anthropic", apiKey: "sk-test", baseUrl: null, model: null };

export class AgentDO extends RealAgentDO {
  /** Resolves when this instance's model request starts and hangs. */
  readonly hanging = Promise.withResolvers<void>();
  /** Resolves when a gated request is waiting; release() lets it answer. */
  readonly gated = Promise.withResolvers<void>();
  readonly #gate = Promise.withResolvers<void>();
  /** Model requests this instance made, each its whole context (system prompt, messages, tools) as JSON. */
  readonly requests: string[] = [];

  protected override keys(): AgentKeyResolver {
    // realKeys: the real resolver (IndexDO's key store, metered by spentUsd()).
    const real = super.keys();
    return async (uid) => {
      if (await this.ctx.storage.get<boolean>("realKeys")) return real(uid);
      if (await this.ctx.storage.get<boolean>("noKey")) return null;
      return { ...TEST_KEY, baseUrl: (await this.ctx.storage.get<string>("baseUrl")) ?? null };
    };
  }

  /** setSpent() stands in for pi.usage, which the faux model leaves at zero. */
  protected override async spentUsd(): Promise<number> {
    return (await this.ctx.storage.get<number>("spent")) ?? super.spentUsd();
  }

  async useRealKeys(on: boolean): Promise<void> {
    await this.ctx.storage.put("realKeys", on);
  }

  async setSpent(usd: number): Promise<void> {
    await this.ctx.storage.put("spent", usd);
  }

  protected override models(): Models {
    const faux = fauxProvider();
    faux.setResponses(Array.from({ length: 64 }, () => this.#step()));
    const models = createModels();
    models.setProvider(faux.provider);
    return models;
  }

  protected override model(): ModelRef {
    return { provider: "faux", modelId: "faux-1" };
  }

  protected override accessCheckMs(): number {
    return 0; // every commit checks, so a test sees revoked access at once
  }

  protected override settings(): HarnessSettings {
    // An eviction during a request is a failed attempt; its retry need not wait here.
    return { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } };
  }

  async script(steps: Step[]): Promise<void> {
    await this.ctx.storage.put("script", { steps, next: 0 } satisfies Script);
  }

  #held: { count: number; waiting: (() => void)[] } | null = null;

  /** Holds the next `count` access checks until all of them are waiting, then lets them go together. */
  holdReads(count: number): void {
    this.#held = { count, waiting: [] };
  }

  protected override async canRead(uid: string, itemId: string) {
    const r = await super.canRead(uid, itemId);
    const held = this.#held;
    if (held) {
      await new Promise<void>((resolve) => {
        held.waiting.push(resolve);
        if (held.waiting.length === held.count) {
          this.#held = null;
          for (const go of held.waiting) go();
        }
      });
    }
    return r;
  }

  /** What the object does on waking: make the watches again from the sockets' attachments. */
  rewatch(): Promise<void> {
    return this.rewatchAll();
  }

  release(): void {
    this.#gate.resolve();
  }

  /** The test key's base URL (null: Anthropic's API). */
  async setBaseUrl(url: string | null): Promise<void> {
    await this.ctx.storage.put("baseUrl", url);
  }

  async setNoKey(noKey: boolean): Promise<void> {
    await this.ctx.storage.put("noKey", noKey);
  }

  #step(): FauxResponseStep {
    return async (request, options) => {
      this.requests.push(JSON.stringify(request));
      const script = (await this.ctx.storage.get<Script>("script")) ?? { steps: [], next: 0 };
      let step = script.steps[script.next] ?? { text: "unscripted" };
      await this.ctx.storage.put("script", { ...script, next: script.next + 1 });
      if (typeof step === "object" && "gate" in step) {
        this.gated.resolve();
        await this.#gate.promise;
        step = step.gate;
      }
      // As anthropicModels does when the key is gone by the time of a request (agent-model.test.ts).
      if (await this.ctx.storage.get<boolean>("noKey")) throw new AgentNoKeyError();
      if (step === "hang") {
        this.hanging.resolve();
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new DOMException("request interrupted", "AbortError"));
          if (options?.signal?.aborted) abort();
          else options?.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      if ("error" in step) throw new Error(step.error);
      if ("tool" in step) return fauxAssistantMessage(fauxToolCall(step.tool, step.args), { stopReason: "toolUse" });
      return fauxAssistantMessage(step.text);
    };
  }
}

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
