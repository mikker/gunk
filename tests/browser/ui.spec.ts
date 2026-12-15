// A smoke test of the trusted web UI at /_/: log in through the form, create a
// note, type its title and body, and see both arrive through the REST API.

import { expect, test } from "@playwright/test";
import { SECRETS } from "../lib/server";
import { api, base, fromPreview } from "./env";

test("log in, create a note, type, and the text reaches the API", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !fromPreview(m)) errors.push(m.text());
  });

  await page.goto(base() + "/_/");
  await expect(page).toHaveURL(/\/_\/login/);
  await expect(page.getByRole("button", { name: "Owner password" })).toBeVisible();
  await page.getByLabel("Password").fill(SECRETS.OWNER_PASSWORD);
  await page.getByRole("button", { name: /log in|sign in/i }).click();

  await page.getByRole("button", { name: "New note" }).first().click();
  await expect(page).toHaveURL(/\/_\/items\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // A new note opens with its title selected: type over it, and Enter moves on to the body.
  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await expect(page.getByLabel("Title")).toBeFocused();
  await page.keyboard.type("Typed title");
  await page.keyboard.press("Enter");
  const typed = `Typed in the browser ${Date.now()}`;
  await page.keyboard.type(typed);

  await expect.poll(() => api().text(id), { timeout: 10_000 }).toContain(typed);
  await expect
    .poll(async () => (await api().json<{ item: { title: string } }>("GET", `/api/items/${id}?body=0&data=0`)).item.title)
    .toBe("Typed title");
  // Escape puts the title back rather than saving the edit.
  const title = page.getByLabel("Title");
  await title.click();
  await page.keyboard.type(" (draft)");
  await page.keyboard.press("Escape");
  await expect(title).toHaveValue("Typed title");
  await expect(title).not.toBeFocused();
  await page.waitForTimeout(300);
  expect((await api().json<{ item: { title: string } }>("GET", `/api/items/${id}?body=0&data=0`)).item.title).toBe("Typed title");
  // and the other way: a REST patch shows up in the editor
  await api().json("POST", `/api/items/${id}/text/patch`, { oldText: "Typed in", newText: "Typed into" });
  await expect(editor).toContainText("Typed into the browser");

  // Clicking the empty area below the editor focuses it at the end of the body.
  await title.click();
  await expect(title).toBeFocused();
  const scrollBox = await page.locator(".doc-scroll").boundingBox();
  const editorBox = await page.locator(".editor").boundingBox();
  expect(scrollBox && editorBox).toBeTruthy();
  await page.mouse.click(scrollBox!.x + scrollBox!.width / 2, Math.min(scrollBox!.y + scrollBox!.height - 40, editorBox!.y + editorBox!.height + 160));
  await expect(editor).toBeFocused();
  await page.keyboard.type("!");
  await expect(editor).toContainText(`${typed.replace("Typed in", "Typed into")}!`);

  expect(errors).toEqual([]);
});
