// The dashboard's list view (packages/web/src/pages/Dashboard.tsx, Row): one row
// per item, no previews; the choice is remembered per browser; a row's menu is the
// card's, and its title opens the item (or, for an app, the app).

import { expect, test } from "@playwright/test";
import { api, base, fromPreview, logIn } from "./env";

const meta = async (id: string) => (await api().json("GET", `/api/items/${id}?body=0&data=0`)).item;

test("the list view: switch, rows, remembered, a row's menu, open by keyboard", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !fromPreview(m) && errors.push(m.text()));

  const run = crypto.randomUUID().slice(0, 8);
  const note = (await api().create({ title: `List note ${run}`, body: "# Heading\n\nFirst *line* of it.", tags: ["listy"] })).item;
  const app = (await api().create({ title: `List app ${run}` })).item;
  await api().putFile(app.id, "index.html", "<!doctype html><title>A</title><h1 id=hi>Hi</h1>", "text/html");

  await logIn(context);
  await page.goto(base() + "/_/");
  await page.getByLabel("Search").fill(run);
  // Grid by default.
  await expect(page.locator(".card")).toHaveCount(2);
  const layout = page.getByRole("radiogroup", { name: "Layout" });
  await expect(layout.getByRole("radio", { name: "Grid" })).toHaveAttribute("aria-checked", "true");

  await layout.getByRole("radio", { name: "List" }).click();
  const rows = page.locator(".lines > li");
  await expect(rows).toHaveCount(2);
  await expect(page.locator(".card")).toHaveCount(0);
  await expect(page.locator(".lines iframe")).toHaveCount(0);
  const noteRow = rows.filter({ hasText: note.title });
  const appRow = rows.filter({ hasText: app.title });
  await expect(noteRow.locator(".line-sub")).toHaveText("Heading · First line of it.");
  await expect(noteRow.locator(".line-tags")).toHaveText("#listy");
  await expect(appRow.locator(".line-sub")).toHaveText("App · 1 file");

  // Remembered across a reload.
  await page.reload();
  await page.getByLabel("Search").fill(run);
  await expect(rows).toHaveCount(2);
  await expect(layout.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "true");

  // The row's menu runs the card's actions.
  await noteRow.getByRole("button", { name: `Actions for ${note.title}` }).click();
  await page.getByRole("menu", { name: `Actions for ${note.title}` }).getByRole("menuitem", { name: "Pin" }).click();
  await expect(noteRow.getByTitle("Pinned")).toBeVisible();
  await expect.poll(async () => (await meta(note.id)).pinned).toBe(true);

  // An app's title opens the app, in a new tab.
  const [tab] = await Promise.all([context.waitForEvent("page"), appRow.getByRole("button", { name: app.title, exact: true }).click()]);
  await tab.waitForURL(/\/c\/[^/]+\/$/);
  await expect(tab.locator("#hi")).toHaveText("Hi");
  await tab.close();

  // Tab reaches a row's title; Enter opens it.
  const link = noteRow.getByRole("link", { name: note.title, exact: true });
  await expect(link).toHaveAttribute("href", `/_/items/${note.id}`);
  await page.getByLabel("Search").focus();
  for (let i = 0; i < 30 && !(await link.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/_/items/${note.id}$`));
  expect(errors).toEqual([]);
});

test("⌘K switches the layout", async ({ page, context }) => {
  await logIn(context);
  await api().create({ title: `Layout ${crypto.randomUUID().slice(0, 8)}` });
  await page.goto(base() + "/_/");
  await expect(page.locator(".card").first()).toBeVisible();
  const input = page.getByRole("combobox", { name: "Find or run a command" });
  const options = page.getByRole("listbox", { name: "Results" }).getByRole("option");

  await page.keyboard.press("Control+k");
  await input.fill("> list");
  await expect(options.first()).toHaveText("Show as list");
  await input.press("Enter");
  await expect(page.locator(".lines > li").first()).toBeVisible();

  await page.keyboard.press("Control+k");
  await input.fill("> grid");
  await expect(options.first()).toHaveText("Show as grid");
  await input.press("Enter");
  await expect(page.locator(".card").first()).toBeVisible();
  await expect(page.locator(".lines")).toHaveCount(0);
});
