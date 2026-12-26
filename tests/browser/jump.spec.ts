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
  const trigger = page.getByRole("button", {name: "Find or run a command"});
  const input = page.getByRole("combobox", {name: "Find or run a command"});
  await trigger.click();
  await expect(input).toBeFocused();
  await input.fill(titles[0]!);
  await page.getByRole("option", { name: titles[0], exact: true }).click();
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText(titles[0]!);
  const scroll = page.locator(".doc-scroll");
  await scroll.evaluate(el => el.scrollTop = 500);
  await page.keyboard.press("Meta+k");
  await expect(input).toBeFocused();
  await input.fill(prefix);
  await expect(page.getByRole("option", {name: titles[1], exact: true})).toBeVisible();
  // The other document is the first row (this one isn't listed; the agent's "Ask: …" may follow).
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
  await page.getByRole("combobox", {name:"Find or run a command"}).fill(b.item.title);
  await page.getByRole("option", {name:b.item.title, exact: true}).click();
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
  const input = page.getByRole("combobox", {name: "Find or run a command"});
  await input.fill(b.item.title);
  await expect.poll(() => opens).toBe(1);
  expect(reads).toBe(0);
  expect(sockets).toBe(2);
  // A refreshed result list can temporarily displace the warmed hit.
  await input.fill(crypto.randomUUID());
  // No document (at most the agent's "Ask: …").
  await expect(page.getByRole("option").filter({ hasNotText: "Ask:" })).toHaveCount(0);
  await input.fill(b.item.title);
  await expect(page.getByRole("option", { name: b.item.title, exact: true })).toBeVisible();
  await input.press("Enter");
  await expect(page.locator(".cm-content")).toContainText("Jump destination");
  expect(reads).toBe(1);
  expect(opens).toBe(1);
});

test("phone toolbar keeps six peers and app actions in view", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({
    title: "Orchard field guide and planting calendar",
    body: "# Spring notes\n\nThe pear trees are in bloom.\n\n- Check the irrigation\n- Mark the new rows",
  });
  await api().putFile(item.id, "index.html", "<title>Orchard</title>", "text/html");
  await page.goto(`${base()}/_/items/${item.id}`);
  const app = page.getByRole("link", { name: "Open app" });
  await app.evaluate((link) => {
    const url = new URL("_ws?subscribe=presence", link.getAttribute("href")!);
    url.protocol = "ws:";
    for (let i = 0; i < 5; i++) {
      const ws = new WebSocket(url);
      ws.onopen = () => ws.send(JSON.stringify({ type: "presence", state: { name: `Guest ${i}` } }));
      ws.onmessage = () => {}; // Keep the peer connected for this page's lifetime.
    }
  });
  await expect(page.locator(".peers")).toHaveAttribute("aria-label", "6 here");
  await expect(page.locator(".avatar.more")).toBeVisible();
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 600 });
    await expect(page.locator(".peer-count")).toHaveText("6");
    await expect(page.locator(".peer-count")).toBeVisible();
    const bar = page.locator(".item-bar");
    expect(await bar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(app).toBeInViewport({ ratio: 1 });
    const shots = process.env.GUNK_E2E_SHOTS;
    if (shots) await page.screenshot({ path: `${shots}/toolbar-${width}.png` });
    await page.getByRole("button", { name: "More actions" }).click();
    // And the agent's while it's on for you (agent-keys.spec.ts may set a key meanwhile).
    await expect(page.getByRole("menuitem").filter({ hasNotText: /^Agent$/ })).toHaveText(["Files (1)", "History", "Comments", "Show preview"]);
    if (shots) await page.screenshot({ path: `${shots}/toolbar-menu-${width}.png` });
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Files (1)" }).click();
  await expect(page.locator(".drawer")).toContainText("index.html");
});

test("Back reloads just the dashboard pages visited and restores scroll", async ({ page, context }) => {
  await logIn(context);
  await page.setViewportSize({ width: 375, height: 600 });
  const prefix = crypto.randomUUID().slice(0, 8);
  for (let i = 0; i < 12; i++) await api().create({ title: `${prefix} note ${i}`, body: "Field notes" });
  // Exercise real cursors with smaller pages.
  const requests: boolean[] = [];
  await page.route("**/api/items?*", route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("q") !== prefix) return route.continue();
    requests.push(url.searchParams.has("cursor"));
    url.searchParams.set("limit", "5");
    return route.continue({ url: url.href });
  });
  await page.goto(base() + "/_/");
  await page.getByRole("searchbox").fill(prefix);
  const cards = page.locator(".tile-link").filter({ hasText: prefix });
  await expect.poll(() => requests.length).toBe(1);
  await expect(cards).toHaveCount(5);
  expect(requests).toEqual([false]);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(cards).toHaveCount(10);
  await cards.last().scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => scrollY);
  expect(y).toBeGreaterThan(0);
  await cards.last().click();
  await expect(page.locator(".cm-content")).toContainText("Field notes");
  await api().create({ title: `${prefix} new note`, body: "Field notes" });
  await page.goBack();
  await expect(cards.first()).toContainText("new note");
  await expect(cards).toHaveCount(10);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
  expect(requests).toEqual([false, true, false, true]);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(cards).toHaveCount(13);
});
