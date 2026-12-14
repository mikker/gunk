// The web UI as an installable app (PWA): the manifest is linked and valid,
// Chromium finds it installable, the service worker registers on /_/ in a
// production build, caches only the UI's own files (never the API or an
// artifact), opens offline to its shell, and can't be registered from an
// artifact.

import { expect, test, type Page } from "@playwright/test";
import { api, base, logIn } from "./env";

/** Waits for the worker to control the page; returns its scope and script. */
async function controlled(page: Page): Promise<{ scope: string; script: string }> {
  const reg = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.ready;
    return { scope: r.scope, script: r.active?.scriptURL ?? "" };
  });
  // clients.claim() in activate: the page that registered it is controlled without a reload.
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null)).toBe(reg.script);
  return reg;
}

/** Every URL in every cache this origin has. */
function cachedUrls(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) urls.push(req.url);
    }
    return urls;
  });
}

/** The PNG's width and height, from its IHDR. */
function pngSize(png: Buffer): [number, number] {
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

test("the manifest is linked, valid, and its icons are there", async ({ page }) => {
  await page.goto(base() + "/_/login");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/_/manifest.webmanifest");
  const res = await page.request.get(base() + href);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/manifest+json");
  const m = await res.json();
  expect(m).toMatchObject({ name: "Goop", short_name: "Goop", start_url: "/_/", scope: "/_/", display: "standalone" });
  expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);

  const pngs = (m.icons as { src: string; sizes: string; type: string; purpose: string }[]).filter((i) => i.type === "image/png");
  expect(pngs.map((i) => `${i.sizes} ${i.purpose}`).sort()).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
  const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  for (const [src, size] of [...pngs.map((i) => [i.src, Number(i.sizes.split("x")[0])] as const), [touch!, 180] as const]) {
    const r = await page.request.get(base() + src);
    expect([src, r.status(), r.headers()["content-type"]]).toEqual([src, 200, "image/png"]);
    expect(pngSize(await r.body())).toEqual([size, size]);
  }

  // Chromium's own verdict, as the install prompt uses it.
  const cdp = await page.context().newCDPSession(page);
  const { errors } = await cdp.send("Page.getAppManifest");
  expect(errors).toEqual([]);
  await controlled(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors).toEqual([]);
});

test("the service worker registers on /_/, caches only the UI, and opens offline", async ({ page, context }) => {
  await logIn(context);
  const fromWorker: string[] = [];
  page.on("response", (r) => {
    if (r.fromServiceWorker()) fromWorker.push(new URL(r.url()).pathname);
  });
  await page.goto(base() + "/_/");
  await expect(page.getByRole("button", { name: "New note" }).first()).toBeVisible();

  const reg = await controlled(page);
  expect(reg).toEqual({ scope: base() + "/_/", script: base() + "/_/sw.js" });
  const sw = await page.request.get(base() + "/_/sw.js");
  expect(sw.headers()["content-type"]).toContain("javascript");
  expect(sw.headers()["cache-control"]).toBe("no-cache");
  expect(sw.headers()["service-worker-allowed"]).toBeUndefined();

  // API calls from a controlled page go past the worker and into no cache.
  const { id } = (await api().create({ title: "PWA cache probe", body: "secret body" })).item;
  const statuses = await page.evaluate(async (id) => {
    const paths = ["/api/session", "/api/items", `/api/items/${id}`, `/api/items/${id}/text`];
    return Promise.all(paths.map(async (p) => (await fetch(p)).status));
  }, id);
  expect(statuses).toEqual([200, 200, 200, 200]);
  await page.reload();
  await expect(page.getByRole("button", { name: "New note" }).first()).toBeVisible();

  const urls = await cachedUrls(page);
  expect(urls).toContain(base() + "/_/index.html");
  expect(urls.some((u) => /\/_\/assets\/index-[\w-]+\.js$/.test(u))).toBe(true);
  for (const u of urls) expect(u.startsWith(base() + "/_/")).toBe(true);
  expect(urls.filter((u) => /\/api\/|\/c\/|\/s\/|_ws|_yjs|_sdk/.test(u))).toEqual([]);
  expect(fromWorker.filter((p) => !p.startsWith("/_/"))).toEqual([]);
  expect(fromWorker).toContain("/_/"); // the reload: network-first through the worker

  // Offline: the shell comes from the cache and says so, rather than a browser error page.
  await context.setOffline(true);
  await page.goto(base() + "/_/items/" + id);
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  // Back online, it carries on by itself (the "online" event).
  await context.setOffline(false);
  await expect(page.locator(".cm-content")).toContainText("secret body");
});

test("an artifact can't register a service worker, ours or its own", async ({ page }) => {
  const a = api();
  const { id } = (await a.create({ title: "SW from an artifact" })).item;
  const page_ = `<!doctype html><meta charset="utf-8"><title>sw</title><script>
var out = {};
function tryReg(name, url, scope) {
  try {
    return navigator.serviceWorker.register(url, scope ? { scope: scope } : undefined)
      .then(function () { out[name] = "registered"; }, function (e) { out[name] = "rejected:" + e.name; });
  } catch (e) { out[name] = "threw:" + e.name; return Promise.resolve(); }
}
Promise.all([tryReg("ui", "/_/sw.js", "/_/"), tryReg("own", "./evil-sw.js")]).then(function () {
  document.documentElement.setAttribute("data-out", JSON.stringify(out));
});
</script>`;
  await a.putFile(id, "index.html", page_, "text/html");
  await a.putFile(id, "evil-sw.js", `self.addEventListener("fetch", function () {});`, "text/javascript");
  await page.goto(await a.open(id, "write"));
  await expect(page.locator("html")).toHaveAttribute("data-out", /.+/);
  const out = JSON.parse((await page.locator("html").getAttribute("data-out"))!);
  expect(out.ui).not.toBe("registered");
  expect(out.own).not.toBe("registered");
  const controller = await page.evaluate(() => {
    try {
      return navigator.serviceWorker?.controller?.scriptURL ?? null;
    } catch {
      return null; // an opaque origin may not even read it
    }
  });
  expect(controller).toBeNull();

  // And the server refuses its file as a worker script, whoever asks.
  const cap = new URL(await a.open(id, "read")).pathname.replace(/\/$/, "");
  const asWorker = await page.request.get(base() + cap + "/evil-sw.js", { headers: { "Service-Worker": "script" } });
  expect(asWorker.status()).toBe(403);
});
