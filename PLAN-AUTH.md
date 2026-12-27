# Gunk — Users & Teams (PLAN-AUTH)

> Native users and teams for a single-org Gunk instance. Extends [PLAN.md](PLAN.md);
> its D1–D9 still hold. This plan replaces PLAN §1's non-goal "multiple users,
> teams or RBAC" and amends §2.2, §3.2, §4 and §5.1.

---

## 0. Decisions

| # | Decision | Why |
|---|---|---|
| A1 | **One instance is one org.** Users and teams live in the single `IndexDO`. No org table, no tenant column. | The user settled it; one catalog keeps listing a single query. |
| A2 | **Access is per item: an owner, an optional team, and three levels**: `teamAccess`, `orgAccess` and the existing `linkAccess`, each `none \| read \| write`. "Private" is all three `none`. | It's D5 extended inwards. No ACL lists, no per-user shares. |
| A3 | **`ItemDO` decides every item-level access question itself,** from `ItemMeta` plus what the Worker puts in the `Grant` (uid, admin bit, team memberships). It never calls `IndexDO` to authorize. | Single-item reads and writes stay one round trip; artifacts never touch `IndexDO`. |
| A4 | **The Worker resolves a principal (user, teams, sessionVersion, status) from `IndexDO` for `/api` and `/mcp` only, cached per isolate for 15 s.** `/c/` and `/s/` never resolve principals. | Keeps the PLAN §3.2 rule: `IndexDO` is never on the artifact hot path. |
| A5 | **Owner capabilities carry the uid and the role resolved at mint time,** and are fenced by `accessVersion` as today. Any change to `ownerId`, `teamId`, `teamAccess`, `orgAccess` or `linkAccess` bumps `accessVersion`. | A cap stays one HMAC check plus one integer compare in `ItemDO`. |
| A6 | **Legacy data needs no rewrite.** A fixed user `usr_owner` (admin) is seeded; an `ItemMeta` without `ownerId` reads as owned by `usr_owner`; old index rows, tokens and cookies map to it. | Existing items, tokens, links and sessions keep working on deploy. |
| A7 | **`OWNER_PASSWORD` and `BOOTSTRAP_TOKEN` stay, as credentials of `usr_owner`.** The bootstrap token is break-glass admin even if `usr_owner` is demoted or disabled. | No first-run ceremony; the first admin is always reachable. |
| A8 | **GitHub OAuth (web flow + PKCE) and email + password via invite** ship first. Generic OIDC comes later on the same `identities` table. | GitHub is what the user asked for first; OIDC needs JWKS handling and is a clean add-on. |
| A9 | **Nothing sends email.** Invites and password resets are links an admin copies. | No mail dependency; works air-gapped. |
| A10 | **No remote avatars.** People render as initials in a palette colour. | The trusted CSP is `img-src 'self' blob: data:`; we keep it. |
| A11 | **Items can be team-owned** (`ownerId: null`, `teamId` set). Team service tokens create team-owned items. | Shared docs and bots outlive the person who made them. |

---

## 1. Data model

### 1.1 IDs

| Thing | Format | Notes |
|---|---|---|
| User | `usr_` + ULID (lowercase), e.g. `usr_01j9…` | `usr_owner` is the reserved legacy owner. |
| Team | `team_` + ULID | Also has a unique `slug` (`isValidSlug`), used in URLs and the CLI. |
| Invite | `inv_` + 16 random bytes b64url | The secret is separate (below). |
| Token | `tok_…` (unchanged) | |

Not HMAC-tagged: they never address a Durable Object. Helpers `mintUserId()`,
`mintTeamId()`, `LEGACY_OWNER_ID = "usr_owner"` go in a new `shared/src/principal.ts`
(a new module, not a contract change).

### 1.2 `IndexDO` schema

New tables (created in `SCHEMA`, so new and old databases both get them):

```sql
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,                    -- usr_…
  email TEXT UNIQUE,                      -- lowercased; NULL allowed (usr_owner before setup, GitHub users with no public email)
  name TEXT NOT NULL,
  role TEXT NOT NULL,                     -- 'admin' | 'member'
  status TEXT NOT NULL,                   -- 'active' | 'disabled'
  password_hash TEXT,                     -- 'pbkdf2-sha256$<iter>$<salt>$<hash>' or NULL
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS identities(
  provider TEXT NOT NULL,                 -- 'github' (later 'oidc:<issuer>')
  subject TEXT NOT NULL,                  -- GitHub numeric user id, as text
  user_id TEXT NOT NULL REFERENCES users(id),
  login TEXT,                             -- GitHub login, for display
  email TEXT,                             -- verified email at link time
  created_at TEXT NOT NULL,
  PRIMARY KEY(provider, subject)
);
CREATE INDEX IF NOT EXISTS identities_by_user ON identities(user_id);
CREATE TABLE IF NOT EXISTS teams(
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT                        -- soft delete; IDs and slugs are never reused
);
CREATE TABLE IF NOT EXISTS team_members(
  team_id TEXT NOT NULL REFERENCES teams(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,                     -- 'owner' | 'member'
  added_at TEXT NOT NULL,
  PRIMARY KEY(team_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_members_by_user ON team_members(user_id);
CREATE TABLE IF NOT EXISTS invites(
  id TEXT PRIMARY KEY,                    -- inv_…
  secret_hash TEXT NOT NULL UNIQUE,       -- sha256b64url('gunk:invite:' + secret)
  kind TEXT NOT NULL,                     -- 'join' | 'reset'
  email TEXT,                             -- join: optional lock; reset: NULL
  user_id TEXT,                           -- reset: the user whose password it sets
  role TEXT NOT NULL DEFAULT 'member',    -- join: role the new user gets
  team_id TEXT, team_role TEXT,           -- join: optional team to add them to
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,               -- default 7 days (reset: 24 h)
  used_at TEXT, used_by TEXT
);
CREATE TABLE IF NOT EXISTS device_codes(  -- CLI device flow (§4.1)
  device_hash TEXT PRIMARY KEY,           -- sha256 of the device code the CLI holds
  user_code TEXT NOT NULL UNIQUE,         -- 'BCDF-GHJK' shown to the human
  client_name TEXT NOT NULL,              -- e.g. 'gunk cli on mbp'
  status TEXT NOT NULL,                   -- 'pending' | 'approved' | 'denied' | 'done'
  user_id TEXT, token_id TEXT,
  token_plain TEXT,                       -- set on approve, cleared on the first successful poll
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL   -- 10 min
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- 'org_name', 'signup' ('invite' | 'allowlist'), 'allowed_github_orgs' (JSON array),
  -- 'allowed_email_domains' (JSON array), 'default_org_access' ('none' | 'read')
CREATE TABLE IF NOT EXISTS schema_info(version INTEGER NOT NULL);   -- workerd refuses PRAGMA user_version
```

