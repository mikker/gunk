// The agent's model key, resolved for every model request (PLAN-AGENT §1): the
// user's own, else the org's, else the run fails with `agent_no_key`. IndexDO
// owns the store (IndexDORpc.agentKey); this module is the one seam AgentDO
// reads keys through.
//
// TEMPORARY, until the Keys lane lands the store: when IndexDO has no key,
// ANTHROPIC_API_KEY (and ANTHROPIC_BASE_URL) from the environment act as the
// org key, so the agent can run against a test key. The Keys lane deletes
// `envFallback` and the AgentEnv vars below.

import type { AgentKey } from "@gunk/shared";
import { indexStub } from "./context";
import type { Env } from "./env";

/** The machine-readable reason a prompt or a run fails without a key. */
export const AGENT_NO_KEY = "agent_no_key";

/** Resolves the key `uid`'s agent runs with now; null = no usable key. */
export type AgentKeyResolver = (uid: string) => Promise<AgentKey | null>;

/** TEMPORARY vars, outside the frozen env.ts: the Keys lane removes them. */
export type AgentEnv = Env & {
  /** Optional. Acts as the org's Anthropic key while IndexDO stores none. */
  ANTHROPIC_API_KEY?: string;
  /** Optional. Another Messages API endpoint for it (a proxy, or a fake in tests). */
  ANTHROPIC_BASE_URL?: string;
};

/** IndexDO's answer (user key, then org key), else the environment's key. */
export function agentKeyResolver(env: AgentEnv): AgentKeyResolver {
  return async (uid) => (await indexStub(env).agentKey(uid)) ?? envFallback(env);
}

function envFallback(env: AgentEnv): AgentKey | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  return { source: "org", provider: "anthropic", apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL || null, model: null };
}

/** What a model request fails with when no key resolves; the run ends `model_error` with this message. */
export class AgentNoKeyError extends Error {
  override readonly name = "AgentNoKeyError";
  readonly code = AGENT_NO_KEY;
  constructor() {
    super(`${AGENT_NO_KEY}: no model key is set for you or your organization`);
  }
}
