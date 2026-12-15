import { expect, test } from "@playwright/test";
import { formatReference } from "@gunk/shared";
import { api, base, logIn } from "./env";

for (const mobile of [false, true]) test.describe(mobile ? "phone" : "desktop", () => {
  test.use({ isMobile: mobile, hasTouch: mobile, viewport: { width: mobile ? 390 : 1100, height: 844 } });
  test("link documents in place, undo, inspect and follow", async ({ page, context }) => {
    await logIn(context);
    const {item: walk} = await api().create({ title: mobile ? "Harbour gardens" : "Harbour footpath", body: "Meet at the yellow house." });
    const ref = formatReference(walk.id, walk.title);
    const body = `## Saturday morning\n\nStart with the ${ref} before lunch.\n\nMeet at nine by the ferry.\n\n`;
    const {item} = await api().create({title: "Weekend in Copenhagen", body});
    await api().create({title:"Spring itinerary", body:formatReference(item.id,item.title)});
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(`${base()}/_/items/${item.id}`);
    const link = page.locator(".md-reference").first();
    await expect(link).toBeVisible();
    await expect(page.locator(".backlinks")).toContainText("Spring itinerary");
    const last = page.locator(".cm-line").last();
    await last.click();
    if (mobile) await page.getByRole("button", {name:"Link document"}).tap();
    else await page.keyboard.type("[[");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.type(walk.title);
    const option = page.getByRole("option", {name: walk.title, exact:true}).first();
    await expect(option).toBeVisible();
    const shots = process.env.GUNK_REF_SHOTS;
    const name = mobile ? "mobile" : "desktop";
    if (shots) await page.screenshot({path:`${shots}/${name}.png`});
    if (mobile) {
      await page.setViewportSize({width:390, height:364});
      await expect(option).toBeInViewport({ratio: 1});
      await option.tap();
      await page.setViewportSize({width:390, height:844});
    } else await page.keyboard.press("Enter");
    await expect.poll(() => api().text(item.id)).toBe(body + ref);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(body + "[[" + walk.title);
    await page.getByRole("button",{name:"Source"}).click();
    await expect(link).toHaveCount(0);
    await page.getByRole("button",{name:"Source"}).click();
    if (mobile) await link.tap(); else await link.hover();
    const open = page.locator(".ref-panel a");
    await expect(open).toContainText(walk.title);
    if (shots) await page.screenshot({path:`${shots}/${name}-preview.png`});
    if (mobile) await open.tap(); else await link.click();
    await expect(page).toHaveURL(`${base()}/_/items/${walk.id}`);
    expect(errors).toEqual([]);
  });
});

test("private creation keeps peer edits while the request is outstanding", async ({page, context}) => {
  await logIn(context);
  const {item} = await api().create({body:"Before\n\n", orgAccess:"read"});
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".cm-content")).toContainText("Before");
  await page.locator(".cm-line").last().click();
  await page.keyboard.type("[[Tide tables");
  const create = page.getByRole("option", {name:/Create .*Tide tables/});
  await expect(create).toBeVisible();
  await page.route("**/api/items", async route => {
    const response = await route.fetch();
    await api().json("POST", `/api/items/${item.id}/text/patch`, {oldText:"Before", newText:"A longer introduction"});
    await expect(page.locator(".cm-content")).toContainText("A longer introduction");
    await route.fulfill({response});
  });
  const created = page.waitForResponse(r => r.url().endsWith("/api/items") && r.request().method() === "POST");
  await create.click();
  const {item: target} = await (await created).json();
  expect(target).toMatchObject({orgAccess:"none",teamAccess:"none",linkAccess:"none"});
  await expect.poll(() => api().text(item.id)).toBe("A longer introduction\n\n" + formatReference(target.id,"Tide tables"));
});

test("picker latency on a warm document list", async ({page, context}) => {
  test.skip(!process.env.GUNK_REF_BENCH);
  await logIn(context);
  const {item} = await api().create({body:"Long document\n\n".repeat(10000)});
  await page.goto(`${base()}/_/items/${item.id}`);
  await page.locator(".cm-line").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.type("[[");
  await expect(page.getByRole("option").first()).toBeVisible();
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backspace");
    await page.evaluate(() => {
      window.addEventListener("keydown", () => performance.mark("trigger"), {once:true,capture:true});
    });
    await page.keyboard.press("[");
    samples.push(await page.evaluate(() => new Promise<number>(resolve => {
      function visible() {
        if (document.querySelector("[role=option]")?.getBoundingClientRect().width)
          resolve(performance.measure("picker", "trigger").duration);
        else requestAnimationFrame(visible);
      }
      requestAnimationFrame(visible);
    })));
  }
  samples.sort((a,b) => a-b);
  console.log("Keydown to option layout, ms", samples, "median", (samples[9]! + samples[10]!) / 2, "p95", samples[18]);
});

test("empty filtered backlink pages advance; more pages wait for a click", async ({page, context}) => {
  await logIn(context);
  const {item} = await api().create();
  const seen: (string|null)[] = [];
  await page.route(`**/api/items/${item.id}/links?*`, route => {
    const cursor = new URL(route.request().url()).searchParams.get("backlinksCursor");
    seen.push(cursor);
    return route.fulfill({json: {
      outgoing: [], backlinks: cursor ? [{id:cursor,title:`From ${cursor}`}] : [],
      backlinksCursor: !cursor ? "one" : cursor === "one" ? "two" : undefined,
    }});
  });
  await page.goto(`${base()}/_/items/${item.id}`);
  const footer = page.locator(".backlinks");
  await expect(footer).toContainText("From one");
  expect(seen).toEqual([null,"one"]);
  await footer.getByRole("button").click();
  await expect(footer).toContainText("From two");
  await expect(footer.getByRole("button")).toHaveCount(0);
});
