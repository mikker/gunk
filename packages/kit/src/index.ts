// @gunk/kit: Gunk's house UI kit for agent-made apps, as strings, for the
// Worker (to serve the stylesheet) and the CLI and MCP (to hand out the guide).
//
// - tokens.css  the design tokens, shared with the dashboard (packages/web)
// - kit.css     the stylesheet proper: classless HTML, then a few classes
// - guide.md    what an agent reads before building UI
//
// Apps link one file, KIT_CSS (tokens then kit), as <link rel="stylesheet" href="/_kit.css">.

/// <reference path="./text.d.ts" />
import tokens from "../tokens.css" with { type: "text" };
import kit from "../kit.css" with { type: "text" };
import guide from "../guide.md" with { type: "text" };
import pkg from "../package.json" with { type: "json" };

/** The kit's version (packages/kit/package.json): bump it when kit.css or the guide changes. */
export const KIT_VERSION: string = pkg.version;

/** The stylesheet an app links: tokens.css, then kit.css. */
export function composeKit(tokensCss: string, kitCss: string): string {
  return `/* Gunk kit ${KIT_VERSION} */\n${tokensCss.trim()}\n\n${kitCss.trim()}\n`;
}

/** The design tokens alone (custom properties on :root), shared with the dashboard. */
export const TOKENS_CSS: string = tokens;

/** The whole stylesheet, served as text/css (about 6 KB gzipped). */
export const KIT_CSS: string = composeKit(tokens, kit);

/** The guide (Markdown) an agent reads before building an app's UI. */
export const KIT_GUIDE: string = guide;
