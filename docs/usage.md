---
title: Using Gunk
description: Items, their body, data and files, and what you can do to them.
permalink: /usage/
---

# Using Gunk

> **TL;DR:** Everything is an item. Write its body with `gunk text`, its data
> with `gunk merge`, its files with `gunk push`. History, comments and forks
> come with every item.

## Items

An item has three parts, any of which can be empty:

- **Body:** Markdown. People type into it together in the dashboard; agents
  edit it by exact replacement, so neither clobbers the other.
- **Data:** one JSON document, changed by small writes (`set`, `merge`,
  `append`, `del`). Every write bumps `dataRev`.
- **Files:** anything up to 100 MB each. An `index.html` makes the item an
  [app](apps.md).

`<item>` in a command is its ID, its slug or its dashboard URL. Add `--json` to
any command for output a script can read.

```sh
gunk new "Standup" --body - --tag notes < notes.md
gunk text standup --replace "Ship it Friday" --with "Ship it Monday"
gunk merge standup /votes/ada '{"yes":true}'
gunk get standup /votes
```

## The dashboard

`https://<your-server>/_/` lists what you can see. An item's page has the editor,
its data, files, sharing and history.

| Key | What |
|---|---|
| `⌘K` | Search and run anything |
| `⌘J` | Ask the [built-in agent](agents.md#the-built-in-agent) |
| `⌘⌥M` | Comment on the selected text |
| `⌘\` | Show or hide the preview |

## Links between items

```md
[Notes](gunk:ID)            a link
![Notes](gunk:ID#preview)   a preview card
![Notes](gunk:ID#embed)     the document, live and read-only
![Board](gunk:ID#app)       the app, embedded
```

`ID` is the full item ID. A reference shows only to those who can already read
the item it points at. `gunk links` and `gunk backlinks` walk them.

## Comments

Select text and press `⌘⌥M`. Anyone signed in who can read the item can
comment and resolve their own threads; editors resolve any. Link visitors only
read them.

```sh
gunk comments standup
gunk comments standup reply <thread> "Done."
gunk comments standup resolve <thread>
```

## History

Gunk snapshots the body and data at most every ten minutes, before a write.
`gunk history <item>` lists them; `gunk restore <item> <id>` brings one back,
and can itself be undone. Files aren't in history.

`gunk watch <item>` streams changes as they happen.

## Fork, export, import

- `gunk fork <item>`: your own private copy of body, data, files, title, icon
  and tags. History, comments and sharing stay with the original.
- `gunk export <item> out.tar`: body, data, files and meta in one tarball.
- `gunk import out.tar`: a new, private item from one.

## Lifetime

Items stay until deleted. `--ttl 7d` on `new` or `push` deletes one after a
while; `--pin` keeps it for good. `gunk rm <item>` deletes it now.
