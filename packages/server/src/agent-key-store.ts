// The agent's keys and settings in IndexDO's SQLite (PLAN-AGENT §1). Synchronous
// reads and writes for IndexDO to run inside its transactions; the sealing
// itself (agent-secrets.ts) is async and happens before or after.
//
//   settings rows   agent.enabled (default true), agent.orgKeyForAll (default
//                   false: sharing the org's key, which the org pays for, is an
//                   admin's choice), agent.monthlyBudgetUsd, agent.baseUrlHosts
//                   (a JSON list: hosts users' keys may use besides Anthropic's),
//                   agent.key (the org key: one JSON row, sealed key and all)
//   agent_keys      a user's own key, one row per user
//   agent_spend     each user's spend on the org key this month: the ledger the
//                   monthly budget is checked against (see meter())

import type { AgentKeyInfo, AgentKeyOwner } from "@gunk/shared";
import { monthOf } from "./agent-key-input";
import type { Sealed } from "./agent-secrets";

type Sql = SqlStorage;

/** A stored key: sealed, with what clients may see of it. */
export type StoredKey = { sealed: Sealed; last4: string; baseUrl: string | null; model: string | null; updatedAt: string };

export type AgentConfig = { enabled: boolean; orgKeyForAll: boolean; monthlyBudgetUsd: number | null; baseUrlHosts: string[] };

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
  const budget = Number(setting(sql, "agent.monthlyBudgetUsd"));
  return {
    enabled: setting(sql, "agent.enabled") !== "false",
    // Off unless an admin turned it on; a stored value (either) stays as it is.
    orgKeyForAll: setting(sql, "agent.orgKeyForAll") === "true",
    monthlyBudgetUsd: budget > 0 ? budget : null,
    baseUrlHosts: hostsOf(setting(sql, "agent.baseUrlHosts")),
  };
}

function hostsOf(raw: string | undefined): string[] {
  try {
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return [];
  }
}

export function patchConfig(sql: Sql, patch: Partial<AgentConfig>): void {
  if (patch.enabled !== undefined) putSetting(sql, "agent.enabled", String(patch.enabled));
  if (patch.orgKeyForAll !== undefined) putSetting(sql, "agent.orgKeyForAll", String(patch.orgKeyForAll));
  if (patch.monthlyBudgetUsd !== undefined) putSetting(sql, "agent.monthlyBudgetUsd", patch.monthlyBudgetUsd === null ? null : String(patch.monthlyBudgetUsd));
  if (patch.baseUrlHosts !== undefined) putSetting(sql, "agent.baseUrlHosts", patch.baseUrlHosts.length ? JSON.stringify(patch.baseUrlHosts) : null);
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

/** How many stored keys each key ID seals: users' and the org's. */
export function keysByKid(sql: Sql): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of sql.exec<{ key_id: string; n: number }>("SELECT key_id, COUNT(*) AS n FROM agent_keys GROUP BY key_id")) out.set(r.key_id, r.n);
  const org = getKey(sql, { kind: "org" });
  if (org) out.set(org.sealed.kid, (out.get(org.sealed.kid) ?? 0) + 1);
  return out;
}

// ---------------------------------------------------------------------------
// The budget ledger
//
// pi-durable keeps each AgentDO's spend as running totals (pi.usage), with no
// dates and no record of which key paid. So AgentDO reports its total with
// every key request, and the ledger charges what was spent since the last
// request to the key that request ran on: the spend between two model requests
// is the earlier one's. A month's first request starts it at zero (plus what
// the month's last answer cost, at most one request's worth, charged late).

type SpendRow = { month: string; org_usd: number; last_total: number; last_source: string | null };

function spendRow(sql: Sql, uid: string): SpendRow | null {
  return sql.exec<SpendRow>("SELECT month, org_usd, last_total, last_source FROM agent_spend WHERE user_id = ?", uid).toArray()[0] ?? null;
}

/** What `uid` spent on the org key in the month of `nowMs`, in USD. */
export function orgSpend(sql: Sql, uid: string, nowMs: number): number {
  const r = spendRow(sql, uid);
  return r && r.month === monthOf(nowMs) ? r.org_usd : 0;
}

/**
 * Charges the spend since the last request (`totalUsd` is the AgentDO's total
 * now) to the key that request ran on, and returns the org spend this month.
 * Run it in the transaction that records which key the next request runs on
 * (recordSource).
 */
export function meter(sql: Sql, uid: string, totalUsd: number, nowMs: number): number {
  const month = monthOf(nowMs);
  const r = spendRow(sql, uid) ?? { month, org_usd: 0, last_total: 0, last_source: null };
  // A total that shrank (a reset object) starts the count again.
  const delta = Math.max(0, totalUsd - r.last_total);
  const base = r.month === month ? r.org_usd : 0;
  const spent = base + (r.last_source === "org" ? delta : 0);
  sql
    .exec(
      `INSERT OR REPLACE INTO agent_spend(user_id, month, org_usd, last_total, last_source) VALUES (?, ?, ?, ?, ?)`,
      uid, month, spent, totalUsd, r.last_source,
    )
    .toArray();
  return spent;
}

/** Records which key `uid`'s next model request runs on (null: none). */
export function recordSource(sql: Sql, uid: string, source: "user" | "org" | null): void {
  sql.exec("UPDATE agent_spend SET last_source = ? WHERE user_id = ?", source, uid).toArray();
}
