import { expect, test } from "bun:test";
import type { AgentKey } from "@gunk/shared";
import { agentKeyResolver } from "./agent-keys";
import type { Env } from "./env";

/** An env whose IndexDO answers with `stored`. */
function envWith(stored: AgentKey | null): Env {
  const index = { agentKey: async () => stored };
  return { INDEX: { idFromName: () => "index", get: () => index } } as unknown as Env;
}

const userKey: AgentKey = { source: "user", provider: "anthropic", apiKey: "sk-user", baseUrl: null, model: "claude-x" };

test("IndexDO's key (the user's, else the org's), or null", async () => {
  expect(await agentKeyResolver(envWith(userKey))("usr_1")).toEqual(userKey);
  expect(await agentKeyResolver(envWith(null))("usr_1")).toBeNull();
});
