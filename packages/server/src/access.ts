// Resolving a Grant at an item (the table in shared/rpc.ts). Pure: ItemDO derives
// the link secrets (async WebCrypto) beforehand and passes them in.
//
// User grants resolve through the matrix of PLAN-AUTH §3.2 (U1–U7): every rule
// that matches, the highest role wins; none is not_found, so a private item
// doesn't leak its existence to other members.

import {
  err,
  ok,
  userAccess,
  timingSafeEqual,
  type Grant,
  type ItemMeta,
  type LinkTokenKind,
  type ResolvedAccess,
  type Role,
  type RpcResult,
  type ShareInput,
} from "@gunk/shared";

export { RANK, userAccess, type UserRule } from "@gunk/shared";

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

function userRole(meta: ItemMeta, g: UserGrant): Role | null {
  return userAccess(meta, g)?.role ?? null;
}

/**
 * A team service token's rule for links (A11): items its team owns (`ownerId:
 * null`, its `teamId`) and it can edit are its to share by link. Only links: the
 * matrix keeps it a team member, so the item's team, team and org access, owner
 * and deletion stay with the team's owners and admins.
 */
export function teamTokenSharesLinks(meta: ItemMeta, grant: Grant, access: ResolvedAccess): boolean {
  if (grant.kind !== "user" || grant.uid !== null || meta.ownerId !== null || meta.teamId === null) return false;
  return grant.teams[meta.teamId] !== undefined && access.role !== "view";
}

/** Whether `access` (of `grant` at `meta`) manages the item's links: may see them, and with write, change them. */
export function managesLinks(meta: ItemMeta, grant: Grant | null, access: ResolvedAccess): boolean {
  return access.role === "owner" || (grant !== null && teamTokenSharesLinks(meta, grant, access));
}

/** The first part of `input` beyond links that would change `meta`, or null when it changes links only. */
export function changeBeyondLinks(meta: ItemMeta, input: ShareInput): "owner" | "team" | "team access" | "org access" | null {
  if (input.ownerId !== undefined && input.ownerId !== meta.ownerId) return "owner";
  if (input.teamId !== undefined && input.teamId !== meta.teamId) return "team";
  if (input.teamAccess !== undefined && input.teamAccess !== meta.teamAccess) return "team access";
  if (input.orgAccess !== undefined && input.orgAccess !== meta.orgAccess) return "org access";
  return null;
}

/** Link guests are rate-limited (LIMITS.guestWritesPerSecond); org users and caps are not. */
export function isGuest(basis: AccessBasis): boolean {
  return basis.kind === "link";
}
