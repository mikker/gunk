---
title: API
description: HTTP, WebSockets and MCP, for when the CLI isn't enough.
permalink: /api/
---

# API

> **TL;DR:** `/api` with a bearer token for everything you can do; an app's own
> path for its data, text and live socket; `/mcp` for agents. The CLI uses
> nothing else.

## Authentication

Send an API token as `Authorization: Bearer gk_…`. Make one with
`gunk tokens create <name> --scope ro|rw` or in Settings → API tokens.

`<item>` below is an item's ID or slug.

## Items

```text
GET    /api/items                      what you can see
POST   /api/items                      create
GET    /api/items/<item>               meta, files, your role
PATCH  /api/items/<item>               title, slug, tags, pin, ttl
DELETE /api/items/<item>
POST   /api/items/<item>/share         link, team and org access; rotate links
POST   /api/items/<item>/open          a private link for a browser
POST   /api/items/<item>/fork
GET    /api/items/<item>/links         references, and backlinks
GET    /api/items/<item>/history
POST   /api/items/<item>/restore       { historyId }
GET    /api/items/<item>/comments      and POST to add
PATCH  /api/items/<item>/comments/<thread>
```

## Data, text and files

```text
GET|PUT|PATCH|POST|DELETE  /api/items/<item>/data[/<pointer>]
GET|PUT                    /api/items/<item>/text
POST                       /api/items/<item>/text/patch    { oldText, newText }
PUT|DELETE                 /api/items/<item>/files/<path>
```

Data paths are JSON pointers. `PATCH` merges (`null` deletes a key), `POST`
appends to an array. Reads answer with an `ETag` (`"d12"`, `"t40"`);
replacing an object, the whole data or the whole text needs `If-Match`, and a
stale one gets 409. Prefer `text/patch`: it replaces one exact, unique
occurrence and merges with people typing.

## An app's own routes

An app is served at `/s/<token>/` (a share link) or `/c/<cap>/` (a private
link). Under that root, with no token needed:

```text
GET              ./_meta                    the item, and your role
GET|PUT|PATCH|POST|DELETE  ./_data[/<pointer>]
GET|PUT          ./_text
POST             ./_text/patch
WS               ./_ws                      live JSON: data, text, presence
WS               ./_yjs                     the body as Yjs (y-websocket)
```

A view link reads; an edit link writes. `/_sdk.js` wraps these for apps.

## Live: `_ws`

```jsonc
// in: once, on connect
{ "type": "hello", "role": "edit", "dataRev": 12, "textRev": 40, "data": {…}, "text": "…", "peers": […] }
// out
{ "type": "op", "id": "c1", "op": "merge", "path": "/todos/t1", "value": { "done": true } }
// in: to you, then to everyone
{ "type": "ack", "id": "c1", "dataRev": 13 }
{ "type": "op", "dataRev": 13, "op": "merge", "path": "/todos/t1", "value": { "done": true }, "actor": "…" }
```

Also `text_patch` and `presence` out; `text_delta`, `presence` and `error` in.
`?subscribe=data,text,presence` picks what you get. An ack means it's saved.
Close code 4003 means access was revoked, 4004 that the item is gone.

## MCP

`POST /mcp` with a bearer token: stateless, JSON responses. The tools are
listed under [Agents](agents.md#mcp).

## Errors

Every error is the same shape:

```json
{ "error": { "code": "conflict", "message": "…", "details": {} } }
```

| Code | Status |
|---|---|
| `bad_request` | 400 |
| `unauthorized` | 401 |
| `forbidden`, `read_only` | 403 |
| `not_found` | 404 (also for items you can't see) |
| `conflict` | 409 |
| `gone` | 410 |
| `too_large` | 413 |
| `precondition_required` | 428 |
| `rate_limited` | 429 |
