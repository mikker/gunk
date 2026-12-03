// Builds the trusted UI into the server's static assets (packages/server/public/_/),
// served at /_/ under the strict CSP (PLAN §4.5): no inline scripts or styles, nothing
// from a CDN. That is why the module-preload polyfill (an inline helper) is off.
import { defineConfig } from "vite";

export default defineConfig({
  base: "/_/",
  build: {
    outDir: "../server/public/_",
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    target: "es2022",
    chunkSizeWarningLimit: 800,
  },
});
