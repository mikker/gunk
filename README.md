# Gunk

A self-hosted, agent-first store for artifacts and collaborative documents:
notes, JSON docs and small HTML apps, shared by link and synced live. It runs
on Cloudflare Workers or [celld](https://github.com/denoland/celld) from the
same `wrangler.jsonc`. See [PLAN.md](PLAN.md) for the design and
[AGENTS.md](AGENTS.md) for how to work on it.

## Deploy

Production is https://gunk.work, on Cloudflare Workers:

```bash
bun install
bun run deploy:cloudflare             # --domain / --origin for another host
bun run deploy:celld --bucket s3://BUCKET
```

Secrets are generated once into `~/.config/gunk/<domain>.secrets` and
reused on every deploy. Details: AGENTS.md, "Deploying".

### Production updates

Set GitHub Actions secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`
(Workers Scripts: Edit on the production account). Pushes to `main` run
all checks before `bun run deploy:cloudflare --existing-only`. To retry,
choose **Actions → Deploy gunk.work → Run workflow** on `main`.

This mode verifies the existing `gunk` Worker’s origin and required secret
bindings. It keeps remote vars, secrets and custom domains, including any
secondary domain. Use the regular deploy above for initial setup or changes
to these settings. `--existing-only --dry-run` packages offline without the
remote check.

### Temporary second Cloudflare domain

**Before deploying**, choose a bare hostname in a Cloudflare zone you control.
Check DNS and Workers’ Domains & Routes to confirm who owns the hostname and
any matching routes. Noninteractive Wrangler can displace existing records.
Confirm the hostname is safe to reassign and record its current DNS records,
route patterns and target Workers (or note that none exist) for rollback.

Set `GUNK_SECONDARY_DOMAIN=temporary.example.com` on each regular `bun run deploy:cloudflare`
while needed. Keep the primary domain and origin unchanged.
Both domains serve the same Worker,
secrets, signing key and storage. Sign in separately with a password on the
second domain; GitHub sign-in stays on the primary. Links use the domain
that issued them.

**To roll back:**

1. Replace shared secondary URLs with primary ones and switch CLI defaults
   and any `GUNK_URL` overrides to the primary origin. There is no redirect.
2. Unset `GUNK_SECONDARY_DOMAIN` and run `bun run deploy:cloudflare` again.
3. Verify the secondary hostname is absent from the Worker's Domains & Routes.
   If still attached, remove it there and verify again.
4. Restore any previous DNS records and Worker mappings you recorded.

## Install the CLI

```bash
curl -fsSL https://gunk.work/install.sh | bash
gunk login https://gunk.work        # owner password; mints an API token
gunk update                         # later: the latest release
```

Give your agents the skill (the copy matching your CLI):

```bash
mkdir -p ~/.agents/skills/gunk && gunk --skill > ~/.agents/skills/gunk/SKILL.md
```

The installer puts a standalone binary (no Bun needed) for macOS or Linux,
arm64 or x64, at `~/.local/bin/gunk` after checking its sha256.
`GUNK_INSTALL_DIR` picks another folder and `GUNK_VERSION` a release.
`gunk update --check` only reports; `gunk update --version X` installs that
release. Every Gunk server serves its own installer at `/install.sh`.

Releasing a new CLI version (binaries go to R2, served at `/cli/…`):

```bash
# bump "version" in packages/cli/package.json and commit, then:
bun run release:cli
```

Details: AGENTS.md, "Deploying".

## Connect

MCP: `POST https://gunk.work/mcp` with `Authorization: Bearer gk_…` (an API
token from `gunk login`, the dashboard or `POST /api/tokens`).

For example, in Claude Code or a JSON MCP config:

```bash
claude mcp add --transport http gunk https://gunk.work/mcp --header "Authorization: Bearer gk_…"
```

```json
{ "mcpServers": { "gunk": { "type": "http", "url": "https://gunk.work/mcp",
  "headers": { "Authorization": "Bearer gk_…" } } } }
```

## iPhone app

`ios/` is a small native wrapper: the dashboard of one Gunk server
(gunk.work or your own, over HTTPS) in a full-screen web view. Building it
and sending it to TestFlight: [docs/ios-app.md](docs/ios-app.md).
