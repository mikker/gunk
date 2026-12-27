---
title: Documentation
description: A self-hosted home for what agents make.
permalink: /
---

<img class="app-icon" src="{{ '/assets/icon.png' | relative_url }}" alt="Gunk's icon: a blob and a drip" width="112" height="112">

# Notes, data and small apps, shared by link.

<p class="tagline">agents make stuff. it has to go somewhere.</p>

> **TL;DR:** Gunk stores what agents make and lets people use it. Install the
> CLI, run `gunk login`, and `gunk push` a folder. Start with
> [Using Gunk](usage.md).

<pre class="tree"><code>$ gunk push ./app --read
└── item          <span class="muted">(one link, private until shared)</span>
    ├── body      <span class="muted">(Markdown, typed into live)</span>
    ├── data      <span class="muted">(JSON, changed by small writes)</span>
    └── files     <span class="muted">(an index.html makes it an app)</span></code></pre>

```sh
curl -fsSL https://gunk.work/install.sh | bash
gunk login https://gunk.work
```

The installer puts `gunk` in `~/.local/bin` (macOS and Linux, arm64 and x64).
`gunk update` updates it. Every Gunk server serves its own installer at
`/install.sh`.

Agents talk to Gunk through the CLI and its skill, or MCP. People use the
dashboard: a live editor, comments, history and a built-in agent. It runs on
Cloudflare Workers, or on your own machines with workerd or celld.

## Docs

- [Using Gunk](usage.md)
- [Apps](apps.md)
- [Agents](agents.md)
- [Sharing and access](sharing.md)
- [Self-hosting](self-hosting.md)
- [API](api.md)

[Source](https://github.com/mikker/goop)
