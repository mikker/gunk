// Settings → Agent (PLAN-AGENT §1): your own key, and for admins the
// organization's key and the switch. A key shows only as its last four
// characters, never in the page, and the page keeps the strict CSP.
//
// GUNK_E2E_SHOTS=<dir> saves screenshots of both, light and dark.

import { expect, test, type Page } from "@playwright/test";
import { invitePerson } from "../lib/auth";
import { api, base, logIn } from "./env";

const SHOTS = process.env.GUNK_E2E_SHOTS;
const KEY = "sk-ant-api03-e2euserkeye2euserkey-ABCD";
const ORG_KEY = "sk-ant-api03-e2eorgkeye2eorgkeyorg-WXYZ";

// One person and one org: one test at a time.
test.describe.configure({ mode: "serial" });

test.afterEach(async () => {
  await api().json("DELETE", "/api/settings/agent");
  await api().json("PATCH", "/api/settings/agent", { enabled: true });
  await api().json("DELETE", "/api/agent/key");
});

async function watch(page: Page): Promise<() => Promise<string[]>> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { __csp: string[] }).__csp = []);
    document.addEventListener("securitypolicyviolation", (e) => seen.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return async () => [...errors, ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp))];
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await expect(page.locator(".toast")).toHaveCount(0, { timeout: 10_000 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${SHOTS}/${name}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

const section = (page: Page, name: string) => page.locator("section", { has: page.getByRole("heading", { name, exact: true }) });

test("set, change and remove your own key; the org's key and the switch", async ({ page, context }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1100, height: 900 });
  await logIn(context);
  const problems = await watch(page);
  const yours = section(page, "Your key");
  const org = section(page, "Organization key");

  // Your key.
  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByTestId("agent-active")).toHaveText(/Nothing yet/);
  await page.getByLabel("Your key").fill(KEY);
  await yours.getByLabel("Model").selectOption("claude-sonnet-4-6");
  await yours.getByRole("button", { name: "Save" }).click();
  await expect(yours.getByTestId("agent-key-last4")).toHaveText("…ABCD");
  await expect(page.getByTestId("agent-active")).toHaveText("Your key");
  await expect(yours.getByText("Claude Sonnet 4.6", { exact: true })).toBeVisible();
  expect(await page.content()).not.toContain(KEY.slice(0, -4));

  // A new model keeps the key.
  await yours.getByRole("button", { name: "Change" }).click();
  await expect(page.getByLabel("Your key")).toHaveAttribute("placeholder", "Unchanged (…ABCD)");
  await yours.getByLabel("Model").selectOption("");
  await yours.getByRole("button", { name: "Save" }).click();
  await expect(yours.getByTestId("agent-key-last4")).toHaveText("…ABCD");
  await expect(yours.getByText("Default (Claude Sonnet 4.6)", { exact: true })).toBeVisible();

  // A bad key: the server says why, nothing changes.
  await yours.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Your key").fill("sk-proj-not-anthropic-0123456789");
  await yours.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Anthropic API key/)).toBeVisible();
  await yours.getByRole("button", { name: "Cancel" }).click();
  await expect(yours.getByTestId("agent-key-last4")).toHaveText("…ABCD");
  // Your key has no endpoint to choose; the organization's has.
  await expect(yours.getByLabel("Endpoint")).toHaveCount(0);
  await expect(org.getByLabel("Endpoint")).toBeVisible();

  // The organization's key: setting it is what shares it.
  await page.getByLabel("Organization key").fill(ORG_KEY);
  await org.getByRole("button", { name: "Save" }).click();
  await expect(org.getByTestId("agent-key-last4")).toHaveText("…WXYZ");
  expect(await page.content()).not.toContain(ORG_KEY.slice(0, -4));
  await shoot(page, "agent-admin");

  // Without your key, you run on the org's.
  await yours.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Your agent will run on the organization's key.");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("agent-active")).toHaveText("The organization's key");

  // The agent off.
  await page.getByLabel("Agent on for everyone").uncheck();
  await expect.poll(async () => (await api().json("GET", "/api/settings/agent")).enabled).toBe(false);
  await expect(page.getByTestId("agent-active")).toHaveText("Nothing: the agent is off");
  await page.getByLabel("Agent on for everyone").check();
  await expect(page.getByTestId("agent-active")).toHaveText("The organization's key");

  expect(await problems()).toEqual([]);
});

test("a member sees their own key only, and runs on the org's without one", async ({ page, context }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1100, height: 900 });
  const member = await invitePerson(api(), { name: "Member" });
  const [name, ...value] = member.session.cookie.split("=");
  await context.addCookies([{ name: name!, value: value.join("="), url: base(), httpOnly: true, sameSite: "Lax" }]);
  const problems = await watch(page);

  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByTestId("agent-active")).toHaveText(/Nothing yet/);
  await expect(page.getByRole("heading", { name: "Organization key" })).toHaveCount(0);
  await expect(page.getByLabel("Endpoint")).toHaveCount(0);

  await api().json("PUT", "/api/settings/agent", { apiKey: ORG_KEY });
  await page.reload();
  await expect(page.getByTestId("agent-active")).toHaveText("The organization's key");
  await shoot(page, "agent-member");

  // A key stored for another endpoint (when admins could allow one): unused, and says so.
  await page.route("**/api/agent/key", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), set: true, last4: "0001", baseUrl: "https://proxy.example.com", endpointAllowed: false } });
  });
  await page.reload();
  await expect(page.getByTestId("agent-key-endpoint")).toBeVisible();
  await page.getByRole("button", { name: "Change" }).click();
  await expect(page.getByLabel("Your key")).toHaveAttribute("placeholder", "sk-ant-…");

  expect(await problems()).toEqual([]);
});

test("a key the server can't read asks to be entered again", async ({ page, context }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1100, height: 900 });
  await logIn(context);
  const problems = await watch(page);
  await api().json("PUT", "/api/agent/key", { apiKey: KEY });
  await api().json("PUT", "/api/settings/agent", { apiKey: ORG_KEY });

  // A secret rotated away can't be set up from here: answer as the server would after it.
  await page.route("**/api/agent/key", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), readable: false, active: null } });
  });
  await page.route("**/api/settings/agent", async (route) => {
    const res = await route.fetch();
    const v = await res.json();
    await route.fulfill({ response: res, json: { ...v, orgKey: { ...v.orgKey, readable: false } } });
  });

  await page.goto(base() + "/_/settings/agent");
  const yours = section(page, "Your key");
  await expect(yours.getByTestId("agent-key-unreadable")).toContainText("Enter it again");
  await expect(section(page, "Organization key").getByTestId("agent-key-unreadable")).toBeVisible();
  await yours.getByRole("button", { name: "Change" }).click();
  // Nothing readable to keep: the key must be typed again.
  await expect(page.getByLabel("Your key")).toHaveAttribute("placeholder", "sk-ant-…");
  await expect(yours.getByRole("button", { name: "Save" })).toBeDisabled();
  await yours.getByRole("button", { name: "Cancel" }).click();

  expect(await problems()).toEqual([]);
});
