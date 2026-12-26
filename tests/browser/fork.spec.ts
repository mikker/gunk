// Fork: from a dashboard card's menu, from ⌘K on an item page, and from the
// button beside "View only". Each opens the new copy, whose stamp links back to
// the original.

import { expect, test } from "@playwright/test";
import { invitePerson } from "../lib/auth";
import { api, base, logIn } from "./env";

test("Fork in a card's menu opens the copy, which links to the original", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  const run = Date.now().toString(36);
  const src = (await api().create({ title: `Recipe ${run}`, body: "Flour, water, salt.", data: { serves: 4 } })).item;
  await api().putFile(src.id, "notes.txt", "keep", "text/plain");

  await logIn(context);
  await page.goto(base() + "/_/");
  await page.getByLabel("Search").fill(run);
  const card = page.locator(".tile", { hasText: `Recipe ${run}` });
  await expect(card).toHaveCount(1);
  await card.hover();
  await card.getByRole("button", { name: `Actions for Recipe ${run}` }).click();
  await page.getByRole("menu", { name: `Actions for Recipe ${run}` }).getByRole("menuitem", { name: "Fork" }).click();

  await expect(page).toHaveURL(/\/_\/items\/[^/]+$/);
  const forkId = new URL(page.url()).pathname.split("/").pop()!;
  expect(forkId).not.toBe(src.id);
  await expect(page.getByLabel("Title")).toHaveValue(`Recipe ${run} (fork)`);
  await expect(page.locator(".doc .cm-content")).toContainText("Flour, water, salt.");
  const back = page.locator(".doc-stamp .forked-from").getByRole("link", { name: `Recipe ${run}` });
  await expect(back).toHaveAttribute("href", `/_/items/${src.id}`);
  const fork = await api().json("GET", `/api/items/${forkId}`);
  expect(fork.item.forkedFrom).toBe(src.id);
  expect(fork.data).toEqual({ serves: 4 });
  expect(fork.files.map((f: { path: string }) => f.path)).toEqual(["notes.txt"]);

  // The link goes back; the original has no "forked from".
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/_/items/${src.id}$`));
  await expect(page.getByLabel("Title")).toHaveValue(`Recipe ${run}`);
  await expect(page.locator(".forked-from")).toHaveCount(0);

  // ⌘K: Fork on the item page.
  await page.locator(".doc .cm-content").click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("fork");
  await page.getByRole("option", { name: /^Fork/ }).click();
  await expect(page).not.toHaveURL(new RegExp(`/_/items/(${src.id}|${forkId})$`));
  await expect(page.getByLabel("Title")).toHaveValue(`Recipe ${run} (fork)`);
  expect(errors).toEqual([]);
});

test("someone who may only view an item forks it from the bar, and may edit the fork", async ({ page, context }) => {
  const run = Date.now().toString(36);
  const src = (await api().create({ title: `Org plan ${run}`, body: "Read, don't touch.", orgAccess: "read" })).item;
  const viewer = await invitePerson(api(), { name: "Viewer" });
  const cookie = /^gunk_session=([^;]+)/.exec(viewer.session.cookie)![1]!;
  await context.addCookies([{ name: "gunk_session", value: cookie, url: base(), httpOnly: true, sameSite: "Lax" }]);

  await page.goto(`${base()}/_/items/${src.id}`);
  await expect(page.getByText("View only")).toBeVisible();
  await page.getByRole("button", { name: "Fork" }).click();
  await expect(page).not.toHaveURL(new RegExp(`/_/items/${src.id}$`));
  await expect(page.getByLabel("Title")).toHaveValue(`Org plan ${run} (fork)`);
  await expect(page.getByText("View only")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Fork" })).toHaveCount(0);
  await expect(page.locator(".forked-from").getByRole("link", { name: `Org plan ${run}` })).toBeVisible();
});
