// The dashboard's per-user look (UserRecord.appearance): the kit's named
// accents and the theme, and the one parser the server and the dashboard share.

import type { Accent, Appearance, Theme } from "./types";

/** In the order the setting shows them. Each is a `[data-accent]` in packages/kit/kit.css. */
export const ACCENTS: readonly Accent[] = ["blue", "violet", "pink", "orange", "amber", "green", "teal"];

export const THEMES: readonly Theme[] = ["system", "light", "dark"];

/**
 * A valid Appearance with only the fields that differ from the defaults
 * (no accent, the system's theme), or null when `v` isn't one: not an
 * object, an unknown key, or an unknown accent or theme.
 */
export function parseAppearance(v: unknown): Appearance | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "accent" && k !== "theme")) return null;
  const out: Appearance = {};
  if (o.accent !== undefined && o.accent !== null) {
    if (!ACCENTS.includes(o.accent as Accent)) return null;
    out.accent = o.accent as Accent;
  }
  if (o.theme !== undefined && o.theme !== null) {
    if (!THEMES.includes(o.theme as Theme)) return null;
    if (o.theme !== "system") out.theme = o.theme as Theme;
  }
  return out;
}
