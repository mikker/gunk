// A plain Markdown doc (no index.html) opened through its links: the edit link
// serves the live editor, inside the artifact sandbox, synced over _ws with
// other editors, the API and the owner's UI; the view link the static page.
//
// GOOP_E2E_SHOTS=<dir> saves screenshots of the editor, light and dark.

import { expect, test, type Page } from "@playwright/test";
import { api, base, logIn } from "./env";

const SHOTS = process.env.GOOP_E2E_SHOTS;
const BODY = "# Live doc\n\nHello from the seed.\n\n- one\n- two\n\nThe end.";

let doc: { id: string; view: string; edit: string };

test.beforeAll(async () => {
  const a = api();
  const created = await a.create({ title: "Live doc", body: BODY, linkAccess: "write" });
  await a.putFile(created.item.id, "notes/a b.txt", "attached", "text/plain");
  doc = { id: created.item.id, view: created.viewUrl!, edit: created.editUrl! };
});

/** Collects page errors, console errors and CSP violations (reported by the page itself). */
async function watch(page: Page): Promise<() => Promise<string[]>> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { __csp: string[] }).__csp = []);
    document.addEventListener("securitypolicyviolation", (e) => seen.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return async () => [...errors, ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp))];
}

async function openEditor(page: Page, url: string): Promise<void> {
  const res = await page.goto(url);
  expect(res!.headers()["content-security-policy"]).toMatch(/^sandbox allow-scripts/);
  expect(await page.evaluate(() => self.origin)).toBe("null");
  await expect(page.locator("#status")).toHaveText("Live");
  await expect(page.locator("#src")).toBeEditable();
}

// On macOS Cmd+Home/End scrolls the textarea without moving the caret.
const startKey = process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home";
const endKey = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
const value = (page: Page) => page.locator("#src").inputValue();

test("the edit link edits live: saved, shared with a second browser, the API and reloads", async ({ browser }) => {
  // Two browsers: separate contexts, as two people would be.
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 800, height: 700 } });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const errorsA = await watch(a);
  const errorsB = await watch(b);
  await openEditor(a, doc.edit);
  await openEditor(b, doc.edit);
  expect(await value(a)).toBe(BODY);
  // Wide: Write and Preview side by side; narrow: Write only.
  await expect(a.locator("body")).toHaveAttribute("data-mode", "split");
  await expect(b.locator("body")).toHaveAttribute("data-mode", "write");
  await expect(a.locator("#preview h1")).toHaveText("Live doc");
  // Each sees the other.
  await expect(a.locator("#peers .pill")).toHaveCount(1);
  await expect(b.locator("#peers .pill")).toHaveCount(1);

  // A types at the end, B at the start, at the same time.
  await a.locator("#src").focus();
  await a.keyboard.press(endKey);
  await b.locator("#src").focus();
  await b.keyboard.press(startKey);
  await Promise.all([a.keyboard.type(" Typed by A.", { delay: 15 }), b.keyboard.type("B was here.\n\n", { delay: 15 })]);

  const want = "B was here.\n\n" + BODY + " Typed by A.";
  await expect.poll(() => api().text(doc.id)).toBe(want);
  await expect.poll(() => value(a)).toBe(want);
  await expect.poll(() => value(b)).toBe(want);
  await expect(a.locator("#status")).toHaveText("Live");
  await expect(a.locator("#preview")).toContainText("Typed by A.");

  // An agent's patch through the API shows up live, and A's caret stays put.
  await a.evaluate(() => (document.getElementById("src") as HTMLTextAreaElement).setSelectionRange(5, 5));
  const r = await api().fetch(`/api/items/${doc.id}/text/patch`, {
    method: "POST",
    body: JSON.stringify({ oldText: "The end.", newText: "The end, says the agent." }),
  });
  expect(r.status).toBe(200);
  await expect.poll(() => value(a)).toContain("says the agent");
  await expect.poll(() => value(b)).toContain("says the agent");
  expect(await a.evaluate(() => (document.getElementById("src") as HTMLTextAreaElement).selectionStart)).toBe(5);

  // Write / Preview toggle.
  await b.getByRole("button", { name: "Preview" }).click();
  await expect(b.locator("#src")).toBeHidden();
  await expect(b.locator("#preview li")).toHaveCount(2);
  await b.getByRole("button", { name: "Write" }).click();
  await expect(b.locator("#src")).toBeVisible();

  // Files list, with working relative links.
  await b.locator(".files summary").click();
  const link = b.getByRole("link", { name: "notes/a b.txt" });
  await expect(link).toHaveAttribute("href", "./notes/a%20b.txt");

  // It survives a reload.
  await a.reload();
  await expect(a.locator("#status")).toHaveText("Live");
  expect(await value(a)).toBe(await api().text(doc.id));
  expect(await value(a)).toContain("Typed by A.");

  expect(await errorsA()).toEqual([]);
  expect(await errorsB()).toEqual([]);

  if (SHOTS) {
    for (const scheme of ["light", "dark"] as const) {
      await a.emulateMedia({ colorScheme: scheme });
      await a.locator("#src").blur();
      await a.screenshot({ path: `${SHOTS}/doc-editor-${scheme}.png` });
    }
  }
  await ctxA.close();
  await ctxB.close();
});

