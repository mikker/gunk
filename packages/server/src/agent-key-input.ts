// Checks for what PUT /api/agent/key and PUT|PATCH /api/settings/agent take
// (PLAN-AGENT §1). Pure; IndexDO runs them before it stores anything, and the
// Worker checks the model against the catalog first (agent-keys-api.ts).
//
//   apiKey   Anthropic's own endpoint: an Anthropic key, `sk-ant-` and at least
//            16 more of [A-Za-z0-9_-]. Another endpoint (a proxy) takes any key
//            of 8 to 512 printable ASCII characters without spaces.
//   baseUrl  empty or null for Anthropic's own; else an https URL without
//            credentials, query or fragment. The org's key (an admin's) may
//            name any host, and plain http to the server's own loopback (a
//            local proxy). A user's key may only use Anthropic's endpoint or a
//            host the admin allows (`agent.baseUrlHosts`): otherwise any member
//            could make the server send requests anywhere it reaches (SSRF).
//   baseUrlHosts  the hosts users' keys may use besides Anthropic's: DNS names
//            with at least two labels (and a port, if not 443); no IP literals,
//            no .internal, .local, .lan or .localhost.
//   model    empty or null for the default; else a model ID (the Worker checks
//            it is in the catalog, so a key can't name a model the agent can't run).
//   monthlyBudgetUsd   null for none, else 0.01 to 100000, kept to the cent.

import { type AgentKeyOwner, err, ok, type RpcResult } from "@gunk/shared";

export const API_KEY_MAX = 512;
export const BASE_URL_MAX = 500;
export const MODEL_MAX = 100;
export const BUDGET_MAX_USD = 100_000;

const ANTHROPIC_KEY_RE = /^sk-ant-[A-Za-z0-9_-]{16,}$/;
const ANY_KEY_RE = /^[\x21-\x7e]{8,512}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Anthropic's own endpoint: what a user's key may always use. */
export const ANTHROPIC_HOST = "api.anthropic.com";
export const MAX_BASE_URL_HOSTS = 20;
const PRIVATE_SUFFIXES = ["internal", "local", "lan", "localhost", "home.arpa"];
const IPV4_RE = /^[0-9.]+$/;
const LABEL_RE = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/;

export type CleanKeyInput = { apiKey: string | null; baseUrl: string | null; model: string | null };

/**
 * Why `hostname` (as `URL` normalizes it: lowercase, IPv4 dotted, IPv6 in brackets) isn't a public DNS name a
 * user's key may be sent to; null when it is one. Says nothing of where the name resolves: the admin vouches for
 * that by allowing it.
 */
export function privateHostProblem(hostname: string): string | null {
  if (hostname.startsWith("[") || IPV4_RE.test(hostname)) return "an IP address";
  if (hostname.endsWith(".")) return "a name ending in a dot";
  const labels = hostname.split(".");
  if (labels.length < 2) return "a single-label name";
  if (!labels.every((l) => LABEL_RE.test(l) || /^xn--[a-z0-9-]+$/.test(l))) return "not a DNS name";
  const last = labels.slice(-2).join(".");
  if (PRIVATE_SUFFIXES.some((x) => labels.at(-1) === x || last === x)) return "a private name";
  return null;
}

/** The hosts users' keys may use, as stored (`host` or `host:port`, lowercase, unique). */
export function cleanBaseUrlHosts(v: unknown): RpcResult<string[]> {
  if (!Array.isArray(v) || v.length > MAX_BASE_URL_HOSTS || !v.every((h) => typeof h === "string")) {
    return err("bad_request", `baseUrlHosts must be a list of at most ${MAX_BASE_URL_HOSTS} host names`);
  }
  const out: string[] = [];
  for (const raw of v as string[]) {
    const h = raw.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/+$/, "");
    if (h === "") continue;
    let url: URL;
    try {
      url = new URL(`https://${h}`);
    } catch {
      return err("bad_request", `baseUrlHosts: ${JSON.stringify(raw)} isn't a host name`);
    }
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash || h.length > 253) {
      return err("bad_request", `baseUrlHosts: ${JSON.stringify(raw)} must be a host name alone, like proxy.example.com`);
    }
    const problem = privateHostProblem(url.hostname);
    if (problem) return err("bad_request", `baseUrlHosts: ${JSON.stringify(raw)} is ${problem}; only public DNS names may be allowed`);
    if (!out.includes(url.host)) out.push(url.host);
  }
  return ok(out);
}

/**
 * Whether a user's key may be sent to `baseUrl` (stored, or as typed) with `hosts` allowed: Anthropic's own
 * endpoint, or https to an allowed public host (its port included). Checked when a key is set and again at every
 * use, so a host the admin stops allowing stops at once.
 */
export function userEndpointAllowed(baseUrl: string | null, hosts: readonly string[]): boolean {
  if (baseUrl === null) return true;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.host === ANTHROPIC_HOST) return true;
  return privateHostProblem(url.hostname) === null && hosts.includes(url.host);
}

/** The base URL to store: null for the provider's own. `hosts`: what a user's key may use besides Anthropic's. */
export function cleanBaseUrl(v: unknown, owner: AgentKeyOwner, hosts: readonly string[] = []): RpcResult<string | null> {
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
  if (owner.kind === "user") {
    if (href === `https://${ANTHROPIC_HOST}`) return ok(null);
    if (!userEndpointAllowed(href, hosts)) {
      const others = hosts.length ? `, or one your organization allows (${hosts.join(", ")})` : "; your organization allows no other";
      return err("bad_request", `baseUrl must be Anthropic's endpoint (https://${ANTHROPIC_HOST})${others}`, { reason: "agent_endpoint_not_allowed" });
    }
  }
  return ok(href);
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
  hosts: readonly string[] = [],
): RpcResult<CleanKeyInput> {
  const baseUrl = cleanBaseUrl(b.baseUrl, owner, hosts);
  if (!baseUrl.ok) return baseUrl;
  const model = cleanModel(b.model);
  if (!model.ok) return model;
  const apiKey = cleanApiKey(b.apiKey, baseUrl.value);
  if (!apiKey.ok) return apiKey;
  return ok({ apiKey: apiKey.value, baseUrl: baseUrl.value, model: model.value });
}

/** A monthly budget in USD: null for none. */
export function cleanBudget(v: unknown): RpcResult<number | null> {
  if (v === null) return ok(null);
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0.01 || v > BUDGET_MAX_USD) {
    return err("bad_request", `monthlyBudgetUsd must be null or 0.01 to ${BUDGET_MAX_USD}`);
  }
  return ok(Math.round(v * 100) / 100);
}

/** The last four characters a client may see of a key. */
export function last4(key: string): string {
  return key.slice(-4);
}

/** "2026-05": the calendar month (UTC) a budget counts in. */
export function monthOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}
