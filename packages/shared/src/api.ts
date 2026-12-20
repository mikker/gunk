// HTTP response bodies of /api (PLAN §5.1, PLAN-AUTH §4.1), as the server's
// api.ts, api-auth.ts and api-admin.ts send them, for the CLI and web UI to
// read. FROZEN: changing them needs the Lead's sign-off.
//
// Note the item key: RPC's ItemSnapshot calls the meta `meta`; every HTTP
// response calls it `item`.

import type { ItemSnapshot, ListPage, OrgSettings, Principal, TeamRole } from "./rpc";
import type {
  ApiTokenRecord,
  CapabilityRole,
  InviteRecord,
  OwnerItemMeta,
  TeamRecord,
  TokenScope,
  UserRecord,
} from "./types";

// ---------------------------------------------------------------------------
// Sign-in

/** A team the signed-in principal belongs to. */
export type SessionTeam = { id: string; slug: string; name: string; role: TeamRole };

/**
 * GET /api/session (signed in), and the body of a successful login,
 * registration or GitHub sign-in. `user` is null for a team service token.
 */
export type SessionInfo = {
  authenticated: true;
  actor: string;
  user: UserRecord | null;
  teams: SessionTeam[];
  admin: boolean;
  scope: TokenScope;
  via: Principal["via"];
};

/** GET /api/session without a (valid) session, and DELETE /api/session. */
export type SignedOut = { authenticated: false };

/** GET /api/session. */
export type SessionResponse = SessionInfo | SignedOut;

/** GET /api/auth/providers: what the login page offers. */
export type AuthProviders = {
  /** GitHub sign-in is configured. */
  github: boolean;
  /** Where GitHub sign-in starts (GITHUB_BASE_URL's authorize endpoint), if configured: the iOS app lets its web view go there and nowhere else. */
  githubAuthorizeUrl?: string;
  password: true;
  /** OWNER_PASSWORD is set: a login without an email signs in as the legacy owner. */
  legacyPassword: boolean;
  /** "" = the UI falls back to the host name. */
  orgName: string;
};

// ---------------------------------------------------------------------------
// Items

/** GET /api/items/:item. `body` and `data` are absent with ?body=0 / ?data=0. */
export type ItemResponse = Omit<ItemSnapshot, "meta"> & { item: OwnerItemMeta };

/** PATCH /api/items/:item. */
export type ItemMetaResponse = { item: OwnerItemMeta };

/**
 * POST /api/items (201) and POST /api/items/:item/share. A URL is null while
 * that link is inactive (view: linkAccess "read" or "write"; edit: "write").
 */
export type ShareResponse = { item: OwnerItemMeta; viewUrl: string | null; editUrl: string | null };

/** POST /api/items/:item/open: an owner capability URL. `expiresAt` is ISO 8601; `role` echoes the request. */
export type OpenResponse = { url: string; expiresAt: string; role: CapabilityRole };

/** GET /api/items: `{ items, cursor }`, newest updatedAt first. */
export type ItemsResponse = ListPage;

// ---------------------------------------------------------------------------
// People and settings

/** What non-admins see of other users in GET /api/users. */
export type UserSummary = Pick<UserRecord, "id" | "name" | "email" | "role" | "status">;

/** GET /api/users: full records for an admin acting as admin, summaries for everyone else. */
export type UsersResponse = { users: UserRecord[] | UserSummary[] };

/** PATCH /api/users/:user, PATCH /api/me. */
export type UserResponse = { user: UserRecord };

/** GET /api/teams. */
export type TeamsResponse = { teams: TeamRecord[] };

/** GET /api/invites. */
export type InvitesResponse = { invites: InviteRecord[] };

/** GET /api/tokens. */
export type TokensResponse = { tokens: ApiTokenRecord[] };

/**
 * GET and PATCH /api/settings. The server sends OrgSettings bare, not wrapped
 * in `{ settings }`; the alias names it beside the others.
 */
export type SettingsResponse = OrgSettings;
