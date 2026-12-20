// The web UI as the iOS app (ios/) shows it: an iPhone viewport whose page runs
// edge to edge under the status bar and home indicator (safe-area insets,
// emulated over CDP), and <html data-host="ios">, set as the app's document-start
// script sets it. WKWebView never matches display-mode: standalone, so these
// pages lean on that attribute: nothing taller than the screen, nothing under
// the status bar or the home indicator, and no inset added twice.

import { expect, test, type Browser, type Page } from "@playwright/test";
import { api, base, logIn } from "./env";

const VIEWPORT = { width: 393, height: 852 }; // iPhone 15 / 16
const INSETS = { top: 59, bottom: 34, left: 0, right: 0 };

/** A phone page with the app's insets and host attribute; logged in if asked. */
async function iosPage(browser: Browser, signedIn: boolean): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, isMobile: true, hasTouch: true });
  if (signedIn) await logIn(context);
  // ios/Sources/Instance.swift's hostScript, for this test server's http origin. WebKit runs
  // it once the document element exists; Chromium may run it sooner, hence the observer.
  await context.addInitScript(() => {
    if (self.origin !== location.origin || !(location.pathname === "/_" || location.pathname.startsWith("/_/"))) return;
    const mark = () => (document.documentElement.dataset.host = "ios");
    if (document.documentElement) mark();
    else
      new MutationObserver((_, o) => {
        if (document.documentElement) mark(), o.disconnect();
      }).observe(document, { childList: true });
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: INSETS });
  return page;
}

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const scrollHeight = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight);
const SAFE_BOTTOM = VIEWPORT.height - INSETS.bottom;

test("the login page fits between the status bar and the home indicator", async ({ browser }) => {
  const page = await iosPage(browser, false);
  await page.goto(base() + "/_/login");
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-host", "ios");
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
  await page.goto(base() + "/_/items/" + id);
  await expect(page.locator(".cm-content")).toContainText("Line 1 of");
  await expect(page.locator("html")).toHaveAttribute("data-host", "ios");
  // The page itself never scrolls (the document does, inside it): no bar pushed under the status bar.
  expect(await scrollHeight(page)).toBe(VIEWPORT.height);
  expect((await box(page, ".item-bar")).y).toBe(INSETS.top);
  const doc = await box(page, ".doc-scroll");
  expect(doc.y + doc.height).toBe(SAFE_BOTTOM);

  // Editing on a touch screen: the format bar sits on the document's bottom, with no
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
  await page.goto(base() + "/_/");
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
