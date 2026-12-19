// Phosphor's font and glyph names for the home-screen icons (app-icon.ts). The
// web build writes them to /_/glyphs/ (web/vite.config.ts); they're read from
// ASSETS once per isolate. Missing or broken: icons fall back to the letter.

import type { Glyphs } from "./app-icon";
import { parseFont } from "./ttf";

export const PHOSPHOR_TTF = "/_/glyphs/phosphor-regular.ttf";
export const PHOSPHOR_NAMES = "/_/glyphs/phosphor-regular.json";

let loading: Promise<Glyphs | null> | null = null;

/** `base`: any URL on this origin (ASSETS answers by path). */
export function phosphorGlyphs(assets: Fetcher, base: URL | string): Promise<Glyphs | null> {
  loading ??= load(assets, base).then((g) => {
    if (!g) loading = null; // try again next time
    return g;
  });
  return loading;
}

async function load(assets: Fetcher, base: URL | string): Promise<Glyphs | null> {
  try {
    const get = (path: string) => assets.fetch(new Request(new URL(path, base)));
    const [ttf, json] = await Promise.all([get(PHOSPHOR_TTF), get(PHOSPHOR_NAMES)]);
    if (!ttf.ok || !json.ok) {
      console.error(`phosphor glyphs: ASSETS answered ${ttf.status} and ${json.status}`);
      return null;
    }
    return glyphsFrom(new Uint8Array(await ttf.arrayBuffer()), (await json.json()) as Record<string, number>);
  } catch (e) {
    console.error("phosphor glyphs:", e);
    return null;
  }
}

export function glyphsFrom(ttf: Uint8Array, names: Record<string, number>): Glyphs {
  return { font: parseFont(ttf), names: new Map(Object.entries(names).filter(([, cp]) => typeof cp === "number")) };
}
