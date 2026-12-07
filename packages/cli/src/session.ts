// GET /api/session, read leniently: servers from before PLAN-AUTH answer
// { authenticated, actor, scope, via }; newer ones add the user and their teams
// (as a list, or as a teamId -> role map).

import type { TeamRecord, TokenScope, UserRecord } from "@gunk/shared";
import type { Client } from "./client";

export type SessionTeam = { id: string; slug: string | null; name: string | null; role: string };

export type Session = {
  authenticated: boolean;
  user: Pick<UserRecord, "id" | "name" | "email"> & Partial<UserRecord>;
  admin: boolean;
  teams: SessionTeam[];
  scope: TokenScope | null;
  via: string | null;
  actor: string | null;
};

type RawSession = {
  authenticated?: boolean;
  user?: Partial<UserRecord> | null;
  admin?: boolean;
  teams?: unknown;
  scope?: TokenScope;
  via?: string;
  actor?: string;
};

export function normalizeSession(raw: RawSession): Session {
  const u = raw.user ?? null;
  const actor = raw.actor ?? (u?.id ? `user:${u.id}` : null);
  const user = {
    ...(u ?? {}),
    id: u?.id ?? actor ?? "",
    name: u?.name ?? actor ?? "unknown",
    email: u?.email ?? null,
  };
  return {
    authenticated: raw.authenticated === true,
    user,
    admin: raw.admin ?? u?.role === "admin",
    teams: normalizeTeams(raw.teams),
    scope: raw.scope ?? null,
    via: raw.via ?? null,
    actor,
  };
}

function normalizeTeams(t: unknown): SessionTeam[] {
  if (Array.isArray(t)) {
    return t
      .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
      .map((x) => {
        const team = (typeof x.team === "object" && x.team !== null ? x.team : x) as Record<string, unknown>;
        return {
          id: String(team.id ?? x.teamId ?? ""),
          slug: typeof team.slug === "string" ? team.slug : null,
          name: typeof team.name === "string" ? team.name : null,
          role: String(x.role ?? "member"),
        };
      });
  }
  if (t && typeof t === "object") return Object.entries(t as Record<string, unknown>).map(([id, role]) => ({ id, slug: null, name: null, role: String(role) }));
  return [];
}

export async function getSession(client: Client): Promise<Session> {
  return normalizeSession(await client.json<RawSession>("GET", "/api/session"));
}

/** Fills in slugs and names the session left out, from GET /api/teams (best effort). */
export async function withTeamNames(client: Client, s: Session): Promise<Session> {
  if (s.teams.every((t) => t.slug)) return s;
  const teams = await listTeams(client).catch(() => []);
  const byId = new Map(teams.map((t) => [t.id, t]));
  return { ...s, teams: s.teams.map((t) => ({ ...t, slug: t.slug ?? byId.get(t.id)?.slug ?? null, name: t.name ?? byId.get(t.id)?.name ?? null })) };
}

export type TeamRow = TeamRecord & { role?: string; memberCount?: number };

export async function listTeams(client: Client, opts: { archived?: boolean } = {}): Promise<TeamRow[]> {
  const r = await client.json<{ teams?: TeamRow[] } | TeamRow[]>("GET", "/api/teams", { query: { archived: opts.archived ? 1 : undefined } });
  return Array.isArray(r) ? r : (r.teams ?? []);
}

/** "Ada Lovelace <ada@x.io>", or the actor for a token from before PLAN-AUTH. */
export function who(s: Session): string {
  return s.user.email ? `${s.user.name} <${s.user.email}>` : s.user.name;
}
