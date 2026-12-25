// Who is signed in (PLAN-AUTH §2.1, §4.4), from `GET /api/session`, for every
// page: whether to show the app or the login page, the header's menu, the team
// switcher, what the share dialog offers. One store: signing in, out, or a 401
// anywhere all go through setMe.

import type { AuthProviders, SessionResponse, SessionTeam, TeamRole, TokenScope, UserRecord } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api, ApiError } from "./api";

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
  /** The same teams, with their slugs and names. */
  teamList: SessionTeam[];
  /** null for a team service token. */
  user: UserRecord | null;
};

/** null when not signed in. */
export function toMe(s: SessionResponse): Me | null {
  if (!s.authenticated) return null;
  const teams = Object.fromEntries(s.teams.map((t) => [t.id, t.role]));
  const base = { admin: s.admin, scope: s.scope, via: s.via, teams, teamList: s.teams, user: s.user };
  // A team service token: no person.
  if (!s.user) return { ...base, uid: null, name: "Team token", email: null };
  return { ...base, uid: s.user.id, name: s.user.name || s.user.email || "You", email: s.user.email };
}

// ---------------------------------------------------------------------------
// The store

/** "offline": the session check never reached the server (the installed app, opened offline). */
export type Auth = "unknown" | "in" | "out" | "offline";

let current: Me | null = null;
let auth: Auth = "unknown";
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function getMe(): Me | null {
  return current;
}

/** Calls `l` whenever who is signed in (or their record) changes. Returns the unsubscribe. */
export function subscribeMe(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Signed in as `me`, or (null) signed out. */
export function setMe(me: Me | null): void {
  current = me;
  auth = me ? "in" : "out";
  emit();
}

/** Reads the session: in or out, or offline when the server can't be reached (keeping who was in). */
export async function checkSession(): Promise<void> {
  try {
    setMe(toMe(await Api.session()));
  } catch (e) {
    if (e instanceof ApiError) return setMe(null);
    auth = "offline";
    emit();
  }
}

/** Re-reads the session (after a profile change). Throws, keeping the old value, on failure. */
export async function refreshMe(): Promise<Me | null> {
  const me = toMe(await Api.session());
  setMe(me);
  return me;
}

function useStore<T>(read: () => T): T {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return read();
}

export function useMe(): Me | null {
  return useStore(() => current);
}

export function useAuth(): Auth {
  return useStore(() => auth);
}

// ---------------------------------------------------------------------------
// Sign-in methods (GET /api/auth/providers)

let providers: Promise<AuthProviders> | null = null;

/** What the login page offers. Rejects when the server can't say (offline, or a deploy in between); the next call asks again. */
export function loadProviders(): Promise<AuthProviders> {
  providers ??= Api.providers().catch((e: unknown) => {
    providers = null;
    throw e;
  });
  return providers;
}
