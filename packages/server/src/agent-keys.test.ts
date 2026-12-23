import { expect, test } from "bun:test";
import type { AgentKey } from "@gunk/shared";
import { AgentBudgetError, agentKeyResolver } from "./agent-keys";
import type { Env } from "./env";

type Metered = { key: AgentKey | null; overBudget: { month: string; limitUsd: number; spentUsd: number } | null };

/** An env whose IndexDO answers with `stored`, recording what it was asked. */
function envWith(stored: AgentKey | null, metered?: Metered) {
  const calls: unknown[][] = [];
  const index = {
    agentKey: async (uid: string) => (calls.push(["agentKey", uid]), stored),
    meteredAgentKey: async (uid: string, total: number) => (calls.push(["meteredAgentKey", uid, total]), metered ?? { key: stored, overBudget: null }),
  };
  const env = { INDEX: { idFromName: () => "index", get: () => index } } as unknown as Env;
  return { env, calls };
}

const userKey: AgentKey = { source: "user", provider: "anthropic", apiKey: "sk-user", baseUrl: null, model: "claude-x" };

test("IndexDO's key (the user's, else the org's), or null", async () => {
  expect(await agentKeyResolver(envWith(userKey).env)("usr_1")).toEqual(userKey);
  expect(await agentKeyResolver(envWith(null).env)("usr_1")).toBeNull();
});

test("with a spend, each call is metered", async () => {
  const { env, calls } = envWith(userKey);
  expect(await agentKeyResolver(env, async () => 1.25)("usr_1")).toEqual(userKey);
  expect(calls).toEqual([["meteredAgentKey", "usr_1", 1.25]]);
});

test("over the budget: AgentBudgetError, a 403 with reason agent_budget", async () => {
  const over = { month: "2026-05", limitUsd: 5, spentUsd: 5.5 };
  const { env } = envWith(null, { key: null, overBudget: over });
  const e = await agentKeyResolver(env, async () => 10)("usr_1").catch((e: unknown) => e);
  expect(e).toBeInstanceOf(AgentBudgetError);
  expect((e as AgentBudgetError).status).toBe(403);
  expect((e as AgentBudgetError).details).toMatchObject({ reason: "agent_budget", ...over });
  expect((e as AgentBudgetError).message).toStartWith("agent_budget:");
});
