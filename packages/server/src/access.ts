// Resolving a Grant at an item (the table in shared/rpc.ts). Pure: ItemDO derives
// the link secrets (async WebCrypto) beforehand and passes them in.
//
// User grants resolve through the matrix of PLAN-AUTH §3.2 (U1–U7): every rule
// that matches, the highest role wins; none is not_found, so a private item
// doesn't leak its existence to other members.

import {
  err,
  ok,
  timingSafeEqual,
  type Grant,
  type ItemMeta,
  type LinkTokenKind,
  type ResolvedAccess,
  type Role,
  type RpcResult,
} from "@gunk/shared";

type UserGrant = Extract<Grant, { kind: "user" }>;

/** What a grant matched, kept on sockets so fencing can re-check it without the secret. */
export type AccessBasis =
  | UserGrant
  | { kind: "cap"; role: Role; accessVersion: number }
  | { kind: "link"; link: LinkTokenKind; gen: number };

/** The derived secrets for the meta's current generations. */
export type LinkSecrets = { view: string; viewGen: number; edit: string; editGen: number };

export type Resolved = { access: ResolvedAccess; basis: AccessBasis };

/** Gone/forbidden checks for an existing item. `secrets` is needed only for link grants. */
export function resolveGrant(meta: ItemMeta, grant: Grant, secrets: LinkSecrets | null): RpcResult<Resolved> {
  if (meta.deletingAt) return err("gone", "item is deleted");
  switch (grant.kind) {
    case "user": {
      const r = resolved(meta, grant);
      return r ? ok(r) : err("not_found", "no such item");
    }
    case "cap":
      if (grant.accessVersion !== meta.accessVersion) return err("forbidden", "capability is out of date");
      return ok(resolved(meta, { kind: "cap", role: grant.role, accessVersion: grant.accessVersion })!);
    case "link": {
      const s = secrets;
      if (s && s.editGen === meta.editTokenGen && timingSafeEqual(grant.secret, s.edit)) {
        const r = resolved(meta, { kind: "link", link: "edit", gen: s.editGen });
        if (r) return ok(r);
      }
      if (s && s.viewGen === meta.viewTokenGen && timingSafeEqual(grant.secret, s.view)) {
        const r = resolved(meta, { kind: "link", link: "view", gen: s.viewGen });
        if (r) return ok(r);
      }
      return err("forbidden", "link is not valid");
    }
  }
}

/** Access a basis still has under `meta`, or null when it lost it. */
export function accessForBasis(meta: ItemMeta, basis: AccessBasis): ResolvedAccess | null {
  return resolved(meta, basis)?.access ?? null;
}

function resolved(meta: ItemMeta, basis: AccessBasis): Resolved | null {
  const v = meta.accessVersion;
  switch (basis.kind) {
    case "user": {
      const role = userRole(meta, basis);
      if (!role) return null;
      return { basis, access: { role, write: role !== "view" && basis.scope !== "ro", member: true, accessVersion: v } };
    }
    case "cap":
      // A capability is minted for one accessVersion; any access change fences it (the web UI reopens).
      if (basis.accessVersion !== v) return null;
      return { basis, access: { role: basis.role, write: basis.role !== "view", member: false, accessVersion: v } };
    case "link":
      if (basis.link === "edit") {
        if (meta.linkAccess !== "write" || basis.gen !== meta.editTokenGen) return null;
        return { basis, access: { role: "edit", write: true, member: false, accessVersion: v } };
      }
      if (meta.linkAccess === "none" || basis.gen !== meta.viewTokenGen) return null;
      return { basis, access: { role: "view", write: false, member: false, accessVersion: v } };
  }
}

const RANK: Record<Role, number> = { view: 1, edit: 2, owner: 3 };

/** Which rule of the matrix gave a user their role: the admin override, ownership, or team/org access. */
export type UserRule = "admin" | "owner" | "team_owner" | "team" | "org";

/**
 * The matrix (PLAN-AUTH §3.2) for a user grant at `meta`: the highest role of
 * every matching rule, and the rule that gave it, or null when none matches.
 */
export function userAccess(
  meta: Pick<ItemMeta, "ownerId" | "teamId" | "teamAccess" | "orgAccess">,
  g: Pick<UserGrant, "uid" | "admin" | "teams">,
): { role: Role; rule: UserRule } | null {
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

function userRole(meta: ItemMeta, g: UserGrant): Role | null {
  return userAccess(meta, g)?.role ?? null;
}

/** Link guests are rate-limited (LIMITS.guestWritesPerSecond); org users and caps are not. */
export function isGuest(basis: AccessBasis): boolean {
  return basis.kind === "link";
}
