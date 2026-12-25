import { KIT_CSS, KIT_GUIDE, KIT_VERSION } from "@gunk/kit";
import { bool } from "../args";
import type { Command } from "../context";

/** `gunk kit`: the UI kit's guide (or stylesheet) bundled with this build, so it works offline and matches it. */
export const kit: Command = {
  name: "kit",
  usage: "[--css]",
  summary: "Print the UI guide for building an app's look (Gunk's kit); --css prints the stylesheet",
  help:
    "Read the guide before building an HTML app's UI when you weren't told how it should look. Apps link the kit\n" +
    'with <link rel="stylesheet" href="/_kit.css">; the server also serves the guide at /_kit.md.\n' +
    "--json prints { version, guide } (with --css: { version, css }).",
  flags: { css: { type: "boolean" } },
  args: [0, 0],
  async run(ctx) {
    const css = bool(ctx.args, "css");
    const text = css ? KIT_CSS : KIT_GUIDE;
    ctx.result(css ? { version: KIT_VERSION, css: text } : { version: KIT_VERSION, guide: text }, () => text);
  },
};
