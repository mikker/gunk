# UI directions and the preview harness

- `AUDIT.md`: the copy and visual audit of `packages/web`.
- `harness/`: a Vite entry that mounts the real pages from `packages/web` over
  a mocked API (`mock-api.ts`) and item session (`mock-session.ts`), with
  fixtures in `fixtures.ts` and `public/fixture/`. It never talks to a server.
- `looks/`: one CSS layer per direction, each scoped to
  `:root[data-look="<id>"]`, over `packages/web/src/styles.css`.
  `current-clean` is the base stylesheet itself.

## Run

```bash
packages/web/node_modules/.bin/vite --config design/ui/vite.config.ts   # PORT=5190 by default
```

`/?look=<id>&page=<page>&scheme=<light|dark>`

- `look`: `current-clean`, `paper`, `mono`, `gumdrop`
- `page`: `login`, `dashboard`, `item`, `item-share`, `item-files`,
  `item-history`, `item-data`, `item-details`, `dialog`, `missing`
- `scheme`: forces the colour scheme (`<html data-scheme>`); left out, it
  follows the system
- `http`: shows the plain-HTTP notice, hidden by default

Every page renders fully on load; `<html data-ready>` is set once it has.
Links work too: click into an item and back.

`bun design/ui/shoot.ts [outDir] [looks] [pages] [schemes]` screenshots frames
with Playwright's Chromium (comma-separated lists).

Fonts in `public/fonts/` are the Latin subsets of Source Serif 4, Inter, IBM
Plex Sans and Mono, and Nunito (all OFL), self-hosted as the trusted CSP
requires.
