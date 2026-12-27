# Gunk: agent guide

Self-hosted, agent-first artifact and collaborative-document store. **Read
[PLAN.md](PLAN.md) first.** Its §0 decisions (D1–D9) are settled; don't
relitigate them in code or review.

## Layout

```
packages/
  shared/   @gunk/shared: the frozen contracts (types, formats, route table, utils). No runtime deps.
  server/   @gunk/server: Worker + ItemDO + IndexDO; wrangler.jsonc; public/ (static assets)
  web/      @gunk/web: dashboard UI at /_/ (Vite + Preact, Base UI via preact/compat; builds into server/public/_/)
  cli/      @gunk/cli: the `gunk` CLI + SKILL.md
  templates/ @gunk/templates: starter apps (`gunk new --template`, the dashboard's New canvas). No runtime deps.
  kit/      @gunk/kit: the UI kit for agent-made apps (kit.css, tokens.css shared with web, guide.md). Served as
            /_kit.css and /_kit.md (server/src/kit.ts), printed by `gunk kit`, the MCP tool `ui_guide`. No runtime deps.
tests/      @gunk/tests: end-to-end tests against a real server (bun test + Playwright)
ios/        the iPhone app: an XcodeGen project around a WKWebView (not a bun package; docs/ios-app.md)
```

Packages import shared as `@gunk/shared` (TypeScript source, no build step).

`@gunk/kit` imports its `.css` and `.md` files `with { type: "text" }`. Bun and
esbuild 0.28 (which wrangler, workerd and celld bundle with) read them as text
natively; Vite doesn't, so `server/vitest.config.ts` has a `kitText()` plugin.
Keep esbuild at a version that supports text imports.

## Check commands

Run from the repo root. All three must pass before you land.

```bash
bun install
bun run typecheck   # tsc --noEmit in every package (strict)
bun run test        # bun test in every package, plus the e2e suite (tests/)
bun run smoke       # boots `wrangler dev`, checks it routes, stops it
```

`bun run check` runs typecheck + test. There is no linter.

Optional: `bun run smoke:workerd` does the same smoke test on self-hosted
workerd (see "workerd" below), `bun run smoke:celld` on celld (needs `celld`
on PATH).

### End-to-end tests (`tests/`)

`bun run e2e` (about 10 s; also part of `bun run test`) boots one
`wrangler dev` with its own secrets, state and build of the web UI, then runs:

- `tests/protocol/`: bun tests over HTTP, `_ws`, `_yjs` (y-websocket), MCP
  and the CLI: multiplayer, convergence, 409s, fencing (4003 and dead HTTP
  links), read-only sockets, TTL expiry, restore, export/import.
  `cli-release.e2e.test.ts` boots its own `wrangler dev` (skipped on workerd and celld):
  `release:cli --local` publishes two builds for this machine, then
  `install.sh` installs one and `gunk update` moves it to the other.
