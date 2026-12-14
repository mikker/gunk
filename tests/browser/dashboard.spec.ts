// The dashboard's cards: an app's card frames the app live (sandboxed, inert)
// and opens it on click; its item page stays a click away, in the menu and
// beside it. A note's card shows its text and opens the item page. Below the
// preview: the title, then one line of metadata, and no tags.

import { expect, test } from "@playwright/test";
import { api, base, fromPreview, logIn } from "./env";

const APP = `<!doctype html><title>App</title><body><h1 id="hello">Hello from the app</h1><script>document.body.dataset.ran = "1"</script></body>`;

test("an app card previews the app, opens it on click, and its menu reaches the item page", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !fromPreview(m) && errors.push(m.text()));

  const run = Date.now().toString(36);
  const app = (await api().create({ title: `Preview app ${run}` })).item;
  await api().putFile(app.id, "index.html", APP, "text/html");
  const note = (await api().create({ title: `Preview note ${run}`, body: "Just some *text*.", tags: ["design"] })).item;

  await logIn(context);
  await page.goto(base() + "/_/");
  await page.getByLabel("Search").fill(run);
  // Wait for the debounced search before measuring a card in the feed.
  await expect(page.locator(".card")).toHaveCount(2);
  const appCard = page.locator(".card", { hasText: `Preview app ${run}` });
  const noteCard = page.locator(".card", { hasText: `Preview note ${run}` });
  await expect(appCard).toBeVisible();
  await expect(noteCard).toBeVisible();

  // The preview: the app, framed with only allow-scripts, through a capability, and fully loaded.
  const frame = appCard.locator(".app-preview iframe");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame).toHaveAttribute("src", /\/c\/[^/]+\/$/);
  await expect(frame).toHaveAttribute("tabindex", "-1");
  await expect(appCard.locator(".app-preview")).toHaveClass(/is-ready/);
  await expect(appCard.frameLocator("iframe").locator("#hello")).toHaveText("Hello from the app");
  await expect(appCard.frameLocator("iframe").locator("body[data-ran='1']")).toHaveCount(1);
  // A note keeps its text preview and its link.
  await expect(noteCard.locator("iframe")).toHaveCount(0);
  await expect(noteCard.locator(".excerpt")).toContainText("Just some text.");
  await expect(noteCard.getByRole("link", { name: `Preview note ${run}` })).toHaveAttribute("href", `/_/items/${note.id}`);
  await expect(noteCard.locator(".card-meta")).toContainText("Updated");
  await expect(noteCard).not.toContainText("#design");

  // Clicking the card (anywhere, the preview too) opens the app in a new tab.
  await appCard.locator(".app-preview").scrollIntoViewIfNeeded();
  const box = (await appCard.locator(".app-preview").boundingBox())!;
  const [tab] = await Promise.all([context.waitForEvent("page"), page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)]);
  await tab.waitForURL(/\/c\/[^/]+\/$/);
  await expect(tab.locator("#hello")).toHaveText("Hello from the app");
  await tab.close();
  await expect(page).toHaveURL(/\/_\/$/);

  // The item page: from the menu, and from the button beside it.
  await appCard.hover();
  await expect(appCard.getByRole("link", { name: `Details & files for Preview app ${run}` })).toHaveAttribute("href", `/_/items/${app.id}`);
  await appCard.getByRole("button", { name: `Actions for Preview app ${run}` }).click();
  // The menu is portaled to <body>, outside the card.
  const items = page.getByRole("menu", { name: `Actions for Preview app ${run}` }).getByRole("menuitem");
  await expect(items.first()).toHaveText("Details & files");
  await items.first().click();
  await expect(page).toHaveURL(new RegExp(`/_/items/${app.id}$`));
  expect(errors).toEqual([]);
});
