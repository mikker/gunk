import { describe, expect, test } from "bun:test";
import { linkHint } from "./items";
import { iconFlag } from "./push";

test("--icon: a Phosphor name, an emoji, or none", () => {
  expect(iconFlag(undefined)).toBeUndefined();
  expect(iconFlag("none")).toBeNull();
  expect(iconFlag("rocket")).toEqual({ kind: "phosphor", value: "rocket" });
  expect(iconFlag("chart-bar")).toEqual({ kind: "phosphor", value: "chart-bar" });
  expect(iconFlag("🍕")).toEqual({ kind: "emoji", value: "🍕" });
  expect(iconFlag("Rocket")).toEqual({ kind: "emoji", value: "Rocket" }); // the server refuses it
});

describe("linkHint", () => {
  test("nothing with a link, how to share without one, and no false 'not shared' when someone else holds the link", () => {
    expect(linkHint("x", { linkAccess: "read" }, { viewUrl: "https://g/s/x/" }, "--read", "a link")).toEqual([]);
    expect(linkHint("x", { linkAccess: "none" }, { viewUrl: null }, "--read", "a link")).toEqual(["(not shared: `gunk share x --read` for a link)"]);
    const held = linkHint("x", { linkAccess: "write" }, { viewUrl: null }, "--read", "a link");
    expect(held[0]).toStartWith("(shared by link;");
  });
});