- `tests/browser/`: Playwright on Chromium: the artifact sandbox (assets,
  the SDK, the storage shim, dialogs, popups, and what an artifact must not
  reach: the owner's API and UI, other items, cookies, the Referer), a
  web UI smoke test, the menus, popovers and confirm dialog (in view,
  keyboard, no CSP violations), and the Canvas template made from the dashboard.

The first run downloads Chromium (`playwright install chromium`, into
`~/.cache/ms-playwright`). Variants:

```bash
bun run e2e -- --protocol     # or --browser: one suite only
bun run e2e:workerd           # the same against `workerd serve --experimental`
bun run e2e:celld             # the same against `celld dev`
GUNK_E2E_URL=http://127.0.0.1:8787 bun run e2e   # a server you started (secrets from tests/lib/server.ts)
```

A run fails rather than hangs: the whole run stops after 300 s
(`GUNK_E2E_TIMEOUT`; Playwright's `globalTimeout` ends just before it), and every boot, build, fetch, socket and wait has its
own timeout. Keep it that way in new tests, and give every `node:child_process`
spawn an `error` listener: under Bun an unhandled spawn failure leaves the
process spinning at 100% CPU.

A test that finds a product bug is marked `test.failing` (or `test.fail`)
with a `BUG:` comment naming the owning file; remove the mark with the fix.

## Running locally

```bash
cp packages/server/.dev.vars.example packages/server/.dev.vars   # once
bun run dev            # wrangler dev,    http://127.0.0.1:8787 (add -- --port N to change it)
bun run dev:workerd    # workerd serve,   http://127.0.0.1:8787 (add -- --port N, --host H, --clean)
bun run dev:celld      # celld dev,       http://127.0.0.1:9876 (add -- --port N)
```

All read `packages/server/.dev.vars` (git-ignored) for `OWNER_PASSWORD`,
`BOOTSTRAP_TOKEN` and `SIGNING_KEY`, any storage limits (`MAX_*_BYTES`,
see "Storage limits") and the optional GitHub sign-in vars (see "Users and
teams").

## Deploying

Gunk is software people run themselves; the docs (`docs/`, the Jekyll site for
docs.gunk.work, and README.md) lead with self-hosting. **https://gunk.work** is
our own instance (invite-only), on Cloudflare Workers (PLAN §4.6). The
deploy scripts keep the committed `wrangler.jsonc` workerd- and
celld-compatible: they write a deploy-time copy with the extras
(`packages/server/wrangler.deploy.<kind>.json`, git-ignored; for workerd,
outside the repo) and deploy or serve that.

```bash
bun run deploy:cloudflare                      # gunk.work
bun run deploy:cloudflare --domain example.com # or GUNK_DOMAIN; --origin / GUNK_PUBLIC_ORIGIN
bun run deploy:cloudflare --dry-run            # build and package only
bun run deploy:workerd [--listen 0.0.0.0:8080] [--state DIR] [-- …workerd serve args]   # serve here
bun run deploy:celld --bucket s3://BUCKET [-- --endpoint https://… --region auto]
bun run release:cli                            # CLI binaries to R2 (after a version bump)
```

- **Secrets** live in `~/.config/gunk/<domain>.secrets` (mode 0600,
  `KEY=value`; `--secrets-file` or `GUNK_SECRETS_FILE` to change it). A
  missing `OWNER_PASSWORD`, `BOOTSTRAP_TOKEN`, `SIGNING_KEY` or
  `AGENT_KEY_SECRET` is generated once; existing values are never changed, so redeploys are safe. An
  explicitly empty `OWNER_PASSWORD=` line turns the legacy owner password off
  and is never regenerated. Never commit or print them. The same file may hold
  `MAX_*_BYTES` storage limits and the GitHub sign-in settings
  (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_BASE_URL`,
  `GITHUB_API_URL`); every deploy script copies them (or the same names from
  the environment, which win) into the deploy, and refuses an invalid one.
  `GITHUB_CLIENT_SECRET` is never generated; it ships as a Worker secret on
  Cloudflare and in `vars` on celld and workerd, like the other secrets.
- **The secrets file is the source of truth for `AGENT_KEY_SECRET`.** Every
  deploy ships the file's value (on Cloudflare, `--secrets-file` replaces the
  Worker secret), and generates one if the line is missing. So never
  `wrangler secret put AGENT_KEY_SECRET` (or set it in the environment of
  one deploy) with a value that isn't in `~/.config/gunk/<domain>.secrets`:
  the next full deploy replaces it, and every key sealed under it becomes
  unreadable (Settings then says "Enter it again" for each). To rotate, edit
  the file (`NEW,OLD`) and redeploy; drop `OLD` once Settings → Agent →
  Encryption shows it seals no key. Losing the file loses every stored
  key, the same way: back it up with the others. Not built, but cheap: the
  deploy script could catch a mismatch before deploying, since
  `GET /api/settings/agent` (with `BOOTSTRAP_TOKEN`) lists each configured
  secret's ID (`secrets[].id`, HKDF of the secret, as in `agent-secrets.ts`)
  and how many keys it seals: derive the IDs of the file's secrets the same
  way and refuse when production's secret 1, or any secret still sealing keys,
  isn't among them.
- **Cloudflare** (`scripts/deploy-cloudflare.ts`) reads `CLOUDFLARE_API_TOKEN`
  and `CLOUDFLARE_ACCOUNT_ID` from the environment, else from
  `~/.config/gunk/cloudflare.env` (override with `GUNK_CLOUDFLARE_ENV`).
  For both `deploy:cloudflare` and remote `release:cli`, set
  `GUNK_CLOUDFLARE_AUTH=oauth` in the shell to use Wrangler’s existing login.
  This ignores `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_API_KEY` and still requires
  `CLOUDFLARE_ACCOUNT_ID` (environment first, then file). The deploy script builds the web UI, adds
  `account_id`, a custom-domain route, `PUBLIC_ORIGIN` and `observability`
  to the copy, creates the R2 bucket if missing, and runs `wrangler deploy
  --secrets-file`, so the secrets ship with the version as Worker secrets.
  Logs: `wrangler tail -c packages/server/wrangler.deploy.cloudflare.json`.
  `bun run deploy` in `packages/server` runs the same script.
- **CLI releases** (`scripts/release-cli.ts`, `bun run release:cli`): builds
  `gunk` with `bun build --compile` for `darwin-arm64`, `darwin-x64`,
  `linux-x64` and `linux-arm64` (x64 on Bun's baseline target), with the
  version from `packages/cli/package.json` and the origin baked in via
  `--define`, and uploads them to the `gunk-files` bucket with `wrangler r2
  object put`: `cli/<version>/gunk-<os>-<arch>`, then
  `cli/<version>/manifest.json`, then `cli/latest.json` last (left alone if
  the published one is newer). It refuses a version that's already published
  unless `--force`. Release = bump the version, commit, land, run it.
  `--local [--persist-to DIR]` publishes to wrangler's local R2 instead (what
  `bun run dev` reads), `--dry-run` only builds, `--platforms`, `--version`,
  `--origin` override. The Worker serves `GET /install.sh` (with
  `PUBLIC_ORIGIN` baked in), `/cli/latest.json` and `/cli/<version>/<file>`
  publicly (`server/src/cli-release.ts`); users install with
  `curl -fsSL https://<server>/install.sh | bash` and update with
  `gunk update` (from their default server). Deploy the Worker before the
  first release. Each server serves only what was published to its own
  bucket: a self-hoster on Cloudflare runs `release:cli --origin <theirs>`;
  workerd and celld have no publish path yet (build the CLI from a checkout).
- **celld** (`scripts/deploy-celld.ts`) puts the secrets and `PUBLIC_ORIGIN`
  into `vars` of the copy (celld has no secret store), runs `celld deploy`,
  and deletes the copy afterwards. Run the nodes as in "celld" below.
- **gunk.work from CI:** pushes to `main` run all checks, then
  `bun run deploy:cloudflare --existing-only` (`.github/workflows/deploy.yml`,
  GitHub Actions secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`
  with Workers Scripts: Edit; rerun from Actions → Deploy gunk.work). That mode
  checks the existing Worker's origin and secret bindings and keeps its remote
  vars, secrets and custom domains; use the regular deploy for first setup or
  to change those. `--existing-only --dry-run` packages offline.
- **A temporary second domain:** `GUNK_SECONDARY_DOMAIN=temp.example.com` on
  each regular `deploy:cloudflare` serves the same Worker, secrets and storage
  there too (password sign-in only; GitHub stays on the primary; links use the
  domain that issued them). Before the first such deploy, check DNS and the
  Worker's Domains & Routes for who owns that hostname (noninteractive
  Wrangler can displace records) and write down what's there. To roll back:
  move shared links and CLI configs to the primary (there is no redirect),
  deploy without the variable, check the hostname left Domains & Routes
  (remove it by hand if not), and restore the DNS you wrote down.

## Web UI (`packages/web`)

- **Build output is not committed.** `packages/server/public/_/` is
  git-ignored. `dev`, `dev:workerd`, `dev:celld`, `deploy`, `smoke`,
  `smoke:workerd`, `smoke:celld` and `test:workers` in `packages/server` run
  `build:web` first (`vite build`, about a second).
  `bun run build` at the root builds it alone; `bun run dev:web` rebuilds on
  change while `bun run dev` runs (wrangler picks up the new assets).
- **The trusted CSP** (`server/src/headers.ts`) allows no inline scripts *or
  styles*. So: no `<style>` elements or `style="…"` attributes (setting
  `el.style.x` from script is fine); CodeMirror is mounted in a shadow root,
  where it injects its styles through `adoptedStyleSheets`; and remote cursors
  use our own plugin with colour classes, not y-codemirror.next's
  inline-styled one. `connect-src 'self'` covers same-origin `ws:`/`wss:`.
- **Menus, popovers, dialogs:** Base UI (`@base-ui/react`) on `preact/compat`,
  wrapped in `src/ui/kit.tsx` and `src/ui/Popover.tsx`; Vite and `tsconfig.json`
  alias `react`/`react-dom` to it (React itself is never bundled). Use those
  wrappers, not hand-rolled positioning or dismissal. Base UI's `ScrollArea`,
  `Select` and `Tabs` indicator render `<style>` elements, which the CSP
  blocks: leave them out (we use native `<select>`). `src/ui/effects.ts` runs
  Preact's effects in a microtask, as React does after input; Base UI needs it.
  `tests/browser/overlays.spec.ts` checks all of it, CSP included.
- **Bundle:** the item page (CodeMirror, Yjs) is a lazy chunk; login and the
  dashboard load about 75 KB of JS gzipped, most of it Base UI and Floating UI.
  Don't add `@codemirror/lang-markdown`: it pulls in the HTML, CSS and JS modes;
  we build the language from `@lezer/markdown`.
- Tests are pure-module `bun test`s (`src/**/*.test.ts`); exercise the UI
  itself against `bun run dev`.

## Users and teams

[PLAN-AUTH.md](PLAN-AUTH.md) adds users, teams and per-item access. One
instance is one org. **`IndexDO` holds the people store** besides the
catalog: `users`, `identities` (GitHub), `teams`, `team_members`, `invites`,
`device_codes` and `settings` (`server/src/index-schema.ts` has the DDL and
the v1 → v2 migration, `server/src/directory.ts` the rules: unique emails and
team slugs, at least one active admin, at least one owner per team).
`ItemDO` decides item access alone from `ItemMeta` and the `Grant`
(`server/src/access.ts`, the U1–U7 matrix); `/c/` and `/s/` never touch
`IndexDO`. The Worker resolves `/api` and `/mcp` principals from `IndexDO`,
cached per isolate for 15 s (`server/src/principals.ts`).

- **Legacy data:** the seeded admin `usr_owner` ("Owner") owns everything from
  before: items without `ownerId`, old API tokens (actor unchanged), old session
  cookies and capabilities.
- **`OWNER_PASSWORD`** (optional): while non-empty, `POST /api/auth/login`
  without an email (and `POST /api/session`) signs in as `usr_owner`. Empty or
  unset turns it off. **`BOOTSTRAP_TOKEN`** is break-glass admin as
  `usr_owner`, even if that user was demoted or disabled.
- **GitHub sign-in** (optional): `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`
  of an OAuth app whose callback URL is `<origin>/api/auth/github/callback`.
  Without `GITHUB_CLIENT_ID`, `/api/auth/github*` answer 404 and the UI hides
  the button. `GITHUB_BASE_URL` (default `https://github.com`) and
  `GITHUB_API_URL` (default `https://api.github.com`) point it at GitHub
  Enterprise Server or a test fake. Behind a TLS proxy set `PUBLIC_ORIGIN`, or
  the redirect URI says `http://`.
- Signup is invite-only by default; an admin can allow GitHub orgs or email
  domains (`PATCH /api/settings`). Nothing sends email: invites and password
  resets are links an admin copies.
- PBKDF2 at 100k iterations costs tens of ms of CPU per login: fine on Workers
  Paid, workerd and celld, too much for the Workers Free 10 ms limit.

## The built-in agent

[PLAN-AGENT.md](PLAN-AGENT.md) (G1–G9 settled). **`AgentDO`**, one per user
(`env.AGENTS.idFromName(uid)`), hosts a pi-durable Harness on its own SQLite,
one conversation per item, woken by its alarm (a 60 s heartbeat while a run
can go). Only the `server/src/agent-*.ts` modules touch pi-durable and pi-ai
(experimental, pinned to one exact version, G9):

- `agent-do.ts` the object (`AgentDORpc`); `agent-state.ts` its own state, in
  pi-durable documents (never `ctx.storage` directly: pi-durable owns that
  SQLite); `agent-tools.ts` `read_item`, `edit_body`, `update_data` on the
  conversation's item only, with a Grant rebuilt from IndexDO per call and the
  run's per-prompt scope (`agent-call.ts`); `agent-files.ts` the file tools
  (`list_files`, `read_file`, `write_file`, `edit_file`, `delete_file`,
  `ui_guide`) and the system prompt's lines about an app: text files only
  (`agent-file-text.ts`), at most 1 MB, every write conditional on the R2 etag
  it read (ItemDO's `ifMatch`), changing them needs what a file upload needs;
  `agent-model.ts` Anthropic through pi-ai (import its subpaths, never the
  root, which crashes under esbuild); `agent-keys.ts` the key resolver (IndexDO's key, else `agent_no_key`); `agent-api.ts` and
  `agent-keys-api.ts` the `/api/agent/*` and `/api/settings/agent` routes.
- **Keys** (PLAN-AGENT §1): IndexDO stores them, sealed with AES-GCM under a
  key HKDF-derived from `AGENT_KEY_SECRET` (`agent-secrets.ts`); the org key
  and the agent's switches are `settings` rows, users' keys the `agent_keys`
  table (`agent-key-store.ts`); input rules in `agent-key-input.ts`. Only
  `IndexDO.agentKey`/`meteredAgentKey` return a key in plaintext, to AgentDO;
  clients see `last4`. The user's key wins; the org's applies while
  `orgKeyForAll` (off unless an admin turns it on), within the optional
  per-user monthly budget (USD), metered from pi-durable's `pi.usage` totals
  in `agent_spend`. **Endpoints:** the org's key may use any https base URL
  (and loopback http, for tests); a user's only Anthropic's or a host an admin
  allows (`agent.baseUrlHosts`: public DNS names, no IPs, single labels or
  `.internal`/`.local`/`.lan`/`.localhost`), checked when set and at every use,
  and model requests never follow redirects (`agent-model.ts`), so a member
  can't make the server fetch internal addresses. A sealed key is bound to its
  owner and base URL (format `v2`; `v1`, owner only, still reads and is
  re-sealed). Without `AGENT_KEY_SECRET` nothing is stored and the agent is
  off. **Rotate** by setting `AGENT_KEY_SECRET="NEW,OLD"`: the first seals, any
  unseals, and a key read under OLD is re-sealed under NEW; drop OLD once
  Settings → Agent shows it seals no key (or the keys were re-entered;
  one that can't be read says so in Settings, `readable: false`). The budget
  is checked at each prompt and each model request, so a request under way
  when it runs out finishes: each conversation can go past it by that one
  request. AgentDO also refuses more than 30 prompts a
  minute per user, counting only admitted ones (not refusals or a retried
  `requestId`), in memory per instance.
- **Live socket** (`GET /api/agent/ws`, protocol in `shared/src/agent-live.ts`):
  hibernatable sockets on `AgentDO`, one pi-durable watch per watched item,
  re-made from the sockets' attachments when the object wakes; clients resume
  with `after` (the newest entry they have). `agent-live.ts` turns pi-durable's
  view into our own messages (the browser never sees pi-durable's shapes);
  every commit re-checks the item access (`accessCheckMs()`), and a disabled
  user's socket closes 4001. The UI offers the agent while `GET /api/agent/key`
  says `active !== null`.
- **Undo** (`agent-undo.ts`): edit results carry `details.undo`, the reverse of
  that one edit (a text span with its neighbours, or a data path's value before
  and after; for a file, its text before, up to 256 KB, and the etag the agent
  left, applied with `If-Match` or `If-None-Match: *` on the file API, since
  files aren't in History). The drawer applies it only while the edit is still
  there (`web/src/agent/undo.ts`: text checked and `PUT` with `If-Match`, data
  checked against the whole data and written under its ETag; text spans carry
  at least eight characters of context; an undo done is remembered per tab in
  sessionStorage); History's restore would put back everything since, and
  snapshots are ten minutes apart.
- **Retention:** a transcript holds what the tools read, so copies of the item.
  When an access check (a prompt, the transcript, a live watch) answers `gone`
  or `not_found`, AgentDO drops that item's conversation: its run stops, it
  leaves `AgentUserDoc`, and a later prompt starts a new one. pi-durable 1.11
  can't delete a conversation (a reset only changes what the model sees), so
  its entries stay in the object's storage, unreachable, and its usage still
  counts toward the budget. A disabled user's conversations are kept as they
  are (they may be enabled again). Deleting dropped conversations' entries,
  and items deleted while nobody looks, is left to a sweep that doesn't exist
  yet.
- **Web:** `web/src/agent/`: `available.ts` in the item page's chunk; the
  drawer, its socket client and rows in their own chunk. Actions `item.agent`
  (⌘J) and `agent.ask` (⌘K's last row, "Ask: <query>").
- **e2e:** `tests/lib/fake-anthropic.ts` is a scripted Messages API (per item,
  by the ID in the system prompt); `run.ts` starts it, and `agent.spec.ts`
  stores an org key with the fake as base URL (only the org's key may use a
  loopback http URL) for its own serial run. `agent-keys.spec.ts` changes the
  org's agent settings, so `run.ts` runs it after every other spec, in a
  second Playwright run (so it runs even when one of them failed). Not on
  workerd, which refuses loopback: `agent.spec.ts` skips.
- `bun run agent:runtimes -- --wrangler|--workerd|--celld` runs it end to end
  on a real runtime with no key (a fake Messages API; on workerd, a fake key
  against api.anthropic.com), including a run killed mid-request that the
  alarm resumes. Takes a minute or two; CI runs `--wrangler`.
- pi-ai is patched (`patches/`, bun's `patchedDependencies`) so the bundle has
  no static `node:fs` import. A version bump needs the patch redone.

## Storage limits

The per-item storage limits in `LIMITS` (`packages/shared/src/limits.ts`) can
be raised (or lowered) per deployment with optional vars, read by
`packages/server/src/limits.ts` (`envLimits(env)`): the Worker resolves them
into `Ctx.limits`, each ItemDO into `this.limits`.

| Var | Limit | Default |
|---|---|---|
| `MAX_FILE_BYTES` | one file | 100 MB |
| `MAX_ITEM_BYTES` | all files of one item | 500 MB |
| `MAX_DATA_BYTES` | an item's `data` JSON | 2 MB |
| `MAX_BODY_BYTES` | an item's body (Yjs state) | 5 MB |

Values are a byte count (`104857600`) or a size with a binary unit, any case,
optional space (`500MB`, `10 GB`, `2.5GiB`). Unset or empty keeps the default.
An invalid value also keeps the default and logs one `console.error`: a typo
mustn't take the store down, and every `too_large` error names the limit in
force. Set them in `.dev.vars` locally, and in the secrets file or the
environment for a deploy (see "Deploying").

Outside our control: on Cloudflare a Worker request body is capped by plan
(100 MB Free and Pro, 200 MB Business, 500 MB Enterprise), so files beyond
that need workerd or celld; a WebSocket message is capped at 32 MiB, which
bounds a body pushed over `_yjs` in one frame; MCP requests stay capped at
16 MB (`mcp.ts`); and a Durable Object holds at most 10 GB on Cloudflare
(bodies and data, not files, which are in R2).

## workerd (self-hosted)

**workerd is the primary self-hosted runtime.** `workerd serve
--experimental` runs this same `wrangler.jsonc` (Durable Objects with SQLite,
R2 and static assets) on your own machines, alone or as a cluster sharing an
S3/R2/GCS bucket. The binary is the one wrangler already depends on (pinned
by `bun.lock`; `WORKERD=/path/to/workerd` to use another, 1.20261129 or
newer). workerd bundles `main` with esbuild: `WORKERD_ESBUILD` points it at
`packages/server/node_modules/.bin/esbuild`.

`packages/server/scripts/workerd.ts` holds what every entry point shares:
workerd reads no `.dev.vars` and has no secret store, so each run writes a
project folder holding `wrangler.json` (`wrangler.jsonc` plus the secrets in
`vars`, mode 0600) beside symlinks to `src/` and `public/`, and serves that:

```bash
bun run dev:workerd                 # .wrangler/workerd-dev/ (state in …/state), --watch
bun run smoke:workerd               # temp folder
bun run e2e:workerd                 # temp folder, fresh web build (GUNK_E2E_RUNTIME=workerd)
```

By hand, the same as:

```bash
WORKERD_ESBUILD=packages/server/node_modules/.bin/esbuild \
  workerd serve --experimental DIR/wrangler.json -s http=127.0.0.1:8787 --data-dir DIR/state
```

**Single node** (production): `bun run deploy:workerd` builds the web UI,
writes the project to `~/.local/share/gunk/<domain>/project` (with
`PUBLIC_ORIGIN`, the storage limits and the secrets from
`~/.config/gunk/<domain>.secrets` in `vars`), and runs `workerd serve` in the
foreground with Durable Objects and R2 in `~/.local/share/gunk/<domain>/data`.
Run it under systemd from a checkout (`bun install` once); it passes SIGTERM
on, and workerd drains open connections before it exits
(`WORKERD_SHUTDOWN_DELAY_MS` holds it for a load balancer first).

```bash
bun run deploy:workerd --domain gunk.example.com --listen 127.0.0.1:8080
bun run deploy:workerd --dry-run    # write the project, print the command
```

**Cluster** (experimental): instances that share a bucket and a key serve as
one; each Durable Object runs on one instance and any instance routes to it.
Run the same deploy on every node, with the same secrets file, plus:

```bash
export WORKERD_CLUSTER_KEY=…              # openssl rand -hex 32, the same on every node
export WORKERD_CLUSTER_BUCKET=s3://BUCKET/gunk   # AWS_ENDPOINT_URL, AWS_ACCESS_KEY_ID, … for R2 or S3
bun run deploy:workerd --listen 0.0.0.0:8080 -- --cluster-addr 10.0.0.1:7000 [--cluster-advertise ADDR]
```

The key and bucket grant full control and peer traffic is unencrypted: keep
`--cluster-addr` on a private network. `GET /ready` on the cluster address
answers once serving. On SIGTERM an instance hands its objects to its peers
(within `WORKERD_CLUSTER_STOP_TIMEOUT_MS`). `workerd serve --help` has the rest.

Notes:

- workerd doesn't terminate TLS either: front it as for celld (below), and set
  `PUBLIC_ORIGIN` (the deploy script does) so cookies and URLs say `https://`.
- Off Cloudflare the login limiter uses the last `X-Forwarded-For` hop, as on
  celld: the proxy must append the client IP.
- The config must stay within the fields workerd accepts (`workerd --help`:
  under `--experimental` that includes `r2_buckets` and `assets`); celld's
  rules below are stricter, so meeting them meets workerd's.
- It warns that `delete_all_deletes_alarm` is the default now; keep the flag
  (celld needs it).

## celld

[celld](https://github.com/denoland/celld) runs this same `wrangler.jsonc` on
your own machines (one binary + an S3-compatible bucket). A reference checkout
lives at `~/.cache/checkouts/github.com/denoland/celld` (see its `docs/`).

**Install** (user-local, `~/.local/bin`):

```bash
curl -fsSL https://celld.dev/install.sh | sh
```

`celld deploy` and `celld dev` bundle Worker code with `esbuild` from PATH.
It's a devDependency of `@gunk/server`, and `bun run …` puts it on PATH.

**Local dev** needs no bucket or Docker: `bun run dev:celld` runs
`celld dev .` in `packages/server`. State persists in
`packages/server/.celld/dev` (git-ignored); `celld dev --clean` wipes it.
Use `--host 0.0.0.0` to listen beyond loopback.

**Production** (one node; add nodes against the same bucket for faster writes):

```bash
cd packages/server
celld deploy . --bucket s3://BUCKET [--endpoint https://… --region auto]
celld --bucket s3://BUCKET --listen 0.0.0.0:8080 \
  --internal-listen 10.0.0.12:8081 --advertise 10.0.0.12:8081
```

- celld does not terminate TLS: front it with Caddy, `tailscale serve` or
  Cloudflare (PLAN §4.6).
- **Behind a TLS proxy, tell the Worker its public origin.** celld ignores
  `X-Forwarded-Proto`/`-Host` unless started with `--trust-forwarded-headers`
  (or `CELLD_TRUST_FORWARDED_HEADERS=1`), so `request.url` says
  `http://…` while the browser is on `https://…`. Then the dashboard's cookie
  writes fail the `Origin` check, the cookie loses `Secure`, and share/open URLs
  come out `http://`. Either pass `--trust-forwarded-headers` (only if the
  proxy replaces both headers), or set the `PUBLIC_ORIGIN` var (e.g.
  `https://gunk.work`), which wins over `request.url` for all three.
  `PUBLIC_ORIGIN` is the safer of the two: it doesn't trust a header.
- **Client IP for the login limiter:** off Cloudflare the Worker uses the last
  `X-Forwarded-For` hop, so the proxy must append the client IP to it (Caddy
  and Go reverse proxies do). `CF-Connecting-IP` is only trusted on Cloudflare.
  Without a proxy every client shares one bucket, plus a global cap.
- **Plain HTTP** (no proxy) works: browsers send no `Sec-Fetch-Site` there, so
  cookie writes pass on an exact `Origin` match; the cookie has no `Secure`.
- Set `CELLD_LTX_RETENTION_SECS`, or the bucket keeps every old epoch (PLAN §10).
- **Secrets:** `celld deploy` does not read `.dev.vars` and has no
  `secret put`. Only `vars` from the config reach the Worker, so a production
  celld deploy must inject `OWNER_PASSWORD`, `BOOTSTRAP_TOKEN` and
  `SIGNING_KEY` into `vars` of a deploy-time copy of `wrangler.jsonc` that is
  never committed. `bun run deploy:celld` does this (see "Deploying").
  `PUBLIC_ORIGIN` isn't secret and goes in the same `vars`.
- **`BOOTSTRAP_TOKEN` never expires.** It stays a valid admin token for as
  long as it is set; rotate it by changing its line in the secrets file
  (`~/.config/gunk/<domain>.secrets`, or delete the line to have a new
  one generated) and redeploying.

**Rules for `wrangler.jsonc`** (or `celld deploy` refuses it):

- Top-level keys only from: `$schema`, `name`, `main`, `no_bundle`,
  `compatibility_date`, `compatibility_flags`, `durable_objects`,
  `migrations`, `assets`, `services`, `triggers`, `vars`, `d1_databases`,
  `kv_namespaces`, `queues`, `workflows`, `r2_buckets`, `worker_loaders`,
  `containers`, `define`, `rules`. No `routes`, `observability`, `dev`,
  `account_id`, `env`.
- `assets` only takes `directory`, `binding`, `html_handling`,
  `not_found_handling`, `run_worker_first`. No `.assetsignore`.
- celld honors only the compatibility flags it knows, which is why
  `delete_all_deletes_alarm` is listed explicitly. Wrangler warns that it is
  the default since 2026-02-24; keep it anyway.
- celld differences to remember: it strips `Content-Length` from responses;
  `performance.now()` only advances at I/O; socket handlers run
  concurrently, so there is no `await` between receiving a frame and applying
  it (D2); hibernated cells can move between nodes, closing sockets with 1012.

## House rules

- **TypeScript, strict** (`tsconfig.json` at the root; packages extend it).
  `noUncheckedIndexedAccess` is on. No `any` without a comment saying why.
- **Small modules,** one concern each. Prefer plain functions over classes.
- **Tests next to code:** `foo.ts` → `foo.test.ts`, run by `bun test`.
  Tests that need workerd (Durable Objects, R2, WebSockets) are named
  `*.workers.test.ts`; `bun test` skips them. In `packages/server` they run
  under vitest with `@cloudflare/vitest-plugin` (`vitest.config.ts`,
  `bun run test:workers`, part of `test`). Not the deprecated
  `@cloudflare/vitest-pool-workers`: its workerd is too old for our
  `compatibility_date`.
- **Web platform only in `shared` and `server`:** WebCrypto, `fetch`,
  streams, `TextEncoder`. No `node:*`, no `Buffer`, no `nodejs_compat`. Code
  must run on Workers, workerd and celld alike.
- **Minimal dependencies.** Ask before adding one to `shared` (it has none) or
  `server`.
- **Errors** use the envelope in `shared/src/errors.ts`
  (`{ error: { code, message, details? } }`). DO methods return
  `RpcResult` rather than throwing for client-visible failures.
- Don't create Durable Objects on reads (D7): check the ID tag (`verifyId`)
  before `env.ITEMS.idFromName(id)`.

## Contracts (frozen)

Lanes B and C (and later D, E, F) build in parallel against these. **Changing
any of them needs the Lead's sign-off first.** Ask in the Lead thread with
the proposed diff and why; land an approved change in its own commit whose
subject starts with `contract:`.

| Contract | File |
|---|---|
| Domain types: `ItemMeta`, `LinkAccess`, `Attribution`, `Role`, `FileEntry`, `IndexRow`, … | `packages/shared/src/types.ts` |
| HTTP error envelope and codes | `packages/shared/src/errors.ts` |
| Item ID format (`mintId`, `verifyId`), slugs | `packages/shared/src/id.ts` |
| Owner capability, link token, API token formats | `packages/shared/src/capability.ts` |
| Session cookie | `packages/shared/src/session.ts` |
| HMAC key and purpose labels | `packages/shared/src/signing.ts` |
| Route table and matcher | `packages/shared/src/routes.ts` |
| File path normalization, reserved root names | `packages/shared/src/paths.ts` |
| JSON pointer / merge-patch / data ops | `packages/shared/src/json.ts` |
| TTL parser | `packages/shared/src/ttl.ts` |
| Limits | `packages/shared/src/limits.ts` |
| ETags, `If-Match` | `packages/shared/src/http.ts` |
| `_ws` JSON protocol, close codes | `packages/shared/src/protocol.ts` |
| `ItemDORpc`, `IndexDORpc`, `AgentDORpc`, `Grant`/`Caller`, `ItemFetchContext`, `AgentFetchContext` | `packages/shared/src/rpc.ts` |
| Bindings and secrets | `packages/server/src/env.ts`, `packages/server/wrangler.jsonc` |

Adding a new helper to `shared` that doesn't change an existing export is not
a contract change; mention it when you report.

### Who owns what

- **Lane B:** `server/src/item-do.ts` (+ `body.ts`, `data.ts`, its tests).
- **Lane C:** `server/src/index.ts`, `router.ts`, `index-do.ts`, `auth.ts`,
  `headers.ts`, `files.ts`, `sdk.ts`.
- Wave 2: D `mcp.ts`, `mcp-tools.ts`; E `packages/cli`; F `packages/web`.

## How lanes land work

1. Work on your own worktree branch, starting from the current local `main`.
2. Commit in logical chunks. Subjects: short, imperative, capitalized, no
   prefix (e.g. `Add ItemDO data ops`), except `contract:` for an approved
   contract change.
3. Before landing: `git rebase main` (or merge `main` in), then
   `bun install && bun run typecheck && bun run test && bun run smoke`, all green.
4. Merge into local `main` in the main checkout (the first entry of
   `git worktree list`), fast-forward or with a merge commit. **Never push** anywhere.
5. Report to the Lead: what landed, the check results, and any decisions or
   open questions.
