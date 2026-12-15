import { formatReference } from "@gunk/shared";
import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

const app = `<!doctype html><meta charset="utf-8"><script src="/_sdk.js"></script>
<style>body{font:16px system-ui;background:#eef4e9;color:#234934;margin:0;padding:6%}
h2{font:32px Georgia;margin:8px 0 22px}label{display:block;padding:14px 0;border-top:1px solid #ccdcca}input{accent-color:#286548;margin-right:12px}</style>
<h2>Garden checklist</h2>
<label><input type="checkbox" checked>Water seedlings</label>
<label><input type="checkbox">Plant sweet peas</label>
<label><input type="checkbox">Turn compost</label>
<script>gunk.data.subscribe(data => document.body.dataset.season = data.season)</script>`;

test("app runs only on demand, keeps its frame across Split and leaves the selection intact", async ({ page, context }) => {
  await logIn(context);
  const a = api();
  const { item } = await a.create({ title: "Kitchen garden", body: "Planting notes\n\nStart the peas under glass. Move them outside after the last frost.", data: { season: "spring" } });
  await a.putFile(item.id, "index.html", app, "text/html");
  let loads = 0;
  page.on("request", r => { if (r.resourceType() === "document" && new URL(r.url()).pathname.startsWith("/c/")) loads++; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base()}/_/items/${item.id}`);
  const editor = page.locator(".cm-content");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(editor).toContainText("Planting notes");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(button("Document")).toHaveAttribute("aria-pressed", "true");
  expect(loads).toBe(0);
  await button("App").click();
  await expect(editor).toBeHidden();
  const frame = page.locator(".artifact-frame");
  await expect(frame).toHaveAttribute("src", (await page.getByRole("link", { name: "Open app" }).getAttribute("href"))!);
  const body = frame.contentFrame().locator("body");
  await expect(body).toHaveAttribute("data-season", "spring");
  expect(await body.evaluate(() => self.origin)).toBe("null");
  await button("Split").click();
  await expect(editor).toBeVisible();
  const doc = page.locator(".doc-scroll");
  const shots = process.env.GUNK_E2E_SHOTS;
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    const d = (await doc.boundingBox())!;
    const f = (await frame.boundingBox())!;
    expect(width === 390 ? f.y >= d.y + d.height : f.x >= d.x + d.width).toBe(true);
    expect(f.height).toBeGreaterThan(300);
    if (shots) await page.screenshot({ path: `${shots}/split-${width}.png` });
  }
  expect(loads).toBe(1);
  await button("Preview").click();
  await expect(frame).toHaveCount(0);
  await page.getByRole("tab", { name: "Data" }).click();
  await expect(page.locator(".pane-scroll")).toContainText("spring");
  await button("Preview").click();
  await editor.focus();
  await page.keyboard.type("Replaced");
  await expect(editor).toHaveText("Replaced");
});

test("focus refresh restarts the app only for a changed manifest", async ({ page, context }) => {
  await logIn(context);
  const a = api();
  const { item } = await a.create({ title: "Garden rota" });
  const schedule = (day: string) => a.putFile(item.id, "schedule.js", `document.body.textContent = "${day}"`, "text/javascript");
  await schedule("Monday");
  await a.putFile(item.id, "index.html", '<body><script src="schedule.js"></script>', "text/html");
  await page.goto(`${base()}/_/items/${item.id}`);
  const switchTo = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const refresh = async () => {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === `/api/items/${item.id}`);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await (await response).finished();
  };
  await switchTo("App");
  const body = page.frameLocator(".artifact-frame").locator("body");
  await expect(body).toHaveText("Monday");
  await schedule("Tuesday");
  await refresh();
  await expect(body).toHaveText("Tuesday");
  await body.evaluate(el => el.textContent += " afternoon");
  await switchTo("Split");
  await refresh();
  await switchTo("App");
  await expect(body).toHaveText("Tuesday afternoon");
});

test.describe("touch Split", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("editing an embed leaves the bottom app button tappable", async ({ page, context }) => {
    await logIn(context);
    const a = api();
    const { item: target } = await a.create({ title: "Schedule", body: "Tuesday · Plant sweet peas" });
    const ref = formatReference(target.id, "Schedule", "embed");
    const { item } = await a.create({ title: "Kitchen garden", body: `Planting notes\n\n${ref}\n\nBring gloves.` });
    await a.putFile(item.id, "index.html", `${app}
      <button style="position:fixed;bottom:0;left:0;width:100%;height:44px;background:#286548;color:white;border:none;font:inherit"
        onclick="this.textContent='Saved'">Save checklist</button>`, "text/html");
    await page.goto(`${base()}/_/items/${item.id}`);
    await page.getByRole("button", { name: "Split", exact: true }).tap();
    await page.locator(".md-embed").getByRole("button", { name: "Edit reference" }).tap();
    await expect(page.locator(".cm-content")).toContainText(ref);
    const bar = page.getByRole("toolbar", { name: "Markdown" });
    const bottom = () => bar.evaluate(el => el.getBoundingClientRect().bottom);
    const docBottom = await page.locator(".doc-scroll").evaluate(el => el.getBoundingClientRect().bottom);
    await expect.poll(bottom).toBe(docBottom);
    const save = page.frameLocator(".artifact-frame").getByRole("button");
    await expect(save).toHaveText("Save checklist");
    const shots = process.env.GUNK_E2E_SHOTS;
    if (shots) await page.screenshot({ path: `${shots}/split-edit.png` });
    await save.tap();
    await expect(save).toHaveText("Saved");
    await page.locator(".cm-line").last().tap();
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, "height", { value: 340 });
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await expect.poll(bottom).toBe(340);
  });
});
