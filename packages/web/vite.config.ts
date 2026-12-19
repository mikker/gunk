// Builds the trusted UI into the server's static assets (packages/server/public/_/),
// served at /_/ under the strict CSP (PLAN §4.5): no inline scripts or styles, nothing
// from a CDN. That is why the module-preload polyfill (an inline helper) is off.
//
// The service worker (src/sw/sw.ts) is a second entry, written to sw.js (no
// hash: its URL is its identity). swBuild() fills in its version and precache list.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { defineConfig, type Plugin } from "vite";

const BASE = "/_/";
const SW_FILE = "sw.js";
// The minifier may requote the marker string with ' " or `.
const SW_MARKER = /(["'`])__GUNK_SW_BUILD__\1/;
const PUBLIC_DIR = join(import.meta.dirname, "public");
/** Files for the server, not the UI: never precached by the service worker. */
const SERVER_DIR = "glyphs/";

/**
 * Replaces the marker in sw.js with `{ version, files }`: every file this build
 * writes (and public/'s), and a hash of their contents. Any change to the UI
 * changes the version, so browsers pick up the new worker and drop the old cache.
 */
function swBuild(): Plugin {
  return {
    name: "gunk-sw-build",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const sw = bundle[SW_FILE];
      if (!sw || sw.type !== "chunk") this.error(`no ${SW_FILE} chunk in the bundle`);
      const files = new Map<string, string | Uint8Array>();
      for (const [name, out] of Object.entries(bundle)) {
        if (name === SW_FILE || name.endsWith(".map") || name.startsWith(SERVER_DIR)) continue;
        files.set(name, out.type === "chunk" ? out.code : out.source);
      }
      for (const e of readdirSync(PUBLIC_DIR, { recursive: true, withFileTypes: true })) {
        if (!e.isFile()) continue;
        const path = join(e.parentPath, e.name);
        files.set(relative(PUBLIC_DIR, path).split(sep).join("/"), readFileSync(path));
      }
      const hash = createHash("sha256");
      for (const name of [...files.keys()].sort()) hash.update(name).update("\0").update(files.get(name)!).update("\0");
      const version = hash.digest("hex").slice(0, 16);
      const list = [...files.keys()].sort().map((name) => BASE + name);
      // A classic worker script: it can't import a chunk it shares with the app.
      if (sw.imports.length > 0) this.error(`${SW_FILE} imports ${sw.imports.join(", ")}; keep src/sw/ out of the app bundle`);
      if (!SW_MARKER.test(sw.code)) this.error(`${SW_FILE} lost its build marker`);
      sw.code = sw.code.replace(SW_MARKER, () => JSON.stringify({ version, files: list }));
    },
  };
}

/**
 * Phosphor's regular font and its glyph names, at fixed paths for the server,
 * which draws an item's Phosphor icon into its home-screen icon
 * (server/src/phosphor.ts reads them from ASSETS). TrueType, not the UI's WOFF2:
 * the server can't decompress Brotli.
 */
function phosphorForServer(): Plugin {
  return {
    name: "gunk-phosphor-for-server",
    apply: "build",
    generateBundle() {
      const dir = join(createRequire(import.meta.url).resolve("@phosphor-icons/web/regular"), "..");
      const css = readFileSync(join(dir, "style.css"), "utf8");
      const names: Record<string, number> = {};
      for (const [, name, hex] of css.matchAll(/\.ph\.ph-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([\da-f]+)"/g)) {
        names[name!] = parseInt(hex!, 16);
      }
      if (Object.keys(names).length < 1000) this.error("found too few Phosphor glyph names in style.css");
      this.emitFile({ type: "asset", fileName: `${SERVER_DIR}phosphor-regular.ttf`, source: readFileSync(join(dir, "Phosphor.ttf")) });
      this.emitFile({ type: "asset", fileName: `${SERVER_DIR}phosphor-regular.json`, source: JSON.stringify(names) });
    },
  };
}

/**
 * Base UI (the menus, popovers and dialogs in src/ui/) is written for React; it
 * runs on preact/compat. `dedupe` resolves preact from here, so the aliases
 * reach it from Base UI's own folder too, and there is one copy of it.
 */
export const REACT_ALIASES = [
  { find: /^react$/, replacement: "preact/compat" },
  { find: /^react-dom$/, replacement: "preact/compat" },
  { find: /^react\/jsx-runtime$/, replacement: "preact/compat/jsx-runtime" },
  { find: /^react\/jsx-dev-runtime$/, replacement: "preact/compat/jsx-dev-runtime" },
];

const TEMPLATES_DIR = join(import.meta.dirname, "../templates") + sep;

/**
 * @gunk/templates imports its apps as text (`with { type: "text" }`, which Bun
 * reads and Rolldown doesn't): resolved here as Vite's `?raw`. The chunk that
 * imports them loads only when a template is used.
 */
function templateText(): Plugin {
  return {
    name: "gunk-template-text",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!importer?.startsWith(TEMPLATES_DIR) || !source.startsWith(".") || !source.endsWith(".html")) return null;
      return this.resolve(`${source}?raw`, importer, { skipSelf: true });
    },
  };
}

export default defineConfig({
  base: BASE,
  plugins: [templateText(), phosphorForServer(), swBuild()],
  resolve: { alias: REACT_ALIASES, dedupe: ["preact"] },
  build: {
    outDir: "../server/public/_",
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    target: "es2022",
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      // Base UI's modules start with "use client", which means nothing here.
      onwarn(warning, warn) {
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
      input: { index: join(import.meta.dirname, "index.html"), sw: join(import.meta.dirname, "src/sw/sw.ts") },
      output: {
        entryFileNames: (chunk) => (chunk.name === "sw" ? SW_FILE : "assets/[name]-[hash].js"),
      },
    },
  },
});
