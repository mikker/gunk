import { describe, expect, test } from "bun:test";
import { ACCENTS } from "@gunk/shared";
import { KIT_CSS, TOKENS_CSS } from "@gunk/kit";
import { adoptAppearance, APPEARANCE_KEY, applyAppearance, GROUND, readCached, type Root, sameAppearance, writeCached } from "./appearance";

function fakeStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    map: m,
  };
}

function fakeRoot() {
  const metas = [
    { media: "(prefers-color-scheme: light)", content: GROUND.light },
    { media: "(prefers-color-scheme: dark)", content: GROUND.dark },
  ];
  const root: Root & { metas: typeof metas; dataset: Record<string, string | undefined> } = {
    documentElement: { dataset: {} },
    querySelectorAll: () => metas,
    metas,
    get dataset() {
      return this.documentElement.dataset;
    },
  };
  return root;
}

describe("applyAppearance", () => {
  test("sets the accent and a forced scheme on <html>, and the bars' colour", () => {
    const root = fakeRoot();
    applyAppearance({ accent: "blue", theme: "dark" }, root);
    expect(root.dataset).toEqual({ accent: "blue", scheme: "dark" });
    expect(root.metas.map((m) => m.content)).toEqual([GROUND.dark, GROUND.dark]);
  });

  test("the defaults clear both and give each meta its own scheme back", () => {
    const root = fakeRoot();
    applyAppearance({ accent: "teal", theme: "light" }, root);
    expect(root.metas.map((m) => m.content)).toEqual([GROUND.light, GROUND.light]);
    applyAppearance({}, root);
    expect(root.dataset).toEqual({});
    expect(root.metas.map((m) => m.content)).toEqual([GROUND.light, GROUND.dark]);
  });
});

describe("the cache", () => {
  test("round-trips, and the defaults leave nothing behind", () => {
    const store = fakeStore();
    writeCached({ accent: "pink" }, store);
    expect(readCached(store)).toEqual({ accent: "pink" });
    writeCached({}, store);
    expect(store.map.has(APPEARANCE_KEY)).toBe(false);
  });

  test("anything unreadable reads as the defaults", () => {
    for (const raw of ["{", '"blue"', '{"accent":"red"}']) expect(readCached(fakeStore({ [APPEARANCE_KEY]: raw }))).toEqual({});
    expect(readCached(null)).toEqual({});
  });

  test("adopting the session's appearance applies it only when it differs", () => {
    const store = fakeStore();
    const root = fakeRoot();
    adoptAppearance({ accent: "green" }, store, root);
    expect(root.dataset).toEqual({ accent: "green" });
    root.documentElement.dataset = {};
    adoptAppearance({ accent: "green", theme: "system" }, store, root);
    expect(root.dataset).toEqual({});
  });

  test("system is the same as no theme", () => {
    expect(sameAppearance({ theme: "system" }, {})).toBe(true);
    expect(sameAppearance({ accent: "blue" }, {})).toBe(false);
  });
});

describe("matches the kit", () => {
  test("every accent is one the kit defines", () => {
    for (const a of ACCENTS) expect(KIT_CSS).toContain(`[data-accent="${a}"]`);
  });

  test("the bars' colours are tokens.css's --bg", () => {
    expect(GROUND).toEqual({ light: "#ffffff", dark: "#171717" });
    expect(TOKENS_CSS).toContain("--bg: light-dark(#fff, #171717);");
  });
});
