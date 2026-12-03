// Resolving a Grant at an item (the table in shared/rpc.ts). Pure: ItemDO derives
// the link secrets (async WebCrypto) beforehand and passes them in.

import {
  err,
  ok,
  timingSafeEqual,
  type CapabilityRole,
  type Grant,
  type ItemMeta,
  type LinkTokenKind,
  type ResolvedAccess,
  type RpcResult,
  type TokenScope,
} from "@toilet/shared";

/** What a grant matched, kept on sockets so fencing can re-check it without the secret. */
export type AccessBasis =
  | { kind: "owner"; scope: TokenScope }
  | { kind: "cap"; role: CapabilityRole; accessVersion: number }
  | { kind: "link"; link: LinkTokenKind; gen: number };

/** The derived secrets for the meta's current generations. */
export type LinkSecrets = { view: string; viewGen: number; edit: string; editGen: number };

export type Resolved = { access: ResolvedAccess; basis: AccessBasis };

/** Gone/forbidden checks for an existing item. `secrets` is needed only for link grants. */
export function resolveGrant(meta: ItemMeta, grant: Grant, secrets: LinkSecrets | null): RpcResult<Resolved> {
  if (meta.deletingAt) return err("gone", "item is deleted");
  switch (grant.kind) {
    case "owner":
      return ok(resolved(meta, { kind: "owner", scope: grant.scope })!);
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
    case "owner":
      return { basis, access: { role: "owner", write: basis.scope !== "ro", accessVersion: v } };
    case "cap":
      // A capability is minted for one accessVersion; any access change fences it (the web UI reopens).
      if (basis.accessVersion !== v) return null;
      return basis.role === "write"
        ? { basis, access: { role: "owner", write: true, accessVersion: v } }
        : { basis, access: { role: "view", write: false, accessVersion: v } };
    case "link":
      if (basis.link === "edit") {
        if (meta.linkAccess !== "write" || basis.gen !== meta.editTokenGen) return null;
        return { basis, access: { role: "edit", write: true, accessVersion: v } };
      }
      if (meta.linkAccess === "none" || basis.gen !== meta.viewTokenGen) return null;
      return { basis, access: { role: "view", write: false, accessVersion: v } };
  }
}

/** Link guests are rate-limited (LIMITS.guestWritesPerSecond); the owner is not. */
export function isGuest(basis: AccessBasis): boolean {
  return basis.kind === "link";
}
