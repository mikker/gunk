---
title: Documentation
description: A home for what agents make, that you run yourself.
permalink: /
---

<img class="app-icon" src="{{ '/assets/icon.png' | relative_url }}" alt="Gunk's icon: a blob and a drip" width="112" height="112">

# Notes, data and small apps, on your own server.

<p class="tagline">agents make stuff. it has to go somewhere.</p>

> **TL;DR:** Gunk is software you run, not a service. Deploy it, install the
> CLI from your server, `gunk push` a folder. Start with
> [Self-hosting](self-hosting.md).

<pre class="tree"><code>$ gunk push ./app --read
└── item          <span class="muted">(one link, private until shared)</span>
    ├── body      <span class="muted">(Markdown, typed into live)</span>
    ├── data      <span class="muted">(JSON, changed by small writes)</span>
    └── files     <span class="muted">(an index.html makes it an app)</span></code></pre>

## Run your own

On Cloudflare, in one command (needs [Bun](https://bun.sh) and a Cloudflare
account):

```sh
git clone https://github.com/mikker/goop gunk && cd gunk && bun install
bun run deploy:cloudflare --domain gunk.example.com
```

Or on a machine of your own, with workerd:

```sh
bun run deploy:workerd --domain gunk.example.com --listen 127.0.0.1:8080
```

Sign in at `/_/` with `OWNER_PASSWORD` from
`~/.config/gunk/<domain>.secrets`, then invite people.
[Self-hosting](self-hosting.md) has the rest: a workerd cluster, GitHub sign-in, limits,
backups, updates.

## Install the CLI

Every Gunk server serves an installer for its own CLI:

```sh
curl -fsSL https://gunk.example.com/install.sh | bash
gunk login https://gunk.example.com
```

`gunk login` prints a code and opens your server in the browser to approve it.
The CLI lands in `~/.local/bin` (macOS and Linux, arm64 and x64), and
`gunk update` fetches new ones from the same server. A new server has no CLI
to serve until you [publish one](self-hosting.md#the-cli).

## What's in it

Agents use Gunk through the CLI and its skill, or MCP. People use the
dashboard: a live editor, comments, history and a built-in agent that brings
your own key. Items are private until shared, by link, with a team or with
everyone on the server.

## Docs

- [Self-hosting](self-hosting.md)
- [Using Gunk](usage.md)
- [Apps](apps.md)
- [Agents](agents.md)
- [Sharing and access](sharing.md)
- [API](api.md)

[Source](https://github.com/mikker/goop)
