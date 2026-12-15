import { formatReference } from "@gunk/shared";
import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

const app = `<!doctype html><script src="/_sdk.js"></script>
<style>body{font:16px system-ui;background:#eef4e9;color:#234934;margin:0;padding:7%}
h2{font:32px Georgia;margin:8px 0 22px}label{display:block;padding:14px 0;border-top:1px solid #ccdcca}input{accent-color:#286548;margin-right:12px}</style>
<h2></h2><label><input type="checkbox" checked>Water seedlings</label>
<label><input type="checkbox">Plant sweet peas</label><label><input type="checkbox">Turn compost</label>
<script>gunk.data.subscribe(data => document.querySelector('h2').textContent = data.title)</script>`;

for (const width of [390, 1200]) test.describe(`inline app at ${width}`, () => {
  test.use({ isMobile: width === 390, hasTouch: true, viewport: {width, height:844} });
  test("tap to run, interact, type, revoke and reveal source", async ({page, context}) => {
    await logIn(context);
    const a = api();
    const {item: target} = await a.create({title:"Garden rota", data:{title:"Spring checklist"}});
    await a.putFile(target.id, "index.html", app, "text/html");
    const ref = formatReference(target.id, "Garden rota", "app");
    const {item} = await a.create({title:"Kitchen garden", body:`Start the peas under glass.\n\n${ref}\n\nBring gloves.`});
    const roles: string[] = [];
    page.on("request", r => {
      if (new URL(r.url()).pathname === `/api/items/${target.id}/open`) roles.push(r.postDataJSON().role);
    });
    await page.goto(`${base()}/_/items/${item.id}`);
    const card = page.locator(".md-app");
    const frame = card.locator("iframe");
    await expect(card).toBeVisible();
    await expect(frame).toHaveCount(0);
    expect(roles).toEqual([]);
    await card.getByText("Run app").tap();
    const body = frame.contentFrame().locator("body");
    await expect(body).toContainText("Spring checklist");
    expect(roles).toEqual(["read"]);
    expect(await body.evaluate(() => self.origin)).toBe("null");
    const peas = body.getByLabel("Plant sweet peas");
    await peas.tap();
    await expect(peas).toBeChecked();
    const shots = process.env.GUNK_E2E_SHOTS;
    if (shots) await page.screenshot({path:`${shots}/inline-${width}.png`});
    await page.locator(".cm-line").first().tap();
    await page.keyboard.type("More ");
    await expect(peas).toBeChecked();
    await a.share(target.id, "read");
    await expect(frame).toHaveCount(0);
    await expect(card).toContainText("App unavailable");
    await card.getByLabel("Edit reference").tap();
    await expect(page.locator(".cm-content")).toContainText(ref);
  });
});

test("only one app runs, offscreen stops it and Open navigates to the item", async ({page, context}) => {
  await logIn(context);
  const a = api();
  const {item: target} = await a.create({title:"Garden rota"});
  await a.putFile(target.id, "index.html", "<p>Garden</p>", "text/html");
  const ref = formatReference(target.id, "Garden rota", "app");
  const {item} = await a.create({body:`${ref}\n\n${ref}\n\n${"Notes\n\n".repeat(100)}`});
  await page.goto(`${base()}/_/items/${item.id}`);
  const cards = page.locator(".md-app");
  for (const card of [cards.first(), cards.last()]) {
    await card.getByText("Run app").click();
    await expect(card.locator("iframe")).toBeVisible();
    await expect(cards.locator("iframe")).toHaveCount(1);
  }
  const scroll = page.locator(".doc-scroll");
  await scroll.evaluate(el => el.scrollTop = el.scrollHeight);
  await expect(cards.locator("iframe")).toHaveCount(0);
  await scroll.evaluate(el => el.scrollTop = 0);
  await cards.first().getByText("Run app").click();
  await expect(cards.locator("iframe")).toHaveCount(1);
  await cards.first().getByRole("link").click();
  await expect(page).toHaveURL(`${base()}/_/items/${target.id}`);
  await expect(page.locator(".artifact-frame")).toHaveCount(0);
});

test("denied and missing app targets look identical and never run", async ({page, context}) => {
  await logIn(context);
  const a = api();
  const {item: target} = await a.create({title:"Private"});
  await a.putFile(target.id, "index.html", app, "text/html");
  const {item} = await a.create({body:formatReference(target.id, "Schedule", "app")});
  let status = 403;
  await page.route(`**/api/items/${target.id}/open`, route => route.fulfill({status, json:{error:{code:"forbidden", message:"Private"}}}));
  await page.goto(`${base()}/_/items/${item.id}`);
  const card = page.locator(".md-app");
  const attempts: string[] = [];
  for (status of [403, 404]) {
    const response = page.waitForResponse(r => r.url().endsWith(`/${target.id}/open`));
    await card.getByText("Run app").click();
    expect((await response).status()).toBe(status);
    await expect(card).toContainText("App unavailable");
    await expect(card.locator("a[href], iframe")).toHaveCount(0);
    attempts.push(await card.innerText());
  }
  expect(attempts[0]).toBe(attempts[1]);
});
