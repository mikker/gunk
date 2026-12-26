// The agent drawer on the item page (packages/web/src/agent/), against a fake
// Anthropic Messages API (lib/fake-anthropic.ts) that run.ts starts and points
// the server at. Skipped without it (workerd, or a server you started).

import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { invitePerson, type Person, teamOf } from "../lib/auth";
import { fakeAnthropicClient, type Reply, text, tool } from "../lib/fake-anthropic";
import { api, base } from "./env";

const fakeUrl = process.env.GUNK_E2E_ANTHROPIC;
test.skip(!fakeUrl, "needs the fake Messages API (GUNK_E2E_ANTHROPIC, set by run.ts)");
const fake = () => fakeAnthropicClient(fakeUrl!);

// The org's key, pointed at the fake (only the org's key may use a loopback http base URL) and shared
// with members (off by default). Stored for this file, which runs serially in one worker, and removed
// after; agent-keys.spec.ts runs after every other spec, so nothing else changes the org's settings
// meanwhile. A person of our own asks.
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  await api().json("PUT", "/api/settings/agent", { apiKey: "sk-ant-fake-e2e-0123456789abcdef", baseUrl: fakeUrl });
  await api().json("PATCH", "/api/settings/agent", { orgKeyForAll: true });
});
test.afterAll(async () => {
  await api().json("DELETE", "/api/settings/agent");
  await api().json("PATCH", "/api/settings/agent", { orgKeyForAll: false });
});

let person: Promise<Person> | null = null;
function agentUser(): Promise<Person> {
  person ??= invitePerson(api(), { name: "Agent" });
  return person;
}

async function logIn(context: BrowserContext): Promise<void> {
  const [name, value] = (await agentUser()).session.cookie.split(/=(.*)/s) as [string, string];
  await context.addCookies([{ name, value, url: base(), httpOnly: true, sameSite: "Lax" }]);
}

async function openItem(page: Page, body: string, replies: Reply[], data?: unknown) {
  const { item } = await (await agentUser()).api.create({ title: `Agent ${crypto.randomUUID().slice(0, 8)}`, body, ...(data ? { data } : {}) });
  await fake().script(item.id, replies);
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".cm-content")).toContainText(body.split("\n")[0]!);
  return item;
}

const drawer = (page: Page) => page.getByRole("complementary", { name: "Agent" });

async function ask(page: Page, prompt: string) {
  const box = drawer(page).getByRole("textbox", { name: "Ask the agent" });
  await box.fill(prompt);
  await box.press("Enter");
}

test("asks the agent: its edits show live in the editor and in the drawer, and Undo takes each back", async ({ page, context }) => {
  await logIn(context);
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const item = await openItem(page, "We leave on Friday.", [
    tool("read_item"),
    tool("edit_body", { oldText: "Friday", newText: "Saturday" }),
    tool("update_data", { op: "set", path: "/status", value: "ready" }),
    text("Moved it to Saturday and marked it ready.", 50),
  ], { status: "draft" });

  await page.getByRole("button", { name: "Agent" }).click();
  await expect(drawer(page).getByRole("textbox", { name: "Ask the agent" })).toBeFocused();
  // Shift+Enter is a new line, not a send.
  const box = drawer(page).getByRole("textbox", { name: "Ask the agent" });
  await box.press("Shift+Enter");
  await expect(box).toHaveValue("\n");
  await ask(page, "Move it to Saturday");

  await expect(drawer(page).getByText("Moved it to Saturday and marked it ready.")).toBeVisible();
  await expect(drawer(page).getByText("Move it to Saturday", { exact: true })).toBeVisible();
  await expect(drawer(page).getByText("Read the document")).toBeVisible();
  const edit = drawer(page).locator(".agent-tool", { hasText: "Edited the body" });
  await expect(edit.locator("del")).toHaveText("Friday");
  await expect(edit.locator("ins")).toHaveText("Saturday");
  const data = drawer(page).locator(".agent-tool", { hasText: "Updated data" });
  await expect(data).toContainText('Set /status to "ready"');
  // The edit reached the open editor through its own sync.
  await expect(page.locator(".cm-content")).toContainText("We leave on Saturday.");
  const own = (await agentUser()).api;
  expect((await own.json("GET", `/api/items/${item.id}/data`)).status).toBe("ready");

  await edit.getByRole("button", { name: "Undo" }).click();
  await expect(edit).toContainText("Undone");
  await expect(page.locator(".cm-content")).toContainText("We leave on Friday.");
  await data.getByRole("button", { name: "Undo" }).click();
  await expect(data).toContainText("Undone");
  expect((await own.json("GET", `/api/items/${item.id}/data`)).status).toBe("draft");
  expect(errors).toEqual([]);
});

