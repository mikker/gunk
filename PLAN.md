# Gunk — Architecture & Implementation Plan (v2)

> Sovereign, self-hosted, agent-first artifact & collaborative document store.
> One Workers project that deploys unchanged to Cloudflare Workers + Durable Objects + R2, or runs on your own
> machines with `workerd` (one node, or an experimental cluster sharing a bucket). Gunk is software people run
> themselves, not a hosted service; **gunk.work** is our own instance (invite-only).
>
> **Runtimes:** Gunk was first built to run on celld as well. Support for it was dropped (D6 on the project's
> decision board, not §0's D6): workerd covers what Gunk needs. Where this plan named celld, it now names
> workerd or the runtime in general.
>
> [PLAN-AUTH.md](PLAN-AUTH.md) (users, teams) and [PLAN-AGENT.md](PLAN-AGENT.md) (the built-in agent) extend this
> plan. §5–§8 describe the surface as built, including what those added.

v2 folds in two plan reviews (Astra, Opus). The decisions they forced are listed in §0, so they aren't relitigated during the build.

---

## 0. Settled decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Yjs is used only for the Markdown body.** The JSON `data` is plain JSON that only the server writes, with revisions. | A writable `y-websocket` gives peers the whole `Y.Doc`. Nobody edits `data` over binary Yjs, and a JSON-on-Yjs facade adds traps and bloat. |
| D2 | **Every write is committed in the same synchronous turn it is applied and broadcast.** There is no in-memory debounce. | Debounced persistence lost acknowledged edits on deploys and evictions. The output gate holds outgoing frames until writes made earlier in the turn are durable, so peers never see what isn't saved. |
| D3 | **Browser access to artifacts uses path capabilities on one domain** (`/c/<cap>/…`, `/s/<token>/…`). | A query-string token is lost on relative URLs, and cookies aren't sent from an opaque-origin sandbox. A capability in the path survives `./img.png`, `./_data` and `./_ws`. |
| D4 | **Every artifact response is sandboxed, with no exceptions.** The trusted editor lives at `/_/items/:id`. | The built-in viewer at `/a/:id/` was a stored-XSS path into the owner session. |
| D5 | **Sharing is `linkAccess: none \| read \| write`, with separate view and edit tokens.** | It is simpler than private/unlisted/public plus `allowPublicWrite`, and it can express "everyone reads, a few edit". |
| D6 | **`PUT` on text and on data objects requires `If-Match`.** A mismatch returns 409, and clients fall back to `patch`. | A full-body `PUT` after a stale read silently erases concurrent human edits. |
| D7 | **Durable Objects are never created on reads.** IDs are signed, and deletion is a tombstone. | Requests for random IDs created durable cells and left storage behind. Late writes revived deleted items. |
| D8 | **v1 includes snapshot history with `restore`, and `export`/`import`.** | Undo after vandalism or an agent `PUT {}`, and a way to move a store between workerd and Cloudflare, which is part of the sovereignty pitch. |
| D9 | **Cut:** multipart upload, MCP Resources, the `kind` enum, and the split between `/api` and `/_/api`. MCP is stateless JSON-response. | Scope. |

---

## 1. Goals & Non-Goals

### Goals
- **One primitive: the Item.** Each item has:
  - a collaborative Markdown body (`Y.Text`);
  - free-form JSON `data`, so a dropped `index.html` todo app, poll or dashboard gets a multiplayer database with zero setup;
  - a folder of files on R2 (HTML apps, images, assets).
- **Agent-first.** A CLI (`gunk`), Streamable HTTP MCP (`/mcp`), and REST plus a JSON WebSocket, so agents never speak binary CRDTs.
- **Sovereign.** One `wrangler.jsonc` Workers project that runs on Cloudflare or `workerd` (one node, or a cluster sharing a bucket).
- **Private by default.** Sharing is a link with read or write access. Revoking it fences live sockets and HTTP immediately.
- **Ephemeral or pinned.** Items can have a TTL, enforced by Durable Object alarms.

### Non-Goals (v1)
- ~~Multiple users, teams or RBAC.~~ Superseded by [PLAN-AUTH.md](PLAN-AUTH.md): users, teams and per-item access.
- Audit ledgers or immutable history beyond a bounded snapshot ring (D8).
- Server-side execution of user code.
- Notion-style block trees. The body is Markdown only.
- Public listing or discovery. A link is the only way in.

---

## 2. Data Model

### 2.1 IDs
- An `id` is a 26-character ULID followed by a 6-character HMAC tag over the ULID, keyed by `SIGNING_KEY`: 32 URL-safe characters.
- The Worker checks the tag **before** it touches a Durable Object, and returns 404 for a forged or random ID without activating anything.
- A `slug` is optional and unique. It must not look like an ID, so `idOrSlug` is never ambiguous.

### 2.2 Envelope
```ts
export type LinkAccess = "none" | "read" | "write";

export type Attribution = {
  actor: string;        // "owner" | "token:<name>" | "guest:<short-hash>"
  harness?: string;     // "cli" | "mcp" | "web" | whatever a client names itself
  thread?: string;
};

export type ItemMeta = {
  id: string;
  slug: string | null;
  title: string;
  tags: string[];

  // Access
  linkAccess: LinkAccess;     // default "none"
  viewToken: string | null;   // active when linkAccess is "read" or "write"
  editToken: string | null;   // active when linkAccess is "write"
  accessVersion: number;      // bumped on any linkAccess or token change

  // Lifecycle
  pinned: boolean;
  expiresAt: string | null;   // ISO 8601
  deletingAt: string | null;  // tombstone: set means 410 everywhere

  // Revisions (persisted, monotonic, committed with the write; D2)
  textRev: number;
  dataRev: number;
  metaVersion: number;        // for syncing the index

  // Files summary
  hasIndexHtml: boolean;
  fileCount: number;
  totalBytes: number;

  createdBy: Attribution;
  updatedBy: Attribution;
  createdAt: string;
  updatedAt: string;
};
```
- Link tokens are stored hashed. Each URL token is `<id>.<secret>`, so the Worker can route to the right `ItemDO` without consulting the index.
- Rotating a token bumps `accessVersion`.

### 2.3 Inside an Item
1. **Body:** a `Y.Doc` with only `getText("body")`. It is reachable over binary `y-websocket` and through the REST and JSON facades.
2. **Data:** one JSON document, changed only by ops the server applies (§5.3). It is stored chunked in SQLite, with `dataRev`.
3. **Files:** stored under `items/<id>/files/<path>` in R2. The `files` table in the `ItemDO` is the manifest.

### 2.4 Limits (enforced, configurable)
| Limit | Default |
|---|---|
| Body (Yjs state) | 5 MB |
| `data` JSON | 2 MB |
| WebSocket message, inbound | 512 KB |
| Yjs update | 256 KB |
| Single file | 100 MB |
| Item total | 500 MB |
| Peers per item | 64 |
| Guest writes per socket per second | 30 |
| Login attempts per IP | 5/min |

---

## 3. Architecture & Storage

| Binding | Type | Role |
|---|---|---|
| `ITEMS` | Durable Object `ItemDO` (SQLite) | One per item. Owns the envelope, body, data, file manifest, sockets, snapshots, and a single alarm. |
| `INDEX` | Durable Object `IndexDO` (SQLite) | Global catalog: search, slug→id, tombstones, API tokens. **Never on the hot path.** |
| `FILES` | R2 | File bytes. |
| `ASSETS` | Static assets | Built web UI (`/_/`) and `/_sdk.js`. |

Deleting an item relies on `deleteAll()` clearing the alarm (`delete_all_deletes_alarm`, the default at our `compatibility_date`).

### 3.1 `ItemDO`

**Lifecycle**
- The schema is created **only** by the `create()` RPC.
- Every other handler checks for a `meta` row first and returns 404 without writing if there isn't one.
- Schema migrations are tracked with `PRAGMA user_version`.

**Tables**
```sql
meta(id=1, json)                                     -- ItemMeta
data_chunks(idx, bytes)                              -- JSON split into chunks under 1 MB (2 MB row cap)
yjs_snapshot_chunks(idx, bytes)                      -- compacted body state, chunked
yjs_updates(seq PK AUTOINCREMENT, blob)              -- appended per update, compacted
history(id PK, created_at, text_rev, data_rev, actor, body_text, data_json)  -- ring for restore (D8)
files(path PK, content_type, size, etag, updated_at)
outbox(kind PK, payload, attempts, next_at)          -- index sync and delete steps, retried by the alarm
```

**Writes (D2)**
- Each write is applied in memory, written to SQLite, and broadcast, all in **one synchronous turn**.
- There is **no `await` between receiving the frame and `Y.applyUpdate`**, because an `await` lets another frame or request run in between.
- The output gate holds outgoing frames until the write is durable.
- The writes made in one turn are coalesced into one atomic commit.

**Compaction**
- Compaction runs when `yjs_updates` passes 200 rows or 1 MB.
- It writes `Y.encodeStateAsUpdate` into `yjs_snapshot_chunks` and clears `yjs_updates` in one `transactionSync`.

**History**
- On compaction, and at most once per 10 minutes of activity, append the plain body text and the data JSON to `history`.
- Keep the last 20 entries, plus one per day for 7 days.
- Restoring writes a **new** state:
  - the body is diffed into `Y.Text`, so connected editors converge;
  - the data is replaced, and `dataRev` is bumped.

**Awareness**
- Don't create a server-side `Awareness` object; its `setInterval` stops hibernation.
- Relay awareness frames to all peers, **including the sender**, so a lone client isn't stuck in a reconnect loop.
- Record each socket's awareness client IDs in `serializeAttachment`, and broadcast their removal when the socket closes.

**Sockets**
- Use the hibernation API.
- Each socket attachment holds `{ role: "owner"|"edit"|"view", accessVersion, awarenessIds, protocol: "yjs"|"json", subscribe }`.

**Fencing**
- When `accessVersion` changes, walk `ctx.getWebSockets()`.
- Close sockets that lost access with code `4003`, including owner-capability sockets whose capability `accessVersion` is stale or expired. Nothing is downgraded in place: a socket keeps its role or loses access.
- HTTP is fenced the same way, because capabilities carry `accessVersion` (§4.2).

**Read-only `_yjs` sockets**
- Answer sync step 1.
- **Drop** sync step 2 and update messages from the client.
- Relay awareness.

**Guest writes**
- Enforce the update and message size caps and the per-socket rate limit.
- Close a socket that goes over with code `4009` (too large) or `4029` (rate).

**One `alarm()` for everything**
- On each run, handle whatever is due:
  - TTL expiry, which starts deletion;
  - deletion steps;
  - outbox retries.
- Then reschedule for the earliest pending time.

**Deletion and expiry: one path**
1. Set `deletingAt` and bump `accessVersion`.
2. Close all sockets with `4004`. From now on every request gets 410, and every timer or late write is refused because of `deletingAt`.
3. Return `202`.
4. The alarm then, idempotently and with retries:
   - deletes R2 objects page by page;
   - tells `IndexDO` to tombstone the entry;
   - calls `ctx.storage.deleteAll()` last.
- A `pin` that lands during deletion returns 410. It can't come back as a 200.

### 3.2 `IndexDO`
```sql
items(id PK, slug UNIQUE, title, excerpt, tags_json, link_access, pinned, expires_at,
      has_index_html, file_count, total_bytes, created_by, created_at, updated_at, meta_version)
tombstones(id PK, deleted_at)
tokens(id PK, name, token_hash UNIQUE, actor, scope /* admin|rw|ro */, created_at, last_used_at)
```

**Index sync**
- `ItemDO` pushes an index row through its outbox **only when indexed fields change**.
- Body and data edits don't change indexed fields, but they move `updatedAt` and the body `excerpt` (its first 600 chars, for the dashboard cards). They mark the row dirty, and the alarm pushes a fresh one at most once per 5 s while the item is edited, so the last edit always lands.
- `IndexDO` ignores a push whose `meta_version` is not newer than the one it has. It also ignores pushes for tombstoned IDs, so a late sync can't revive a deleted item.

**Token checks**
- The Worker caches API token hashes in memory for 60 s.
- `last_used_at` is written at most once an hour per token, in the background.

---

## 4. Security, Auth & Sandboxing

### 4.1 Secrets (separate)
- **`OWNER_PASSWORD`:** dashboard login. Login is rate-limited.
- **`BOOTSTRAP_TOKEN`:** an admin bearer token that works on first run.
- **`SIGNING_KEY`:** HMAC key for session cookies, ID tags and capabilities.

### 4.2 Principals & how they arrive
| Who | Where | Credential |
|---|---|---|
| Owner (browser) | `/_/*`, `/api/*` | `HttpOnly; SameSite=Lax; Path=/` session cookie. `Secure` is set when the public origin (`PUBLIC_ORIGIN`, else the request URL) is https. Cookie-authenticated `/api/*`: `Sec-Fetch-Site`, when present, must be `same-origin`. Unsafe methods need an exact `Origin` match with the public origin. `Origin: null` is always rejected. Plain HTTP works because browsers omit `Sec-Fetch-Site` there. |
| Agents, CLI, MCP | `/api/*`, `/mcp` | `Authorization: Bearer gk_…` (scope `admin`, `rw` or `ro`) |
| Owner viewing an artifact | `/c/<cap>/…` | **Owner capability** `b64url({i:id, r:"write"\|"read", v:accessVersion, e:exp}).sig`, minted by `POST /api/items/:id/open` (default lifetime 1 h). The dashboard links through it. |
| Link guest | `/s/<id>.<secret>/…` | View or edit token. The role comes from which token matches. |

Every capability check also compares `accessVersion`. A rotated token or changed `linkAccess` stops HTTP access immediately, not only sockets.

### 4.3 Artifact routes (`/c/<cap>/…` and `/s/<token>/…`)
- **Without a trailing slash,** the item root 301-redirects to the version with one.
- **Reserved names at the item root:** `_data`, `_text`, `_ws`, `_yjs`, `_meta`, `_manifest`, `_icon`.
  - They are handled **only at the root**.
  - `_sdk.js` finds the root from `location.pathname` (the first two segments), so pages in subfolders work.
- **`GET <root>/` serves `index.html` if it exists.** Otherwise it serves a small **sandboxed** page. A view link or read capability gets it read-only: the body rendered as Markdown and sanitized, plus a file list. A link or capability that can write (role `edit` or `owner`) gets a live Markdown editor instead (`server/src/doc-page.ts`): a textarea synced through `/_sdk.js` (`gunk.text`, `gunk.presence`) with a sanitized preview. The trusted CodeMirror editor isn't served here.
- **Headers on every response under these prefixes,** whatever its content type (HTML, SVG, JSON or images):
  ```
  Content-Security-Policy: sandbox allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Headers: Content-Type, If-Match, Authorization
  Access-Control-Allow-Methods: GET, PUT, PATCH, POST, DELETE
  Access-Control-Expose-Headers: ETag
  Cache-Control: private, no-store
  ```
  - `ACAO: *` is safe because no cookie is involved.
  - It is needed because module scripts, fonts and `fetch()` from an opaque origin all use CORS mode.
- **Range requests** are supported for media.
- **The sandbox is always applied,** even if a separate artifact origin such as `*.art.gunk.work` is added later. A separate origin is only defence in depth.
- **Accepted risk:** a shared artifact on gunk.work could render a fake login page. The login page shows the domain prominently, and a separate artifact origin is the later fix.

### 4.4 `/_sdk.js` (served from `/_sdk.js`, about 3 KB)
- Finds the item root and builds absolute `wss://` URLs for `_ws` and `_yjs`.
- Provides `gunk.data` (get, set, merge, del, push, subscribe), `gunk.text`, and `gunk.presence`.
- Installs an **in-memory `localStorage`/`sessionStorage` shim**, because both throw in opaque origins. SKILL.md tells agents to persist through `gunk.data` instead.

### 4.5 Trusted UI (`/_/`)
- Authenticated by cookie.
- CSP: `default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'`.
- The Markdown preview is sanitized with DOMPurify.
- Relative images in the preview resolve through a fresh owner capability.

### 4.6 Transport
- Production is gunk.work on HTTPS. Secure contexts are required for the clipboard and `crypto.randomUUID`.
- workerd doesn't terminate TLS. The docs explain fronting them with a TLS proxy (Caddy, `tailscale serve`, or Cloudflare).
- On plain HTTP the cookie is set without `Secure`, and the dashboard shows a warning banner.

---

## 5. HTTP, WebSocket & MCP Surface

### 5.1 Control API (`/api/*`; Bearer token, or cookie with same-origin checks)
```
POST   /api/items                      { title, slug?, tags?, body?, data?, linkAccess?, pinned?, ttl? }
GET    /api/items                      ?q=&tag=&linkAccess=&pinned=&limit=&cursor=
GET    /api/items/:idOrSlug            envelope + files + body + data (+ textRev, dataRev)
PATCH  /api/items/:idOrSlug            { title, slug, tags, pinned, ttl }
DELETE /api/items/:idOrSlug            -> 202 (tombstone)
POST   /api/items/:idOrSlug/share      { linkAccess, rotate?: "view"|"edit"|"both" } -> { viewUrl, editUrl }
POST   /api/items/:idOrSlug/open       { role?: "read"|"write", ttl? } -> { url }   (owner capability)
GET    /api/items/:idOrSlug/history    -> [{ id, createdAt, actor, textRev, dataRev, preview }]
POST   /api/items/:idOrSlug/restore    { historyId }
POST   /api/items/:idOrSlug/fork       { title?, tags?, linkAccess?, … } as for POST /api/items -> a private copy, owned by the caller
GET    /api/items/:idOrSlug/links      ?outgoingCursor=&backlinksCursor= -> references and backlinks, one hop
GET|POST /api/items/:idOrSlug/comments           threads on the body; POST adds one or a reply
PATCH  /api/items/:idOrSlug/comments/:thread     resolve or reopen

PUT    /api/items/:idOrSlug/files/*path   raw body, streamed to R2; If-Match: "<etag>" or If-None-Match: * -> 409 unless so
DELETE /api/items/:idOrSlug/files/*path   If-Match: "<etag>" -> 409 unless so

GET|PUT|PATCH|POST|DELETE /api/items/:idOrSlug/data[/*ptr]   same semantics as the artifact facade (§5.2)
GET|PUT|POST              /api/items/:idOrSlug/text[/patch]

POST   /api/tokens | GET /api/tokens | DELETE /api/tokens/:id     (your own; admins see all)
```

Users, teams, invites, sign-in and settings: PLAN-AUTH §4.1. The agent's routes: PLAN-AGENT §2.

**File paths**
- Normalized to Unicode NFC and POSIX form.
- Rejected: `..`, a leading `/`, empty segments, NUL bytes, reserved root names, and anything longer than 1024 bytes.

### 5.2 Artifact-local facade (`<root>` = `/c/<cap>` or `/s/<token>`)
```
GET    <root>/_meta                 safe envelope fields + files + your role
GET    <root>/_manifest             web app manifest: the item as a home-screen app
GET    <root>/_icon/<size>          its icon: 180, 192, 512 or any, each also -maskable
GET    <root>/_data[/*ptr]          JSON, ETag: "d<dataRev>"
PUT    <root>/_data[/*ptr]          replace value; If-Match required when the target is an object or the root
PATCH  <root>/_data[/*ptr]          RFC 7396 merge-patch (null deletes)
POST   <root>/_data[/*ptr]          append { value } to an array -> { index }
DELETE <root>/_data/*ptr
GET    <root>/_text                 text/markdown, ETag: "t<textRev>"
PUT    <root>/_text                 If-Match required; diffed into Y.Text
POST   <root>/_text/patch           { oldText, newText } exact-once replace, else 409
WS     <root>/_ws                   JSON protocol (§5.3)
WS     <root>/_yjs                  y-websocket binary protocol (body only)
```

**Data paths**
- Paths are RFC 6901 JSON pointers.
- Missing intermediate objects are created.
- Writing beneath a primitive returns 409.
- Docs recommend keyed maps for collections; array indices are not stable identifiers.

### 5.3 JSON WebSocket (`_ws?subscribe=data,text,presence`)
```jsonc
// server -> client on connect
{ "type": "hello", "role": "edit", "dataRev": 12, "textRev": 40,
  "data": { ... } | null, "text": "..." | null,   // null + "tooLarge": true when over 256 KB; fetch via HTTP
  "peers": [...] }

// client -> server
{ "type": "op", "id": "c1", "op": "set"|"merge"|"del"|"push", "path": "/todos/t1", "value": {...}, "ifRev"?: 12 }
{ "type": "text_patch", "id": "c2", "oldText": "...", "newText": "..." }
{ "type": "presence", "state": { "name": "Mikkel" } }

// server -> clients
{ "type": "ack", "id": "c1", "dataRev": 13 }
{ "type": "op", "dataRev": 13, "op": "merge", "path": "/todos/t1", "value": {...}, "actor": "guest:4f2a" }
{ "type": "text_delta", "textRev": 41, "delta": [{ "retain": 10 }, { "insert": "hi" }], "actor": "owner" }   // throttled to 250 ms
{ "type": "presence", "peers": [...] }
{ "type": "error", "id": "c1", "code": "read_only"|"conflict"|"bad_request"|"too_large"|"rate_limited", "message": "..." }
```
- An op is acknowledged only after it is committed (D2).
- `text_delta` frames are coalesced Yjs deltas. They are never the full body.

### 5.4 MCP (`POST /mcp`, stateless JSON responses, Bearer token)

The tools:

| Tool | What it does |
|---|---|
| `item_create` | Create an item. |
| `item_get` | Read an item, with an optional data pointer and an option to include the body. |
| `item_list` | List items. |
| `item_update_data` | `set`, `merge`, `del` or `push`, with an optional `ifRev`. |
| `item_update_text` | Either a targeted `{oldText,newText}` patch (preferred), or a full `body` with a required `ifRev`. |
| `item_put_file` | Upload a file as UTF-8 text or base64. |
| `item_share` | Change link access or rotate tokens. Returns the URLs. |
| `item_fork` | Copy an item you can read into a new private one of your own. |
| `item_links` | One hop of references and backlinks, as readable summaries. |
| `comment_list` | Comment threads on the body. |
| `comment_add` | Start a thread on quoted text, or reply to one. |
| `comment_resolve` | Resolve or reopen a thread. |
| `ui_guide` | The UI kit's guide (`/_kit.md`): how an app should look unless the human said otherwise. |

Deletion and restore go through the CLI or the dashboard. They are deliberately left out of MCP.

---

## 6. Web UI (`/_/`, trusted, cookie-authenticated)
1. **Sign-in** (`/_/login`): email and password, GitHub, or the owner password; invite and device-approval pages.
2. **Dashboard** (`/_/`):
   - search, filters (mine, a team, the org; tags, access, pinned), and ⌘K for every action;
   - New: a note, or an app from a template (canvas);
   - per-item controls: access badge, pin, copy links, open, delete.
3. **Item page** (`/_/items/:id`):
   - a **CodeMirror 6** editor on `_yjs` with remote cursors (our own plugin, for the CSP), through a fresh owner capability;
   - a sanitized live preview (⌘\), with `gunk:` references rendered as links, cards, embeds and apps;
   - **Comments** on selected text (⌘⌥M);
   - a **Data** tab: a JSON tree over `_ws`;
   - a **Files** drawer: list, preview, upload, delete;
   - a **Share** popover: link, team and org access, owner, copy links, rotate;
   - **History**: list and restore; **Fork**;
   - the **agent** drawer (⌘J, PLAN-AGENT);
   - peer avatars;
   - an "Open app" button, shown when `index.html` exists, which opens `/c/<cap>/` in a new tab.
4. **Settings:** profile, appearance, API tokens, agent keys, teams; for admins users, invites and the organization.

Style: minimal and fast. Vite + Preact, with Base UI (through `preact/compat`) for menus and dialogs.

---

## 7. CLI (`gunk`, Bun/TS)
```bash
gunk login [<url>] [--token-stdin|--password-stdin [--email e]] [--scope rw|ro|admin]   # default: browser approval
gunk whoami | gunk config team <slug> | gunk update [--check] | gunk --skill | gunk kit
gunk new [title] [--body <md>|-] [--data <json>] [--template t] [--slug s] [--tag t] [--ttl 30d|--pin] [--team t]
gunk templates
gunk push <file-or-dir> [--id <id>] [--title ..] [--icon i] [--slug s] [--ttl 7d|--pin] [--read|--write] [--sync]
gunk ls [--mine|--org|--team t] [--q ..] [--tag t] [--pinned]
gunk get <item> [/json/pointer] [--body]
gunk set|merge|append <item> </pointer> <json>   # append = array push
gunk del <item> </pointer>
gunk text <item> [--set <file|-> | --replace <old> --with <new>]
gunk comments <item> [--all] | add <text> --quote <q> | reply <thread> <text> | resolve|reopen <thread>
gunk links <item> | gunk backlinks <item>
gunk watch <item>
gunk share <item> [--none|--read|--write] [--rotate view|edit|both] [--team-access ..] [--org-access ..] [--owner <email>|--to-team]
gunk open <item>
gunk pin <item> [--unpin --ttl 30d]
gunk history <item> | gunk restore <item> <historyId>
gunk fork <item> | gunk export <item> <out.tar> | gunk import <in.tar>
gunk rm <item>
gunk teams … | gunk invite … | gunk tokens …
```

**Every command:** supports `--json`.

**`push`**
- Streams one `PUT` per file.
- `--sync` deletes remote files that are missing locally. Without it, `push` overlays.

**`text --set`**
- Reads `textRev` first and sends `If-Match`.
- If it gets a 409, it fails and tells the user to use `--replace`.

**Export and import**
- Done entirely on the client.
- The tarball holds `meta.json`, `body.md`, `data.json` and `files/…`.
- `import` creates a new item, or `--id` targets an existing one.

Ships with `SKILL.md`.

---

## 8. Repository Layout
```
gunk/
├── package.json / tsconfig.json / AGENTS.md / PLAN*.md / README.md
├── packages/
│   ├── shared/     types, route table, capability + ID formats, path & pointer utils, TTL parser, protocol schemas, limits
│   ├── server/     wrangler.jsonc; src/: the Worker, item-do.ts, index-do.ts, agent-*.ts (AgentDO), body.ts (Yjs + y-ws
│   │               framing), data.ts (JSON ops), files.ts, auth.ts, headers.ts, mcp.ts, sdk.ts, …
│   ├── web/        Vite + Preact UI for /_/
│   ├── cli/        gunk + SKILL.md
│   ├── kit/        the UI kit for apps: /_kit.css and its guide (/_kit.md)
│   └── templates/  starter apps (canvas)
├── scripts/        deploy (Cloudflare, workerd) and CLI releases
├── tests/          e2e against a running server (wrangler dev / workerd), plus Playwright (Chromium)
├── docs/           the docs site (Jekyll), and the iPhone app's guide
└── ios/            the iPhone app
```

---

## 9. Execution Plan (Waves)

### Wave 1a — Contract (one lane, sequential)
**Lane A: scaffold and `shared`**
- Bun workspace, `AGENTS.md` with house rules and check commands, `wrangler.jsonc` with flags, and dev scripts for `wrangler dev` and a self-hosted runtime.
- **Frozen contracts:**
  - the route table;
  - the ID and capability formats with sign/verify functions;
  - the `ItemDO` RPC interface (a TypeScript interface);
  - protocol message types;
  - JSON-pointer and path utilities;
  - limits.
- Stub `ItemDO` and `IndexDO`, so Lanes B and C build against the same interface.

### Wave 1b — Core server (parallel)
**Lane B: `ItemDO`** (body, data, files manifest, sockets, alarm, history, fencing)
- Implements D2 persistence.
- Unit tests with vitest-pool-workers or Miniflare.

**Lane C: Worker, `IndexDO`, auth, files**
- Router, cookie, bearer and capability auth, the artifact header policy, R2 streaming and range requests, `IndexDO`, `/_sdk.js`.

### Wave 2 — Interfaces (parallel)
- **Lane D: MCP.**
- **Lane E: CLI and SKILL.md**, including export and import.
- **Lane F: Web UI.**

### Wave 3 — Hardening
- **Reviewer lane:** security (sandbox, capabilities, fencing, path handling), Yjs edge cases, self-hosted runtime compatibility.
- **E2E tests:** create → push an HTML app → live `_ws` multiplayer → concurrent `_yjs` editing and REST `patch` → stale `PUT` returns 409 → share and rotate fencing over WS **and** HTTP → TTL expiry → restore → MCP → CLI export and import.
- **Playwright (Chromium) sandbox tests:**
  - module scripts, fonts and images under a capability;
  - `_ws` from an opaque origin;
  - the `localStorage` shim;
  - an artifact **cannot** read `/api` or `/_/`.
- **Live smoke test** on a self-hosted runtime behind TLS, then deploy to gunk.work.

---

## 10. Operations Notes
- **Output gate:** prefer many writes in one turn over many turns.
- **Deploys:** they reset Durable Objects. D2 is why that is safe.
