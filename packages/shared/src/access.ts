// The access matrix for org users (PLAN-AUTH §3.2, U1–U7). Pure, so the server
// (ItemDO, which decides) and the web UI (which only picks controls to offer)
// share one implementation. FROZEN: changing it needs the Lead's sign-off.

import { LIMITS } from "./limits";
import type { Grant } from "./rpc";
import type { ItemMeta, Role } from "./types";

/** view < edit < owner. */
export const RANK: Record<Role, number> = { view: 1, edit: 2, owner: 3 };

/** Which rule of the matrix gave a user their role: the admin override, ownership, or team/org access. */
export type UserRule = "admin" | "owner" | "team_owner" | "team" | "org";

/** The fields of a user grant the matrix reads. */
export type UserAccessGrant = Pick<Extract<Grant, { kind: "user" }>, "uid" | "admin" | "teams">;

/** The fields of an item the matrix reads (ItemMeta, IndexRow and ListRow all have them). */
export type UserAccessItem = Pick<ItemMeta, "ownerId" | "teamId" | "teamAccess" | "orgAccess">;

/**
 * The matrix (PLAN-AUTH §3.2) for a user grant at an item: the highest role of
 * every matching rule, and the rule that gave it, or null when none matches.
 */
export function userAccess(meta: UserAccessItem, g: UserAccessGrant): { role: Role; rule: UserRule } | null {
  const hits: { role: Role; rule: UserRule }[] = [];
  if (g.admin) hits.push({ role: "owner", rule: "admin" }); // U1
  if (g.uid !== null && g.uid === meta.ownerId) hits.push({ role: "owner", rule: "owner" }); // U2
  const teamRole = meta.teamId !== null ? g.teams[meta.teamId] : undefined;
  if (teamRole === "owner" && (meta.ownerId === null || meta.teamAccess !== "none")) hits.push({ role: "owner", rule: "team_owner" }); // U3
  if (teamRole !== undefined && meta.teamAccess === "write") hits.push({ role: "edit", rule: "team" }); // U4
  if (teamRole !== undefined && meta.teamAccess === "read") hits.push({ role: "view", rule: "team" }); // U5
  if (g.uid !== null && meta.orgAccess === "write") hits.push({ role: "edit", rule: "org" }); // U6
  if (g.uid !== null && meta.orgAccess === "read") hits.push({ role: "view", rule: "org" }); // U7
  let best: { role: Role; rule: UserRule } | null = null;
  // Ties keep the first hit, so the admin override and ownership win over team ownership.
  for (const h of hits) if (!best || RANK[h.role] > RANK[best.role]) best = h;
  return best;
}

/**
 * The longest an owner capability may live when its role came from `rule`
 * (PLAN-AUTH §3.3): the admin override and ownership get ownerCapMaxTtlMs;
 * team and org access only memberCapMaxTtlMs, as membership changes don't fence caps.
 */
export function capMaxTtlMs(rule: UserRule): number {
  return rule === "admin" || rule === "owner" ? LIMITS.ownerCapMaxTtlMs : LIMITS.memberCapMaxTtlMs;
}
