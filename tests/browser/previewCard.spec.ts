import { expect, test } from "@playwright/test";
import { formatReference } from "@gunk/shared";
import { api, base, logIn } from "./env";

for (const mobile of [false, true]) test.describe(mobile ? "phone" : "desktop", () => {
  test.use({ isMobile: mobile, hasTouch: mobile, viewport: {width: mobile ? 390 : 1100, height: 844} });
  test("inspect metadata, reveal source and follow the card", async ({page, context}) => {
    await logIn(context);
    const {item: target} = await api().create({title:"Harbour ferry timetable", body:"Not preview content"});
    const ref = formatReference(target.id, "Departures", "preview");
    const {item} = await api().create({title:"Saturday in Copenhagen", body:
      `## Across the harbour\n\nMeet by the opera house at nine. Bring coffee for the crossing.\n\n${ref}\n\nWe’ll walk to the market from the last stop.`});
    const reads: string[] = [];
    page.on("request", r => { if (r.url().includes(`/api/items/${target.id}`)) reads.push(r.url()); });
    await page.goto(`${base()}/_/items/${item.id}`);
    const card = page.locator(".md-preview");
    await expect(card).toContainText(target.title);
    await expect(card).toBeInViewport({ratio:1});
    expect(reads).toEqual([`${base()}/api/items/${target.id}?body=0&data=0`]);
    const shots = process.env.GUNK_CARD_SHOTS;
    if (shots) await page.screenshot({path:`${shots}/${mobile ? "mobile" : "desktop"}.png`});
    await card.getByRole("button").click();
    await expect(page.locator(".cm-content")).toContainText(ref);
    await page.locator(".cm-line").last().click();
    const open = card.getByRole("link");
    if (mobile) await open.tap(); else await open.click();
    await expect(page).toHaveURL(`${base()}/_/items/${target.id}`);
  });
});

test("only nearby previews resolve; denied and missing targets look alike", async ({page, context}) => {
  await logIn(context);
  const ids = await Promise.all([1,2,3].map(async () => (await api().create()).item.id));
  const refs = ids.map(id => formatReference(id,"Schedule","preview"));
  const {item} = await api().create({body:[refs[0],refs[0],refs[1],formatReference(ids[2]!,"Later","embed"),
    formatReference(ids[2]!,"Later","app"),"Line\n".repeat(150),refs[2]].join("\n\n")});
  const seen: number[] = [];
  for (const [i,id] of ids.entries()) await page.route(`**/api/items/${id}?*`, route => {
    seen.push(i);
    return route.fulfill({status:i ? 404 : 403, json:{error:{message:"Hidden details"}}});
  });
  await page.goto(`${base()}/_/items/${item.id}`);
  const cards = page.locator(".md-preview");
  await expect(cards.nth(2)).toContainText("Document unavailable");
  await expect(cards.first()).toHaveText(await cards.nth(2).textContent() ?? "");
  await expect(cards.getByRole("link")).toHaveCount(0);
  expect(seen.sort()).toEqual([0,1]);
  await page.locator(".doc-scroll").evaluate(el => el.scrollTop = el.scrollHeight);
  await expect.poll(() => seen).toContain(2);
});

test("after indexing, replace stale backlinks without collapsing expanded pages", async ({page,context}) => {
  await logIn(context);
  const {item} = await api().create();
  let reads = 0;
  await page.route(`**/api/items/${item.id}/links?*`, route => {
    const more = new URL(route.request().url()).searchParams.has("backlinksCursor");
    if (!more) reads++;
    const title = more ? "Second" : reads === 1 ? "Removed" : "Added";
    return route.fulfill({json:{outgoing:[], backlinks:[{id:title,title}], backlinksCursor:more ? undefined : "next"}});
  });
  await page.goto(`${base()}/_/items/${item.id}`);
  const footer = page.locator(".backlinks");
  await expect(footer).toContainText("Removed");
  await footer.getByRole("button").click();
  await expect(footer).toContainText("Second");
  await expect(footer.locator("a")).toHaveText(["Added", "Second"]);
  expect(reads).toBe(2);
});

test("an initially empty footer picks up a newly indexed link", async ({page,context}) => {
  await logIn(context);
  const {item} = await api().create();
  let reads = 0;
  await page.route(`**/api/items/${item.id}/links?*`, route => route.fulfill({json:{
    outgoing:[], backlinks: ++reads === 1 ? [] : [{id:"new", title:"New link"}],
  }}));
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".backlinks")).toContainText("New link");
  expect(reads).toBe(2);
});
