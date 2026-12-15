import { expect, test } from "@playwright/test";
import { formatReference } from "@gunk/shared";
import { api, base, logIn } from "./env";

const endKey = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";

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
    // Type immediately, before the next paint can rescue a late focus transfer.
    await page.keyboard.type(walk.title);
    await expect(page.getByRole("listbox")).toBeVisible();
    if (mobile) {
      await expect(page.getByRole("textbox", {name:"Search documents"})).toHaveValue(walk.title);
      await expect(last).toHaveText("");
    }
    const option = page.getByRole("option", {name: walk.title, exact:true}).first();
    await expect(option).toBeVisible();
    // Enter confirming an IME candidate must not choose a document.
    const field = page.locator(mobile ? ".ref-panel input" : ".cm-content");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {text:" ", selectionStart:1, selectionEnd:1});
    await field.dispatchEvent("keydown", {key: "Enter", keyCode: 229, isComposing: true});
    await cdp.send("Input.imeSetComposition", {text:"", selectionStart:0, selectionEnd:0});
    await cdp.detach();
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
    await expect.poll(() => api().text(item.id)).toBe(mobile ? body : body + "[[" + walk.title);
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
  await page.locator(".cm-content").focus();
  await page.keyboard.press(endKey);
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

test("Link keeps the selected label local until accepted", async ({page, context}) => {
  await logIn(context);
  const body = "the pier";
  const {item} = await api().create({body});
  const {item: target} = await api().create({title:"Wooden jetty"});
  const peer = await context.newPage();
  for (const p of [peer,page]) {
    await p.goto(`${base()}/_/items/${item.id}`);
    await expect(p.locator(".cm-content")).toHaveText(body);
  }
  for (const action of ["Escape", "outside", "Enter"]) {
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.locator(".insert-ref").click();
    const input = page.getByRole("textbox", {name:"Search documents"});
    await expect(input).toBeFocused();
    await input.fill(target.title);
    await expect(page.getByRole("option", {name:target.title}).first()).toBeVisible();
    await expect(page.locator(".cm-content")).toHaveText(body);
    if (action === "outside") await page.mouse.click(5, 200);
    else await page.keyboard.press(action);
    await expect(input).toHaveCount(0);
    const expected = action === "Enter" ? formatReference(target.id, body) : body;
    await expect.poll(() => api().text(item.id)).toBe(expected);
    if (action !== "Enter") {
      await expect(peer.locator(".cm-content")).toContainText(body);
      await expect(peer.locator(".cm-content")).not.toContainText("[[");
    }
  }
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => api().text(item.id)).toBe(body);
});

