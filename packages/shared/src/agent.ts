// HTTP bodies of the agent's key routes (PLAN-AGENT §1), for the server and
// the web UI. Each extends a frozen type in rpc.ts with what Settings shows;
// none of them ever carries a key, only its last four characters.

import type { AgentKeyInfo, AgentSettings, AgentSettingsPatch } from "./rpc";

/** A model a key may name: the agent's catalog. */
export type AgentModelOption = { id: string; name: string };

/** This month's spend on the org key against the per-user cap. */
export type AgentBudget = { month: string; limitUsd: number; spentUsd: number };

/** A stored key as Settings shows it (only ever its last four characters). */
export type AgentKeyView = AgentKeyInfo & {
  /**
   * false when the key is set but the server can't decrypt it: it was sealed under a secret that
   * AGENT_KEY_SECRET no longer holds (or the stored row was altered). The agent can't use it; enter it again.
   * true when the key isn't set.
   */
  readable: boolean;
  /**
   * false when a user's key names an endpoint the organization doesn't allow (any more): the agent won't send it
   * there; enter it again for an allowed one. Always true for the org's key.
   */
  endpointAllowed: boolean;
};

/** GET|PUT|DELETE /api/agent/key: your own key, and what your agent runs on. */
export type AgentKeyStatus = AgentKeyView & {
  /** The key your agent runs on now; null = none (the agent is off for you). */
  active: "user" | "org" | null;
  /** false when the server can't store keys (no AGENT_KEY_SECRET). */
  available: boolean;
  /** The org has the agent on. */
  enabled: boolean;
  /** The org's key is set and shared with members who have none. */
  orgKeyShared: boolean;
  /** Your cap on the org key this month; null when there is none. */
  budget: AgentBudget | null;
  /** Hosts your key may use besides Anthropic's (`host` or `host:port`); set by an admin. */
  baseUrlHosts: string[];
  /** The model used when a key names none. */
  defaultModel: string;
  models: AgentModelOption[];
};

/**
 * How many stored keys one secret of AGENT_KEY_SECRET seals, so an old secret is dropped only once it seals none.
 * Keys are re-sealed under the first secret as they are read.
 */
export type AgentSecretUse = {
  /** The secret's ID (a hash, nothing of the secret itself). */
  id: string;
  /** Its place in AGENT_KEY_SECRET, from 1 (the first seals new keys); null: not configured, so its keys can't be read. */
  position: number | null;
  /** Stored keys (members' and the org's) it seals. */
  keys: number;
};

/** GET|PUT|PATCH|DELETE /api/settings/agent (admin). */
export type AgentSettingsView = Omit<AgentSettings, "orgKey"> & {
  orgKey: AgentKeyView;
  /** false when the server can't store keys (no AGENT_KEY_SECRET). */
  available: boolean;
  /** Each member's monthly cap on the org key, in USD; null = none. */
  monthlyBudgetUsd: number | null;
  /** Hosts members' own keys may use besides Anthropic's (`host` or `host:port`). The org's key may use any. */
  baseUrlHosts: string[];
  /** Each secret in AGENT_KEY_SECRET and any no longer there that still seals a key; [] when none is set. */
  secrets: AgentSecretUse[];
  defaultModel: string;
  models: AgentModelOption[];
};

/** PATCH /api/settings/agent. */
export type AgentSettingsPatchInput = AgentSettingsPatch & { monthlyBudgetUsd?: number | null; baseUrlHosts?: string[] };

/** Why the agent refused (an error's details.reason). */
export const AGENT_REFUSAL = {
  /** No key for you or your org, or the agent is off. */
  noKey: "agent_no_key",
  /** Your monthly cap on the org key is spent. */
  budget: "agent_budget",
  /** Too many prompts in a minute. */
  rate: "agent_rate_limited",
} as const;
