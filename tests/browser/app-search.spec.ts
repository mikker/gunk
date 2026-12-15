import { expect, test, type Locator } from "@playwright/test";
import { invitePerson } from "../lib/auth";
import { api, base } from "./env";

for (const touch of [true, false]) test.describe(touch ? "touch" : "desktop", () => {
  test.use({ isMobile: touch, hasTouch: touch, viewport: { width: touch ? 390 : 1140, height: 844 } });
  test("/app finds and runs an app behind 55 newer notes", async ({ page, context }) => {
    // The empty picker shows only eight apps. Parallel specs share the owner catalog.
    const { api: a, session } = await invitePerson(api(), { name: "Atlas" });
    await context.addCookies([{
      name: "gunk_session", value: session.cookie.slice("gunk_session=".length),
      url: base(), httpOnly: true, sameSite: "Lax",
    }]);
    const title = `Atlas crowded ${touch ? "East" : "West"}`;
    const prefix = title.slice(0, -2);
    const { item: app } = await a.create({ title });
    await a.putFile(app.id, "index.html", "<label><input type=checkbox>Tickets booked</label>", "text/html");
    for (let i = 0; i < 55; i++) await a.create({ title: `${title} notes ${i}` });
    const { item } = await a.create({ title: "Travel plans", body: "Friday\n\nDeparture" });
    const list = `${base()}/api/items?q=${encodeURIComponent(title)}`;
    expect((await context.request.get(`${list}&hasIndexHtml=1`)).status()).toBe(400);
    // With an exact title the app would rank first unless explicitly excluded.
    const notes = await context.request.get(`${list}&hasIndexHtml=false&limit=1`);
    expect((await notes.json()).items[0].title).toContain(`${title} notes`);

    const hit = (locator: Locator) => touch ? locator.tap() : locator.click();
    const shots = process.env.GUNK_FORMAT_SHOTS;
    const capture = async (stage: string) => {
      if (shots) await page.screenshot({ path: `${shots}/crowded-${touch ? "touch" : "desktop"}-${stage}.png` });
    };
    await page.goto(`${base()}/_/items/${item.id}`);
    const line = page.locator(".cm-line").last();
    await expect(line).toHaveText("Departure");
    await hit(line);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/app");
    const appResults = (query: string) => page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/items" && (url.searchParams.get("q") ?? "") === query &&
        url.searchParams.get("hasIndexHtml") === "true";
    });
    const empty = appResults("");
    if (touch) await page.getByRole("option").first().tap();
    else await page.keyboard.press("Enter");
    const search = page.getByRole("textbox", { name: "Search documents" });
    const option = page.getByRole("option", { name: title, exact: true });
    await expect(search).toHaveValue("");
    expect((await (await empty).json()).items).toMatchObject([{ id: app.id }]);
    await expect(option).toBeVisible();
    await capture("empty");
    const filtered = appResults(prefix);
    await search.fill(prefix);
    expect((await (await filtered).json()).items).toMatchObject([{ id: app.id }]);
    await expect(option).toBeVisible();
    await capture("prefix");

    // Same query, different mode: regular searches still get the mixed catalog.
    const modes = page.getByRole("group", { name: "Insert as" });
    const ordinary = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/items" && url.searchParams.get("q") === prefix && !url.searchParams.has("hasIndexHtml");
    });
    await hit(modes.getByRole("button", { name: "Link" }));
    expect((await (await ordinary).json()).items).toHaveLength(50);
    await expect(page.getByRole("option", { name: `${title} notes` }).first()).toBeVisible();
    await expect(option).toBeHidden();
    await hit(modes.getByRole("button", { name: "App" }));
    await hit(option);
    await hit(page.getByText("Run app"));
    const tickets = page.frameLocator(".md-app iframe").getByRole("checkbox", { name: "Tickets booked" });
    await hit(tickets);
    await expect(tickets).toBeChecked();
    await capture("running");
  });
});
