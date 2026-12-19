// An app item as a home-screen app, in Chromium: its page (sandboxed, an opaque
// origin) gets the head tags; the manifest they link loads from that page (CORS)
// with start_url and scope at the item root, on /c/ and /s/; its icons load as
// images. Chromium itself never fetches a manifest for an opaque origin, so it
// doesn't offer to install these: the last test pins that, so we notice if it changes.

import { expect, test, type Page } from "@playwright/test";
import { api, base, logIn } from "./env";

const INDEX = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Tally</title></head><body><h1>Tally</h1></body></html>`;

let roots: { cap: string; link: string };
let id: string;

test.beforeAll(async () => {
  const a = api();
  const created = await a.create({ title: "Tally counter", linkAccess: "read" });
  id = created.item.id;
  await a.putFile(id, "index.html", INDEX, "text/html");
  await a.json("PATCH", `/api/items/${id}`, { icon: { kind: "phosphor", value: "hash" } });
  roots = { cap: (await a.open(id)).replace(/\/$/, ""), link: created.viewUrl!.replace(/\/$/, "") };
});

/** Loads each image URL in the page, as the browser would an icon: "WxH" or "error". */
function imageSizes(page: Page, srcs: string[]): Promise<string[]> {
  return page.evaluate(
    (srcs) =>
      Promise.all(
        srcs.map(
          (src) =>
            new Promise<string>((resolve) => {
              const img = new Image();
              img.onload = () => resolve(`${img.naturalWidth}x${img.naturalHeight}`);
              img.onerror = () => resolve("error");
              img.src = src;
            }),
        ),
      ),
    srcs,
  );
}

for (const which of ["cap", "link"] as const) {
  test(`the sandboxed page links a manifest and icons that load from it (${which})`, async ({ page }) => {
    const root = roots[which];
    const path = new URL(root).pathname;
    await page.goto(`${root}/`);
    await expect(page.locator("h1")).toHaveText("Tally");
    expect(await page.evaluate(() => self.origin)).toBe("null"); // still the sandbox

    const head = page.locator("head");
    expect(await head.locator('link[rel="manifest"]').getAttribute("href")).toBe(`${path}/_manifest`);
    expect(await head.locator('link[rel="apple-touch-icon"]').getAttribute("href")).toBe(`${path}/_icon/180`);
    expect(await head.locator('meta[name="apple-mobile-web-app-capable"]').getAttribute("content")).toBe("yes");
    expect(await head.locator('meta[name="apple-mobile-web-app-title"]').getAttribute("content")).toBe("Tally counter");

    // What a browser that installs it fetches, from the page's own (opaque) origin.
    const manifest = await page.evaluate(async () => {
      const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href;
      const r = await fetch(href, { credentials: "omit" });
      const m = await r.json();
      const abs = (u: string) => new URL(u, href).href;
      return { type: r.headers.get("content-type"), ...m, start_url: abs(m.start_url), scope: abs(m.scope), icons: m.icons.map((i: { src: string }) => abs(i.src)) };
    });
    expect(manifest).toMatchObject({ type: "application/manifest+json; charset=utf-8", name: "Tally counter", display: "standalone" });
    // From a private link (it expires), the app starts at its relaunch page, and the whole origin is in scope.
    const start = which === "cap" ? [`${base()}/_/open/${id}`, `${base()}/`] : [`${root}/`, `${root}/`];
    expect([manifest.start_url, manifest.scope]).toEqual(start);
    expect(await imageSizes(page, [...manifest.icons, `${root}/_icon/180`])).toEqual(["192x192", "512x512", "512x512", "180x180"]);
  });
}

test("Chromium doesn't fetch the manifest of an opaque-origin page (so it won't install it)", async ({ page }) => {
  const fetched: string[] = [];
  page.on("request", (r) => fetched.push(new URL(r.url()).pathname));
  await page.goto(`${roots.cap}/`);
  const cdp = await page.context().newCDPSession(page);
  const m = await cdp.send("Page.getAppManifest");
  expect(m.url).toBe(`${roots.cap}/_manifest`);
  // If this starts failing, Chromium began honouring manifests in sandboxed pages:
  // update packages/cli/SKILL.md ("Home screen") and this test.
  expect(m.data).toBe("");
  expect(fetched.filter((p) => p.endsWith("/_manifest"))).toEqual([]);
});

test("an emoji icon's SVG draws the emoji", async ({ page }) => {
  const a = api();
  await a.json("PATCH", `/api/items/${id}`, { icon: { kind: "emoji", value: "🧮" } });
  try {
    await page.goto(`${roots.cap}/`);
    const icons = await page.evaluate(async () => (await (await fetch("./_manifest")).json()).icons.map((i: { src: string }) => i.src));
    expect(icons).toEqual(["./_icon/any", "./_icon/any-maskable"]);
    const drawn = await page.evaluate(async (src) => {
      const img = new Image();
      img.crossOrigin = "anonymous"; // ACAO: *, so the canvas stays readable
      img.src = src;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, 64, 64);
      // Colours in the middle that aren't the pale tile: the emoji.
      const d = ctx.getImageData(16, 16, 32, 32).data;
      const colours = new Set<string>();
      for (let i = 0; i < d.length; i += 4) colours.add(`${d[i]! >> 4},${d[i + 1]! >> 4},${d[i + 2]! >> 4}`);
      return colours.size;
    }, `${roots.cap}/_icon/any`);
    expect(drawn).toBeGreaterThan(4);
  } finally {
    await a.json("PATCH", `/api/items/${id}`, { icon: { kind: "phosphor", value: "hash" } });
  }
});

test("the page's own manifest wins", async ({ page }) => {
  const a = api();
  const created = await a.create({ title: "Own manifest" });
  await a.putFile(created.item.id, "index.html", `<!doctype html><head><link rel="manifest" href="./app.webmanifest"></head><p>own`, "text/html");
  const root = (await a.open(created.item.id)).replace(/\/$/, "");
  await page.goto(`${root}/`);
  expect(await page.locator('link[rel="manifest"]').evaluateAll((ls) => ls.map((l) => l.getAttribute("href")))).toEqual(["./app.webmanifest"]);
  expect(await page.locator('link[rel="apple-touch-icon"]').count()).toBe(1);
});

test("the item page's Add to Home Screen opens the app from its relaunch link, or the share link", async ({ page, context }) => {
  await logIn(context);
  await page.goto(`${base()}/_/items/${id}`);
  await page.getByRole("button", { name: "Add to Home Screen" }).click();
  const open = page.locator(".install").getByRole("link", { name: "Open app" });
  await expect(page.getByText("Asks you to sign in when needed.")).toBeVisible();
  await expect(open).toHaveAttribute("href", `${base()}/_/open/${id}`);
  const shots = process.env.GUNK_E2E_SHOTS;
  if (shots) await page.locator(".install").screenshot({ path: `${shots}/install-private.png` });
  expect(await open.getAttribute("target")).toBe("_blank");
  const [app] = await Promise.all([page.waitForEvent("popup"), open.click()]);
  await expect(app.locator("h1")).toHaveText("Tally");
  // The app runs on a fresh capability that lives about 30 days.
  const cap = new URL(app.url()).pathname.split("/")[2]!;
  const payload = JSON.parse(Buffer.from(cap.split(".")[0]!, "base64url").toString());
  expect(payload.e * 1000 - Date.now()).toBeGreaterThan(29 * 86_400_000);
  await app.close();

  // The item is shared (beforeAll): the share link is one click away.
  await page.getByRole("radio", { name: "Share link" }).click();
  await expect(open).toHaveAttribute("href", `${roots.link}/`);
  await expect(page.getByText("Works while the link is shared.")).toBeVisible();
});