test("edits merge with the owner typing in the item page (Yjs and CodeMirror)", async ({ browser }) => {
  const body = "Top line.\n\nMiddle.\n\nBottom line.";
  const created = await api().create({ title: "Two editors", body, linkAccess: "write" });
  const ownerCtx = await browser.newContext();
  await logIn(ownerCtx);
  const owner = await ownerCtx.newPage();
  await owner.goto(`${base()}/_/items/${created.item.id}`);
  const cm = owner.locator(".cm-content");
  await expect(cm).toContainText("Bottom line.");

  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  const errors = await watch(guest);
  await openEditor(guest, created.editUrl!);

  await cm.click();
  await owner.keyboard.press(startKey);
  await guest.locator("#src").focus();
  await guest.keyboard.press(endKey);
  await Promise.all([owner.keyboard.type("Owner: ", { delay: 20 }), guest.keyboard.type(" Guest.", { delay: 20 })]);

  const want = "Owner: Top line.\n\nMiddle.\n\nBottom line. Guest.";
  await expect.poll(() => api().text(created.item.id)).toBe(want);
  await expect.poll(() => value(guest)).toBe(want);
  await expect(cm).toContainText("Bottom line. Guest.");
  await expect(owner.locator(".cm-content")).toContainText("Owner: Top line.");
  expect(await errors()).toEqual([]);
  await ownerCtx.close();
  await guestCtx.close();
});

test("an empty doc can be written from scratch", async ({ page }) => {
  const created = await api().create({ title: "Empty", body: "", linkAccess: "write" });
  const errors = await watch(page);
  await openEditor(page, created.editUrl!);
  await page.locator("#src").fill("First words.");
  await expect.poll(() => api().text(created.item.id)).toBe("First words.");
  await expect(page.locator("#status")).toHaveText("Live");
  expect(await errors()).toEqual([]);
});

test("losing access disables the editor", async ({ page }) => {
  const created = await api().create({ title: "Revoked", body: "text", linkAccess: "write" });
  await openEditor(page, created.editUrl!);
  await api().share(created.item.id, "read");
  await expect(page.locator("#banner")).toBeVisible();
  await expect(page.locator("#status")).toHaveText("Access revoked");
  await expect(page.locator("#src")).not.toBeEditable();
});

test("the view link shows the rendered doc, no editor", async ({ page }) => {
  const errors = await watch(page);
  const res = await page.goto(doc.view);
  expect(res!.headers()["content-security-policy"]).toMatch(/^sandbox allow-scripts/);
  await expect(page.locator("main h1")).toHaveText("Live doc");
  await expect(page.locator("main")).toContainText("Hello from the seed.");
  expect(await page.locator("textarea").count()).toBe(0);
  expect(await page.locator("script").count()).toBe(0);
  expect(await errors()).toEqual([]);
});
