import { expect, test } from "@playwright/test";
import { formatReference } from "@gunk/shared";
import { api, base, logIn } from "./env";

for (const mobile of [false, true]) test.describe(mobile ? "phone" : "desktop", () => {
  test.use({isMobile:mobile, hasTouch:mobile, viewport:{width:mobile ? 390 : 1100, height:844}});
  test("live leaf, edit source and open", async ({page,context}) => {
    await logIn(context);
    const {item:target} = await api().create({title:"Private title", body:"**Saturday** · every 20 minutes\n\n- 09:10 · Opera House\n- 09:18 · Nyhavn\n- 09:26 · Royal Library\n\nBicycles welcome.\n\n"});
    const ref = formatReference(target.id,"Harbour ferry timetable","embed");
    const body = `## Across the harbour\n\nMeet by the opera house at nine. Bring coffee for the crossing.\n\n${ref}\n\nWe’ll walk to the market from the last stop.`;
    const {item} = await api().create({title:"Saturday in Copenhagen",body});
    const patch = (oldText:string,newText:string) => api().json("POST", `/api/items/${target.id}/text/patch`, {oldText,newText});
    await patch("welcome.",`welcome.\n\n${formatReference(item.id,"Return trip","embed")}<button></button>`);
    await page.goto(`${base()}/_/items/${item.id}`);
    const card = page.locator(".md-embed");
    await expect(card).toContainText("Return trip");
    await expect(card.locator("button")).toHaveCount(1);
    await expect(card).toBeInViewport({ratio:1});
    await patch("20 minutes","15 minutes");
    await expect(card).toContainText("15 minutes");
    expect(await api().text(item.id)).toBe(body);
    const shots = process.env.GUNK_EMBED_SHOTS;
    if (shots) await page.screenshot({path:`${shots}/${mobile ? "mobile" : "desktop"}.png`});
    await card.getByRole("button").click();
    await expect(page.locator(".cm-content")).toContainText(ref);
    await page.locator(".cm-line").last().click();
    await card.getByRole("link").click();
    await expect(page).toHaveURL(`${base()}/_/items/${target.id}`);
  });
});

test("deduplicate read grants and erase both copies on fencing", async ({page,context}) => {
  await logIn(context);
  const {item:target} = await api().create({body:"Live text"});
  const ref = formatReference(target.id,"Schedule","embed");
  const {item} = await api().create({body:`${ref}\n\n${ref}`});
  const roles: string[] = [];
  page.on("request", r => { if (r.url().endsWith(`/${target.id}/open`)) roles.push(r.postDataJSON().role); });
  await page.goto(`${base()}/_/items/${item.id}`);
  const cards = page.locator(".md-embed");
  await expect(cards).toContainText(["Live text","Live text"]);
  expect(roles).toEqual(["read"]);
  await api().share(target.id,"read");
  await expect(cards).toContainText(["Document unavailable","Document unavailable"]);
  await expect(cards.getByRole("link")).toHaveCount(0);
  await expect(cards.first()).not.toContainText("Live text");
});

test("only visible embeds open; denied and missing look alike", async ({page,context}) => {
  await logIn(context);
  const ids = await Promise.all([1,2,3].map(async () => (await api().create()).item.id));
  const refs = ids.map(id => formatReference(id,"Ferry","embed"));
  const {item} = await api().create({body:[refs[0],refs[1],"More\n".repeat(200),refs[2]].join("\n\n")});
  const seen: number[] = [];
  for (const [i,id] of ids.entries()) await page.route(`**/api/items/${id}/open`, route => {
    seen.push(i);
    return route.fulfill({status:i ? 404 : 403, json:{error:{message:"Private details"}}});
  });
  await page.goto(`${base()}/_/items/${item.id}`);
  const cards = page.locator(".md-embed");
  await expect(cards.first()).toContainText("Document unavailable");
  await expect(cards.nth(1)).toHaveText(await cards.first().textContent() ?? "");
  await expect(cards.getByRole("link")).toHaveCount(0);
  expect(seen.sort()).toEqual([0,1]);
  await page.locator(".doc-scroll").evaluate(el => el.scrollTop = el.scrollHeight);
  await expect.poll(() => seen).toContain(2);
});
