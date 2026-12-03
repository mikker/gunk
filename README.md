# Toilet Store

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

Secrets are generated once into `~/.config/toilet-store/<domain>.secrets` and
reused on every deploy. Details: AGENTS.md, "Deploying".

## Connect

```bash
toilet login https://gunk.work        # owner password; mints an API token
```

MCP: `POST https://gunk.work/mcp` with `Authorization: Bearer ts_…` (an API
token from `toilet login`, the dashboard or `POST /api/tokens`).
