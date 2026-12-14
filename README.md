# Goop

A self-hosted, agent-first store for artifacts and collaborative documents:
notes, JSON docs and small HTML apps, shared by link and synced live. It runs
on Cloudflare Workers or [celld](https://github.com/denoland/celld) from the
same `wrangler.jsonc`. See [PLAN.md](PLAN.md) for the design and
[AGENTS.md](AGENTS.md) for how to work on it.

## Deploy

Production is https://goop.page, on Cloudflare Workers:

```bash
bun install
bun run deploy:cloudflare             # --domain / --origin for another host
bun run deploy:celld --bucket s3://BUCKET
```

Secrets are generated once into `~/.config/goop/<domain>.secrets` and
reused on every deploy. Details: AGENTS.md, "Deploying".

### Temporary second Cloudflare domain

**Before deploying**, choose a bare hostname in a Cloudflare zone you control.
Check DNS and Workers’ Domains & Routes to confirm who owns the hostname and
any matching routes. Noninteractive Wrangler can displace existing records.
Confirm the hostname is safe to reassign and record its current DNS records,
route patterns and target Workers (or note that none exist) for rollback.

Set `GOOP_SECONDARY_DOMAIN=temporary.example.com` on each `bun run deploy:cloudflare`
while needed. Keep the primary domain and origin unchanged.
Both domains serve the same Worker,
secrets, signing key and storage. Sign in separately with a password on the
second domain; GitHub sign-in stays on the primary. Links use the domain
that issued them.

**To roll back:**

1. Replace shared secondary URLs with primary ones and switch CLI defaults
   and any `GOOP_URL` overrides to the primary origin. There is no redirect.
2. Unset `GOOP_SECONDARY_DOMAIN` and run `bun run deploy:cloudflare` again.
3. Verify the secondary hostname is absent from the Worker's Domains & Routes.
   If still attached, remove it there and verify again.
4. Restore any previous DNS records and Worker mappings you recorded.

## Install the CLI

```bash
curl -fsSL https://goop.page/install.sh | bash
goop login https://goop.page        # owner password; mints an API token
goop update                         # later: the latest release
```

Give your agents the skill (the copy matching your CLI):

```bash
mkdir -p ~/.agents/skills/goop && goop --skill > ~/.agents/skills/goop/SKILL.md
```

The installer puts a standalone binary (no Bun needed) for macOS or Linux,
arm64 or x64, at `~/.local/bin/goop` after checking its sha256.
`GOOP_INSTALL_DIR` picks another folder and `GOOP_VERSION` a release.
`goop update --check` only reports; `goop update --version X` installs that
release. Every Goop server serves its own installer at `/install.sh`.

Releasing a new CLI version (binaries go to R2, served at `/cli/…`):

```bash
# bump "version" in packages/cli/package.json and commit, then:
bun run release:cli
```

Details: AGENTS.md, "Deploying".

## Connect

MCP: `POST https://goop.page/mcp` with `Authorization: Bearer gp_…` (an API
token from `goop login`, the dashboard or `POST /api/tokens`).

For example, in Claude Code or a JSON MCP config:

```bash
claude mcp add --transport http goop https://goop.page/mcp --header "Authorization: Bearer gp_…"
```

```json
{ "mcpServers": { "goop": { "type": "http", "url": "https://goop.page/mcp",
  "headers": { "Authorization": "Bearer gp_…" } } } }
```
