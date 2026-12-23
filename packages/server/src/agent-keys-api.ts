// SEAM (Keys lane, PLAN-AGENT §1): the key routes, authenticated by handleApi.
//
//   GET|PUT|DELETE        /api/agent/key       the caller's own key     -> AgentKeyInfo
//   GET|PUT|PATCH|DELETE  /api/settings/agent  admin: org key, settings -> AgentSettings
//
// Responses carry { set, last4, baseUrl, model }, never the key. The store is
// IndexDORpc.agentKey/agentKeyInfo/setAgentKey/deleteAgentKey/getAgentSettings/
// patchAgentSettings (stubs in index-do.ts until then).

import { type ApiRoute, GunkError } from "@gunk/shared";
import type { Ctx } from "./context";
import type { Authed } from "./principals";

export type AgentKeysRoute = Extract<ApiRoute, { name: "agent.key" | "settings.agent" }>;

export async function handleAgentKeys(_route: AgentKeysRoute, _c: Ctx, _a: Authed): Promise<Response> {
  throw new GunkError("not_implemented", "agent keys are not implemented yet");
}
