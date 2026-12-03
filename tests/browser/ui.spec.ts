// A smoke test of the trusted web UI at /_/: log in through the form, create a
// note, type in the editor, and see the text arrive through the REST API.

import { expect, test } from "@playwright/test";
import { SECRETS } from "../lib/server";
import { api, base } from "./env";

// BUG (celld only): celld serves 404 for /_/ (ASSETS.fetch of the directory
// index), and 307s /_/index.html back to /_/, so the web UI doesn't load at all.
// `bun run smoke:celld` fails on main the same way. Owner: server/src/router.ts
// (uiRoute's ASSETS.fetch) and wrangler.jsonc `assets`, or celld.
const uiTest = process.env.TOILET_E2E_RUNTIME === "celld" ? test.fail : test;

uiTest("log in, create a note, type, and the text reaches the API", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto(base() + "/_/");
  await expect(page).toHaveURL(/\/_\/login/);
  await page.getByLabel("Password").fill(SECRETS.OWNER_PASSWORD);
  await page.getByRole("button", { name: /log in|sign in/i }).click();

  await page.getByRole("button", { name: "New note" }).first().click();
  await expect(page).toHaveURL(/\/_\/items\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await editor.click();
  const typed = `Typed in the browser ${Date.now()}`;
  await page.keyboard.type(typed);

  await expect.poll(() => api().text(id), { timeout: 10_000 }).toContain(typed);
  // and the other way: a REST patch shows up in the editor
  await api().json("POST", `/api/items/${id}/text/patch`, { oldText: "Typed in", newText: "Typed into" });
  await expect(editor).toContainText("Typed into the browser");
  expect(errors).toEqual([]);
});
