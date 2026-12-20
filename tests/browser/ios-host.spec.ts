// The web UI's CSS for the iOS app (ios/): an iPhone viewport whose page runs
// edge to edge under the status bar and home indicator (safe-area insets,
// emulated over CDP), with <html data-host="ios"> set on the top document as a
// fixture. WKWebView never matches display-mode: standalone, so these pages lean
// on that attribute: nothing taller than the screen, nothing under the status
// bar or the home indicator, and no inset added twice. Only the CSS: the app's
// own script, its navigation rules and the keyboard are checked on a device
// (docs/ios-app.md).

import { expect, test, type Browser, type Page } from "@playwright/test";
import { api, base, logIn } from "./env";

const VIEWPORT = { width: 393, height: 852 }; // iPhone 15 / 16
const INSETS = { top: 59, bottom: 34, left: 0, right: 0 };

/** A phone page with the app's insets; logged in if asked. */
async function iosPage(browser: Browser, signedIn: boolean): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true });
  if (signedIn) await logIn(context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: INSETS });
  return page;
}

/** Opens a dashboard page and marks it as the app's host. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(base() + path);
  await page.evaluate(() => (document.documentElement.dataset.host = "ios"));
}

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const scrollHeight = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight);
const SAFE_BOTTOM = VIEWPORT.height - INSETS.bottom;

test("the login page fits between the status bar and the home indicator", async ({ browser }) => {
  const page = await iosPage(browser, false);
  await open(page, "/_/login");
  await expect(page.getByLabel("Password")).toBeVisible();
  expect(await scrollHeight(page)).toBe(VIEWPORT.height);
  const card = await box(page, ".login-card");
  expect(card.y).toBeGreaterThanOrEqual(INSETS.top);
  expect(card.y + card.height).toBeLessThanOrEqual(SAFE_BOTTOM);
  await page.context().close();
});

test("the item page fills the screen without scrolling, the format bar right above the home indicator", async ({ browser }) => {
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long note.`).join("\n\n");
  const { id } = (await api().create({ title: "iOS host", body })).item;
  const page = await iosPage(browser, true);
  await open(page, "/_/items/" + id);
  await expect(page.locator(".cm-content")).toContainText("Line 1 of");
  // The page itself never scrolls (the document does, inside it): no bar pushed under the status bar.
  expect(await scrollHeight(page)).toBe(VIEWPORT.height);
  expect((await box(page, ".item-bar")).y).toBe(INSETS.top);
  const doc = await box(page, ".doc-scroll");
  expect(doc.y + doc.height).toBe(SAFE_BOTTOM);

  // Focused on a touch screen, the format bar shows: on the document's bottom, with no
  // home-indicator padding of its own on top of the body's.
  await page.locator(".cm-content").click();
  await expect(page.locator(".format-bar")).toBeVisible();
  await expect.poll(async () => {
    const bar = await box(page, ".format-bar");
    return Math.round(bar.y + bar.height);
  }).toBe(SAFE_BOTTOM);
  expect((await box(page, ".format-bar")).height).toBeLessThan(INSETS.bottom + 20);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.context().close();
});

test("the dashboard's bar reaches up behind the status bar, its controls below it", async ({ browser }) => {
  await api().create({ title: "iOS host dashboard" });
  const page = await iosPage(browser, true);
  await open(page, "/_/");
  await expect(page.getByRole("button", { name: "New note" }).first()).toBeVisible();
  // Enough feed to scroll, whatever else the run made.
  await page.evaluate(() => {
    (document.querySelector(".dash-main") as HTMLElement).style.minHeight = "3000px";
  });
  for (const y of [0, 600]) {
    await page.evaluate((y) => scrollTo(0, y), y);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
    const bar = await box(page, ".dash-bar");
    expect([y, bar.y, bar.height]).toEqual([y, 0, 56 + INSETS.top]);
    expect((await box(page, ".dash-bar .brand")).y).toBeGreaterThanOrEqual(INSETS.top);
  }
  await page.context().close();
});
