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

// One person and one org: one test at a time.
test.describe.configure({ mode: "serial" });

test.afterEach(async () => {
  await api().json("DELETE", "/api/settings/agent");
  await api().json("PATCH", "/api/settings/agent", { enabled: true, orgKeyForAll: false, monthlyBudgetUsd: null, baseUrlHosts: [] });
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
  // Sharing it is off until turned on; turning it on says who pays and offers the limit right there.
  const share = page.getByLabel("Members without a key use the organization's");
  await expect(share).not.toBeChecked();
  await expect(page.getByText("Only members with a key of their own have the agent.")).toBeVisible();
  await expect(page.getByLabel("Monthly limit")).toHaveCount(0);
  await shoot(page, "org-agent-unshared");
  await share.check();
  await expect(page.getByText(/so the organization pays for what they use/)).toBeVisible();
  await page.getByLabel("Monthly limit").fill("10");
  const agent = page.locator("section", { has: page.getByRole("heading", { name: "Agent", exact: true }) });
  await agent.getByRole("button", { name: "Save" }).click();
  expect(await page.content()).not.toContain(ORG_KEY.slice(0, -4));
  await expect.poll(async () => (await api().json("GET", "/api/settings/agent")).monthlyBudgetUsd).toBe(10);
  expect((await api().json("GET", "/api/settings/agent")).orgKeyForAll).toBe(true);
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

test("members' keys go to Anthropic unless the org allows a host", async ({ page, context }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1100, height: 900 });
  await logIn(context);
  const problems = await watch(page);

  // Nothing allowed: no endpoint to fill in.
  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByLabel("Your key")).toBeVisible();
  await expect(page.getByLabel("Endpoint")).toHaveCount(0);

  // An admin allows a proxy; private names are refused.
  await page.goto(base() + "/_/settings/org");
  const agent = page.locator("section", { has: page.getByRole("heading", { name: "Agent", exact: true }) });
  await page.getByLabel("Endpoints").fill("db.internal");
  await agent.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/only public DNS names may be allowed/)).toBeVisible();
  await page.getByLabel("Endpoints").fill("Proxy.Example.com");
  await agent.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await api().json("GET", "/api/settings/agent")).baseUrlHosts).toEqual(["proxy.example.com"]);
  await expect(page.getByLabel("Endpoints")).toHaveValue("proxy.example.com");

  // Now a member may use it, and nothing else.
  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByText("Anthropic's, or a URL on proxy.example.com.")).toBeVisible();
  await page.getByLabel("Your key").fill("proxy-key-0001");
  await page.getByLabel("Endpoint").fill("https://elsewhere.example.com");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/must be Anthropic's endpoint/)).toBeVisible();
  await page.getByLabel("Endpoint").fill("https://proxy.example.com/v1");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("agent-key-last4")).toHaveText("…0001");
  await shoot(page, "account-agent-endpoint");

  // The admin takes it back: the key stays, unused, and says why.
  await api().json("PATCH", "/api/settings/agent", { baseUrlHosts: [] });
  await page.reload();
  await expect(page.getByTestId("agent-key-endpoint")).toBeVisible();
  expect((await api().json("GET", "/api/agent/key")).active).toBeNull();
  await shoot(page, "account-agent-endpoint-refused");

  expect(await problems()).toEqual([]);
});

test("a key the server can't read asks to be entered again; admins see what each secret seals", async ({ page, context }) => {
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
    await route.fulfill({
      response: res,
      json: {
        ...v,
        orgKey: { ...v.orgKey, readable: false },
        secrets: [
          { id: "NeWnEwNeWnE", position: 1, keys: 3 },
          { id: v.secrets[0].id, position: 2, keys: 0 },
          { id: "oLdOlDoLdOl", position: null, keys: 1 },
        ],
      },
    });
  });

  await page.goto(base() + "/_/settings/agent");
  await expect(page.getByTestId("agent-key-unreadable")).toContainText("Enter it again");
  await page.getByRole("button", { name: "Change" }).click();
  // Nothing readable to keep: the key must be typed again.
  await expect(page.getByLabel("Your key")).toHaveAttribute("placeholder", "sk-ant-…");
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await shoot(page, "account-agent-unreadable");

  await page.goto(base() + "/_/settings/org");
  await expect(page.getByTestId("agent-key-unreadable")).toBeVisible();
  const secrets = page.getByTestId("agent-secrets");
  await expect(secrets).toContainText("Secret 1 (new keys) · 3 keys");
  await expect(secrets).toContainText("Secret 2 · 0 keys, safe to remove");
  await expect(secrets).toContainText("A removed secret · 1 key, unreadable until entered again");
  await shoot(page, "org-agent-secrets");

  expect(await problems()).toEqual([]);
});
