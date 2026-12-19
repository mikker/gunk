import { expect, test } from "bun:test";
import { appHeadTags, appManifest, DARK, LIGHT } from "./app-manifest";
import { scanHead } from "./head-inject";

const ROOT = "/c/cap123";

test("the manifest opens the item root, standalone, with PNG icons", () => {
  expect(appManifest({ title: "  Groceries " })).toEqual({
    name: "Groceries",
    short_name: "Groceries",
    start_url: "./",
    scope: "./",
    display: "standalone",
    theme_color: LIGHT,
    background_color: LIGHT,
    icons: [
      { src: "./_icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "./_icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "./_icon/512-maskable", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  });
  expect(appManifest({ title: "" }).name).toBe("Untitled");
});

test("under a capability, the manifest starts at the relaunch page, scoped to the origin", () => {
  expect(appManifest({ title: "G" }, "/_/open/ID")).toMatchObject({ id: "/_/open/ID", start_url: "/_/open/ID", scope: "/" });
  expect(appManifest({ title: "G" })).not.toHaveProperty("id");
});

test("emoji and picture icons are SVGs", () => {
  for (const icon of [{ kind: "emoji" as const, value: "🍕" }, { kind: "image" as const, value: "data:image/webp;base64,AAAA" }]) {
    const icons = appManifest({ title: "x", icon }).icons as { src: string; type: string; purpose: string }[];
    expect(icons.map((i) => [i.src, i.type, i.purpose])).toEqual([
      ["./_icon/any", "image/svg+xml", "any"],
      ["./_icon/any-maskable", "image/svg+xml", "maskable"],
    ]);
  }
});

const tags = (head: string, title = "Pizza & <Co>") => appHeadTags({ title }, ROOT, scanHead(head));

test("a bare page gets every tag, title escaped", () => {
  expect(tags("<head></head>")).toBe(
    `<link rel="manifest" href="${ROOT}/_manifest">` +
      `<link rel="apple-touch-icon" href="${ROOT}/_icon/180">` +
      `<meta name="mobile-web-app-capable" content="yes">` +
      `<meta name="apple-mobile-web-app-capable" content="yes">` +
      `<meta name="apple-mobile-web-app-title" content="Pizza &#38; &#60;Co&#62;">` +
      `<meta name="theme-color" content="${LIGHT}">`,
  );
});

test("the page's own tags win, one by one", () => {
  const out = tags(
    `<link rel="manifest" href="./m.json"><link rel="apple-touch-icon-precomposed" href="i.png">` +
      `<meta name="apple-mobile-web-app-title" content="Mine"><meta name="theme-color" content="#123456">`,
  );
  expect(out).toBe(`<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">`);
});

test("a page that does dark mode gets a dark bar in dark mode", () => {
  expect(tags(`<meta name="color-scheme" content="light dark">`)).toContain(
    `<meta name="theme-color" content="${LIGHT}" media="(prefers-color-scheme: light)">` +
      `<meta name="theme-color" content="${DARK}" media="(prefers-color-scheme: dark)">`,
  );
});

test("opting out: no tags at all", () => {
  expect(tags(`<meta name="gunk-install" content="off">`)).toBe("");
  expect(tags(`<meta name="GUNK-INSTALL" content=" Off ">`)).toBe("");
  expect(tags(`<meta name="gunk-install" content="on">`)).toContain("manifest");
});
