// Comments on selected text: select → comment → live on a second page → reply →
// resolve; ⌘⌥M; phone width. GUNK_COMMENT_SHOTS=<dir> saves screenshots.

import { expect, type Page, test } from "@playwright/test";
import { invitePerson } from "../lib/auth";
import { api, base, logIn } from "./env";

const shots = process.env.GUNK_COMMENT_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

/** Selects `text` in the body (its first occurrence) the way a reader would: with the keyboard. */
async function select(page: Page, text: string) {
  const content = page.locator(".cm-content");
  await content.click();
  const doc = (await content.locator(".cm-line").allTextContents()).join("\n");
  const at = doc.indexOf(text);
  expect(at).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < at; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < text.length; i++) await page.keyboard.press("Shift+ArrowRight");
}

/** Page errors, console errors and CSP violations (the trusted CSP allows no inline styles). */
async function watch(page: Page): Promise<() => Promise<string[]>> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { __csp: string[] }).__csp = []);
    document.addEventListener("securitypolicyviolation", (e) => seen.push(`${e.violatedDirective} ${e.sample}`));
  });
  return async () => [...errors, ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp))];
}

const BODY = "The quick brown fox jumps over the lazy dog.\n\nWe ship on Friday, after the review.";

test.describe("desktop", () => {
  test.use({ viewport: { width: 1180, height: 720 } });

  test("select, comment, see it live elsewhere, reply, resolve", async ({ page, browser, context }) => {
    await logIn(context);
    const { item } = await api().create({ title: "Launch plan", body: BODY });
    const other = await browser.newContext({ viewport: { width: 1180, height: 720 } });
    await logIn(other);
    const second = await other.newPage();
    const problems = await watch(page);
    await Promise.all([page.goto(`${base()}/_/items/${item.id}`), second.goto(`${base()}/_/items/${item.id}`)]);
    await expect(page.locator(".cm-content")).toContainText("lazy dog");

    await select(page, "brown fox");
    const chip = page.locator(".comment-chip").getByRole("button", { name: "Comment" });
    await expect(chip).toBeVisible();
    await shot(page, "1-select");
    await chip.click();
    const composer = page.locator(".comment-composer");
    await expect(composer.getByRole("textbox", { name: "Comment" })).toBeFocused();
    await page.keyboard.type("Which fox? The quick one?");
    await shot(page, "2-composer");
    await page.keyboard.press("Enter");

    const drawer = page.getByRole("complementary", { name: "Comments" });
    await expect(drawer.locator(".comment-thread")).toHaveCount(1);
    await expect(drawer.locator(".comment-quote")).toHaveText("brown fox");
    await expect(page.locator(".cm-comment")).toHaveText("brown fox");
    await expect.poll(async () => (await api().json("GET", `/api/items/${item.id}/comments`)).threads.length).toBe(1);

    // Live on the other page: the highlight, and the thread in its list.
    await expect(second.locator(".cm-comment")).toHaveText("brown fox");
    await second.getByRole("button", { name: "Comments (1)" }).click();
    const list = second.getByRole("complementary", { name: "Comments" });
    await expect(list.locator(".comment-text")).toHaveText(["Which fox? The quick one?"]);
    await list.getByRole("button", { name: "Reply" }).click();
    await second.keyboard.type("Yes, the quick one.");
    await second.keyboard.press("Enter");
    await expect(drawer.locator(".comment-text")).toHaveText(["Which fox? The quick one?", "Yes, the quick one."]);

    // An agent comments too, by quote; it shows with its harness.
    await api().fetch(`/api/items/${item.id}/comments`, {
      method: "POST",
      headers: { "Gunk-Harness": "claude" },
      body: JSON.stringify({ quote: "on Friday", text: "Friday the 14th, to be clear." }),
    });
    await expect(drawer.locator(".comment-thread")).toHaveCount(2);
    await expect(drawer.locator(".comment-thread").last()).toContainText("via claude");
    // Edits before the text move the highlight with it.
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("Note: ");
    await expect(second.locator(".cm-comment").first()).toHaveText("brown fox");
    await shot(page, "3-threads");
    await shot(second, "4-reply");

    // A click on highlighted text opens its thread.
    await second.locator(".cm-comment", { hasText: "on Friday" }).click();
    await expect(list.locator(".comment-thread.is-active")).toContainText("Friday the 14th");

    // Resolve: it folds away everywhere, and its highlight goes.
    await drawer.locator(".comment-thread").first().getByRole("button", { name: "Resolve" }).click();
    await expect(list.locator(".comments-resolved summary")).toHaveText("Resolved (1)");
    await expect(second.locator(".cm-comment")).toHaveCount(1);
    await expect(second.getByRole("button", { name: "Comments (1)" })).toBeVisible();
    await list.locator(".comments-resolved summary").click();
    await shot(second, "5-resolved");

    // ⌘⌥M comments on the selection.
    await select(page, "lazy dog");
    await page.keyboard.press("ControlOrMeta+Alt+m");
    await expect(composer.getByRole("textbox", { name: "Comment" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(composer).toBeHidden();

    // Dark.
    await page.emulateMedia({ colorScheme: "dark" });
    await select(page, "jumps");
    await expect(chip).toBeVisible();
    await shot(page, "6-dark");
    expect(await problems()).toEqual([]);
    await other.close();
  });
});

test("the comment stays on the selected text when others edit while it's typed", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({ title: "Busy doc", body: BODY });
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".cm-content")).toContainText("lazy dog");
  await select(page, "brown fox");
  await page.locator(".comment-chip").getByRole("button", { name: "Comment" }).click();
  await page.keyboard.type("Which fox?");
  // Someone else types before the selection while the comment is being written.
  await api().json("POST", `/api/items/${item.id}/text/patch`, { oldText: "The quick", newText: "Note: the very quick" });
  await expect(page.locator(".cm-content")).toContainText("Note: the very quick");
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-comment")).toHaveText("brown fox");
  await expect
    .poll(async () => (await api().json("GET", `/api/items/${item.id}/comments`)).threads.map((t: { quote: string }) => t.quote))
    .toEqual(["brown fox"]);
});

