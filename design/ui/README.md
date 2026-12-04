# The web UI's design notes and preview harness

- `AUDIT.md`: the copy and visual audit of `packages/web` that the current
  copy and look came from.
- `REFERENCES.md`: what the look takes from code.storage, iA Writer,
  Paramount and Flux UI.
- `harness/`: a Vite entry that mounts the real pages and stylesheet from
  `packages/web` over a mocked API (`mock-api.ts`) and item session
  (`mock-session.ts`), with fixtures in `fixtures.ts` and `public/fixture/`
  (`note/` and `site/`, one folder per item; a folder's root serves its
  `index.html`). It never talks to a server, and it isn't part of the build
  or of `bun run test`.

## Run

```bash
packages/web/node_modules/.bin/vite --config design/ui/vite.config.ts   # PORT=5190 by default
```

`/?page=<page>&scheme=<light|dark>`

- `page`: `login`, `dashboard`, `item`, `item-new` (just made: title
  selected, body empty), `item-preview` (the side pane shown), `item-share`,
  `item-files`, `item-history`, `item-data`, `item-details`, `site` (a bundled website:
  Open app shows it), `site-files`, `dialog`, `missing`
- `scheme`: forces the colour scheme (`<html data-scheme>`); left out, it
  follows the system
- `http`: shows the plain-HTTP notice, hidden by default

Every page renders fully on load; `<html data-ready>` is set once it has.
Links work too: click into an item and back.

`bun design/ui/shoot.ts [outDir] [pages] [schemes] [width]` screenshots
frames with Playwright's Chromium (comma-separated lists; width defaults to
1440, and under 600 gets a phone's height).
