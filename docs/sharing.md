---
title: Sharing and access
description: Private by default; links, teams and the org; who can do what.
permalink: /sharing/
---

# Sharing and access

> **TL;DR:** Items are private until you share them. A view link reads, an
> edit link writes. Inside your server, an item's team and everyone signed in
> can get read or write too.

One server is one organization: its people, its teams, its items.

## Links

```sh
gunk share <item> --read     # a view link
gunk share <item> --write    # a view link and an edit link
gunk share <item> --none     # private again
gunk share <item> --rotate both
```

Anyone with a link gets in without signing in. `--none` and `--rotate` work at
once: old links stop, and open pages lose their connection. An edit link can
change the body and data, not files or sharing: an app opened through it
writes, and so can anything holding it through the [API](api.md). A document
(no `index.html`) opens to read through either link; people edit it in the
dashboard, signed in.

`gunk open <item>` prints a private link for yourself that expires in an hour.

## Teams and everyone

Two more audiences, each `none`, `read` or `write`:

- **The team** an item is filed in (`--team design`). Members can edit unless
  you say `--team-access read`.
- **Everyone** signed in to the server (`--org-access read`).

```sh
gunk new "Retro" --team design
gunk share <item> --team-access read --org-access none
gunk share <item> --owner ada@example.com      # hand it over
```

A team can own items itself, so they outlive whoever made them. `gunk teams`
lists yours.

## Who can do what

The highest role anyone gives you wins.

| Role | Can |
|---|---|
| Owner | Everything: share, hand over, delete |
| Edit | Write body and data; members also files, title, tags and restore |
| View | Read, and comment if signed in |

The item's owner, owners of the team it's filed in, and admins are owners. Without any role an
item doesn't exist, as far as you can tell. Comments: anyone signed in who can
view may comment and resolve their own threads; editors resolve any.

A token with scope `ro` only reads, whatever its user may do.

## Forks and imports

`gunk fork` and `gunk import` make private items, whatever the original's
sharing: pass `--read`, `--write`, `--team` or `--org-access` to share them.

## People

Admins invite people (`gunk invite create`) or let in a GitHub organization or
email domain; team owners invite to their own team. See
[Self-hosting](self-hosting.md#people).
