// The agent's model key, resolved for every model request (PLAN-AGENT §1): the
// user's own, else the org's (while orgKeyForAll, and within the user's
// monthly budget on it), else the run fails with `agent_no_key`. IndexDO owns
// the store and the encryption (agent-key-store.ts, agent-secrets.ts); this
// module is the one seam AgentDO reads keys through.

import { AGENT_REFUSAL, type AgentBudget, type AgentKey, GunkError } from "@gunk/shared";
import { indexStub } from "./context";
import type { Env } from "./env";

/** The machine-readable reason a prompt or a run fails without a key. */
export const AGENT_NO_KEY = AGENT_REFUSAL.noKey;
/** The reason when the user's monthly budget on the org key is spent. */
export const AGENT_BUDGET = AGENT_REFUSAL.budget;

/** Resolves the key `uid`'s agent runs with now; null = no usable key. Throws AgentBudgetError over budget. */
export type AgentKeyResolver = (uid: string) => Promise<AgentKey | null>;

/**
 * IndexDO's answer: the user's key, then the org's. `spentUsd` is what the
 * user's AgentDO has spent so far (pi.usage); with it, each call is metered
 * against the org key's monthly budget, and one over it throws AgentBudgetError.
 */
export function agentKeyResolver(env: Env, spentUsd?: () => Promise<number>): AgentKeyResolver {
  return async (uid) => {
    const index = indexStub(env);
    if (!spentUsd) return index.agentKey(uid);
    const r = await index.meteredAgentKey(uid, await spentUsd());
    if (r.overBudget) throw new AgentBudgetError(r.overBudget);
    return r.key;
  };
}

/** What a model request fails with when no key resolves; the run ends `model_error` with this message. */
export class AgentNoKeyError extends Error {
  override readonly name = "AgentNoKeyError";
  readonly code = AGENT_NO_KEY;
  constructor() {
    super(`${AGENT_NO_KEY}: no model key is set for you or your organization`);
  }
}

/**
 * The user's monthly budget on the org key is spent. A GunkError, so a prompt
 * answers 403 with details.reason "agent_budget"; a run already going ends
 * `model_error` with this message.
 */
export class AgentBudgetError extends GunkError {
  constructor(budget: AgentBudget) {
    super(
      "forbidden",
      `${AGENT_BUDGET}: you've used $${budget.spentUsd.toFixed(2)} of your $${budget.limitUsd.toFixed(2)} monthly budget on your organization's key`,
      { reason: AGENT_BUDGET, ...budget },
    );
  }
}
