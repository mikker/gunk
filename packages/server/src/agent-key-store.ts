// The agent's keys and settings in IndexDO's SQLite (PLAN-AGENT §1). Synchronous
// reads and writes for IndexDO to run inside its transactions; the sealing
// itself (agent-secrets.ts) is async and happens before or after.
//
//   settings rows   agent.enabled (default true), agent.key (the org key: one
//                   JSON row, sealed key and all)
//   agent_keys      a user's own key, one row per user

import type { AgentKeyInfo, AgentKeyOwner } from "@gunk/shared";
import type { Sealed } from "./agent-secrets";

type Sql = SqlStorage;

/** A stored key: sealed, with what clients may see of it. */
export type StoredKey = { sealed: Sealed; last4: string; baseUrl: string | null; model: string | null; updatedAt: string };

export type AgentConfig = { enabled: boolean };

export const NO_AGENT_KEY: AgentKeyInfo = { set: false, last4: null, baseUrl: null, model: null, updatedAt: null };

/** The additional data a key is sealed with: binds the ciphertext to its owner. */
export function ownerTag(owner: AgentKeyOwner): string {
  return owner.kind === "org" ? "org" : `user:${owner.uid}`;
}

function setting(sql: Sql, key: string): string | undefined {
  return sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = ?", key).toArray()[0]?.value;
}

function putSetting(sql: Sql, key: string, value: string | null): void {
  if (value === null) sql.exec("DELETE FROM settings WHERE key = ?", key).toArray();
  else sql.exec("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value).toArray();
}

export function getConfig(sql: Sql): AgentConfig {
  return { enabled: setting(sql, "agent.enabled") !== "false" };
}

export function patchConfig(sql: Sql, patch: Partial<AgentConfig>): void {
  if (patch.enabled !== undefined) putSetting(sql, "agent.enabled", String(patch.enabled));
}

type KeyRow = { ciphertext: string; iv: string; key_id: string; last4: string; base_url: string | null; model: string | null; updated_at: string };

export function getKey(sql: Sql, owner: AgentKeyOwner): StoredKey | null {
  if (owner.kind === "org") {
    const raw = setting(sql, "agent.key");
    return raw ? (JSON.parse(raw) as StoredKey) : null;
  }
  const r = sql.exec<KeyRow>("SELECT * FROM agent_keys WHERE user_id = ?", owner.uid).toArray()[0];
  if (!r) return null;
  return { sealed: { kid: r.key_id, iv: r.iv, ct: r.ciphertext }, last4: r.last4, baseUrl: r.base_url, model: r.model, updatedAt: r.updated_at };
}

export function putKey(sql: Sql, owner: AgentKeyOwner, k: StoredKey): void {
  if (owner.kind === "org") return putSetting(sql, "agent.key", JSON.stringify(k));
  sql
    .exec(
      `INSERT OR REPLACE INTO agent_keys(user_id, ciphertext, iv, key_id, last4, base_url, model, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      owner.uid, k.sealed.ct, k.sealed.iv, k.sealed.kid, k.last4, k.baseUrl, k.model, k.updatedAt,
    )
    .toArray();
}

export function deleteKey(sql: Sql, owner: AgentKeyOwner): void {
  if (owner.kind === "org") putSetting(sql, "agent.key", null);
  else sql.exec("DELETE FROM agent_keys WHERE user_id = ?", owner.uid).toArray();
}

export function infoOf(k: StoredKey | null): AgentKeyInfo {
  return k ? { set: true, last4: k.last4, baseUrl: k.baseUrl, model: k.model, updatedAt: k.updatedAt } : NO_AGENT_KEY;
}