Changed tables:

```sql
-- items: four new columns + indexes
ALTER TABLE items ADD COLUMN owner_id TEXT DEFAULT 'usr_owner';      -- NULL = team-owned
ALTER TABLE items ADD COLUMN team_id TEXT;
ALTER TABLE items ADD COLUMN team_access TEXT NOT NULL DEFAULT 'none';
ALTER TABLE items ADD COLUMN org_access TEXT NOT NULL DEFAULT 'none';
CREATE INDEX IF NOT EXISTS items_by_owner ON items(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS items_by_team  ON items(team_id, updated_at DESC);

-- tokens: rebuilt (the global UNIQUE(name) has to go; SQLite can't drop it in place)
CREATE TABLE tokens_v2(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,                    -- 'user:<uid>' for user tokens, 'token:<name>' for team tokens
  scope TEXT NOT NULL,                    -- 'admin' | 'rw' | 'ro'
  user_id TEXT,                           -- user tokens; NULL for team service tokens
  team_id TEXT,                           -- team tokens: the one team it acts in
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  CHECK ((user_id IS NULL) <> (team_id IS NULL))
);
CREATE UNIQUE INDEX tokens_v2_name ON tokens_v2(coalesce(user_id, team_id), name);
```

**Migration (`migrate()` in `index-do.ts`, versioned through `schema_info`, one `transactionSync`):**

1. Add the `items` columns if missing (the same column-sniffing the excerpt migration uses).
2. Rebuild `tokens` into `tokens_v2`: every existing row gets `user_id = 'usr_owner'`,
   `created_by = 'usr_owner'`, and **keeps its `actor` (`token:<name>`)** so history
   attribution is unchanged. Drop `tokens`, rename `tokens_v2` to `tokens`.
3. `INSERT OR IGNORE` `usr_owner`: name "Owner", email NULL, role admin, status active,
   no password, `session_version 0`.
4. Settings defaults: `signup = 'invite'`, `default_org_access = 'none'`, `org_name = ''`
   (the UI falls back to the host name).

Old index rows default to `owner_id = 'usr_owner'`, no team, `none`/`none`: exactly
"private to the owner", which is what they were.

**Rules kept in `IndexDO`:** an `admin` can't demote or disable the last active admin
(`usr_owner` counts); emails are lowercased and trimmed; a team always has at least one
owner (removing the last owner is a `conflict`).

### 1.3 `ItemMeta` additions (contract: `types.ts`)

```ts
/** Who inside the org may reach an item, beyond its owner (A2). */
export type MemberAccess = "none" | "read" | "write";   // same literals as LinkAccess, separate name

export type ItemMeta = {
  // …unchanged fields…

  // Ownership and org access (PLAN-AUTH §1.3)
  /** The owning user; null = owned by `teamId` (its team owners manage it). Legacy items: LEGACY_OWNER_ID. */
  ownerId: string | null;
  /** The item's team, or null for a personal item. Required when ownerId is null. */
  teamId: string | null;
  /** What members of `teamId` get. "none" when teamId is null. */
  teamAccess: MemberAccess;
  /** What every active user of the instance gets. */
  orgAccess: MemberAccess;
};
```

- `accessVersion` doc changes to: "Bumped on any change of `linkAccess`, a token
  generation, `ownerId`, `teamId`, `teamAccess` or `orgAccess`, and on deletion."
- **Lazy normalisation in `store.readMeta`:** a stored meta without `ownerId` reads as
  `{ ownerId: LEGACY_OWNER_ID, teamId: null, teamAccess: "none", orgAccess: "none" }`.
  It is written back with the next meta write. `ItemDO` `SCHEMA_VERSION` 3 adds the
  `people` table (below) and needs no data migration, so it queues no index push.
- Invariant enforced in `Item.create` / `Item.share`: `ownerId === null ⇒ teamId !== null`;
  `teamId === null ⇒ teamAccess === "none"`.
- `ItemDO` gains `people(uid PK, name, updated_at)`: the display names of users who
  opened capabilities here, so cap sockets and history show real names without
  `IndexDO` (§3.4).

`IndexRow` gets `ownerId`, `teamId`, `teamAccess`, `orgAccess`; `INDEXED_FIELDS` adds
the same four, so any access change pushes the index at once (`pushIndexNow`, as
`share` already does). `IndexDO.upsert` defaults missing fields of an old outbox
payload to the legacy values.

