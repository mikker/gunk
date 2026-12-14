// The dashboard's team switcher (PLAN-AUTH §4.4): All · Mine · each team · Org,
// and for admins Everything. Remembered per browser; maps to `scope` / `team`
// on GET /api/items.

import type { ListParams } from "./api";

/** "visible" | "mine" | "org" | "all" | "team:<teamId>". */
export type ScopeKey = string;

const KEY = "goop.scope";
const FIXED = new Set(["visible", "mine", "org", "all"]);

export function scopeParams(key: ScopeKey): Pick<ListParams, "scope" | "team"> {
  if (key.startsWith("team:")) return { team: key.slice(5) };
  if (key === "mine" || key === "org" || key === "all") return { scope: key };
  return {};
}

/** The team new items go to under this scope, else null. */
export function scopeTeam(key: ScopeKey): string | null {
  return key.startsWith("team:") ? key.slice(5) || null : null;
}

/** Falls back to "visible" for a team you've left, or "all" once you aren't an admin. */
export function validScope(key: ScopeKey, opts: { teams: readonly string[]; admin: boolean }): ScopeKey {
  if (key === "all") return opts.admin ? key : "visible";
  if (FIXED.has(key)) return key;
  const team = scopeTeam(key);
  return team && opts.teams.includes(team) ? key : "visible";
}

export function readScope(): ScopeKey {
  try {
    return localStorage.getItem(KEY) ?? "visible";
  } catch {
    return "visible";
  }
}

export function writeScope(key: ScopeKey): void {
  try {
    localStorage.setItem(KEY, key);
  } catch {
    // Storage blocked: it holds for this page only.
  }
}
