// The agent's key forms in Settings (PLAN-AGENT §1): your own key under Agent,
// the organization's key and the agent's switches under Organization. A key
// shows only as its last four characters, never in the page, and the page
// keeps the strict CSP.
//
// GUNK_E2E_SHOTS=<dir> saves screenshots of both, light and dark.

import { expect, test, type Page } from "@playwright/test";
import { api, base, logIn } from "./env";

const SHOTS = process.env.GUNK_E2E_SHOTS;
const KEY = "sk-ant-api03-e2euserkeye2euserkey-ABCD";
const ORG_KEY = "sk-ant-api03-e2eorgkeye2eorgkeyorg-WXYZ";

test.afterEach(async () => {
  await api().json("DELETE", "/api/settings/agent");
  await api().json("PATCH", "/api/settings/agent", { enabled: true, orgKeyForAll: true, monthlyBudgetUsd: null });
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

test("set, change and remove your own key; the org's key, switches and budget", async ({ page, context }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1100, height: 900 });
  await logIn(context);
  const problems = await watch(page);

  // Your key.
  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByTestId("agent-active")).toHaveText(/Nothing yet/);
  await page.getByLabel("Your key").fill(KEY);
  await page.getByLabel("Model").selectOption("claude-sonnet-4-6");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("agent-key-last4")).toHaveText("…ABCD");
  await expect(page.getByTestId("agent-active")).toHaveText("Your key");
  await expect(page.getByText("Claude Sonnet 4.6", { exact: true })).toBeVisible();
  expect(await page.content()).not.toContain(KEY.slice(0, -4));
  await shoot(page, "account-agent");

  // A new model keeps the key.
  await page.getByRole("button", { name: "Change" }).click();
  await expect(page.getByLabel("Your key")).toHaveAttribute("placeholder", "Unchanged (…ABCD)");
  await page.getByLabel("Model").selectOption("");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("agent-key-last4")).toHaveText("…ABCD");
  await expect(page.getByText("Default (Claude Sonnet 4.6)", { exact: true })).toBeVisible();

  // A bad key: the server says why, nothing changes.
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Your key").fill("sk-proj-not-anthropic-0123456789");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Anthropic API key/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("agent-key-last4")).toHaveText("…ABCD");

  // The organization's key and switches.
  await page.goto(base() + "/_/settings/org");
  await page.getByLabel("Organization key").fill(ORG_KEY);
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByTestId("agent-key-last4")).toHaveText("…WXYZ");
  await page.getByLabel("Monthly limit").fill("10");
  const agent = page.locator("section", { has: page.getByRole("heading", { name: "Agent", exact: true }) });
  await agent.getByRole("button", { name: "Save" }).click();
  expect(await page.content()).not.toContain(ORG_KEY.slice(0, -4));
  await expect.poll(async () => (await api().json("GET", "/api/settings/agent")).monthlyBudgetUsd).toBe(10);
  await shoot(page, "org-agent");

  // Without your key, you run on the org's, within the limit.
  await page.goto(base() + "/_/settings/agent");
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("agent-active")).toHaveText("The organization's key");
  await expect(page.getByTestId("agent-budget")).toHaveText("$0.00 of $10.00");
  await shoot(page, "account-agent-org-key");

  // The agent off.
  await page.goto(base() + "/_/settings/org");
  await page.getByLabel("On for everyone").uncheck();
  await agent.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await api().json("GET", "/api/settings/agent")).enabled).toBe(false);
  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByText("Your organization has turned the agent off.")).toBeVisible();

  expect(await problems()).toEqual([]);
});
