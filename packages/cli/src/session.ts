// GET /api/session (PLAN-AUTH §4.1) and GET /api/teams, as the CLI reads them.

import type { SessionInfo, SessionResponse, TeamRecord, TeamsResponse, TokenScope } from "@gunk/shared";
import type { Client } from "./client";

/**
 * A server from before PLAN-AUTH answers `{ authenticated, actor, scope, via }`:
 * no user and no teams. Read as a session with no person, where the actor
 * stands in for the user. The one place the CLI minds older servers.
 */
type PreAuthSession = { authenticated: true; actor: string; scope: TokenScope; via: string; user?: undefined };

function fromPreAuth(s: PreAuthSession): SessionInfo {
  return { authenticated: true, actor: s.actor, user: null, teams: [], admin: s.scope === "admin", scope: s.scope, via: s.via as SessionInfo["via"] };
}

export async function getSession(client: Client): Promise<SessionResponse> {
  const s = await client.json<SessionResponse | PreAuthSession>("GET", "/api/session");
  return s.authenticated && s.user === undefined ? fromPreAuth(s) : (s as SessionResponse);
}

export async function listTeams(client: Client, opts: { archived?: boolean } = {}): Promise<TeamRecord[]> {
  return (await client.json<TeamsResponse>("GET", "/api/teams", { query: { archived: opts.archived ? 1 : undefined } })).teams;
}

/** "Ada Lovelace <ada@x.io>", or the actor for a team token (or a server from before PLAN-AUTH). */
export function who(s: SessionInfo): string {
  if (!s.user) return s.actor;
  return s.user.email ? `${s.user.name} <${s.user.email}>` : s.user.name;
}
