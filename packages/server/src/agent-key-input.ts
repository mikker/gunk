// Checks for what PUT /api/agent/key and PUT|PATCH /api/settings/agent take
// (PLAN-AGENT §1). Pure; IndexDO runs them before it stores anything, and the
// Worker checks the model against the catalog first (agent-keys-api.ts).
//
//   apiKey   Anthropic's own endpoint: an Anthropic key, `sk-ant-` and at least
//            16 more of [A-Za-z0-9_-]. Another endpoint (a proxy) takes any key
//            of 8 to 512 printable ASCII characters without spaces.
//   baseUrl  empty or null for Anthropic's own; else an https URL without
//            credentials, query or fragment. Only the org's key (an admin's)
//            may name another endpoint: any host, or plain http to the server's
//            own loopback (a local proxy). A user's key goes to Anthropic's
//            alone, or any member could make the server send requests anywhere
//            it reaches (SSRF).
//   model    empty or null for the default; else a model ID (the Worker checks
//            it is in the catalog, so a key can't name a model the agent can't run).

import { type AgentKeyOwner, err, ok, type RpcResult } from "@gunk/shared";

export const API_KEY_MAX = 512;
export const BASE_URL_MAX = 500;
export const MODEL_MAX = 100;

const ANTHROPIC_KEY_RE = /^sk-ant-[A-Za-z0-9_-]{16,}$/;
const ANY_KEY_RE = /^[\x21-\x7e]{8,512}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Anthropic's own endpoint: the only one a user's key may use. */
export const ANTHROPIC_HOST = "api.anthropic.com";

export type CleanKeyInput = { apiKey: string | null; baseUrl: string | null; model: string | null };

/**
 * Whether a user's key may be sent to `baseUrl` (stored, or as typed): Anthropic's own endpoint only. Checked when
 * a key is set and again at every use, so a key stored for another host (when an admin could allow one) stays unused.
 */
export function userEndpointAllowed(baseUrl: string | null): boolean {
  return baseUrl === null || baseUrl.replace(/\/+$/, "") === `https://${ANTHROPIC_HOST}`;
}

/** The base URL to store: null for the provider's own. */
export function cleanBaseUrl(v: unknown, owner: AgentKeyOwner): RpcResult<string | null> {
  if (v === undefined || v === null || v === "") return ok(null);
  if (typeof v !== "string" || v.length > BASE_URL_MAX) return err("bad_request", `baseUrl must be a URL of at most ${BASE_URL_MAX} characters`);
  let url: URL;
  try {
    url = new URL(v.trim());
  } catch {
    return err("bad_request", "baseUrl must be a URL");
  }
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname) && owner.kind === "org";
  if (url.protocol !== "https:" && !local) return err("bad_request", "baseUrl must start with https://");
  if (url.username || url.password || url.search || url.hash) return err("bad_request", "baseUrl can't have credentials, a query or a fragment");
  const href = url.href.replace(/\/+$/, "");
  if (owner.kind === "org") return ok(href);
  if (!userEndpointAllowed(href)) {
    return err("bad_request", `baseUrl must be Anthropic's endpoint (https://${ANTHROPIC_HOST})`, { reason: "agent_endpoint_not_allowed" });
  }
  return ok(null);
}

/** The model to store: null for the agent's default. */
export function cleanModel(v: unknown): RpcResult<string | null> {
  if (v === undefined || v === null || v === "") return ok(null);
  if (typeof v !== "string" || v.length > MODEL_MAX || !MODEL_RE.test(v.trim())) return err("bad_request", "model must be a model ID");
  return ok(v.trim());
}

/** The key to store; null = keep the stored one (only when the endpoint doesn't change). */
export function cleanApiKey(v: unknown, baseUrl: string | null): RpcResult<string | null> {
  if (v === undefined || v === null || v === "") return ok(null);
  if (typeof v !== "string") return err("bad_request", "apiKey must be a string");
  const key = v.trim();
  if (key.length > API_KEY_MAX) return err("bad_request", `apiKey must be at most ${API_KEY_MAX} characters`);
  if (baseUrl === null && !ANTHROPIC_KEY_RE.test(key)) return err("bad_request", "apiKey must be an Anthropic API key (sk-ant-…)");
  if (!ANY_KEY_RE.test(key)) return err("bad_request", "apiKey must be 8 to 512 characters, without spaces");
  return ok(key);
}

/** The whole input of a PUT. */
export function cleanKeyInput(
  b: { apiKey?: unknown; baseUrl?: unknown; model?: unknown },
  owner: AgentKeyOwner,
): RpcResult<CleanKeyInput> {
  const baseUrl = cleanBaseUrl(b.baseUrl, owner);
  if (!baseUrl.ok) return baseUrl;
  const model = cleanModel(b.model);
  if (!model.ok) return model;
  const apiKey = cleanApiKey(b.apiKey, baseUrl.value);
  if (!apiKey.ok) return apiKey;
  return ok({ apiKey: apiKey.value, baseUrl: baseUrl.value, model: model.value });
}

/** The last four characters a client may see of a key. */
export function last4(key: string): string {
  return key.slice(-4);
}

