import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

for (const mobile of [true, false]) test.describe(mobile ? "touch" : "desktop", () => {
  test.use({ isMobile: mobile, hasTouch: mobile, viewport: { width: mobile ? 320 : 1100, height: 740 } });
  test("format without losing the caret and hand off to document search", async ({page, context}) => {
    await logIn(context);
    const body = "## Saturday\r\n\r\nMeet at the harbour before lunch.\r\n\r\nFerry tickets";
    const {item} = await api().create({title: "Island weekend", body});
    await page.goto(`${base()}/_/items/${item.id}`);
    const line = page.locator(".cm-line").last();
    await expect(line).toHaveText("Ferry tickets");
    // iOS decides whether to zoom when focus starts, not after the keyboard opens.
    await expect(page.locator(".cm-content")).toHaveCSS("font-size", mobile ? "16px" : "15px");
    await line.click();
    const keyboard = page.keyboard;
    await keyboard.press("End");
    const shots = process.env.GUNK_FORMAT_SHOTS;
    const bar = page.getByRole("toolbar", {name:"Markdown"});
    if (mobile) {
      await expect(bar).toBeVisible();
      await expect(page.getByRole("button", {name:"Link document"})).toHaveCount(1);
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "height", { configurable:true, value:340 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await expect.poll(() => bar.evaluate(b => b.getBoundingClientRect().bottom)).toBe(340);
      await expect.poll(() => line.evaluate(l => l.getBoundingClientRect().bottom)).toBeLessThan(292);
      await expect(bar.getByRole("button").last()).toBeInViewport({ratio:1});
      // Standalone WebKit can report a shorter innerHeight without resizing
      // the layout viewport. Model a containing block around the editor too.
      await page.locator(".doc-scroll").evaluate(el => el.style.contain = "layout");
      await page.evaluate(() => {
        Object.defineProperty(window, "innerHeight", { configurable:true, value:236 });
        Object.defineProperty(visualViewport, "height", { configurable:true, value:236 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      const bottom = () => bar.evaluate(b => b.getBoundingClientRect().bottom);
      await expect.poll(bottom).toBe(236);
      await expect.poll(() => line.evaluate(l => l.getBoundingClientRect().bottom)).toBeLessThan(188);
      // Safari pans to the caret without another resize.
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "offsetTop", { configurable:true, value:80 });
        visualViewport!.dispatchEvent(new Event("scroll"));
      });
      await expect.poll(bottom).toBe(316);
      await page.locator(".doc-scroll").evaluate(el => el.style.removeProperty("contain"));
      await page.evaluate(() => {
        Reflect.deleteProperty(window, "innerHeight");
        Reflect.deleteProperty(visualViewport!, "offsetTop");
        Object.defineProperty(visualViewport, "height", { configurable:true, value:340 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await expect.poll(bottom).toBe(340);
      await page.locator(".doc-scroll").evaluate(el => el.scrollTop = 0);
      await keyboard.press("Shift+Home");
      if (shots) await page.screenshot({path:`${shots}/mobile.png`, clip:{x:0,y:0,width:320,height:340}});
      await bar.getByRole("button", {name:"Bold"}).tap();
      await expect.poll(() => api().text(item.id)).toBe(body.replace("Ferry tickets", "**Ferry tickets**"));
      await keyboard.press("ControlOrMeta+z");
      await expect.poll(() => api().text(item.id)).toBe(body);
      await page.evaluate(() => { Reflect.deleteProperty(visualViewport!, "height"); visualViewport!.dispatchEvent(new Event("resize")); });
      await keyboard.press("End");
      await bar.getByRole("button", {name:"Headings"}).tap();
      await page.getByRole("option", {name:/Heading 3/}).tap();
      await expect(line).toHaveText("### Ferry tickets");
      await keyboard.press("ControlOrMeta+z");
      await expect(line).toHaveText("Ferry tickets");
      await keyboard.press("End");
    } else await expect(bar).toBeHidden();
    await keyboard.press("Enter");
    await keyboard.type("/");
    const menu = page.getByRole("listbox", {name:"Markdown commands"});
    await expect(menu).toBeVisible();
    await keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(line).toHaveText("/");
    await keyboard.press("Backspace");
    await keyboard.type("/");
    await expect(menu).toBeVisible();
    if (!mobile && shots) await page.screenshot({path:`${shots}/desktop.png`});
    if (mobile) {
      await expect(bar).toBeHidden();
      await keyboard.type("task");
      await menu.getByRole("option").tap();
    } else {
      await keyboard.press("ArrowDown");
      await keyboard.press("Enter");
    }
    await keyboard.type("Lunch");
    await expect.poll(() => api().text(item.id)).toBe(body + "\n" + (mobile ? "- [ ] " : "## ") + "Lunch");
    await keyboard.press("Enter");
    if (mobile) {
      await expect.poll(() => api().text(item.id)).toBe(body + "\n- [ ] Lunch\n- [ ] ");
      await keyboard.press("Enter"); // Exit the staged task before the slash command.
    }
    await keyboard.type("/link");
    await keyboard.press("Enter");
    await keyboard.type("Harbour gardens");
    await expect(page.getByRole("textbox", {name:"Search documents"})).toHaveValue("Harbour gardens");
    await expect(line).toHaveText("/link");
    await expect(page.getByRole("listbox", {name:"Link document"})).toBeVisible();
    await expect(menu).toBeHidden();
    await keyboard.press("Escape");
    await line.click();
    await keyboard.press("End");
    const content = page.locator(".cm-content");
    await keyboard.press("Enter");
    await keyboard.type("/");
    await expect(menu).toBeVisible();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {text:"海", selectionStart:1, selectionEnd:1});
    await expect(menu).toBeHidden();
    await content.dispatchEvent("keydown", {key:"Enter", isComposing:true, keyCode:229});
    await expect(line).toHaveText("/海");
    await cdp.send("Input.insertText", {text:"海"});
    await cdp.detach();
    await page.getByRole("button", {name:"Source"}).click();
    await line.click();
    await keyboard.press("Home");
    await keyboard.type("/");
    await expect(menu).toBeHidden();
    await expect(bar).toBeHidden();
  });
});

test("formatting guide uses only the spare document margin", async ({ page, context }) => {
  await logIn(context);
  await page.setViewportSize({ width: 1440, height: 800 });
  const { item } = await api().create({ title: "Island weekend", body: "- [x] Book ferry tickets\n- [ ] Pack lunch" });
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.getByRole("checkbox", { name: "Pack lunch" })).toBeVisible();
  const guide = page.getByRole("complementary", { name: "Formatting" });
  await expect(guide).toBeInViewport({ ratio: 1 });
  await expect(guide).toContainText("- [ ] To do");
  await expect(guide.locator("kbd")).toHaveText(["/", "[["]);
  const editor = (await page.locator(".editor").boundingBox())!;
  expect(editor.x + editor.width / 2).toBe(720);
  expect((await guide.boundingBox())!.x).toBeGreaterThan(editor.x + editor.width);
  const shots = process.env.GUNK_FORMAT_SHOTS;
  if (shots) await page.screenshot({ path: `${shots}/guide.png` });
  await page.getByRole("button", { name: "Source" }).click();
  await expect(guide).toBeVisible();
  await expect(guide.locator("kbd")).toHaveCount(0);
  await page.getByRole("button", { name: "Files" }).click();
  await expect(guide).toBeHidden();
  if (shots) await page.screenshot({ path: `${shots}/drawer.png` });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(guide).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(guide).toBeHidden();
});
