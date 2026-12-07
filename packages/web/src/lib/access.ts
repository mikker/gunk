// Who may do what at an item, as the UI shows it (PLAN-AUTH §3.2). The server
// decides; these only pick which controls to offer.

import type { IndexRow, MemberAccess, ResolvedAccess, Role } from "@gunk/shared";
import type { Me } from "./me";

/** May change sharing and delete (role owner, with write). */
export function canManage(a: Pick<ResolvedAccess, "role" | "write">): boolean {
  return a.role === "owner" && a.write;
}

/** May retitle, tag, pin, upload files and restore history (an org member with write). */
export function canEditMeta(a: Pick<ResolvedAccess, "member" | "write">): boolean {
  return a.member && a.write;
}

const RANK: Record<Role, number> = { view: 1, edit: 2, owner: 3 };

type Row = Pick<IndexRow, "ownerId" | "teamId" | "teamAccess" | "orgAccess">;

/** The role `me` has at a listed item, by rules U1–U7; null when none matches (or it isn't listed to them). */
export function rowRole(row: Row, me: Pick<Me, "uid" | "admin" | "teams">): Role | null {
  let best: Role | null = null;
  const take = (r: Role) => {
    if (!best || RANK[r] > RANK[best]) best = r;
  };
  if (me.admin) take("owner");
  if (me.uid !== null && me.uid === row.ownerId) take("owner");
  const team = row.teamId ? me.teams[row.teamId] : undefined;
  if (team === "owner" && (row.ownerId === null || row.teamAccess !== "none")) take("owner");
  if (team && row.teamAccess === "write") take("edit");
  if (team && row.teamAccess === "read") take("view");
  if (me.uid !== null && row.orgAccess === "write") take("edit");
  if (me.uid !== null && row.orgAccess === "read") take("view");
  return best;
}

/** The access a listed item gives `me`: what the dashboard's menu offers. */
export function rowAccess(row: Row, me: Pick<Me, "uid" | "admin" | "teams" | "scope">): ResolvedAccess | null {
  const role = rowRole(row, me);
  if (!role) return null;
  return { role, write: role !== "view" && me.scope !== "ro", member: true, accessVersion: 0 };
}

export type Audience = "private" | "team" | "org" | "link";

/** The widest audience of an item, for its one badge: an external link, then the org, then its team. */
export function audience(row: Pick<IndexRow, "linkAccess" | "teamId" | "teamAccess" | "orgAccess">): Audience {
  if (row.linkAccess !== "none") return "link";
  if (row.orgAccess !== "none") return "org";
  if (row.teamId && row.teamAccess !== "none") return "team";
  return "private";
}

export const MEMBER_ACCESS_LABEL: Record<MemberAccess, string> = { none: "No access", read: "Can view", write: "Can edit" };

/** The share change for picking a team (or none) for an item: a new team gets edit by default (PLAN-AUTH §4.1). */
export function teamChange(
  meta: Pick<IndexRow, "teamId" | "teamAccess">,
  teamId: string | null,
): { teamId: string | null; teamAccess: MemberAccess } {
  if (teamId === null) return { teamId: null, teamAccess: "none" };
  return { teamId, teamAccess: meta.teamId && meta.teamAccess !== "none" ? meta.teamAccess : "write" };
}

/** Teams an item may move to: an admin's are all of them; anyone else's, their own (plus the current one, to show it). */
export function teamChoices<T extends { id: string }>(teams: readonly T[], me: Pick<Me, "admin" | "teams">, current: string | null): T[] {
  return teams.filter((t) => me.admin || t.id in me.teams || t.id === current);
}
