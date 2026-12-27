---
title: Apps
description: An index.html makes an item an app, with a live database and a UI kit.
permalink: /apps/
---

# Apps

> **TL;DR:** Push a folder with an `index.html`. Load `/_sdk.js` and the app
> gets live, shared data. Link `/_kit.css` and it looks like Gunk.

```sh
gunk push ./tally --read --title "Tally"
```

```html
<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="/_kit.css">
<script src="/_sdk.js"></script>

<main>
  <h1><output id="count">0</output></h1>
  <button class="primary" id="add">+1</button>
</main>

<script>
  gunk.data.subscribe((data) => (count.value = data.count ?? 0));
  add.onclick = async () =>
    gunk.data.set("/count", ((await gunk.data.get("/count")) ?? 0) + 1);
</script>
```

Everyone with the link sees the count move.

## The sandbox

Every app runs sandboxed on an opaque origin: no cookies, and nothing of the
dashboard or other items within reach. `localStorage` works but forgets on
reload; keep state in `gunk.data`.

Files are served under the item's own path, so link them relatively
(`./app.js`, Vite's `base: './'`). Only `/_sdk.js` and `/_kit.css` start with a
slash.

## The SDK

```js
gunk.data.get("/todos")                     // read
gunk.data.set("/todos/t1", { title: "x" })  // replace
gunk.data.merge("/todos/t1", { done: true }) // merge; null deletes a key
gunk.data.push("/log", entry)               // append to an array
gunk.data.del("/todos/t1")
gunk.data.subscribe((data) => render(data)) // now, and on every change

gunk.text.get(); gunk.text.patch(before, after); gunk.text.subscribe(fn)
gunk.presence.set({ name: "Ada" }); gunk.presence.subscribe(fn)
gunk.role                                   // "owner" | "edit" | "view"
gunk.on("status", (s) => …)                 // connected, reconnecting, revoked, gone
```

Each write resolves once it's saved, or rejects with a code (`read_only`,
`conflict`, `disconnected`). Pass a revision as the last argument to write only
if nothing changed since. View links read; edit links write.

Keep lists as maps keyed by ID (`/todos/<id>`), not arrays: two people adding
at once won't trip over each other's indices.

## The kit

`/_kit.css` styles plain HTML (forms, tables, buttons, dialogs) in Gunk's
quiet monochrome, light and dark, sized for phones. A dozen classes cover the
rest: `toolbar`, `card`, `list`, `tabs`, `badge`, `primary`, `toast`, and so on.
`gunk kit` prints the guide.

## On a phone

Share → Add to Home Screen opens an app full screen, with its title and icon.
`gunk push ./app --icon rocket` sets the icon (a Phosphor name or an emoji).

## Templates

```sh
gunk templates
gunk new "Logo ideas" --template canvas --write
```

**canvas** is a board of rounds: notes and images that people pin, circle and
draw on, live.
