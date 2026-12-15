import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

for (const mobile of [true, false]) test.describe(mobile ? "touch" : "desktop", () => {
  test.use({ isMobile: mobile, hasTouch: mobile, viewport: { width: mobile ? 320 : 1100, height: 740 } });
  for (const mode of ["preview", "embed", "app"]) test(`insert ${mode} and undo`, async ({page, context}) => {
    await logIn(context);
    const body = "Saturday\n\nFerry tickets";
    const {item} = await api().create({title:"Island weekend", body});
    const query = `Harbour ${item.id.slice(18, 26)}`;
    const {item: target} = await api().create({title:`${query} timetable`});
    if (mode === "app") {
      await api().putFile(target.id, "index.html", "<p>Timetable</p>", "text/html");
      await api().create({title:query});
    }
    await page.goto(`${base()}/_/items/${item.id}`);
    const line = page.locator(".cm-line").last();
    await expect(line).toHaveText("Ferry tickets");
    await line.click();
    const k = page.keyboard;
    await k.press("End");
    const search = page.getByRole("textbox", {name:"Search documents"});
    const button = page.getByRole("group", {name:"Insert as"}).getByRole("button", {name:mode});
    if (mobile) {
      await k.press("Shift+Home");
      const link = page.getByRole("button", {name:"Link document"});
      await link.tap();
      await button.tap();
      await k.press("Escape");
      await expect(search).toBeHidden();
      await link.tap();
      await search.fill(query);
      await button.tap();
    } else {
      await k.press("Enter");
      await k.type(`/${mode}`);
      await k.press("Enter");
      await k.type(query);
    }
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue(query);
    const result = page.getByRole("option", {name:target.title, exact:true});
    await expect(result).toBeVisible();
    if (mode === "app") {
      await expect(page.getByRole("option")).toHaveCount(1);
      await search.fill(query + " nothing");
      await expect(page.getByText("No apps found")).toBeVisible();
      await search.fill(query);
      await expect(result).toBeVisible();
    }
    await expect(button).toBeInViewport({ratio:1});
    const shots = process.env.GUNK_FORMAT_SHOTS;
    if (shots && mode === "app") await page.screenshot({path:`${shots}/app-${mobile ? "mobile" : "desktop"}.png`});
    await search.dispatchEvent("keydown", {key:"Enter", isComposing:true, keyCode:229});
    await expect(search).toBeVisible();
    if (mobile) await result.tap();
    else await k.press("Enter");
    const insert = `![${mobile ? "Ferry tickets" : target.title}](gunk:${target.id}#${mode})`;
    await expect.poll(() => api().text(item.id)).toBe(mobile ? body.replace("Ferry tickets", insert) : `${body}\n${insert}`);
    await k.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(mobile ? body : `${body}\n/${mode}`);
  });
});
