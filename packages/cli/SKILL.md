---
name: toilet
description: Share artifacts, notes, mini-apps and collaborative docs on a self-hosted Toilet Store with the `toilet` CLI. Use to publish an HTML page or app (a folder with index.html) and get a link, to share a Markdown note or report someone can read or co-edit, to give a dropped HTML app (todo list, poll, dashboard, game) a live multiplayer JSON store, to keep state between agent runs in a shared JSON doc, or when asked to "share", "publish", "put it on toilet", "make a link" or "watch" an item.
---

# Toilet Store (`toilet`)

An **item** has a Markdown **body** (collaborative, live-edited by people in the dashboard), a JSON **data** document
(written only through ops, with revisions), and **files** (an `index.html` makes it an app). Items are private until
shared. `<item>` is an ID, a slug, or a dashboard URL.

Add `--json` to any command for machine-readable output (errors go to stderr as `{"error":{code,message,hint?}}`; exit
1 for errors, 2 for usage). Run `toilet <command> --help` for options. If `toilet ls` says "not logged in", ask the user
to run `toilet login <url>`, or set `TOILET_URL` and `TOILET_TOKEN`.

## Publish an HTML app or page

```sh
toilet push ./app --read --title "Retro board"   # creates the item, uploads every file, prints links
toilet push ./app --id <item> --sync             # update it; --sync deletes remote files missing locally
toilet push ./app --id <item> --sync --dry-run   # list what would be uploaded and deleted, change nothing
toilet push report.html                          # one file lands at its basename
```

Without `--sync`, `push` overlays: remote files missing locally stay. `--sync` only works on a folder and prints what
it deleted (`deleted` in `--json`). Symlinks that lead outside the folder are skipped with a warning.

`push` prints an `open:` owner link (expires in 1 h) and, when shared, `view:`/`edit:` links: give the user those. Files
are served under the item's root (`/s/<token>/…`), so **use relative paths** (`./app.js`, Vite `base: './'`); only
`/_sdk.js` is root-relative. Every artifact runs in a CSP sandbox with an opaque origin: no cookies, and
`localStorage`/`sessionStorage` are an in-memory shim that forgets on reload. **Persist with `toilet.data`.**

## The SDK for apps: `<script src="/_sdk.js"></script>`

```js
toilet.data.get("/todos")                  // Promise<value> (HTTP)
toilet.data.set("/todos/t1", {title: "x"}) // replace
toilet.data.merge("/todos/t1", {done: true}) // RFC 7396 merge; null deletes a key
toilet.data.del("/todos/t1")
toilet.data.push("/log", entry)            // append to an array -> ack.index
// every write takes an optional last arg ifRev: set(p, v, ifRev), merge(p, v, ifRev), push(p, v, ifRev), del(p, ifRev)
// fails with code "conflict" if dataRev has moved on
toilet.data.subscribe((data, {dataRev, op}) => render(data)) // now and on every change; returns unsubscribe
toilet.text.get(); toilet.text.patch(oldText, newText); toilet.text.subscribe((text, {textRev}) => …)
toilet.presence.set({name: "Ada"}); toilet.presence.subscribe((peers) => …)  // peers: {id, actor, role, state}
toilet.role                                // "owner" | "edit" | "view" once connected, else null
toilet.status                              // null before first use, then see below
const off = toilet.on("status", (s) => …)  // on each change; off() unsubscribes
```

`status` is `"connecting"` (first connect), `"connected"` (writes flow), `"reconnecting"` (socket dropped, retrying),
`"revoked"` (final: access revoked, close 4003) or `"gone"` (final: item deleted or expired, close 4004). Show the final two to the
user; nothing reconnects after them.

Writes go over one WebSocket and settle exactly once: they resolve with an ack once saved, or reject with `e.code`: the
server's code (`read_only`, `conflict`, …), `"disconnected"` (the socket closed before the ack; the write may or may not
have been saved and is **never re-sent**, so re-read before retrying), or `"revoked"`/`"gone"` (every later write
rejects at once).
Viewers (read link) can read and subscribe but not write. Keep collections as **keyed maps** (`/todos/<id>`), not arrays:
indices shift under concurrent edits. Seed initial data with `toilet new --data` or `toilet merge`.

## Notes and docs

```sh
toilet new "Standup notes" --body - --tag notes < notes.md   # or --body "# Title…"
toilet get <item> --body                                     # the Markdown (--json: {body, textRev})
toilet text <item> --replace "old exact text" --with "new"   # preferred edit
toilet text <item> --set file.md                             # whole-body replace, last resort
```

**Prefer `--replace`.** It changes one exact, unique occurrence and merges with people typing at the same time; if the
text isn't found exactly once it fails (409): re-read and include more context. `--set` replaces the whole body only if
nobody wrote since the revision it read (or `--if-rev`); on 409 it refuses, so use `--replace` rather than clobber.

## JSON data

```sh
toilet get <item> /todos              # value at a JSON pointer (--json: {path, dataRev, value})
toilet merge <item> /todos/t1 '{"done":true}'
toilet set <item> /todos/t1/title '"Buy milk"'   # values are JSON: quote strings
toilet append <item> /log '{"at":"…"}'           # PLAN's `push` for arrays, renamed (push uploads files)
toilet del <item> /todos/t1
```

Missing parent objects are created. Replacing an **object or the root** with `set` needs `--if-rev <dataRev>` (or
`--force`); `merge` doesn't. Every write bumps `dataRev`; a stale `--if-rev` fails with 409 and the current revision.

## Revisions, history, watching

`textRev` and `dataRev` only grow. The server snapshots body + data at most every 10 minutes before a write:
`toilet history <item>` lists them, `toilet restore <item> <historyId>` brings one back (and is itself undoable).
`toilet watch <item>` streams data ops, text deltas and presence as lines (`--json`: NDJSON of the protocol messages;
`--data`/`--text`/`--presence` to filter, `--count n` to stop after n, `--as <name>` to show up to peers). It
reconnects by itself after restarts, network errors, share changes and link expiry, and exits only when the item is
deleted or the server refuses a new link.

## Sharing

```sh
toilet share <item> --read     # anyone with the view link can read
toilet share <item> --write    # view link + edit link (edit can write body and data)
toilet share <item> --none     # private again: links stop working at once, live sockets close
toilet share <item> --rotate both   # new links, old ones dead
toilet open <item> [--print]   # short-lived owner link for the user, in their browser
```

Default is `none`. Only hand out the `edit:` link to people who should write.

## Lifetime

Items never expire unless given a TTL: `--ttl 7d` (also `30m`, `2h`, `4w`; max 365d) on `new`/`push`, after which the
server deletes it. `--pin` marks it keep-forever and clears any TTL; `toilet pin <item> --unpin --ttl 30d` reverses
that. Use a TTL for scratch and throwaway shares; pin what the user wants to keep. `toilet rm <item>` deletes now.

## Moving items

`toilet export <item> out.tar` writes `meta.json`, `body.md`, `data.json`, `files/…`; `toilet import out.tar` creates
a new item from it. **An import is private** (link access `none`) unless you pass `--read`/`--write`, or
`--keep-sharing` to restore the export's link access (with new links: the old ones never carry over).
`--id <item>` imports into an existing item instead: it overwrites the body and data but **overlays files** (the
archive's are uploaded, the item's others stay); add `--sync` to also delete files the archive doesn't have.
