// The user's appearance (Settings → Appearance): the kit's accent and the
// theme, on <html> as data-accent and data-scheme (packages/kit). Stored on the
// user (PATCH /api/me) and cached here, so main.tsx can apply it before the
// first render, before the session has loaded. Only the dashboard: artifacts
// keep /_kit.css's defaults.

import { type Appearance, parseAppearance } from "@gunk/shared";

export const APPEARANCE_KEY = "gunk.appearance";

/** tokens.css's --bg, light and dark: the colour of the browser's (and the iOS app's) bars, index.html's theme-color. */
export const GROUND = { light: "#ffffff", dark: "#171717" } as const;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What apply() touches: <html>'s dataset and the theme-color metas. */
export type Root = {
  documentElement: { dataset: Record<string, string | undefined> };
  querySelectorAll(selector: string): Iterable<{ media: string; content: string }>;
};

function storage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** The cached appearance; the defaults ({}) when there's none or it doesn't parse. */
export function readCached(store: Store | null = storage()): Appearance {
  try {
    const raw = store?.getItem(APPEARANCE_KEY);
    return (raw && parseAppearance(JSON.parse(raw))) || {};
  } catch {
    return {};
  }
}

export function writeCached(a: Appearance, store: Store | null = storage()): void {
  try {
    if (Object.keys(a).length > 0) store?.setItem(APPEARANCE_KEY, JSON.stringify(a));
    else store?.removeItem(APPEARANCE_KEY);
  } catch {
    // Private mode or full: it still applies, just not before the session loads next time.
  }
}

export function sameAppearance(a: Appearance, b: Appearance): boolean {
  return (a.accent ?? null) === (b.accent ?? null) && (a.theme ?? "system") === (b.theme ?? "system");
}

/**
 * Sets data-accent and data-scheme on <html> (absent: monochrome, the
 * system's scheme), and points the theme-color metas at the chosen scheme's
 * ground, so the bars around the page match it.
 */
export function applyAppearance(a: Appearance, root: Root = document): void {
  const set = root.documentElement.dataset;
  if (a.accent) set.accent = a.accent;
  else delete set.accent;
  const forced = a.theme === "light" || a.theme === "dark" ? a.theme : null;
  if (forced) set.scheme = forced;
  else delete set.scheme;
  for (const meta of root.querySelectorAll('meta[name="theme-color"]')) {
    meta.content = GROUND[forced ?? (meta.media.includes("dark") ? "dark" : "light")];
  }
}

/** The session's appearance, from another device maybe: applied and cached when it differs from what's shown. */
export function adoptAppearance(a: Appearance, store: Store | null = storage(), root: Root = document): void {
  if (sameAppearance(a, readCached(store))) return;
  writeCached(a, store);
  applyAppearance(a, root);
}
