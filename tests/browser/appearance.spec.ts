// Settings → Appearance: the accent and theme apply as they're picked, survive
// a reload, follow the user to a browser that never saw them (they're on the
// user, not in localStorage alone), and go back to the defaults. Its own
// person, so the owner's dashboard in the other specs keeps the defaults.

import { type BrowserContext, expect, type Page, type Route, test } from "@playwright/test";
import { invitePerson, type Person } from "../lib/auth";
import { api, base } from "./env";

async function signedIn(context: BrowserContext, p: Person): Promise<void> {
  const [name, value] = p.session.cookie.split(/=(.*)/s) as [string, string];
  await context.addCookies([{ name, value, url: base(), httpOnly: true, sameSite: "Lax" }]);
}

/** CSP violations the page reports, as overlays.spec.ts collects them. */
async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { __csp: string[] }).__csp = []);
    document.addEventListener("securitypolicyviolation", (e) => seen.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

const html = (page: Page) => page.locator("html");

test("the accent and theme apply live, survive a reload and follow the user to another browser", async ({ browser }) => {
  const person = await invitePerson(api(), { name: "Ada" });

  const first = await browser.newContext({ colorScheme: "light" });
  await signedIn(first, person);
  const page = await first.newPage();
  const csp = await watchCsp(page);
  await page.goto(base() + "/_/settings/appearance");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Monochrome" })).toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-accent");

  await page.getByRole("radio", { name: "Blue" }).check();
  await expect(html(page)).toHaveAttribute("data-accent", "blue");
  // The primary colour is the accent's now.
  const fill = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent-fill").trim());
  expect(fill).not.toBe("");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(html(page)).toHaveAttribute("data-scheme", "dark");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
  expect(await page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => (m as HTMLMetaElement).content))).toEqual(["#171717", "#171717"]);

  await expect.poll(async () => (await person.session.json("GET", "/api/session")).user.appearance).toEqual({ accent: "blue", theme: "dark" });

  // A reload applies it from the cache, while the session hasn't answered yet.
  const held: Route[] = [];
  await page.route("**/api/session", (route) => void held.push(route));
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(html(page)).toHaveAttribute("data-accent", "blue");
  await expect(html(page)).toHaveAttribute("data-scheme", "dark");
  expect(held.length).toBeGreaterThan(0);
  for (const route of held) await route.continue();
  await page.unroute("**/api/session");
  await expect(page.getByRole("radio", { name: "Blue" })).toBeChecked();

  // Another browser, nothing cached: it comes with the session.
  const second = await browser.newContext({ colorScheme: "light" });
  await signedIn(second, person);
  const other = await second.newPage();
  await other.goto(base() + "/_/");
  await expect(html(other)).toHaveAttribute("data-accent", "blue");
  await expect(html(other)).toHaveAttribute("data-scheme", "dark");

  // Back to the defaults: nothing on <html>, nothing stored.
  await page.getByRole("radio", { name: "Monochrome" }).check();
  await page.getByRole("radio", { name: "System" }).click();
  await expect(html(page)).not.toHaveAttribute("data-accent");
  await expect(html(page)).not.toHaveAttribute("data-scheme");
  expect(await page.evaluate(() => localStorage.getItem("gunk.appearance"))).toBeNull();
  await expect.poll(async () => (await person.session.json("GET", "/api/session")).user.appearance).toBeUndefined();

  expect(await csp()).toEqual([]);
  await first.close();
  await second.close();
});
