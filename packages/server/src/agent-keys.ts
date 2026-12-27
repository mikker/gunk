// The agent's model key, resolved for every model request (PLAN-AGENT §1): the
// user's own, else the org's, else the run fails with `agent_no_key`. IndexDO
// owns the store and the encryption (agent-key-store.ts, agent-secrets.ts);
// this module is the one seam AgentDO reads keys through.

import { AGENT_REFUSAL, type AgentKey } from "@gunk/shared";
import { indexStub } from "./context";
import type { Env } from "./env";

/** The machine-readable reason a prompt or a run fails without a key. */
export const AGENT_NO_KEY = AGENT_REFUSAL.noKey;

/** Resolves the key `uid`'s agent runs with now; null = no usable key. */
export type AgentKeyResolver = (uid: string) => Promise<AgentKey | null>;

/** IndexDO's answer: the user's key, then the org's. */
export function agentKeyResolver(env: Env): AgentKeyResolver {
  return (uid) => indexStub(env).agentKey(uid);
}

/** What a model request fails with when no key resolves; the run ends `model_error` with this message. */
export class AgentNoKeyError extends Error {
  override readonly name = "AgentNoKeyError";
  readonly code = AGENT_NO_KEY;
  constructor() {
    super(`${AGENT_NO_KEY}: no model key is set for you or your organization`);
  }
}
