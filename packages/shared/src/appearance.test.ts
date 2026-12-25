import { describe, expect, test } from "bun:test";
import { ACCENTS, parseAppearance, THEMES } from "./appearance";

describe("parseAppearance", () => {
  test("keeps what differs from the defaults", () => {
    expect(parseAppearance({ accent: "blue", theme: "dark" })).toEqual({ accent: "blue", theme: "dark" });
    expect(parseAppearance({ theme: "system" })).toEqual({});
    expect(parseAppearance({ accent: null, theme: null })).toEqual({});
    expect(parseAppearance({})).toEqual({});
  });

  test("refuses what isn't one", () => {
    for (const bad of [null, "blue", [], { accent: "red" }, { theme: "dim" }, { accent: "blue", extra: 1 }, { accent: 3 }]) {
      expect(parseAppearance(bad)).toBeNull();
    }
  });

  test("knows every accent and theme", () => {
    for (const accent of ACCENTS) expect(parseAppearance({ accent })).toEqual({ accent });
    for (const theme of THEMES) expect(parseAppearance({ theme })).not.toBeNull();
  });
});
