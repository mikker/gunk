// The web UI's floating parts (Base UI on preact/compat): menus, popovers and
// the confirm dialog. Each opens portaled to <body>, inside the viewport at any
// edge, works from the keyboard, gives focus back, and none of it trips the
// strict CSP (no inline <style> or style="" anywhere).
//
// The desktop run slows the CPU 4x: Base UI assumes React's timing, and on
// preact/compat races between a commit and its effects show up there (see
// packages/web/src/ui/effects.ts).
//
// GUNK_E2E_SHOTS=<dir> saves screenshots of the open menus there.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, base, fromPreview, logIn } from "./env";

const SHOTS = process.env.GUNK_E2E_SHOTS;

/** Collects page errors, console errors and CSP violations (reported by the page itself). */
async function watch(page: Page): Promise<() => Promise<string[]>> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !fromPreview(m) && errors.push(m.text()));
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { __csp: string[] }).__csp = []);
    document.addEventListener("securitypolicyviolation", (e) => seen.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`));
  });
  return async () => [...errors, ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp))];
}

/** The box is wholly inside the viewport, `pad` px from every edge. */
async function inViewport(page: Page, el: Locator, pad = 4): Promise<void> {
  const box = (await el.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(pad);
  expect(box.y).toBeGreaterThanOrEqual(pad);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width - pad);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height - pad);
}

/** No <style> element anywhere (Base UI adds some for parts we don't use). */
async function noInlineStyleElements(page: Page): Promise<void> {
  expect(await page.locator("style").count()).toBe(0);
}

for (const vp of [
  { name: "desktop", width: 1280, height: 800, slow: true },
  { name: "phone", width: 375, height: 667, slow: false },
]) {
  test(`menus, popovers and the confirm dialog stay in view and keep the CSP (${vp.name})`, async ({ page, context }) => {
    test.setTimeout(45_000);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    if (vp.slow) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const problems = await watch(page);
    const run = `${vp.name}-${Date.now().toString(36)}`;
    // Enough cards for one in the last column and one near the bottom.
    for (let i = 0; i < 5; i++) await api().create({ title: `Overlay ${run} ${i}`, body: "Some *text*." });

    // Login: the page that has no overlays at all must not trip the CSP either.
    await page.goto(base() + "/_/login");
    await expect(page.getByLabel("Password")).toBeVisible();
    await noInlineStyleElements(page);

    await logIn(context);
    await page.goto(base() + "/_/");
    await page.getByLabel("Search").fill(run);
    const cards = page.locator(".tile", { hasText: `Overlay ${run}` });
    await expect(cards).toHaveCount(5);

    // The account menu, at the top-right corner: keyboard in, arrows, Escape back to the trigger.
    const account = page.getByRole("button", { name: "Account" });
    await account.focus();
    await page.keyboard.press("Enter");
    const accountMenu = page.getByRole("menu", { name: "Account" });
    await expect(accountMenu).toBeVisible();
    await expect(account).toHaveAttribute("aria-expanded", "true");
    await inViewport(page, accountMenu);
    await expect(accountMenu.getByRole("menuitem", { name: "Settings" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(accountMenu.getByRole("menuitem", { name: "Log out" })).toBeFocused();
    if (SHOTS && vp.name === "desktop") await page.screenshot({ path: `${SHOTS}/user-menu.png` });
    await page.keyboard.press("Escape");
    await expect(accountMenu).toBeHidden();
    await expect(account).toBeFocused();
    await expect(account).toHaveAttribute("aria-expanded", "false");

    // The template menu beside New note.
    await page.getByRole("button", { name: "New from a template" }).click();
    const templates = page.getByRole("menu", { name: "New from a template" });
    await expect(templates).toBeVisible();
    await inViewport(page, templates);
    // Outside click closes it.
    await page.mouse.click(5, vp.height - 5);
    await expect(templates).toBeHidden();

    // Every card's menu stays in view: the first, the last column, the bottom row.
    for (const i of [0, 3, 4]) {
      const card = cards.nth(i);
      await card.scrollIntoViewIfNeeded();
      await card.hover();
      await card.getByRole("button", { name: /^Actions for / }).click();
      const menu = page.getByRole("menu", { name: /^Actions for / });
      await expect(menu).toBeVisible();
      // The pill stays shown while its menu is open, the pointer elsewhere.
      await expect(card).toHaveClass(/menu-open/);
      await inViewport(page, menu);
      if (SHOTS && vp.name === "desktop" && i === 0) await page.screenshot({ path: `${SHOTS}/card-menu.png` });
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }

    // From the keyboard: ArrowUp opens on the last item, Home and End jump, Enter picks, Tab leaves.
    const first = cards.first();
    const firstTrigger = first.getByRole("button", { name: /^Actions for / });
    await firstTrigger.focus();
    await page.keyboard.press("ArrowUp");
    const firstMenu = page.getByRole("menu", { name: /^Actions for / });
    await expect(firstMenu.getByRole("menuitem", { name: "Delete" })).toBeFocused();
    await page.keyboard.press("Home");
    await expect(firstMenu.getByRole("menuitem", { name: "Pin" })).toBeFocused();
    // A disabled item (no link: the note is private) is still reached, as ARIA's menu pattern has it, but does nothing.
    await page.keyboard.press("ArrowDown");
    const copy = firstMenu.getByRole("menuitem", { name: "Copy view link" });
    await expect(copy).toBeFocused();
    await expect(copy).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await expect(firstMenu).toBeVisible();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await expect(firstMenu.getByRole("menuitem", { name: "Open page" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(firstMenu).toBeHidden();
    await firstTrigger.focus();
    await page.keyboard.press("Enter");
    await expect(firstMenu.getByRole("menuitem", { name: "Pin" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(firstMenu).toBeHidden();
    await expect(first.locator(".meta-icon[title=Pinned]")).toBeVisible();

    // Delete from a card's menu: the confirm dialog. Escape cancels, then Delete deletes.
    const victim = cards.nth(4);
    const name = (await victim.locator(".tile-title").innerText()).trim();
    const del = async () => {
      await victim.hover();
      await victim.getByRole("button", { name: /^Actions for / }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
    };
    await del();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName(`Delete "${name}"?`);
    await expect(dialog.getByRole("button", { name: "Delete" })).toBeFocused();
    await inViewport(page, dialog);
    if (SHOTS && vp.name === "desktop") await page.screenshot({ path: `${SHOTS}/confirm.png` });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(cards).toHaveCount(5);
    await del();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toBeHidden();
    await expect(cards).toHaveCount(4);

    // The item page's popovers, against the bar's right edge.
    await cards.first().getByRole("link").click();
    await expect(page).toHaveURL(/\/_\/items\//);
    for (const label of ["Share", "Expiry and tags"]) {
      const trigger = page.getByRole("button", { name: label });
      await trigger.click();
      const pop = page.getByRole("dialog");
      await expect(pop).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await inViewport(page, pop);
      if (SHOTS && vp.name === "desktop" && label === "Share") await page.screenshot({ path: `${SHOTS}/share.png` });
      await page.keyboard.press("Escape");
      await expect(pop).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    // From the pointer, focus lands on the panel; from the keyboard, on its first control.
    const share = page.getByRole("button", { name: "Share" });
    await share.click();
    await expect(page.getByRole("dialog")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(share).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog").getByLabel("Owner")).toBeFocused();
    await page.keyboard.press("Escape");
    // Outside click closes a popover; opening the other one closes the first.
    await page.getByRole("button", { name: "Share" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Expiry and tags" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(page.getByRole("dialog").locator(".details")).toBeVisible();
    await page.locator(".cm-content").click();
    await expect(page.getByRole("dialog")).toBeHidden();

    // Settings: a row menu on the Users list.
    await page.goto(base() + "/_/settings/users");
    const rowMenu = page.getByRole("button", { name: /^Actions for / }).first();
    await rowMenu.click();
    const menu = page.getByRole("menu", { name: /^Actions for / });
    await expect(menu).toBeVisible();
    await inViewport(page, menu);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await noInlineStyleElements(page);
    expect(await problems()).toEqual([]);
  });
}
