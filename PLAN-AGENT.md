# Gunk — The built-in agent (PLAN-AGENT)

> A durable agent inside Gunk, bring-your-own-key, that edits a document's body
> and data from the item page. Extends [PLAN.md](PLAN.md) and
> [PLAN-AUTH.md](PLAN-AUTH.md); their decisions still hold. It runs no user
> code on the server (PLAN §1's non-goal stands): the agent only calls tools.
>
> Grounded in a spike (branch `superego/spike-durable-agent-on-pi-durable-7ace29`):
> pi-durable runs in a Durable Object on Cloudflare and workerd without
> `nodejs_compat`, and a run killed mid-request is resumed by the alarm and
> finishes on both.

---

## 0. Decisions

| # | Decision | Why |
|---|---|---|
| G1 | **One `AgentDO` per user,** on pi-durable's Durable Object SQLite storage, woken by its alarm. | Runs persist from v1: every turn and tool call is committed before it shows, and survives tab close, deploys and evictions. |
| G2 | **One conversation per item, per user,** inside that user's `AgentDO`. The item's title and kind go in its system prompt. | The drawer on an item shows that item's conversation; history stays with the document. |
| G3 | **Tools act with the user's own access, rebuilt for every call** (the `Grant` from `IndexDO`, as `/api` does) and go through `ItemDO`. An admin's agent acts as a plain member. | The agent can never do more than its user; revoked access bites at once. |
| G4 | **Tools touch the current item only:** `read_item`, `edit_body` (a Markdown patch), `update_data` (the data ops of `json.ts`), and for an app's text files `list_files`, `read_file`, `write_file`, `edit_file`, `delete_file`, plus `ui_guide`. File tools need what a file upload needs (a member with edit access and write scope). Reading other items comes later, behind a confirm. | Limits what injected text in a document can do. |
| G5 | **Writes apply directly and are undoable:** each is recorded as the user with `harness: "agent"`, lands in snapshot history (D8), and shows in the drawer as a diff with Undo. | Approving every edit is slow; history already makes edits safe. Approve-before-write fits later as a parked tool (§4). |
| G6 | **Keys: org-wide (admin) and per user; the user's wins, else the org's if set.** Encrypted at rest with AES-GCM under a new secret `AGENT_KEY_SECRET`; clients only ever see the last four characters. Without a key the agent is off and the UI hides it. | The user's choice; a separate secret can rotate without touching sessions. |
| G7 | **Anthropic first,** through pi-ai, with an optional base URL per key. OpenAI-compatible endpoints next, on the same key store. | One provider well before many. |
| G8 | **Same Worker script for now.** The bundle grows from 158 to 493 KiB gzipped (limits: 3 MB Free, 10 MB Paid); we measure cold start before deciding on a separate Worker. | One deploy on all three runtimes. |
| G9 | **pi-durable, pi-ai, chord and pi-schema are pinned to one exact version,** and the runtime check (`agent:runtimes`) runs in CI. | The API is experimental; the spike found a bundling bug only real runtimes show. |

---

## 1. Keys

- **Org key:** `IndexDO.settings` (`agent.key`: the sealed key with its base URL and model), admin-only, set in Settings → Agent (admins).
- **User key:** a new `IndexDO` table `agent_keys (user_id PK, ciphertext, iv, last4, base_url, model, updated_at)`, set in Settings → Agent.
- **Resolution:** `AgentDO`'s key callback asks `IndexDO` on each model request: the user's key, else the org's, else the run fails with `agent_no_key`.
- **API:** `GET/PUT/DELETE /api/agent/key` and `/api/settings/agent` (admin). Responses carry `{ set, last4, baseUrl, model }`, never the key.
- **Setting an org key shares it:** every member without a key of their own runs on it. There is no separate switch. (This replaced an `agent.orgKeyForAll` switch, off by default, and per-user monthly budgets on the org key; both are gone, with their data, in index schema 8.) Admins can still turn the agent off entirely (`agent.enabled`).
- **Endpoints:** the org key may name any https base URL (a proxy or gateway; loopback http too, which the e2e fake and `agent:runtimes` use); a user key only Anthropic's, so members can't point the server at internal addresses. (Admin-allowed hosts for members' keys, `agent.baseUrlHosts`, are gone too; a key stored for one stays, unused, until re-entered.) Model requests don't follow redirects.
- **Rotation:** `AGENT_KEY_SECRET="NEW,OLD"` seals with the first and reads with any; a key read under OLD is re-sealed under NEW. One that can't be read shows "Enter it again".

## 2. Surface

| Route | What |
|---|---|
| `POST /api/agent/items/:id/prompt` | Submit a prompt to that item's conversation (`requestId` for safe retries). |
| `GET /api/agent/items/:id/transcript` | The conversation so far. |
| `GET /api/agent/ws` | Live: watch conversations (below). |
| `POST /api/agent/items/:id/abort` | Stop the run. |
| `POST /api/agent/signal` | Answer a parked tool (§4). |

All authenticated like `/api` (session or bearer, write scope to prompt). The
Worker resolves the principal and calls `AgentDO` by `idFromName(uid)`.

**Live view:** the socket goes to `AgentDO`; one `root.watch()` per watched
conversation sends its first view, then each commit's ops. The browser keeps
pi-durable's `ConversationTranscript` and resumes from where it left off on
reconnect. Watches are in memory and re-created when the object wakes.

## 3. UI (`packages/web`)

- **Drawer on the item page** (a lazy chunk): the conversation, a prompt box, Stop, and each edit as a diff with Undo: the reverse of that one edit, applied only while the edit is still there (AGENTS.md, "Undo").
- **⌘K:** when nothing matches, the last row is "Ask: <query>"; Enter submits it to the current item's conversation and opens the drawer. An `agent.ask` action in the registry, offered only on an item page with a key set.
- **Settings → Agent:** what your agent runs on, your key, and for admins the org key and the off switch (§1).

## 4. Later: actions and confirmations through parked tools

A tool can park: sleep on a signal keyed by the call, with a deadline, holding
what to show. The parked call shows in the drawer; the browser runs a registry
action (`packages/web/src/actions/`) or asks the user, then posts the answer to
`/api/agent/signal`. Nothing is held in memory while it waits. This carries
approve-before-write, UI actions (open, show preview, share) and cross-item
reads. Not in v1.

## 5. Contract changes (the Lead's sign-off; one `contract:` commit)

- `routes.ts`: the routes of §2.
- `env.ts`, `wrangler.jsonc`: the `AGENTS` binding, migration `v2` (`new_sqlite_classes: ["AgentDO"]`), `AGENT_KEY_SECRET`.
- `rpc.ts`: `AgentDORpc`.
- Deploy scripts: generate `AGENT_KEY_SECRET` once, like the others.

## 6. Waves

1. **Contracts + runtime** (one lane): §5, `AgentDO` from the spike hardened (per-submission scope, heartbeat, no `node:fs` in the bundle), `agent:runtimes` in CI.
2. **In parallel:** *Keys* (§1: store, encryption, API, Settings forms) and *Doc agent* (§2 routes, tools, live socket, drawer, ⌘K Ask), the second against a test key until the first lands.
3. **Review lane**, then a deploy gate.

## 7. Risks

- **pi-durable is experimental** (1.11.0, days old). Pinned, and wrapped in our own `agent-*.ts` modules so an API change touches one place.
- **Cold start:** every isolate, artifacts included, loads the extra ~1.6 MB raw. Measure; split into its own Worker if it hurts.
- **Prompt injection** from document text: v1 limits tools to the current item (G4), shows every tool call, and history undoes edits.
- **Cost:** BYOK means the user pays; the org's key is paid by the org for everyone without their own, which is why setting it is an admin's act. Prompts are rate-limited per user (30 a minute); there are no spend caps.
- **workerd** blocks outbound connections to private addresses, so a self-hoster can't point the base URL at a proxy on their LAN.
- **Recovery delay:** a crashed run resumes within the heartbeat (60 s; 15 s is an option, at more alarms during runs).
