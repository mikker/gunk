import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { composeKit, KIT_CSS, KIT_GUIDE, KIT_VERSION, TOKENS_CSS } from "./index";
import pkg from "../package.json" with { type: "json" };

/** The CSS with comments and strings blanked, so braces inside them don't count. */
function code(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
}

describe("KIT_CSS", () => {
  test("is tokens.css then kit.css, under a version banner", () => {
    expect(KIT_CSS.startsWith(`/* Gunk kit ${KIT_VERSION} */\n`)).toBe(true);
    expect(KIT_CSS).toContain(TOKENS_CSS.trim());
    expect(KIT_CSS.indexOf("--bg:")).toBeLessThan(KIT_CSS.indexOf("main {"));
    expect(composeKit("a{}", "b{}")).toBe(`/* Gunk kit ${KIT_VERSION} */\na{}\n\nb{}\n`);
  });

  test("parses sanely: comments closed, braces and parentheses balanced", () => {
    expect(KIT_CSS.split("/*").length).toBe(KIT_CSS.split("*/").length);
    let depth = 0;
    let parens = 0;
    let lowest = 0;
    for (const ch of code(KIT_CSS)) {
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      if (ch === "(") parens++;
      if (ch === ")") parens--;
      lowest = Math.min(lowest, depth, parens);
    }
    expect(lowest).toBe(0);
    expect(depth).toBe(0);
    expect(parens).toBe(0);
  });

  test("loads nothing from elsewhere: no @import, no remote url(), no web fonts", () => {
    const css = code(KIT_CSS);
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toMatch(/@font-face/i);
    expect(KIT_CSS).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
  });

  test("every custom property it uses is defined (or is a documented knob)", () => {
    const defined = new Set([...KIT_CSS.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const knobs = new Set(["--gap", "--min"]);
    for (const [, name] of KIT_CSS.matchAll(/var\((--[\w-]+)/g)) {
      if (!knobs.has(name!)) expect(defined.has(name!), `${name} is used but never defined`).toBe(true);
    }
  });

  test("stays small: under 8 KB gzipped", () => {
    const size = gzipSync(KIT_CSS, { level: 9 }).length;
    expect(size).toBeLessThan(8 * 1024);
  });
});

describe("TOKENS_CSS", () => {
  test("declares the dashboard's tokens on :root, light and dark", () => {
    for (const name of ["--font", "--text-md", "--radius", "--control", "--bg", "--text", "--muted", "--border", "--accent"]) {
      expect(TOKENS_CSS).toMatch(new RegExp(`${name}:`));
    }
    expect(TOKENS_CSS).toContain("color-scheme: light dark");
    expect(TOKENS_CSS).toContain(':root[data-scheme="dark"]');
  });
});

describe("KIT_GUIDE", () => {
  test("is short Markdown that links the stylesheet", () => {
    expect(KIT_GUIDE.startsWith("# ")).toBe(true);
    expect(KIT_GUIDE).toContain('<link rel="stylesheet" href="/_kit.css">');
    expect(KIT_GUIDE.split("\n").length).toBeLessThan(200);
  });

  test("documents every class the kit defines, and no class it doesn't", () => {
    const own = new Set([...code(KIT_CSS).matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]!));
    const documented = new Set([...KIT_GUIDE.matchAll(/\| `([a-z-]+)` \|/g)].map((m) => m[1]!));
    for (const c of own) expect(documented.has(c), `.${c} is in kit.css but not in the guide's table`).toBe(true);
    for (const c of documented) expect(own.has(c), `.${c} is in the guide but not in kit.css`).toBe(true);
  });
});

test("KIT_VERSION is the package's", () => {
  expect(KIT_VERSION).toBe(pkg.version);
});