`Attribution` gets one optional field: `name?: string` (the display name at write
time). Actors: `user:<uid>` for users (sessions, user tokens, caps), `token:<name>`
for team service tokens, `guest:<hash>` unchanged, `owner` and `token:bootstrap`
remain only in old records. `Peer` (protocol.ts) gets `name?: string`;
`HistoryEntry` gets `actorName?: string`.

---

## 2. Authentication

### 2.1 Principals

After authentication every `/api` and `/mcp` request has:

```ts
// shared/src/rpc.ts (contract) — replaces Grant { kind: "owner" }
export type TeamRole = "owner" | "member";

export type Principal = {
  /** null for a team service token. */
  uid: string | null;
  name: string;
  admin: boolean;
  /** Team memberships: teamId → role. A team token has exactly { [its team]: "member" }. */
  teams: Record<string, TeamRole>;
  scope: TokenScope;               // session: "admin" if admin else "rw"; token: its scope, capped (below)
  via: "session" | "bootstrap" | "token" | "legacy_password";
  tokenId?: string;
};
```

`IndexDORpc.principal(uid)` returns `{ user, teams, sessionVersion }`; the Worker caches
it per isolate for `LIMITS.principalCacheMs = 15 s` (hits only; misses aren't cached)
and drops the entry on any local change to that user. A disabled user resolves to
null, which is 401 everywhere.

Token scope is capped by the user: `admin` scope only works while the user is an
admin (otherwise it behaves as `rw`); creating an `admin` token as a non-admin is
`forbidden`.

### 2.2 Session cookie (contract: `session.ts`)

```ts
export type SessionPayload = {
  /** User ID. */
  u: string;
  /** The user's session_version when signed. A mismatch = logged out. */
  v: number;
  /** Expiry, seconds since epoch. */
  e: number;
  /** Nonce. */
  n: string;
};
export function signSession(key: SigningKey, p: { uid: string; version: number; expiresAtMs: number }): Promise<string>;
```

- Same cookie name, flags and HMAC purpose (`session`).
- **Legacy cookies** (`{e, n}` only) verify as `{ u: "usr_owner", v: 0 }`, so a logged-in
  owner stays logged in across the deploy, and "log out everywhere" on `usr_owner` kills them.
- **Revocation:** `DELETE /api/session?all=1`, a password change, a role change, disabling
  the user, or an admin's "Revoke sessions" bumps `users.session_version`. The isolate
  that made the change forgets the principal at once; every other isolate within
  `principalCacheMs` (15 s). API tokens are revoked by deleting them (60 s token cache,
  as today); disabling a user rejects all their tokens within 15 s because the
  principal lookup fails.
- Lifetime stays `LIMITS.sessionTtlMs` (30 days).

### 2.3 GitHub OAuth

Configured by env (§6). Absent `GITHUB_CLIENT_ID`, the button isn't shown and the routes 404.

1. `GET /api/auth/github?return=/_/items/…&mode=login|link` (top-level navigation)
   - `return` must start with `/_/`; else `/_/`.
   - Mints `state` (16 random bytes) and a PKCE `verifier`. Sets cookie
     `gunk_oauth = b64url({s, pv, r, m, x, inv?}).sig` (HMAC purpose **`oauth`**,
     `HttpOnly; SameSite=Lax; Path=/api/auth/; Max-Age=600; Secure` on https).
     `inv` is an invite secret when the flow started from an invite page.
     `mode=link` requires a valid session (attaches GitHub to the current user).
   - 302 to `${GITHUB_BASE_URL}/login/oauth/authorize?client_id&redirect_uri=${origin}/api/auth/github/callback&scope=read:user user:email[ read:org]&state&code_challenge&code_challenge_method=S256`.
     `read:org` only when `allowed_github_orgs` is non-empty.
2. `GET /api/auth/github/callback?code&state`
   - Cookie valid, unexpired, `state` equal (constant time); clear the cookie in every response.
   - POST `${GITHUB_BASE_URL}/login/oauth/access_token` (`Accept: application/json`,
     client secret, code, verifier). GET `${GITHUB_API_URL}/user` and `/user/emails`
     (keep **verified** emails only). With an org allowlist: `GET /user/memberships/orgs/{org}`
     must be `state: active` for at least one org. The GitHub token is then dropped,
     never stored.
   - **Resolve the user, in order:**
     1. `mode=link`: attach `(github, id)` to the session user (`conflict` if linked elsewhere).
     2. An identity `(github, id)` exists → that user.
     3. `inv` present → redeem the invite (§2.4) as a new user, link the identity.
     4. A verified GitHub email equals an existing active user's email, **and that
        user's email is verified here** (`users.email_verified`: set by an email-locked
        invite or by GitHub, cleared when the email changes) → link and log in. An email
        someone only typed in never attracts another person's GitHub account.
     5. `signup = allowlist` and (an allowed org matched, or a verified email's domain
        is in `allowed_email_domains`) → create a `member`, link, log in (JIT provisioning).
     6. Else → redirect to `/_/login?error=not_invited`.
   - Disabled user → `/_/login?error=disabled`. Success: set the session cookie,
     update `last_login_at`, 302 to `r`.
- Outbound `fetch` to GitHub is plain Web platform; it behaves the same on Workers and
  workerd. `GITHUB_BASE_URL`/`GITHUB_API_URL` also make GitHub Enterprise Server work and
  let e2e tests point at a fake.

### 2.4 Email, password and invites

