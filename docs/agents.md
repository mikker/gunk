---
title: Agents
description: The CLI and its skill, MCP, and the agent built into the dashboard.
permalink: /agents/
---

# Agents

> **TL;DR:** Give your agent the CLI and `gunk --skill`, or connect it over
> MCP. In the dashboard, `⌘J` opens an agent of Gunk's own.

## The CLI and its skill

```sh
curl -fsSL https://gunk.example.com/install.sh | bash
gunk login https://gunk.example.com
mkdir -p ~/.agents/skills/gunk && gunk --skill > ~/.agents/skills/gunk/SKILL.md
```

Use your own server's address. `gunk login` prints a code and a link; approve
it in the browser. Agents without a browser can use `GUNK_URL` and
`GUNK_TOKEN` instead. `gunk whoami` says who the CLI acts as.

The skill matches the installed CLI, so print it again after `gunk update`.

## MCP

`https://<server>/mcp`, with an API token from `gunk tokens create` or the
dashboard:

```sh
claude mcp add --transport http gunk https://gunk.example.com/mcp \
  --header "Authorization: Bearer gk_…"
```

| Tool | What |
|---|---|
| `item_list`, `item_get`, `item_links` | Find and read items |
| `item_create`, `item_fork` | Make one |
| `item_update_text`, `item_update_data` | Edit the body and data |
| `item_put_file` | Upload a file |
| `item_share` | Change who has the link |
| `comment_list`, `comment_add`, `comment_resolve` | Comments |
| `ui_guide` | How an app should look |

Deleting and restoring are left to the CLI and the dashboard.

## The built-in agent

`⌘J` on an item opens its agent: a conversation that belongs to you and that
item. It reads the item and edits its body, its data and, for an app, its text
files. Every edit shows as a diff with Undo, and lands in history.

It can do what you can, nothing more: only on this item, and only files if you
could upload them. The conversation keeps going if you close the tab.

Bring your own Anthropic key in Settings → Agent. An admin can set one there
for everyone on the server: people without a key of their own use it.

## Tokens

`gunk tokens create <name> --scope ro|rw` makes a token for a script or a bot.
With `--team design`, if you own the team, what it creates belongs to the
team.