test("Undo refuses an edit changed since, and points at History", async ({ page, context }) => {
  await logIn(context);
  await openItem(page, "Status: draft", [tool("edit_body", { oldText: "draft", newText: "final" }), text("Done.")]);
  // Its key opens it, once the page knows the agent is on.
  await expect(page.getByRole("button", { name: "Agent" })).toBeVisible();
  await page.keyboard.press("Control+j");
  await ask(page, "Finalize");
  const edit = drawer(page).locator(".agent-tool", { hasText: "Edited the body" });
  await expect(page.locator(".cm-content")).toContainText("Status: final");
  // Someone edits the same words.
  await page.locator(".cm-content").click();
  await page.keyboard.press("End");
  await page.keyboard.type("ly");
  await expect(page.locator(".cm-content")).toContainText("Status: finally");
  await edit.getByRole("button", { name: "Undo" }).click();
  await expect(edit).toContainText("Changed since");
  await expect(page.locator(".cm-content")).toContainText("Status: finally");
  await edit.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("complementary", { name: "History" })).toBeVisible();
});

/** An app of ours, or `shared` (a team's, which we may only read: not the org's, which every spec's catalog would list). */
async function openApp(page: Page, replies: Reply[], shared?: { owner: Person; teamId: string }) {
  const by = (shared?.owner ?? (await agentUser())).api;
  const { item } = await by.create({ title: `Counter ${crypto.randomUUID().slice(0, 8)}`, body: "A counter.", ...(shared ? { teamId: shared.teamId, teamAccess: "read" } : {}) });
  await by.putFile(item.id, "index.html", '<!doctype html><link rel="stylesheet" href="/_kit.css"><main><h1 id="count"></h1></main><script src="app.js"></script>');
  await by.putFile(item.id, "app.js", 'let n = 0;\ndocument.getElementById("count").textContent = `Count: ${n}`;\n');
  await by.putFile(item.id, "logo.png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), "image/png");
  await fake().script(item.id, replies);
  await page.goto(`${base()}/_/items/${item.id}`);
  await page.getByRole("button", { name: "App", exact: true }).click();
  return item;
}

const shot = (page: Page, name: string) => {
  const dir = process.env.GUNK_E2E_SHOTS;
  return dir ? page.screenshot({ path: `${dir}/${name}.png` }) : undefined;
};

test("changes the app where it runs: the app reloads with each file edit, and Undo takes it back", async ({ page, context }) => {
  await logIn(context);
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const item = await openApp(page, [
    tool("list_files"),
    tool("read_file", { path: "app.js" }),
    tool("edit_file", { path: "app.js", oldText: "let n = 0;", newText: "let n = 10;" }),
    tool("write_file", { path: "logo.png", content: "not an image" }),
    tool("write_file", { path: "style.css", content: "h1 { letter-spacing: 0.02em; }\n" }),
    text("It counts from ten now.", 30),
  ]);
  const count = page.frameLocator(".artifact-frame").locator("#count");
  await expect(count).toHaveText("Count: 0");
  await page.getByRole("button", { name: "Agent" }).click();
  await expect(drawer(page).getByText("Ask for a change to this app.", { exact: false })).toBeVisible();
  await shot(page, "1-app-before");
  await ask(page, "Start counting at ten");

  await expect(drawer(page).getByText("It counts from ten now.")).toBeVisible();
  // The app reloaded with the edit, without a refresh or focus.
  await expect(count).toHaveText("Count: 10");
  await expect(drawer(page).getByText("Listed files")).toBeVisible();
  await expect(drawer(page).getByText("Read app.js")).toBeVisible();
  const edit = drawer(page).locator(".agent-tool", { hasText: "Edited app.js" });
  await expect(edit.locator(".agent-lines")).toHaveText("+1 −1");
  const binary = drawer(page).locator(".agent-tool", { hasText: "Couldn't write logo.png" });
  await expect(binary).toContainText("logo.png is a binary file (image/png)");
  await expect(binary.getByRole("button", { name: "Undo" })).toHaveCount(0);
  const created = drawer(page).locator(".agent-tool", { hasText: "Created style.css" });
  await expect(created.locator(".agent-lines")).toHaveText("+1 −0");
  await shot(page, "2-app-after");

  await edit.getByRole("button", { name: "Undo" }).click();
  await expect(edit).toContainText("Undone");
  await expect(count).toHaveText("Count: 0");
  await created.getByRole("button", { name: "Undo" }).click();
  await expect(created).toContainText("Undone");
  await shot(page, "3-app-undone");
  const files = (await (await agentUser()).api.json("GET", `/api/items/${item.id}`)).files as { path: string }[];
  expect(files.map((f) => f.path)).toEqual(["app.js", "index.html", "logo.png"]);
  expect(errors).toEqual([]);
});

test("a file Undo refuses a file changed since", async ({ page, context }) => {
  await logIn(context);
  const item = await openApp(page, [tool("edit_file", { path: "app.js", oldText: "let n = 0;", newText: "let n = 5;" }), text("Done.")]);
  await page.getByRole("button", { name: "Agent" }).click();
  await ask(page, "Five");
  const count = page.frameLocator(".artifact-frame").locator("#count");
  await expect(count).toHaveText("Count: 5");
  await (await agentUser()).api.putFile(item.id, "app.js", 'document.getElementById("count").textContent = "mine";');
  const edit = drawer(page).locator(".agent-tool", { hasText: "Edited app.js" });
  await edit.getByRole("button", { name: "Undo" }).click();
  await expect(edit).toContainText("Changed since");
});

test("a reader's agent can't change the app", async ({ page, context }) => {
  await logIn(context);
  const team = teamOf(await api().json("POST", "/api/teams", { slug: `agent-${crypto.randomUUID().slice(0, 8)}`, name: "Readers" }));
  const owner = await invitePerson(api(), { name: "Owner", teamId: team.id, teamRole: "owner" });
  await api().json("PUT", `/api/teams/${team.id}/members/${(await agentUser()).id}`, { role: "member" });
  const item = await openApp(page, [tool("edit_file", { path: "app.js", oldText: "let n = 0;", newText: "let n = 99;" }), text("I can't.")], { owner, teamId: team.id });
  const count = page.frameLocator(".artifact-frame").locator("#count");
  await expect(count).toHaveText("Count: 0");
  await page.getByRole("button", { name: "Agent" }).click();
  await ask(page, "Ninety-nine");
  await expect(drawer(page).getByText("I can't.")).toBeVisible();
  await expect(drawer(page).locator(".agent-tool", { hasText: "Couldn't edit app.js" })).toBeVisible();
  const r = await owner.api.fetch(`/api/items/${item.id}`);
  expect(((await r.json()) as { item: { updatedBy: { harness?: string } } }).item.updatedBy.harness).not.toBe("agent");
  await expect(count).toHaveText("Count: 0");
});

test("Stop ends a run", async ({ page, context }) => {
  await logIn(context);
  await openItem(page, "Waiting", ["hang"]);
  await page.getByRole("button", { name: "Agent" }).click();
  await ask(page, "Think hard");
  await expect(drawer(page).getByRole("status")).toHaveText("Working…");
  await drawer(page).getByRole("button", { name: "Stop" }).click();
  await expect(drawer(page).getByText("Stopped.")).toBeVisible();
  await expect(drawer(page).getByRole("button", { name: "Stop" })).toHaveCount(0);
});

test("⌘K asks the agent what was typed, and opens the drawer", async ({ page, context }) => {
  await logIn(context);
  await openItem(page, "Notes", [text("Here's a summary.")]);
  await expect(page.getByRole("button", { name: "Agent" })).toBeVisible();
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Find or run a command" });
  await input.fill("summarize this");
  const options = page.getByRole("listbox", { name: "Results" }).getByRole("option");
  await expect(options.last()).toHaveText("Ask: summarize this");
  await options.last().click();
  await expect(drawer(page).getByText("summarize this", { exact: true })).toBeVisible();
  await expect(drawer(page).getByText("Here's a summary.")).toBeVisible();
});

test("without a model key the agent isn't offered, and a refused prompt says why", async ({ page, context }) => {
  await logIn(context);
  // GET /api/agent/key as it answers with no key for you or your org.
  await page.route("**/api/agent/key", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), active: null } });
  });
  await openItem(page, "Plain", []);
  await expect(page.getByRole("button", { name: "History" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Agent" })).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Find or run a command" }).fill("summarize");
  await expect(page.getByRole("option", { name: /^Ask:/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The key goes, a budget runs out, or prompts come too fast while the page is open: the prompt is refused, and says why.
  await page.unroute("**/api/agent/key");
  const refuse = (status: number, code: string, details: Record<string, unknown>) =>
    page.route("**/api/agent/items/*/prompt", (r) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error: { code, message: "refused", details } }) }));
  await page.reload();
  await page.getByRole("button", { name: "Agent" }).click();
  const alert = drawer(page).getByRole("alert");
  for (const [status, code, details, says] of [
    [403, "forbidden", { reason: "agent_no_key" }, "The agent needs a model key."],
    [403, "forbidden", { reason: "agent_budget", month: "2026-12", limitUsd: 5, spentUsd: 5.25 }, "budget on your organization's key is spent ($5.25 of $5.00)"],
    [429, "rate_limited", { reason: "agent_rate_limited" }, "Wait a minute"],
  ] as const) {
    await page.unroute("**/api/agent/items/*/prompt");
    await refuse(status, code, details);
    await ask(page, "Hello");
    await expect(alert).toContainText(says);
    if (details.reason !== "agent_rate_limited") await expect(alert.getByRole("link", { name: "Set a key in Settings → Agent" })).toHaveAttribute("href", "/_/settings/agent");
    await expect(drawer(page).getByRole("textbox", { name: "Ask the agent" })).toHaveValue("Hello");
    await drawer(page).getByRole("textbox", { name: "Ask the agent" }).fill("");
  }
});