**Hashing** (`shared/src/password.ts`, new helper module): PBKDF2-SHA256 via
`crypto.subtle.deriveBits`, 16-byte random salt, 32-byte output, **100 000 iterations**
(workerd's ceiling). Stored as `pbkdf2-sha256$100000$<salt>$<hash>`, so the count can
change later; a login with an older count rehashes. Passwords: 10–256 chars, no other
rules. Hashing runs in the **Worker**, never in `IndexDO`, so the singleton never burns
CPU on it.

**Invites** (admin, or a team owner for their own team with `role: member`):

- `POST /api/invites { email?, role?: "member"|"admin", teamId?, teamRole?, ttl? }` →
  `{ invite, url }` where `url = ${origin}/_/invite#${inv_id}.${secret}`. The secret
  rides in the fragment, so it never reaches logs or a `Referer`. Shown once; only its
  hash is stored.
- `POST /api/auth/invite { invite }` (public) → `{ email, teamName, expiresAt, kind }`
  for the page to render, or `gone`/`not_found`.
- `POST /api/auth/register { invite, name, email, password }` (public, login-rate-limited):
  checks the invite (unused, unexpired, email matches the lock if set, email not taken),
  then in one `IndexDO` turn `redeemInvite` creates the user, adds team membership,
  marks the invite used. Sets the session cookie.
- Or the invite page offers "Continue with GitHub", which starts §2.3 with `inv`.
- **Password reset**: `POST /api/users/:id/reset` (admin) mints a `kind: reset` invite
  (24 h); redeeming it via `POST /api/auth/register { invite, password }` sets the
  password and bumps `session_version`.

**Login:** `POST /api/auth/login { email?, password }`

- With `email`: look up `{ uid, password_hash, status }` (`IndexDO.loginLookup`); verify
  (constant time; a missing user verifies against a fixed dummy hash so timing doesn't
  leak); session for that user.
- Without `email`, and `OWNER_PASSWORD` is non-empty: compared as today → session for
  `usr_owner` (`via: "legacy_password"`).
- The login gate (`createLoginGate`) keys on `ip` and on `ip|email`.
- `POST /api/session { password }` stays as an alias, so CLIs from before this change
  can still `gunk login --password-stdin`.

### 2.5 Bootstrap and migration

| Credential | Before | After |
|---|---|---|
| `OWNER_PASSWORD` | owner session | session as `usr_owner` while the env var is non-empty |
| `BOOTSTRAP_TOKEN` | admin bearer, actor `token:bootstrap` | the same; principal `usr_owner`, `admin: true` even if `usr_owner` was demoted or disabled (break glass) |
| Existing API tokens | admin/rw/ro, actor `token:<name>` | user tokens of `usr_owner`, same scope and actor |
| Existing session cookie | valid | valid as `usr_owner`, `v: 0` |
| Existing items | the owner's | `ownerId: usr_owner`, private; link tokens and their URLs unchanged |
| Outstanding `/c/` caps | valid until expiry | valid (legacy cap format reads as `usr_owner`, §3.3) |

Recommended path, shown as a banner in Settings while `OWNER_PASSWORD` is set: give
Owner an email and password or link GitHub, invite colleagues, then set
`OWNER_PASSWORD=` (empty) in the secrets file and redeploy. **The deploy scripts must
treat an explicitly empty value as "disabled" and not regenerate it** (today a
missing line is generated; an empty one must stay empty).

### 2.6 CLI device flow

- `POST /api/auth/device { clientName }` (public, rate-limited per IP) →
  `{ deviceCode, userCode, verificationUrl: "${origin}/_/device?code=BCDF-GHJK", interval: 5, expiresIn: 600 }`.
  `deviceCode` is 32 random bytes; `userCode` 8 chars from `BCDFGHJKLMNPQRSTVWXZ`.
- `/_/device` (logged-in UI) shows the client name, the code and the requesting IP;
  **Approve** → `POST /api/auth/device/approve { userCode }` (cookie, same-origin). That
  mints a user token (scope `rw`, or `admin` for admins if the CLI asked for it with
  `scope`) named after the client, and stores the plaintext in the row.
- `POST /api/auth/device/token { deviceCode }` → `authorization_pending` (as a `400`
  with `details.reason`), `slow_down`, `denied`, `expired`, or `{ token, user }`
  exactly once (the plaintext is wiped in the same turn).

---

## 3. Authorization

### 3.1 Grants (contract: `rpc.ts`)

```ts
export type Grant =
  | {
      kind: "user";
      uid: string | null;                 // null: a team service token
      admin: boolean;
      teams: Record<string, TeamRole>;
      scope: TokenScope;
    }
  | { kind: "cap"; uid: string; role: Role; accessVersion: number }
  | { kind: "link"; secret: string };     // unchanged

/** Adds `manage` and `member` to what a grant resolves to. */
export type ResolvedAccess = {
  role: Role;            // "owner" | "edit" | "view" — owner means "manages this item"
  write: boolean;
  /** An authenticated org user (not a link guest, not a cap): may touch files, title, tags, TTL, restore. */
  member: boolean;
  accessVersion: number;
};
```

`Grant { kind: "owner" }` is removed; every caller that built it now builds `user`.

### 3.2 The matrix (`server/src/access.ts`, pure)

For a `user` grant `g` at item `m`, collect every rule that matches and take the
**highest** role (owner > edit > view). No match → **`not_found`** (never `forbidden`,
so private items don't leak their existence to members).

| # | Rule | Role |
|---|---|---|
| U1 | `g.admin` (admin override; only with admin scope: an admin's rw/ro token is a member) | owner |
| U2 | `g.uid !== null && g.uid === m.ownerId` | owner |
| U3 | `m.teamId` and `g.teams[m.teamId] === "owner"` and (`m.ownerId === null` or `m.teamAccess !== "none"`) | owner |
| U4 | `m.teamId` and `g.teams[m.teamId]` and `m.teamAccess === "write"` | edit |
| U5 | `m.teamId` and `g.teams[m.teamId]` and `m.teamAccess === "read"` | view |
| U6 | `g.uid !== null && m.orgAccess === "write"` | edit |
| U7 | `g.uid !== null && m.orgAccess === "read"` | view |

Then `write = role !== "view" && g.scope !== "ro"`, `member = true`.

- A personal item (no team, or `teamAccess: none`) stays invisible to team owners;
  only its owner and admins see it.
- Team service tokens (`uid: null`) never get org access (U6, U7): they act in their
  team only.
- Admin override is silent in the UI's default lists (§3.5), and every write still
  records the admin's own actor.

`cap` and `link` grants resolve as today, with the role taken from the cap (§3.3) and
`member = false`.

**What each `ItemDO` method needs** (replaces the "owner" marks in `ItemDORpc`):

| Method | Needs |
|---|---|
| `getMeta`, `getItem`, `listHistory`, `listFiles`, `getData`, `getText`, `getPublicMeta`, `authorize` | any role |
| `writeData`, `putText`, `patchText`, facade writes, `_ws`/`_yjs` writes | `write` |
| `patchMeta` (title, slug, tags, pinned, ttl), `checkFileUpload`, `putFile`, `deleteFile`, `restore` | `member && write` |
| `share` (link, team, org, owner transfer), `delete` | role `owner` (and `write`) |
| `openCapability(role)` | `read`: any role; `write`: `write` |

`OwnerItemMeta` (rename deferred; it's the API shape) returns `viewToken`/`editToken`
only to callers with role `owner` and `write` (today's `canWrite` rule, extended).
`ItemSnapshot` gains `access: ResolvedAccess` so clients know what to show.

### 3.3 Owner capabilities (contract: `capability.ts`)

```ts
export type CapabilityPayload = {
  i: string;           // item ID
  r: Role;             // "view" | "edit" | "owner": the role resolved at mint time
  v: number;           // accessVersion
  e: number;           // expiry, s
  u: string;           // uid of the user who opened it
};
```

- `POST /api/items/:id/open { role?: "read"|"write" }` keeps its request shape.
  `openCapability` returns `{ accessVersion, role }`: the caller's resolved role,
  lowered to `view` when `read` was asked for. The Worker signs `{i, r, v, e, u}`.
  Team service tokens (no uid) can't open caps (`forbidden`).
- **Legacy caps** (4 keys, `r: "read"|"write"`, no `u`) still verify: `read → view`,
  `write → owner`, `u = usr_owner`. `parseCapability` accepts both shapes by key count.
  New caps are always the 5-key shape. Drop the legacy branch after 30 days
  (`ownerCapMaxTtlMs`).
- **Fencing:** unchanged. Any access change bumps `accessVersion`, which kills HTTP
  use of older caps at once and closes their sockets with `4003`; the web UI reopens
  and gets a cap for its new role (or a 404 if it lost access).
- **Not fenced: membership changes.** Removing someone from a team or disabling them
  doesn't touch item `accessVersion`s, so caps they already hold work until expiry.
  Bound it: **caps whose role came from team or org rules (U3–U7) expire after at most
  `LIMITS.memberCapMaxTtlMs = 24 h`**; caps from U1/U2 keep the 30-day ceiling. The web
  UI asks for 1 h and renews, as today.
- **Relaunch** (`server/src/open.ts`, `shared/src/relaunch.ts`): a page navigation
  (`Sec-Fetch-Dest: document`) to `/c/<cap>/<path>` whose cap is correctly signed but
  expired or fenced is a 302 to `/_/open/<id>?path=<path>`; everything else keeps
  the 403. `/_/open/<id>` opens the best role for the session's user (cap at most
  30 days, members' 24 h) and 302s to the same path under it, or falls to the web UI
  (sign-in, then the same through the API, or "can't open"). An app's manifest under
  a cap starts there, so home-screen apps outlive their caps.
- The cap `Caller.by` is `{ actor: "user:<u>" }`; `ItemDO` fills `name` from its
  `people` table, which `openCapability` upserts from `caller.by.name` (one write only
  when the name changed). Presence and history show real names; no `IndexDO` call.

### 3.4 External links

Untouched: `linkAccess`, view/edit token generations, `/s/<token>/…`, the guest role,
rate limits and attribution. Who may change them moves from "the owner" to "role
`owner`" (U1–U3). `Grant.link` is unchanged and still resolves inside `ItemDO` alone.

### 3.5 Listing and search

`IndexDORpc.list(query, viewer)`; the Worker passes `viewer` from the principal, never
from the client:

```ts
export type Viewer = { uid: string | null; admin: boolean; teams: Record<string, TeamRole> };
export type ListQuery = {
  // …existing q, tag, linkAccess, pinned, limit, cursor…
  /** Which slice: default "visible" (everything the viewer can open, but admin override excluded). */
  scope?: "visible" | "mine" | "team" | "org" | "all";   // "all" = admin only: every item
  /** Team ID or slug: only that team's items (implies visibility as below). */
  team?: string;
};
```

Visibility predicate (bound as JSON arrays through `json_each`):

```sql
(  owner_id = :uid
OR (:uid IS NOT NULL AND org_access <> 'none')
OR (team_id IN (SELECT value FROM json_each(:member_teams)) AND team_access <> 'none')
OR (team_id IN (SELECT value FROM json_each(:owner_teams))  AND owner_id IS NULL) )
```

`scope=mine` → `owner_id = :uid`; `team` → `team_id = :team AND <visibility>`;
`org` → `org_access <> 'none'`; `all` (admin) → no predicate. `IndexRow` returns the
access columns, and the API adds `ownerName`/`teamSlug` from the same `IndexDO` turn
(a join on `users` and `teams`). The index is eventually consistent; `ItemDO` stays
the authority on every open.

---

## 4. Surface changes

### 4.1 HTTP routes (contract: `routes.ts`)

New `ApiRoute` names (bodies JSON; "public" = no auth, login-origin check):

```
GET    /api/auth/providers                 public  { github: boolean, password: true, legacyPassword: boolean, orgName }
POST   /api/auth/login                     public  { email?, password }               -> session + Set-Cookie
GET    /api/auth/github                    public  ?return=&mode=login|link&invite?    -> 302
GET    /api/auth/github/callback           public                                      -> 302
POST   /api/auth/invite                    public  { invite }                          -> invite preview
POST   /api/auth/register                  public  { invite, name?, email?, password } -> session
POST   /api/auth/device                    public  { clientName, scope? }              -> device codes
POST   /api/auth/device/token              public  { deviceCode }                      -> { token, user } once
POST   /api/auth/device/approve            cookie  { userCode, approve: boolean }

GET    /api/session                        (exists) now { authenticated, user?, teams?, admin?, scope?, via? }
DELETE /api/session                        (exists) ?all=1 bumps session_version
PATCH  /api/me                             { name?, email?, currentPassword?, password?: { current?, next } }
                                           email and password: cookie only; a new email needs currentPassword if set
DELETE /api/me/identities/:provider        unlink (refused if it's the only way in)

GET    /api/users                          members: [{ id, name, email, role, status }]
PATCH  /api/users/:user                    admin: { role?, status?, name? }; { revokeSessions: true }
POST   /api/users/:user/reset              admin -> { url } (reset invite)

GET    /api/invites | POST /api/invites | DELETE /api/invites/:invite    admin, or team owner for own team

GET    /api/teams                          all teams (members see all names; it's one org)
POST   /api/teams                          admin, or any member if settings allow  { slug, name } (creator = owner)
GET    /api/teams/:team                    { team, members }
PATCH  /api/teams/:team                    team owner/admin { name?, slug?, archived? }
PUT    /api/teams/:team/members/:user      team owner/admin { role }
DELETE /api/teams/:team/members/:user      team owner/admin, or self (leave)

GET    /api/settings | PATCH /api/settings admin

GET    /api/tokens                         own tokens; admin: ?all=1
POST   /api/tokens                         { name, scope, teamId?, ttl? } teamId = team service token (team owner/admin)
DELETE /api/tokens/:id                     own, team owner for team tokens, admin
```

Changed: `POST /api/items` accepts `teamId?` (or `team` slug), `teamAccess?`, `orgAccess?`
(defaults: `teamAccess "write"` when a team is given, `orgAccess` from settings). The
caller must be a member of the team; a team token always creates in its team, team-owned.
`POST /api/items/:id/share` accepts `{ linkAccess?, rotate?, teamId?, teamAccess?, orgAccess?, ownerId? }`
(`linkAccess` becomes optional; `ownerId: null` hands the item to its team). One call,
one `accessVersion` bump. Transferring to a user requires them active; moving to a team
requires the *caller* to be a member of it (admins excepted).

`ShareInput` and `CreateItemInput` gain the same optional fields (contract: `rpc.ts`).
The Worker validates IDs exist (users/teams) against `IndexDO` before calling `ItemDO`;
that's a write path, not the artifact path.

### 4.2 MCP

Same seven tools. `item_list` takes `scope` and `team`; `item_create` takes `team`,
`teamAccess`, `orgAccess`; `item_share` takes `teamAccess`, `orgAccess`, `team`. The
bearer resolves to a principal like `/api`.

### 4.3 CLI (`packages/cli`)

```bash
gunk login [<url>]                 # default: device flow; opens the browser, prints the code
gunk login <url> --token-stdin     # unchanged
gunk login <url> --password-stdin [--email me@x]   # email+password, or legacy owner password
gunk whoami                        # user, admin?, teams, token scope
gunk ls [--mine|--org|--all] [--team <slug>]
gunk new|push … [--team <slug>] [--team-access read|write|none] [--org read|write|none] [--private]
gunk share <item> [--team <slug>] [--team-access …] [--org …] [--owner <email>|--to-team]  # plus the existing link flags
gunk teams                         # list mine (and all with --all)
gunk teams create <slug> [--name "…"] | gunk teams add <slug> <email> [--owner] | gunk teams rm <slug> <email>
gunk invite [<email>] [--team <slug>] [--admin] [--ttl 7d]       # prints the link
gunk tokens [create <name> [--team <slug>] [--scope ro|rw|admin] | rm <id>]
```

- Config per server gains `defaultTeam?`; `gunk config team <slug>` sets it, and
  `new`/`push` use it when `--team` isn't given. `--private` overrides it.
- `ls` shows owner name and team in its table; `--json` includes the new fields.
- SKILL.md: teach agents `--team` and that org-visible items are visible to everyone
  in the org.

### 4.4 Web UI (`packages/web`)

- **Login** (`/_/login`): "Continue with GitHub" (when configured), email + password,
  and, while `legacyPassword` is on, a "Owner password" link that hides the email field.
  Errors from `?error=` (not_invited, disabled, state).
- **Invite** (`/_/invite#…`): who invited, the team; name/email/password form or GitHub.
- **Device** (`/_/device?code=`): approve/deny.
- **Header:** avatar menu (initials, A10) with Settings and Log out; a **team switcher**
  (All · Mine · each team · Org), remembered in `localStorage`, mapping to `scope`/`team`.
- **Dashboard cards:** owner initials, team chip, one access badge with the widest
  audience: Private · Team · Org · Link (link already exists).
- **Share dialog** (replaces the popover, same trigger):
  - *People:* owner (transfer menu), team select, team access (No access / Can view /
    Can edit), "Everyone at <org>" (No access / Can view / Can edit);
  - *External link:* today's None / Read / Write, copy, rotate.
  - Shown read-only to roles below `owner`.
- **Item page:** presence names from the session user (replaces the animal
  `identity()` for logged-in users; colour from the uid hash); history shows `actorName`;
  edit controls hide when `access.write` is false; Files/upload hide unless `member && write`.
- **Settings** (`/_/settings`): *Profile* (name, email, password, GitHub link/unlink,
  log out everywhere), *Tokens* (mine), and for admins *Users* (role, disable, revoke
  sessions, reset link), *Invites* (create, copy, revoke), *Teams* (create, members,
  roles, archive), *Org* (name, signup policy, allowlists, default org access) and the
  `OWNER_PASSWORD` banner (§2.5). Team owners see Teams and Invites for their teams.
- No new dependencies; the trusted CSP is unchanged (OAuth is a top-level navigation).

---

## 5. Frozen contract changes (each needs the Lead's sign-off; one `contract:` commit)

| File | Change |
|---|---|
| `shared/src/types.ts` | `MemberAccess`; `ItemMeta` + `ownerId`, `teamId`, `teamAccess`, `orgAccess`; `IndexRow` + the same; `INDEXED_FIELDS` + the same; `Attribution.name?`; `HistoryEntry.actorName?`; `ApiTokenRecord` + `userId`, `teamId`, `expiresAt`, `createdBy`; new `UserRecord`, `TeamRecord`, `TeamMember`, `InviteRecord`; `CapabilityRole` kept for the `/open` request only. |
| `shared/src/session.ts` | `SessionPayload { u, v, e, n }`; `signSession(key, { uid, version, expiresAtMs })`; legacy `{e,n}` maps to `usr_owner`/`0`. New `OAUTH_COOKIE` + sign/verify helpers. |
| `shared/src/capability.ts` | 5-key payload `{ i, r: Role, v, e, u }`; legacy 4-key accepted on verify. |
| `shared/src/signing.ts` | `SigningPurpose` + `"oauth"`. |
| `shared/src/rpc.ts` | `Grant` (`user` replaces `owner`; `cap` carries `uid` and `Role`); `ResolvedAccess` + `member`; `TeamRole`, `Principal`, `Viewer`; `CreateItemInput`/`ShareInput` + access fields; `openCapability` returns `{ accessVersion, role }`; `ItemSnapshot.access`; the method/need table; `ListQuery` + `scope`, `team`; `IndexDORpc.list(query, viewer)` and new methods: `principal`, `loginLookup`, `setPassword`, `createUser`, `updateUser`, `listUsers`, `findIdentity`, `linkIdentity`, `unlinkIdentity`, `createInvite`, `peekInvite`, `redeemInvite`, `listInvites`, `revokeInvite`, `createTeam`, `updateTeam`, `listTeams`, `getTeam`, `setMember`, `removeMember`, `createDevice`, `approveDevice`, `pollDevice`, `getSettings`, `patchSettings`; `createToken` + `userId`/`teamId`/`ttl`; `listTokens(filter)`. |
| `shared/src/routes.ts` | The routes in §4.1, with `API_METHODS`. |
| `shared/src/protocol.ts` | `Peer.name?`. |
| `shared/src/limits.ts` | `principalCacheMs: 15 s`, `memberCapMaxTtlMs: 24 h`, `inviteTtlMs: 7 d`, `resetTtlMs: 24 h`, `deviceCodeTtlMs: 10 min`, `passwordMin: 10`, `passwordMax: 256`, `pbkdf2Iterations: 100_000`. |
| `server/src/env.ts`, `wrangler.jsonc` | Optional `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (secret), `GITHUB_BASE_URL` (default `https://github.com`), `GITHUB_API_URL` (default `https://api.github.com`). `OWNER_PASSWORD` documented as optional (empty = off). |

New, not contract changes: `shared/src/principal.ts` (ID helpers, `LEGACY_OWNER_ID`),
`shared/src/password.ts` (PBKDF2 hash/verify), `server/src/oauth.ts`,
`server/src/principals.ts` (cache), `server/src/api-auth.ts`, `api-admin.ts`.

---

## 6. Deploy and ops

- `scripts/deploy-cloudflare.ts` / `deploy-workerd.ts`: pass `GITHUB_CLIENT_SECRET`
  through like the other secrets (never generated); `GITHUB_CLIENT_ID` and the URLs as
  vars; treat `OWNER_PASSWORD=` (empty) as deliberately off.
- GitHub OAuth app callback: `${PUBLIC_ORIGIN}/api/auth/github/callback`. Behind a TLS
  proxy on workerd, `PUBLIC_ORIGIN` is required or the redirect URI says `http://`.
- PBKDF2 at 100k iterations costs tens of ms of CPU per login/register: fine on Workers
  Paid and workerd, too much for the Workers Free 10 ms CPU limit.
- AGENTS.md: document the new env vars and that `IndexDO` now holds users.

---

## 7. Implementation waves

### Wave 0 — Contracts (Lane A, sequential, ~1 day)

One `contract:` commit after the Lead signs off on §5: the shared types, routes,
session/capability formats (with tests for both legacy shapes), `principal.ts`,
`password.ts` (with test vectors), limits, `env.ts`. The new required `ItemMeta`/`Grant`
fields break compilation elsewhere, so Lane A lands the contract commit together with a
second commit that makes every package compile and pass unchanged behaviour: `owner`
grants become `user` grants for `usr_owner` with `admin: true`, and the new
`IndexDORpc` methods are stubs returning `not_implemented`. Lanes B and C branch from that.

### Wave 1 — three lanes in parallel, from the Wave 0 commit

**Lane A — server** (owns `server/src/**`, `scripts/deploy-*.ts`, `AGENTS.md`):
1. `IndexDO`: schema, `migrate()` (with a workers test on a v1 database: tokens keep
   working, rows read as legacy), users/teams/invites/device/settings methods,
   visibility-filtered `list`.
2. `access.ts` matrix + table-driven tests for U1–U7, caps (new and legacy), links.
3. `ItemDO`/`item.ts`/`store.ts`: meta normalisation, `SCHEMA_VERSION 3` (`people`),
   create/share with access fields and `accessVersion` bumps, method needs, cap role,
   `name` fill-in.
4. Worker: principal cache, session v2, `authenticate()` → `Principal`, bootstrap and
   legacy password mapping, `/api/auth/*` (login, register, invite, device), OAuth
   (`oauth.ts`), admin routes, items create/share/list changes, MCP tool args.
5. Deploy scripts and AGENTS.md.

**Lane B — web UI** (owns `packages/web/**`): login, invite, device pages; header menu
and team switcher; dashboard filters and badges; share dialog; settings (profile,
tokens, users, invites, teams, org); presence/history names. Builds against the
Wave 0 types; works against Lane A's branch once its routes land (rebase, don't mock
in the product code).

**Lane C — CLI and e2e** (owns `packages/cli/**`, `tests/**`):
1. CLI: device-flow `login`, `whoami`, `teams`, `invite`, `tokens`, `--team`/access
   flags on `new`/`push`/`share`/`ls`, `defaultTeam` config, SKILL.md.
2. A fake GitHub (`tests/lib/fake-github.ts`, Bun server: authorize redirect, token,
   `/user`, `/user/emails`, org membership) wired through `GITHUB_BASE_URL`/`GITHUB_API_URL`.
3. Protocol e2e: legacy upgrade (an instance started on `main`, then this build: old
   token, cookie, cap, link and items still work); invite → register → login; GitHub
   login, link, allowlist JIT, not-invited; matrix over HTTP (private is 404 to a
   member, team read/write, org read/write, team owner on team-owned items, admin
   override, `ro` tokens, team service token); listing per scope; access change fences
   a cap socket (4003) while a link socket stays; session revoke within 15 s;
   device flow; last-admin and last-team-owner guards.
4. Browser e2e: login (password and fake GitHub), share dialog sets team/org access and a
   second user sees it; artifact sandbox suite unchanged and green.

**Landing order:** A (server), then C rebases and lands, then B. Each lane runs the
full `bun run typecheck && bun run test && bun run smoke` before landing.

### Wave 2 — later, not in this build

Generic OIDC provider; bulk "transfer all items of a user"; per-user shares; an audit
log of admin overrides; SCIM.

---

## Worth knowing (confirm before implementing)

1. **Admin override sees and manages every item, including personal ones.** Plan: yes
   (U1), but hidden from default lists (`scope=all` only). Alternative: admins can
   manage org/team items only and must be granted personal ones.
2. **Team owners don't see members' private items filed in their team** (U3 needs
   `teamAccess ≠ none` or a team-owned item). Confirm that's the intended privacy line.
3. **Team/org "write" lets members upload files, retitle and restore history, but not
   change sharing or delete.** Link "write" guests stay body/data only. OK?
4. **Membership removal doesn't fence existing caps;** they live until expiry, capped at
   24 h for team/org-derived access (30 d for the owner's own). Disabling a user
   blocks `/api` within 15 s, but an open cap tab keeps working until then. Shorter caps
   or a "kick everywhere" (walk the user's items, bump `accessVersion`) are options.
5. **Session revoke is "15 s everywhere", not instant,** because principals are cached
   per isolate. Lowering the cache raises `IndexDO` load on `/api`.
6. **Signup default is invite-only.** GitHub sign-in for strangers is refused unless an
   admin turns on the allowlist (GitHub orgs and/or email domains). Linking a GitHub
   login to an existing user by **verified email** is automatic. Confirm both.
7. **Default `orgAccess` for new items is `none`** (private-by-default stays), with a
   setting to make it `read`. And `--team` items default to team `write`.
8. **No email sending and no remote avatars** (A9, A10). Admins copy invite links;
   people show as initials.
9. **Token names and actors:** existing tokens keep actor `token:<name>`; new user tokens
   write as `user:<uid>` (the token name is not recorded per write). Fine, or should
   attribution also carry the token name?
10. **PBKDF2 at 100k iterations** is workerd's cap and below OWASP's 600k for
    SHA-256. Acceptable with the login gate; argon2 would need WASM.
11. **Slugs stay one global namespace,** so a member can learn a private item's slug exists
    via a `conflict` on claim. Low risk; per-team slugs would be a bigger change.