test.describe("visual keyboard", () => {
  test.use({isMobile:true, hasTouch:true, viewport:{width:390,height:844}});
  test("caret and last option remain above a visual-only keyboard", async ({page, context}) => {
    await logIn(context);
    const {item} = await api().create({body:"Along the coast\n\n".repeat(300)});
    for (let i=1; i<=8; i++) await api().create({title:`Coastal route ${i}`});
    await page.goto(`${base()}/_/items/${item.id}`);
    await expect(page.locator(".cm-content")).toContainText("Along the coast");
    await page.locator(".cm-line").first().click();
    await page.keyboard.press(endKey);
    await page.keyboard.type("[[Coastal route");
    await expect(page.getByRole("option")).toHaveCount(9);
    const caret = page.locator(".cm-cursor").first();
    await expect.poll(async () => (await caret.boundingBox())?.y).toBeGreaterThan(350);
    await page.keyboard.press("ArrowUp");
    await page.evaluate(() => {
      Object.defineProperty(visualViewport!, "height", {value:340});
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    const active = page.locator('[role=option][aria-selected=true]');
    await expect(active).toContainText("Create");
    for (const locator of [caret, active]) await expect.poll(async () => {
      const box = await locator.boundingBox();
      return box && box.y >= 0 && box.y + box.height <= 340;
    }).toBe(true);
    expect(await page.evaluate(() => innerHeight)).toBe(844);
    if (process.env.GUNK_REF_SHOTS) await page.screenshot({path:`${process.env.GUNK_REF_SHOTS}/keyboard.png`,clip:{x:0,y:0,width:390,height:340}});
    await page.keyboard.press("ArrowUp");
    await expect(active).toContainText("Coastal route");
    await active.tap();
    await expect.poll(() => api().text(item.id)).toContain("](gunk:");
    await expect(page.getByRole("listbox")).toHaveCount(0);
  });
});

for (const change of ["!", "fence", "overlap", "query", "mode"]) test(`pending create rejects ${change}`, async ({page, context}) => {
  await logIn(context);
  const title = `Pending ${change}`;
  const {item} = await api().create({body:"Before\n\n"});
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".cm-content")).toContainText("Before");
  await page.locator(".cm-content").focus();
  await page.keyboard.press(endKey);
  if (change === "mode") {
    await page.keyboard.type("/preview");
    await page.keyboard.press("Enter");
    await page.keyboard.type(title);
  } else await page.keyboard.type(`[[${title}`);
  let body = change === "mode" ? "Before\n\n/preview" : `Before\n\n[[${title}`;
  await expect.poll(() => api().text(item.id)).toBe(body);
  await page.route("**/api/items", async route => {
    const response = await route.fetch();
    if (change === "mode") {
      await page.getByRole("group", {name:"Insert as"}).getByRole("button", {name:"App", exact:true}).click();
    } else if (change === "query") {
      await page.keyboard.type("s");
      body += "s";
    } else {
      const [oldText, newText]: [string, string] = change === "!" ? ["Before\n\n", "Before\n\n!"] : change === "fence" ? ["Before", "```"] : ["Pending", "Revised"];
      body = body.replace(oldText, newText);
      await api().json("POST", `/api/items/${item.id}/text/patch`, {oldText, newText});
      if (change === "fence") await expect(page.locator(".cm-content")).not.toContainText("Before");
      else await expect(page.locator(".cm-content")).toContainText(change === "!" ? "![[" : newText);
    }
    await route.fulfill({response});
  });
  await page.getByRole("option", {name:/Create/}).click();
  await expect(page.getByText(`Created “${title}” but didn’t insert the link.`)).toBeVisible();
  await expect.poll(() => api().text(item.id)).toBe(body);
});

test.describe("phone link selection", () => {
  test.use({isMobile:true, hasTouch:true, viewport:{width:320,height:740}});
  const body = "Ferry\r\nnext";

  test("Link leaves the CRLF outside the label and undo restores the line", async ({page, context}) => {
    await logIn(context);
    const {item} = await api().create({body});
    const {item: target} = await api().create({title:`Ferry ${item.id.slice(-8)}`});
    await page.goto(`${base()}/_/items/${item.id}`);
    await expect(page.locator(".cm-line").last()).toHaveText("next");
    await page.locator(".cm-line").first().click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.getByRole("button", {name:"Link document"}).tap();
    await page.keyboard.type(target.title);
    await page.getByRole("option", {name:target.title, exact:true}).first().tap();
    await expect.poll(() => api().text(item.id)).toBe(formatReference(target.id, "Ferry") + "\r\nnext");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(body);
  });

  test("Link declines a multiline selection without losing it", async ({page, context}) => {
    await logIn(context);
    const {item} = await api().create({body});
    await page.goto(`${base()}/_/items/${item.id}`);
    await expect(page.locator(".cm-line").last()).toHaveText("next");
    await page.locator(".cm-line").first().click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByRole("button", {name:"Link document"}).tap();
    await expect(page.getByText("Select text on one line to add a link.")).toBeVisible();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    expect(await api().text(item.id)).toBe(body);
    // A subsequent formatting command must see the same selection.
    await page.getByRole("button", {name:"Bold"}).tap();
    await expect.poll(() => api().text(item.id)).toBe("**Ferry\r\nn**ext");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(body);
  });
});
