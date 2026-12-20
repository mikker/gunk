// A smoke test of the trusted web UI at /_/: log in through the form, create a
// note, type its title and body, and see both arrive through the REST API.

import { expect, test, type Page } from "@playwright/test";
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
  // Route the real requests deterministically, before a service worker can claim the page.
  test.use({ serviceWorkers: "block", hasTouch: true, viewport: { width: 390, height: 844 } });

  async function holdPost(page: Page, url: string) {
    let release!: (abort?: boolean) => void;
    const pending = new Promise<boolean | undefined>((resolve) => { release = resolve; });
    await page.route(url, async (route) => {
      if (route.request().method() === "POST" && await pending) return route.abort();
      await route.continue();
    });
    return release;
  }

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
    const release = await holdPost(page, "**/api/items");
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
    const release = await holdPost(page, "**/api/items");
    await page.getByRole("button", { name: "New note" }).first().tap();
    await page.keyboard.type("Early title");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Early body");
    release();
    await expect(page.locator(".cm-content")).toBeFocused();
    const id = new URL(page.url()).pathname.split("/").pop()!;
    await expect.poll(() => api().text(id)).toBe("Early body");
    await expect.poll(async () => (await api().json<{ item: { title: string } }>("GET", `/api/items/${id}`)).item.title)
      .toBe("Early title");
  });

  test("blur during creation keeps the body without refocusing the editor", async ({ page, context }) => {
    await logIn(context);
    await page.goto(base() + "/_/");
    const release = await holdPost(page, "**/api/items");
    await page.getByRole("button", { name: "New note" }).first().tap();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Before blur");
    await page.getByLabel("Body", { exact: true }).blur();
    release();
    const editor = page.locator(".cm-content");
    await expect(editor).toHaveText("Before blur");
    await expect(editor).not.toBeFocused();
    const id = new URL(page.url()).pathname.split("/").pop()!;
    await expect.poll(() => api().text(id)).toBe("Before blur");
  });

  test("Back waits for a blurred body to reach the editor", async ({ page, context }) => {
    await logIn(context);
    await page.goto(base() + "/_/");
    const release = await holdPost(page, "**/api/items/*/open");
    await page.getByRole("button", { name: "New note" }).first().tap();
    await expect(page.locator("textarea.doc-title")).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Still here");
    await page.getByLabel("Body", { exact: true }).blur();
    const url = page.url();
    await page.evaluate(() => history.back());
    await expect(page.getByText("Wait for your edits to sync before leaving.")).toBeVisible();
    await expect(page).toHaveURL(url);
    release();
    const id = new URL(url).pathname.split("/").pop()!;
    await expect.poll(() => api().text(id)).toBe("Still here");
    await expect(page.locator(".cm-content")).not.toBeFocused();
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base() + "/_/");
  });

  test("session failure leaves the buffered body available to copy", async ({ page, context }) => {
    await logIn(context);
    await page.goto(base() + "/_/");
    const release = await holdPost(page, "**/api/items/*/open");
    await page.getByRole("button", { name: "New note" }).first().tap();
    await expect(page.locator("textarea.doc-title")).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Remember the blue notebook");
    release(true);
    await expect(page.getByLabel("Unsaved text")).toHaveValue("Remember the blue notebook");
    const dir = process.env.GUNK_E2E_SHOTS;
    if (dir) await page.screenshot({ path: `${dir}/note-recovery.png` });
    await page.getByRole("button", { name: "Copy text" }).click();
    await expect(page.getByText("Copied", { exact: true })).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base() + "/_/");
  });

  test("Back on the dashboard protects early typing even if creation fails", async ({ page, context }) => {
    await logIn(context);
    const { item } = await api().create({ title: "Previous note" });
    await page.goto(`${base()}/_/items/${item.id}`);
    await page.getByRole("link", { name: "Gunk" }).click();
    const release = await holdPost(page, "**/api/items");
    await page.getByRole("button", { name: "New note" }).first().tap();
    await page.keyboard.type("Early draft");
    await page.evaluate(() => history.back());
    await expect(page.getByText("Wait for your edits to sync before leaving.")).toBeVisible();
    await expect(page).toHaveURL(base() + "/_/");
    release(true);
    await expect(page.getByLabel("Unsaved text")).toHaveValue("Early draft");
    await page.getByRole("button", { name: "Discard" }).click();
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(`${base()}/_/items/${item.id}`);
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
