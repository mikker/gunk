// Who is signed in (PLAN-AUTH §2.1, §4.4), from `GET /api/session`, for every
// page: the header's menu, the team switcher, what the share dialog offers.
//
// A server from before users and teams answers `{ authenticated, actor: "owner",
// scope, via }`; that reads as the legacy owner, an admin (A6).

import { LEGACY_OWNER_ID, LEGACY_OWNER_NAME, type TeamRole, type TokenScope, type UserRecord } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api, type Providers, type RawSession } from "./api";

/** A team the user is in, with its name when the session carried one. */
export type MyTeam = { id: string; role: TeamRole; slug?: string; name?: string };

export type Me = {
  /** null for a team service token (never a browser session, but the API allows it). */
  uid: string | null;
  name: string;
  email: string | null;
  admin: boolean;
  scope: TokenScope;
  via: string;
  /** teamId -> role. */
  teams: Record<string, TeamRole>;
  /** The same teams, with names when the session had them. */
  teamList: MyTeam[];
  /** The full record, when the server sent one. */
  user: UserRecord | null;
  /** The server predates users and teams: there is only the owner. */
  legacy: boolean;
};

const isRole = (r: unknown): r is TeamRole => r === "owner" || r === "member";
const isScope = (s: unknown): s is TokenScope => s === "admin" || s === "rw" || s === "ro";

/** Teams as `{ teamId: role }`, or a list of `{ id | teamId, role, slug?, name? }`. */
export function parseTeams(raw: unknown): MyTeam[] {
  if (Array.isArray(raw)) {
    const out: MyTeam[] = [];
    for (const t of raw) {
      if (!t || typeof t !== "object") continue;
      const o = t as Record<string, unknown>;
      const id = typeof o.id === "string" ? o.id : typeof o.teamId === "string" ? o.teamId : null;
      if (!id || !isRole(o.role)) continue;
      out.push({
        id,
        role: o.role,
        ...(typeof o.slug === "string" ? { slug: o.slug } : {}),
        ...(typeof o.name === "string" ? { name: o.name } : {}),
      });
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).flatMap(([id, role]) => (isRole(role) ? [{ id, role }] : []));
  }
  return [];
}

/** null when not signed in. */
export function toMe(raw: RawSession): Me | null {
  if (!raw.authenticated) return null;
  const teamList = parseTeams(raw.teams);
  const teams = Object.fromEntries(teamList.map((t) => [t.id, t.role]));
  const via = raw.via ?? "session";
  if (raw.user === undefined) {
    // Before PLAN-AUTH: the owner (actor "owner") or an API token.
    const admin = raw.admin ?? raw.scope === "admin";
    return {
      uid: LEGACY_OWNER_ID,
      name: LEGACY_OWNER_NAME,
      email: null,
      admin,
      scope: isScope(raw.scope) ? raw.scope : admin ? "admin" : "rw",
      via,
      teams,
      teamList,
      user: null,
      legacy: true,
    };
  }
  const u = raw.user;
  if (u === null) {
    // A team service token: no person.
    return { uid: null, name: "Team token", email: null, admin: false, scope: isScope(raw.scope) ? raw.scope : "rw", via, teams, teamList, user: null, legacy: false };
  }
  const admin = raw.admin ?? u.role === "admin";
  return {
    uid: u.id,
    name: u.name || u.email || "You",
    email: u.email ?? null,
    admin,
    scope: isScope(raw.scope) ? raw.scope : admin ? "admin" : "rw",
    via,
    teams,
    teamList,
    user: isFullRecord(u) ? u : null,
    legacy: false,
  };
}

function isFullRecord(u: Partial<UserRecord>): u is UserRecord {
  return typeof u.id === "string" && typeof u.role === "string" && Array.isArray(u.identities);
}

// ---------------------------------------------------------------------------
// The store

let current: Me | null = null;
const listeners = new Set<() => void>();

export function getMe(): Me | null {
  return current;
}

export function setMe(me: Me | null): void {
  current = me;
  for (const l of listeners) l();
}

/** Re-reads the session (after a profile change). Keeps the old value on failure. */
export async function refreshMe(): Promise<Me | null> {
  const me = toMe(await Api.session());
  setMe(me);
  return me;
}

export function useMe(): Me | null {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return current;
}

// ---------------------------------------------------------------------------
// Sign-in methods (GET /api/auth/providers)

let providers: Promise<Providers | null> | null = null;

/**
 * What the login page offers. null when the server has no `/api/auth/providers`
 * (from before users and teams): then only the owner password works.
 */
export function loadProviders(): Promise<Providers | null> {
  providers ??= Api.providers().then(
    (p) => p,
    (e: unknown) => {
      providers = null; // ask again next time (offline, or a deploy in between)
      void e;
      return null;
    },
  );
  return providers;
}
