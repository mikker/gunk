// HTTP bodies of the agent's key routes (PLAN-AGENT §1), for the server and
// the web UI. Each extends a frozen type in rpc.ts with what Settings shows;
// none of them ever carries a key, only its last four characters.

import type { AgentKeyInfo, AgentSettings } from "./rpc";

/** A model a key may name: the agent's catalog. */
export type AgentModelOption = { id: string; name: string };

/** A stored key as Settings shows it (only ever its last four characters). */
export type AgentKeyView = AgentKeyInfo & {
  /**
   * false when the key is set but the server can't decrypt it: it was sealed under a secret that
   * AGENT_KEY_SECRET no longer holds (or the stored row was altered). The agent can't use it; enter it again.
   * true when the key isn't set.
   */
  readable: boolean;
  /**
   * false when a user's key names an endpoint other than Anthropic's (stored when an organization could allow
   * other hosts): the agent won't send it there; enter it again. Always true for the org's key.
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
  /** The org's key is set: members without a key of their own run on it. */
  orgKeyShared: boolean;
  /** The model used when a key names none. */
  defaultModel: string;
  models: AgentModelOption[];
};

/** GET|PUT|PATCH|DELETE /api/settings/agent (admin). */
export type AgentSettingsView = Omit<AgentSettings, "orgKey"> & {
  orgKey: AgentKeyView;
  /** false when the server can't store keys (no AGENT_KEY_SECRET). */
  available: boolean;
  defaultModel: string;
  models: AgentModelOption[];
};

/** Why the agent refused (an error's details.reason). */
export const AGENT_REFUSAL = {
  /** No key for you or your org, or the agent is off. */
  noKey: "agent_no_key",
  /** Too many prompts in a minute. */
  rate: "agent_rate_limited",
} as const;
