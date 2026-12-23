// HTTP bodies of the agent's key routes (PLAN-AGENT §1), for the server and
// the web UI. Each extends a frozen type in rpc.ts with what Settings shows;
// none of them ever carries a key, only its last four characters.

import type { AgentKeyInfo, AgentSettings, AgentSettingsPatch } from "./rpc";

/** A model a key may name: the agent's catalog. */
export type AgentModelOption = { id: string; name: string };

/** This month's spend on the org key against the per-user cap. */
export type AgentBudget = { month: string; limitUsd: number; spentUsd: number };

/** GET|PUT|DELETE /api/agent/key: your own key, and what your agent runs on. */
export type AgentKeyStatus = AgentKeyInfo & {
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
  /** The model used when a key names none. */
  defaultModel: string;
  models: AgentModelOption[];
};

/** GET|PUT|PATCH|DELETE /api/settings/agent (admin). */
export type AgentSettingsView = AgentSettings & {
  /** false when the server can't store keys (no AGENT_KEY_SECRET). */
  available: boolean;
  /** Each member's monthly cap on the org key, in USD; null = none. */
  monthlyBudgetUsd: number | null;
  defaultModel: string;
  models: AgentModelOption[];
};

/** PATCH /api/settings/agent. */
export type AgentSettingsPatchInput = AgentSettingsPatch & { monthlyBudgetUsd?: number | null };

/** Why the agent refused (an error's details.reason). */
export const AGENT_REFUSAL = {
  /** No key for you or your org, or the agent is off. */
  noKey: "agent_no_key",
  /** Your monthly cap on the org key is spent. */
  budget: "agent_budget",
  /** Too many prompts in a minute. */
  rate: "agent_rate_limited",
} as const;
