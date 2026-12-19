import { expect, test } from "bun:test";
import { iconFlag } from "./push";

test("--icon: a Phosphor name, an emoji, or none", () => {
  expect(iconFlag(undefined)).toBeUndefined();
  expect(iconFlag("none")).toBeNull();
  expect(iconFlag("rocket")).toEqual({ kind: "phosphor", value: "rocket" });
  expect(iconFlag("chart-bar")).toEqual({ kind: "phosphor", value: "chart-bar" });
  expect(iconFlag("🍕")).toEqual({ kind: "emoji", value: "🍕" });
  expect(iconFlag("Rocket")).toEqual({ kind: "emoji", value: "Rocket" }); // the server refuses it
});
