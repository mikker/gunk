# UI directions and the preview harness

- `AUDIT.md`: the copy and visual audit of `packages/web`.
- `harness/`: a Vite entry that mounts the real pages from `packages/web` over
  a mocked API (`mock-api.ts`) and item session (`mock-session.ts`), with
  fixtures in `fixtures.ts` and `public/fixture/` (`note/` and `site/`, one
  folder per item; a folder's root serves its `index.html`). It never talks to a server.
- `REFERENCES.md`: what round 3 takes from code.storage and iA Writer.
- `looks/ink.css`: the round 3 family (monochrome plus one accent) and its
  variants, each scoped to `:root[data-look="ink-…"]`, over
  `packages/web/src/styles.css`. Without `look`, the base stylesheet shows.

## Run

```bash
packages/web/node_modules/.bin/vite --config design/ui/vite.config.ts   # PORT=5190 by default
```

`/?look=<id>&page=<page>&scheme=<light|dark>`

- `look`: `ink-system` (the default), `ink-paramount`, `ink-plex`, `ink-mono`, `ink-duo`, `ink-quattro`, `ink-geist`
- `page`: `login`, `dashboard`, `item`, `item-share`, `item-files`,
  `item-history`, `item-data`, `item-details`, `site` (a bundled website:
  Open app shows it), `site-files`, `dialog`, `missing`
- `scheme`: forces the colour scheme (`<html data-scheme>`); left out, it
  follows the system
- `http`: shows the plain-HTTP notice, hidden by default

Every page renders fully on load; `<html data-ready>` is set once it has.
Links work too: click into an item and back.

`bun design/ui/shoot.ts [outDir] [looks] [pages] [schemes]` screenshots frames
with Playwright's Chromium (comma-separated lists).

Fonts in `public/fonts/`: IBM Plex Mono (OFL, Latin subset, 400 and 700), iA Writer Mono, Duo and Quattro (Regular and Bold,
iA's unmodified webfonts, SIL OFL) and Geist Mono (OFL, Latin subset),
self-hosted as the trusted CSP requires.
