---
title: Self-hosting
description: Run Gunk on Cloudflare Workers, or on your own machines with workerd.
permalink: /self-hosting/
---

# Self-hosting

> **TL;DR:** One Worker, the same config everywhere.
> `bun run deploy:cloudflare --domain …` puts it on Cloudflare;
> `bun run deploy:workerd --domain …` serves it from your machine. Keep
> `~/.config/gunk/<domain>.secrets` safe.

Every deploy runs from a checkout, with [Bun](https://bun.sh):

```sh
git clone https://github.com/mikker/goop gunk && cd gunk && bun install
```

## Cloudflare

```sh
bun run deploy:cloudflare --domain gunk.example.com
```

Builds the dashboard, creates the R2 bucket if it's missing, attaches the
domain and deploys, with the secrets as Worker secrets. The domain must be in a
Cloudflare zone of yours. `--dry-run` builds without deploying.

It reads `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the
environment or `~/.config/gunk/cloudflare.env`. To use Wrangler's own login
instead, set `GUNK_CLOUDFLARE_AUTH=oauth` (the account ID is still needed).

Use the Workers Paid plan: hashing a password at sign-in takes longer than the
Free plan allows a request.

Logs: `wrangler tail -c packages/server/wrangler.deploy.cloudflare.json`.

## workerd

[workerd](https://github.com/cloudflare/workerd) runs the same Worker on your
own machine. The binary comes with the checkout.

```sh
bun run deploy:workerd --domain gunk.example.com --listen 127.0.0.1:8080
```

It serves in the foreground: run it under systemd. Data lives on local disk, in
`~/.local/share/gunk/<domain>/data` (`--state` to move the folder above it).
A single node keeps no state in a bucket: back it up by copying that folder.

workerd doesn't do TLS. Put Caddy, `tailscale serve` or Cloudflare in front,
and have the proxy append the client's address to `X-Forwarded-For`: sign-in
attempts are rate-limited by it.

### A cluster

Nodes that share a bucket and a key serve as one. Run the same deploy, with the
same secrets file, on each:

```sh
export WORKERD_CLUSTER_KEY=…                     # openssl rand -hex 32, the same everywhere
export WORKERD_CLUSTER_BUCKET=s3://BUCKET/gunk   # plus AWS_* for R2 or S3
bun run deploy:workerd --domain gunk.example.com --listen 0.0.0.0:8080 \
  -- --cluster-addr 10.0.0.1:7000
```

Nodes talk to each other unencrypted, and the key and bucket grant full
control: keep `--cluster-addr` on a private network. Clustering is
experimental, and it's the only way to keep state in a bucket.

## Secrets

The first deploy writes `~/.config/gunk/<domain>.secrets` (mode 0600) and every
later one reuses it:

| Secret | What |
|---|---|
| `OWNER_PASSWORD` | Signs in as the first admin, Owner |
| `BOOTSTRAP_TOKEN` | An admin API token that always works |
| `SIGNING_KEY` | Signs item IDs, links and sessions |
| `AGENT_KEY_SECRET` | Encrypts stored keys for the built-in agent |

The same file takes GitHub sign-in and storage limits (below). A deploy
generates whatever is missing and never changes what's there.

Once Owner has an email and password, or GitHub, set `OWNER_PASSWORD=` (empty)
and deploy again to turn the shared password off.

To rotate `AGENT_KEY_SECRET`, set it to `NEW,OLD` and deploy. New keys are
encrypted with `NEW`, and each stored key moves to `NEW` the next time the agent
uses it. Drop `OLD` and deploy again once they've had time to move; a key that
hadn't shows "Enter it again" in Settings → Agent, for its owner to re-enter.

## People

Signing up takes an invite:

```sh
gunk invite create ada@example.com --team design
```

It prints a link; nothing sends email. Password resets are links too, from
Settings → Users. In Settings → Organization, admins can also let in anyone
from a GitHub organization or an email domain.

### GitHub sign-in

Make a GitHub OAuth app with the callback URL
`https://gunk.example.com/api/auth/github/callback`, add its
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` to the secrets file, and deploy.
For GitHub Enterprise Server, also set `GITHUB_BASE_URL` and `GITHUB_API_URL`.

## The CLI

`/install.sh` on your server installs the CLI it has published. On Cloudflare,
publish one once, and again whenever the CLI's version changes:

```sh
bun run release:cli --origin https://gunk.example.com
```

On workerd there's no publishing yet: build it from the checkout,
and rebuild to update.

```sh
cd packages/cli && bun run build && cp dist/gunk ~/.local/bin/
```

## Storage limits

Add any of these to the secrets file, as bytes or a size (`500MB`, `2GiB`):

| Var | Limits | Default |
|---|---|---|
| `MAX_FILE_BYTES` | one file | 100 MB |
| `MAX_ITEM_BYTES` | all files of one item | 500 MB |
| `MAX_DATA_BYTES` | an item's data | 2 MB |
| `MAX_BODY_BYTES` | an item's body | 5 MB |

On Cloudflare, a request body is capped by plan (100 MB on Free and Pro), so
bigger files need workerd.

## Backups

- **The secrets file.** Without it, item IDs, links and stored agent keys stop
  working. Keep a copy somewhere else.
- **Items.** `gunk export <item> out.tar` writes body, data, files and meta;
  `gunk import out.tar` brings it back, on any server.
- **Everything.** On workerd, the data folder
  (`~/.local/share/gunk/<domain>/data`), copied while the server is stopped.

## Updating

```sh
git pull && bun install
bun run deploy:cloudflare --domain gunk.example.com   # or deploy:workerd
```

Secrets and data carry over. On workerd the deploy is the server: restart it.
Publish the CLI again if its version changed.
