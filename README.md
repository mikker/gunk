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

## Connect

```bash
gunk login https://gunk.work        # owner password; mints an API token
```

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
