// The preview harness: the real pages from packages/web over a mocked API and
// item session, for design reviews. Never talks to a server.
//
//   packages/web/node_modules/.bin/vite --config design/ui/vite.config.ts
//
// No `import "vite"` here: design/ui has no node_modules, so the config stays a
// plain object and bare imports resolve as if from packages/web.

import { resolve } from "node:path";

const here = import.meta.dirname;
const web = resolve(here, "../../packages/web/src");
const webEntry = resolve(web, "main.tsx");

// Base UI runs on preact/compat, as in packages/web/vite.config.ts; here by
// absolute path, as design/ui has no node_modules to resolve preact from.
const compat = resolve(here, "../../packages/web/node_modules/preact/compat");
const REACT_ALIASES = [
  { find: /^react$/, replacement: resolve(compat, "dist/compat.mjs") },
  { find: /^react-dom$/, replacement: resolve(compat, "dist/compat.mjs") },
  { find: /^react\/jsx-runtime$/, replacement: resolve(compat, "jsx-runtime.mjs") },
  { find: /^react\/jsx-dev-runtime$/, replacement: resolve(compat, "jsx-dev-runtime.mjs") },
];

/** Real module -> stand-in. */
const mocks: Record<string, string> = {
  [resolve(web, "lib/api.ts")]: resolve(here, "harness/mock-api.ts"),
  [resolve(web, "item/session.ts")]: resolve(here, "harness/mock-session.ts"),
};

type Resolved = { id: string } | null;
type Ctx = { resolve(source: string, importer?: string, opts?: { skipSelf?: boolean }): Promise<Resolved> };

type Next = () => void;
type Server = { middlewares: { use(f: (req: { url?: string }, res: unknown, next: Next) => void): void } };

const harness = {
  name: "gunk-harness",
  enforce: "pre" as const,
  // A fixture item's root (`/fixture/site/`) serves its index.html, as an artifact root does.
  configureServer(server: Server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/fixture\/[^?]*\/(\?|$)/.test(req.url)) req.url = req.url.replace(/\/(\?|$)/, "/index.html$1");
      next();
    });
  },
  async resolveId(this: Ctx, source: string, importer: string | undefined) {
    if (!importer || source.startsWith("\0")) return null;
    const bare = !source.startsWith(".") && !source.startsWith("/");
    // Bare imports from the harness resolve from packages/web's dependencies.
    const from = bare && importer.startsWith(here) ? webEntry : importer;
    const r = await this.resolve(source, from, { skipSelf: true });
    if (!r) return null;
    const path = r.id.split("?")[0]!;
    return mocks[path] ?? (from === importer ? null : r);
  },
};

export default {
  root: here,
  plugins: [harness],
  resolve: { alias: REACT_ALIASES },
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  server: {
    host: "0.0.0.0",
    port: Number(process.env.PORT ?? 5190),
    strictPort: true,
    allowedHosts: ["workbox", ".ts.net"],
    fs: { allow: [resolve(here, "../..")] },
  },
};
