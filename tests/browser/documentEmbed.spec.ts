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
  await page.clock.install();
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
  await page.clock.fastForward(20000);
  expect(seen.sort()).toEqual([0,1]);
  await page.locator(".doc-scroll").evaluate(el => el.scrollTop = el.scrollHeight);
  await expect.poll(() => seen).toContain(2);
});

test("restart retries while visible, fencing and hiding cancel recovery", async ({page,context}) => {
  await logIn(context);
  const {item:target} = await api().create();
  const ref = formatReference(target.id,"Schedule","embed");
  const {item} = await api().create({body:`${ref}\n\n${ref}`});
  await api().putFile(item.id,"index.html","Hello","text/html");
  await page.clock.install();
  const sockets: import("@playwright/test").WebSocketRoute[] = [];
  await page.routeWebSocket(/\/_ws\?subscribe=text$/, socket => {
    sockets.push(socket);
    socket.send(JSON.stringify({type:"hello",text:`Revision ${sockets.length}`,textRev:1}));
  });
  await page.goto(`${base()}/_/items/${item.id}`);
  const cards = page.locator(".md-embed");
  await expect(cards).toContainText(["Revision 1","Revision 1"]);
  await sockets[0]!.close({code:1012});
  await expect(cards.first()).toContainText("Reconnecting");
  await expect(cards).toContainText(["Revision 2","Revision 2"]);
  await sockets[1]!.close({code:4003});
  await expect(cards).toContainText(["Document unavailable","Document unavailable"]);
  await expect(cards.getByRole("link")).toHaveCount(0);
  await page.clock.fastForward(20000);
  expect(sockets).toHaveLength(2);
  const mode = (name:string) => page.getByRole("button",{name,exact:true}).click();
  await mode("App");
  await expect(cards.first()).toContainText("Show preview");
  await mode("Document");
  await expect(cards.first()).toContainText("Revision 3");
  await sockets[2]!.close({code:1012});
  await mode("App");
  await expect(cards.first()).toContainText("Show preview");
  await page.clock.fastForward(20000);
  expect(sockets).toHaveLength(3);
});

test("six visible targets share four slots, swap on demand and promote on exit", async ({page,context}) => {
  await logIn(context);
  await page.setViewportSize({width:1200,height:4000});
  const refs = await Promise.all(Array.from({length:6},async (_,i) => {
    const {item} = await api().create({body:`Departure ${i + 9}:00`});
    return formatReference(item.id,`Ferry ${i + 1}`,"embed");
  }));
  const {item} = await api().create({body:refs.join("\n\n")});
  let active = 0;
  page.on("websocket", socket => {
    if (!socket.url().endsWith("_ws?subscribe=text")) return;
    active++;
    socket.on("close", () => active--);
  });
  await page.goto(`${base()}/_/items/${item.id}`);
  const cards = page.locator(".md-embed");
  await expect(cards.getByRole("link")).toHaveCount(4);
  expect(active).toBe(4);
  // IntersectionObserver delivery order need not match document order.
  const queued = await cards.evaluateAll(nodes => nodes.flatMap((node,i) => node.textContent?.includes("Show preview") ? [i] : []));
  expect(queued).toHaveLength(2);
  const shots = process.env.GUNK_EMBED_SHOTS;
  if (shots) await cards.nth(queued[0]!).screenshot({path:`${shots}/queued.png`});
  for (const i of queued) {
    await cards.nth(i).getByText("Show preview").click();
    await expect(cards.nth(i)).toContainText(`Departure ${i + 9}:00`);
    await expect(cards.getByRole("link")).toHaveCount(4);
    await expect.poll(() => active).toBe(4);
  }
  await page.setViewportSize({width:1200,height:800});
  await expect(cards.first()).toContainText("Departure 9:00");
  await expect.poll(() => active).toBeLessThan(4);
});

test("restore reading position after App and viewport exit, clamping to fresh text", async ({page,context}) => {
  await logIn(context);
  const body = "Long paragraph.\n\n".repeat(100);
  const {item:target} = await api().create({body});
  const ref = formatReference(target.id,"Schedule","embed");
  const {item} = await api().create({body:`${ref}\n\n${"More\n".repeat(500)}`});
  await api().putFile(item.id,"index.html","Hello","text/html");
  await page.goto(`${base()}/_/items/${item.id}`);
  const inner = page.locator(".embed-body[tabindex]");
  const offset = () => inner.evaluate(el => el.scrollTop);
  await inner.evaluate(el => el.scrollTop = 900);
  await expect.poll(offset).toBe(900);
  await page.getByRole("button",{name:"App",exact:true}).click();
  await expect(page.locator(".md-embed")).not.toContainText("Long paragraph");
  await page.getByRole("button",{name:"Split",exact:true}).click();
  await expect.poll(offset).toBe(900);
  for (const shorten of [false,true]) {
    const doc = page.locator(".doc-scroll");
    await doc.evaluate(el => el.scrollTop = el.scrollHeight);
    await expect(inner).toHaveCount(0);
    if (shorten) await api().json("POST", `/api/items/${target.id}/text/patch`, {oldText:body,newText:"Short"});
    await doc.evaluate(el => el.scrollTop = 0);
    if (shorten) await expect(inner).toHaveText("Short");
    await expect.poll(offset).toBe(shorten ? 0 : 900);
  }
});

test("reading positions follow individual references through visible and hidden edits", async ({page,context}) => {
  await logIn(context);
  await page.setViewportSize({width:1100,height:1400});
  const {item:target} = await api().create({body:"Long paragraph.\n\n".repeat(100)});
  const ref = formatReference(target.id,"Schedule","embed");
  const {item} = await api().create({body:`Route\n\n${ref}\n\nNext\n\n${ref}`});
  await api().putFile(item.id,"index.html","Hello","text/html");
  await page.goto(`${base()}/_/items/${item.id}`);
  const inner = page.locator(".embed-body[tabindex]");
  const offsets = () => inner.evaluateAll(nodes => nodes.map(el => el.scrollTop));
  const mode = (name:string) => page.getByRole("button",{name,exact:true}).click();
  const patch = (oldText:string,newText:string) => api().json("POST", `/api/items/${item.id}/text/patch`, {oldText,newText});
  await expect(inner).toHaveCount(2);
  await inner.evaluateAll(nodes => nodes.forEach((el,i) => el.scrollTop = i ? 450 : 900));
  await page.locator(".cm-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" north");
  await expect(page.locator(".cm-content")).toContainText("Route north");
  await expect.poll(offsets).toEqual([900,450]);
  await mode("App");
  await expect(inner).toHaveCount(0);
  await patch("Next","Next stop");
  await expect(page.locator(".cm-content")).toContainText("Next stop");
  await mode("Document");
  await expect.poll(offsets).toEqual([900,450]);
  await patch(`${ref}\n\nNext`,"Next");
  await expect.poll(offsets).toEqual([450]);
  await patch("Next",`${ref}\n\nNext`);
  await expect.poll(offsets).toEqual([0,450]);
});
