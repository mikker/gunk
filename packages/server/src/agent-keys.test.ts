import { expect, test } from "bun:test";
import type { AgentKey } from "@gunk/shared";
import { type AgentEnv, agentKeyResolver } from "./agent-keys";

/** An env whose IndexDO answers agentKey() with `stored`. */
function envWith(stored: AgentKey | null, vars: Partial<AgentEnv> = {}): AgentEnv {
  const index = { agentKey: async (_uid: string) => stored };
  return { INDEX: { idFromName: () => "index", get: () => index }, ...vars } as unknown as AgentEnv;
}

const userKey: AgentKey = { source: "user", provider: "anthropic", apiKey: "sk-user", baseUrl: null, model: "claude-x" };

test("IndexDO's key (the user's, else the org's) wins", async () => {
  expect(await agentKeyResolver(envWith(userKey, { ANTHROPIC_API_KEY: "sk-env" }))("usr_1")).toEqual(userKey);
});

test("until the Keys lane, ANTHROPIC_API_KEY stands in as the org key", async () => {
  expect(await agentKeyResolver(envWith(null, { ANTHROPIC_API_KEY: "sk-env", ANTHROPIC_BASE_URL: "http://fake" }))("usr_1")).toEqual({
    source: "org",
    provider: "anthropic",
    apiKey: "sk-env",
    baseUrl: "http://fake",
    model: null,
  });
});

test("no key anywhere: null (agent_no_key)", async () => {
  expect(await agentKeyResolver(envWith(null))("usr_1")).toBeNull();
  expect(await agentKeyResolver(envWith(null, { ANTHROPIC_API_KEY: "" }))("usr_1")).toBeNull();
});
