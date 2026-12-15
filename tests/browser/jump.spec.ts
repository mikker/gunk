import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

test("jump from mobile feed and editor, restore each scroll position and close old sockets", async ({ page, context }) => {
  await logIn(context);
  await page.setViewportSize({ width: 375, height: 700 });
  const prefix = crypto.randomUUID().slice(0, 8);
  const titles = [prefix + " apple", prefix + " pear"];
  for (const title of titles) await api().create({ title, body: (title + "\n\n").repeat(100) });
  let sockets = 0;
  page.on("websocket", ws => {
    sockets++;
    ws.on("close", () => sockets--);
  });
  await page.goto(base() + "/_/");
  const trigger = page.getByRole("button", {name: "Jump to document"});
  const input = page.getByRole("combobox", {name: "Jump to document"});
  await trigger.click();
  await expect(input).toBeFocused();
  await input.fill(titles[0]!);
  await page.getByRole("option", { name: titles[0] }).click();
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText(titles[0]!);
  const scroll = page.locator(".doc-scroll");
  await scroll.evaluate(el => el.scrollTop = 500);
  await page.keyboard.press("Meta+k");
  await expect(input).toBeFocused();
  await input.fill(prefix);
  await expect(page.getByRole("option", {name: titles[1]})).toBeVisible();
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(editor).toContainText(titles[1]!);
  await expect.poll(() => sockets).toBe(2);
  await scroll.evaluate(el => el.scrollTop = 350);
  await page.goBack();
  await expect(editor).toContainText(titles[0]!);
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(500);
  await page.goForward();
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(350);
  await page.locator("a.crumb").click();
  await expect.poll(() => sockets).toBe(0);
});

test("unsynced editor refuses a switch and browser back", async ({page, context}) => {
  await logIn(context);
  const a = await api().create({ title: "Unsent jump" });
  const b = await api().create({ title: "Other jump" });
  await page.routeWebSocket(/\/_yjs/, () => {});
  await page.goto(base() + "/_/");
  await page.locator(`a[href="/_/items/${a.item.id}"]`).first().click();
  const editor = page.locator(".cm-content");
  await editor.focus();
  await page.keyboard.type("unsynced");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", {name:"Jump to document"}).fill(b.item.title);
  await page.getByRole("option", {name:b.item.title}).click();
  await expect(page.getByText(/Wait for your edits/)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(base() + "/_/items/" + a.item.id);
  await expect(editor).toContainText("unsynced");
});

test("Jump warms only the capability and reads fresh metadata on selection", async ({page, context}) => {
  await logIn(context);
  const a = await api().create({ title: "Jump source" });
  const b = await api().create({ title: crypto.randomUUID(), body: "Jump destination" });
  const path = `/api/items/${b.item.id}`;
  let opens = 0, reads = 0, sockets = 0;
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === path + "/open") opens++;
    if (url.pathname === path) reads++;
  });
  page.on("websocket", () => sockets++);
  await page.goto(base() + "/_/items/" + a.item.id);
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect.poll(() => sockets).toBe(2);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", {name: "Jump to document"});
  await input.fill(b.item.title);
  await expect.poll(() => opens).toBe(1);
  expect(reads).toBe(0);
  expect(sockets).toBe(2);
  await input.press("Enter");
  await expect(page.locator(".cm-content")).toContainText("Jump destination");
  expect(reads).toBe(1);
  expect(opens).toBe(1);
});
