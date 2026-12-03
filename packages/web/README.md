# @toilet/web

The trusted dashboard at `/_/` (PLAN §6): login, the item list, and the item
page (CodeMirror + Yjs editor, live preview, data tree, files, sharing,
history). Vite + Preact + TypeScript. `bun run build` writes
`packages/server/public/_/`, which the Worker serves from `ASSETS` with the
trusted CSP. See AGENTS.md, "Web UI".

```
src/
  App.tsx, main.tsx     session check and routing
  pages/                Login, Dashboard, ItemPage, Missing
  item/                 the item page's parts; session.ts owns the capability and both sockets
  lib/                  api, router, capability refresh, `_ws` client, markdown, formatting
  ui/                   buttons, popovers, confirm dialog, toasts, icons
```
