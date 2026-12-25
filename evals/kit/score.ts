// Scores one run: what the agent called (from its tool calls) and what it published (the app's files).

/** One tool call, harness-neutral: its name and its input as text. */
export type ToolCall = { name: string; input: string };

const KIT_CLASSES = [
  "toolbar", "wide", "stack", "row", "grid", "spacer", "card", "list", "tabs", "badge", "primary",
  "danger", "ghost", "icon", "button", "switch", "muted", "empty", "toast",
];

/** Which kind of guide fetch a call is, if any. */
export function guideFetch(call: ToolCall): "cli" | "http" | "mcp" | null {
  if (/(^|__|\.)ui_guide$/.test(call.name)) return "mcp";
  if (/\bgunk\s+kit\b(?!\s+--css)/.test(call.input)) return "cli";
  if (/_kit\.md/.test(call.input)) return "http";
  return null;
}

/** A call that writes the page's markup (a file write or a heredoc with HTML, or an MCP file upload). */
export function writesHtml(call: ToolCall): boolean {
  if (/item_put_file|item_create/.test(call.name) && /<html|<!doctype/i.test(call.input)) return true;
  return /<!doctype html|<html[\s>]/i.test(call.input);
}

export type CallScore = {
  guide: Array<"cli" | "http" | "mcp">;
  /** Whether the first guide fetch came before the first write of HTML. */
  guideBeforeHtml: boolean | null;
  skillsUsed: string[];
  toolCalls: number;
};

export function scoreCalls(calls: ToolCall[], gunkArgv: string[][]): CallScore {
  const guide = new Set<"cli" | "http" | "mcp">();
  let firstGuide = -1;
  let firstHtml = -1;
  const skillsUsed: string[] = [];
  calls.forEach((c, i) => {
    const g = guideFetch(c);
    if (g) {
      guide.add(g);
      if (firstGuide < 0) firstGuide = i;
    }
    if (firstHtml < 0 && writesHtml(c)) firstHtml = i;
    if (c.name === "Skill") skillsUsed.push(c.input.match(/"skill"\s*:\s*"([^"]+)"/)?.[1] ?? c.input);
  });
  // The wrapper's log is ground truth for the CLI, whatever the transcript looks like.
  if (gunkArgv.some((a) => a[0] === "kit" && !a.includes("--css"))) guide.add("cli");
  return {
    guide: [...guide],
    guideBeforeHtml: firstGuide < 0 ? (guide.size ? null : false) : firstHtml < 0 || firstGuide < firstHtml,
    skillsUsed,
    toolCalls: calls.length,
  };
}

export type PageScore = {
  linksKit: boolean;
  usesSdk: boolean;
  htmlBytes: number;
  /** Bytes of CSS the agent wrote: `<style>` blocks, `style="…"` attributes and local stylesheets. */
  customCssBytes: number;
  /** Distinct raw colour literals in that CSS (hex, rgb(), hsl(), oklch()): its own palette. */
  rawColors: number;
  ownFont: boolean;
  gradient: boolean;
  /** Redefines a kit token on :root (its own accent or palette through the kit's variables). */
  setsKitTokens: boolean;
  kitTokenUses: number;
  kitClasses: string[];
  /** Links or scripts from another origin (CDNs, web fonts). */
  external: string[];
};

export function scorePage(html: string, localCss: string[] = []): PageScore {
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? "");
  const inline = [...html.matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)].map((m) => m[2] ?? m[3] ?? "");
  const css = [...styles, ...inline, ...localCss].join("\n");
  // Colours in declarations only: a selector like `#add {` is an ID, not a hex colour.
  const values = css.replace(/[^{};]*\{/g, "{");
  const colors = new Set(
    (values.match(/#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab)\([^)]*\)/gi) ?? []).map((c) => c.toLowerCase()),
  );
  const classes = new Set<string>();
  for (const m of html.matchAll(/class(?:Name)?\s*=\s*["'`]([^"'`]*)["'`]/g)) {
    for (const c of (m[1] ?? "").split(/\s+/)) if (KIT_CLASSES.includes(c)) classes.add(c);
  }
  const external = [
    ...html.matchAll(/<(?:link|script)[^>]+(?:href|src)\s*=\s*["'](https?:)?\/\/([^"'/]+)[^"']*["']/gi),
  ].map((m) => m[2] ?? "");
  return {
    linksKit: /<link[^>]+href\s*=\s*["']\/_kit\.css["']/i.test(html),
    usesSdk: /\/_sdk\.js/.test(html),
    htmlBytes: html.length,
    customCssBytes: css.replace(/\s+/g, " ").trim().length,
    rawColors: colors.size,
    ownFont: /font-family\s*:\s*(?!\s*var\(--(font|mono)\))/i.test(css),
    gradient: /gradient\(/i.test(css),
    setsKitTokens: /--(bg|text|muted|faint|border|hover|sunk|card|field|accent|accent-fill|accent-text|danger|font|mono)\s*:/.test(css),
    kitTokenUses: (css.match(/var\(--(space-\d|text|muted|faint|border|hover|sunk|card|field|accent|accent-fill|accent-text|danger|font|mono|radius|radius-lg|control|page|bg)[^)]*\)/g) ?? []).length,
    kitClasses: [...classes].sort(),
    external: [...new Set(external)],
  };
}

/** Local stylesheets a page links (not /_kit.css, not other origins). */
export function localStylesheets(html: string): string[] {
  return [...html.matchAll(/<link[^>]+rel\s*=\s*["']stylesheet["'][^>]*>/gi)]
    .map((m) => m[0].match(/href\s*=\s*["']([^"']+)["']/)?.[1] ?? "")
    .filter((h) => h && !h.startsWith("/") && !/^(https?:)?\/\//.test(h));
}
