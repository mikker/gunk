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

type ProviderStreams = ReturnType<typeof anthropicMessagesApi>;
type FetchFunction = NonNullable<NonNullable<Parameters<ProviderStreams["stream"]>[2]>["fetch"]>;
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
      api: withoutRedirects(anthropicMessagesApi()),
    }),
  );
  return models;
}

/**
 * `api` with every request's fetch refusing redirects: a key goes to the endpoint its owner named and nowhere
 * else, and a redirect can't walk the server to another host (an allowed proxy answering 307 to an internal
 * address). A 3xx comes back as an error the run ends with.
 */
export function withoutRedirects(api: ProviderStreams): ProviderStreams {
  return {
    ...api,
    stream: (model, context, options) => api.stream(model, context, { ...options, fetch: noRedirects(options?.fetch) }),
    streamSimple: (model, context, options) => api.streamSimple(model, context, { ...options, fetch: noRedirects(options?.fetch) }),
  };
}

/** `inner` (default: the global fetch) with `redirect: "manual"`, answering a redirect with an error body. */
export function noRedirects(inner?: FetchFunction): FetchFunction {
  const f = async (input: Parameters<FetchFunction>[0], init?: Parameters<FetchFunction>[1]): Promise<Response> => {
    const res = await (inner ?? fetch)(input, { ...init, redirect: "manual" });
    if (res.status < 300 || res.status > 399 || res.status === 304) return res;
    await res.body?.cancel();
    const message = `the model endpoint answered ${res.status}, a redirect, which the agent doesn't follow: set its base URL to where it redirects`;
    return new Response(JSON.stringify({ type: "error", error: { type: "redirect_refused", message } }), {
      status: res.status,
      headers: { "content-type": "application/json" },
    });
  };
  // typeof fetch carries Bun's `preconnect` in this package's types; the SDK only calls it.
  return f as FetchFunction;
}
