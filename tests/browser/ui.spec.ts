// A smoke test of the trusted web UI at /_/: log in through the form, create a
// note, type its title and body, and see both arrive through the REST API.

import { expect, test } from "@playwright/test";
import { SECRETS } from "../lib/server";
import { api, base, fromPreview, logIn } from "./env";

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

test.describe("New note on touch screens", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("focuses inside the tap and keeps early typing through navigation", async ({ page, context }) => {
    await logIn(context);
    await page.goto(base() + "/_/");
    const button = page.getByRole("button", { name: "New note" }).first();
    // A bubbling listener sees focus before even a resolved promise could resume.
    await button.evaluate((el) => {
      el.addEventListener("click", () => {
        el.dataset.tapFocus = document.activeElement?.tagName;
      });
    });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/items", async (route) => {
      if (route.request().method() === "POST") await pending;
      await route.continue();
    });
    await button.tap();
    await expect(button).toHaveAttribute("data-tap-focus", "TEXTAREA");
    await page.keyboard.type("Early text");
    await page.keyboard.press("ArrowLeft");
    release();
    const title = page.locator("textarea.doc-title");
    await expect(title).toBeFocused();
    await page.keyboard.type("!");
    await expect(title).toHaveValue("Early tex!t");
    await expect(page.getByLabel("Title")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.locator(".cm-content")).toBeFocused();
    const id = new URL(page.url()).pathname.split("/").pop()!;
    await expect.poll(async () => (await api().json<{ item: { title: string } }>("GET", `/api/items/${id}`)).item.title)
      .toBe("Early tex!t");
  });

  test("Enter before creation finishes separates the title and body", async ({ page, context }) => {
    await logIn(context);
    await page.goto(base() + "/_/");
    await page.route("**/api/items", async (route) => {
      if (route.request().method() === "POST") {
        await page.keyboard.type("Early title");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Early body");
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "New note" }).first().tap();
    await expect(page.locator(".cm-content")).toBeFocused();
    const id = new URL(page.url()).pathname.split("/").pop()!;
    await expect.poll(() => api().text(id)).toBe("Early body");
    await expect.poll(async () => (await api().json<{ item: { title: string } }>("GET", `/api/items/${id}`)).item.title)
      .toBe("Early title");
  });

  test("failed creation drops focus and allows a clean retry", async ({ page, context }) => {
    await logIn(context);
    await page.goto(base() + "/_/");
    const button = page.getByRole("button", { name: "New note" }).first();
    await page.route("**/api/items", (route) => route.abort(), { times: 1 });
    await button.tap();
    await expect(button).toBeEnabled();
    await expect(page.getByLabel("Title", { exact: true })).toHaveCount(0);
    await button.tap();
    await expect(page.locator("textarea.doc-title")).toBeFocused();
    await page.keyboard.type("Retry");
    await expect(page.getByLabel("Title")).toHaveValue("Retry");
  });
});
