// The agent's key routes (PLAN-AGENT §1), authenticated by handleApi (which
// refuses writes from read-only tokens). A person only: a team token has no agent.
//
//   GET     /api/agent/key        your key, and what your agent runs on   -> AgentKeyStatus
//   PUT     /api/agent/key        { apiKey?, baseUrl?, model? }           -> AgentKeyStatus
//   DELETE  /api/agent/key                                                -> AgentKeyStatus
//   GET     /api/settings/agent   admin                                   -> AgentSettingsView
//   PUT     /api/settings/agent   admin: the org key, as PUT /api/agent/key -> AgentSettingsView
//   PATCH   /api/settings/agent   admin { enabled?, orgKeyForAll?, monthlyBudgetUsd?, baseUrlHosts? } -> AgentSettingsView
//   DELETE  /api/settings/agent   admin: removes the org key              -> AgentSettingsView
//
// No response carries a key, only its last four characters. A PUT without
// apiKey keeps the stored key and changes its model; a new baseUrl needs the
// key again. A member's baseUrl must be Anthropic's or on a host the admin
// allows (baseUrlHosts); the org's may be any. What each field takes:
// agent-key-input.ts. The model must be one of the agent's catalog
// (AGENT_MODELS), or empty for the default.

import {
  type AgentKeyInput,
  type AgentKeyOwner,
  type AgentKeyStatus,
  type AgentSettingsPatchInput,
  type AgentSettingsView,
  type ApiRoute,
  GunkError,
} from "@gunk/shared";
import { AGENT_MODELS, DEFAULT_MODEL } from "./agent-model";
import { type Ctx, indexStub, json, readJsonObject, unwrap } from "./context";
import type { IndexDO } from "./index-do";
import { type Authed, requireAdmin, requireUser } from "./principals";

export type AgentKeysRoute = Extract<ApiRoute, { name: "agent.key" | "settings.agent" }>;

type AgentIndex = Pick<IndexDO, "agentKeyStatus" | "setAgentKey" | "deleteAgentKey" | "getAgentSettings" | "patchAgentSettings">;

const catalog = { defaultModel: DEFAULT_MODEL.modelId, models: AGENT_MODELS };

export async function handleAgentKeys(route: AgentKeysRoute, c: Ctx, a: Authed): Promise<Response> {
  const index = indexStub(c.env) as unknown as AgentIndex;
  const method = c.request.method;

  if (route.name === "agent.key") {
    const uid = requireUser(a.p);
    const owner: AgentKeyOwner = { kind: "user", uid };
    if (method === "PUT") unwrap(await index.setAgentKey(owner, await keyInput(c)));
    if (method === "DELETE") unwrap(await index.deleteAgentKey(owner));
    return json({ ...(await index.agentKeyStatus(uid)), ...catalog } satisfies AgentKeyStatus);
  }

  requireAdmin(a.p);
  const owner: AgentKeyOwner = { kind: "org" };
  if (method === "PUT") unwrap(await index.setAgentKey(owner, await keyInput(c)));
  if (method === "DELETE") unwrap(await index.deleteAgentKey(owner));
  if (method === "PATCH") {
    const b = await readJsonObject(c.request);
    const patch: AgentSettingsPatchInput = {};
    for (const k of ["enabled", "orgKeyForAll", "monthlyBudgetUsd", "baseUrlHosts"] as const) if (b[k] !== undefined) (patch as Record<string, unknown>)[k] = b[k];
    unwrap(await index.patchAgentSettings(patch));
  }
  return json({ ...(await index.getAgentSettings()), ...catalog } satisfies AgentSettingsView);
}

/** The body of a PUT; the model checked against the catalog (the rest in IndexDO, agent-key-input.ts). */
async function keyInput(c: Ctx): Promise<AgentKeyInput> {
  const b = await readJsonObject(c.request);
  if (typeof b.model === "string" && b.model !== "" && !AGENT_MODELS.some((m) => m.id === b.model)) {
    throw new GunkError("bad_request", `model must be one of: ${AGENT_MODELS.map((m) => m.id).join(", ")}`);
  }
  return {
    apiKey: b.apiKey as string,
    ...(b.baseUrl !== undefined ? { baseUrl: b.baseUrl as string | null } : {}),
    ...(b.model !== undefined ? { model: b.model as string | null } : {}),
  };
}