test("a member with view access comments, and resolves only their own", async ({ page, context }) => {
  await logIn(context);
  const vera = await invitePerson(api(), { name: "Vera" });
  const { item } = await api().create({ title: "For review", body: BODY, orgAccess: "read" });
  await api().fetch(`/api/items/${item.id}/comments`, { method: "POST", body: JSON.stringify({ quote: "lazy dog", text: "Owner's note" }) });
  await context.clearCookies();
  const [name, value] = vera.session.cookie.split(";")[0]!.split("=") as [string, string];
  await context.addCookies([{ name, value, url: base(), httpOnly: true, sameSite: "Lax" }]);
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.getByText("View only")).toBeVisible();
  await page.locator(".cm-line", { hasText: "quick" }).getByText("brown").first().dblclick();
  const chip = page.locator(".comment-chip").getByRole("button", { name: "Comment" });
  await expect(chip).toBeVisible();
  await chip.click();
  await page.keyboard.type("Is brown right?");
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("complementary", { name: "Comments" });
  const mine = drawer.locator(".comment-thread", { hasText: "Is brown right?" });
  await expect(mine.getByRole("button", { name: "Resolve" })).toBeVisible();
  await expect(drawer.locator(".comment-thread", { hasText: "Owner's note" }).getByRole("button", { name: "Resolve" })).toHaveCount(0);
  await expect.poll(async () => (await api().json("GET", `/api/items/${item.id}/comments`)).threads.length).toBe(2);
});

test("keys pressed right after Comment or Reply land in the field, however late the next frame", async ({ page, context }) => {
  // A loaded CI runner paints late: the fields must not wait for a frame to take focus.
  await context.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => window.setTimeout(() => raf(cb), 500);
    window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  });
  await logIn(context);
  const { item } = await api().create({ title: "Slow frames", body: BODY });
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".cm-content")).toContainText("lazy dog");
  await select(page, "brown fox");
  await page.locator(".comment-chip").getByRole("button", { name: "Comment" }).click();
  await page.keyboard.type("Which fox?");
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("complementary", { name: "Comments" });
  await expect(drawer.locator(".comment-text")).toHaveText(["Which fox?"]);
  await drawer.getByRole("button", { name: "Reply" }).click();
  await page.keyboard.type("The quick one.");
  await page.keyboard.press("Enter");
  await expect(drawer.locator(".comment-text")).toHaveText(["Which fox?", "The quick one."]);
  await expect(page.locator(".cm-content")).not.toContainText("Which");
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });

  test("comment from a phone", async ({ page, context }) => {
    await logIn(context);
    const { item } = await api().create({ title: "On the go", body: BODY });
    await page.goto(`${base()}/_/items/${item.id}`);
    await expect(page.locator(".cm-content")).toContainText("lazy dog");
    await select(page, "the review");
    const chip = page.locator(".comment-chip").getByRole("button", { name: "Comment" });
    await expect(chip).toBeInViewport();
    await shot(page, "7-phone-select");
    await chip.tap();
    await page.keyboard.type("Who reviews?");
    await page.locator(".comment-composer").getByRole("button", { name: "Comment" }).tap();
    const drawer = page.getByRole("complementary", { name: "Comments" });
    await expect(drawer.locator(".comment-text")).toHaveText(["Who reviews?"]);
    await expect(drawer).toBeInViewport();
    await shot(page, "8-phone-thread");
  });
});
