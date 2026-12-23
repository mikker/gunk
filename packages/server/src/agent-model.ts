// The agent's model access: Anthropic through pi-ai (G7), with the key handed
// in by us at every request (agent-keys.ts) rather than read from process.env
// (there is none here). Only the Anthropic provider is imported, so the bundle
// carries the Anthropic SDK and none of the other providers'.
//
// Import pi-ai from its subpaths (`/models`, `/api/…`, `/providers/…`), never
// the package root: the root pulls in every provider, and under esbuild it
// crashes at load (found in the spike).

import type { ModelRef } from "@earendil-works/pi-durable";
import { createModels, createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import type { AgentKey, AgentModelOption } from "@gunk/shared";
import { AgentNoKeyError } from "./agent-keys";

export const DEFAULT_MODEL = { provider: "anthropic", modelId: "claude-sonnet-4-6" } as const satisfies ModelRef;

/** The models a key may name: the catalog the provider below runs. */
export const AGENT_MODELS: AgentModelOption[] = Object.values(ANTHROPIC_MODELS).map((m) => ({ id: m.id, name: m.name }));

/** The model a conversation runs on with `key`: the key's own choice, else the default. */
export function modelFor(key: AgentKey | null): ModelRef {
  return key?.model ? { provider: key.provider, modelId: key.model } : DEFAULT_MODEL;
}

/**
 * Models with one provider, "anthropic", whose auth is `key()`: read at each
 * request, so a key changed in settings applies to the next turn. No key: the
 * request fails with `agent_no_key` and the run ends as a model error.
 */
export function anthropicModels(key: () => Promise<AgentKey | null>): MutableModels {
  const models = createModels({
    // Nothing ambient: no env vars, no files.
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  models.setProvider(
    createProvider({
      id: "anthropic",
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com",
      auth: {
        apiKey: {
          name: "Anthropic API key",
          resolve: async ({ signal }) => {
            signal.throwIfAborted();
            const k = await key();
            if (!k) throw new AgentNoKeyError();
            return { auth: { apiKey: k.apiKey, ...(k.baseUrl ? { baseUrl: k.baseUrl } : {}) }, source: `gunk:${k.source}` };
          },
        },
      },
      models: Object.values(ANTHROPIC_MODELS),
      api: anthropicMessagesApi(),
    }),
  );
  return models;
}
