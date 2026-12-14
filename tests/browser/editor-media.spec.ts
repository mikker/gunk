// Dropping and pasting files into the Markdown editor (packages/web/src/item/uploads.ts):
// each uploads to `media/<name>`, the body gets a link at the drop point or cursor,
// and the preview shows the image through the capability root.

import { expect, type Page, test } from "@playwright/test";
import { SECRETS } from "../lib/server";
import { api, base, logIn } from "./env";

// A 2x2 orange PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGN44GAARAwQCgAnjgVBWSiMTQAAAABJRU5ErkJggg==";

type Kind = "drop" | "paste";

/** Fires a synthetic drop or paste carrying one PNG on the editor's text. */
async function sendPng(page: Page, kind: Kind, name: string): Promise<void> {
  await page.locator(".cm-content").evaluate(
    (el, { kind, name, png }) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: "image/png" }));
      const r = el.getBoundingClientRect();
      const at = { clientX: r.left + 10, clientY: r.top + 10 };
      const init = { bubbles: true, cancelable: true, composed: true };
      if (kind === "drop") {
        el.dispatchEvent(new DragEvent("dragover", { ...init, ...at, dataTransfer: dt }));
        el.dispatchEvent(new DragEvent("drop", { ...init, ...at, dataTransfer: dt }));
      } else {
        el.dispatchEvent(new ClipboardEvent("paste", { ...init, clipboardData: dt }));
      }
    },
    { kind, name, png: PNG },
  );
}

test("drop and paste images into the editor: uploaded, linked, previewed", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto(base() + "/_/");
  await expect(page.getByRole("button", { name: "Owner password" })).toBeVisible();
  await page.getByLabel("Password").fill(SECRETS.OWNER_PASSWORD);
  await page.getByRole("button", { name: /log in|sign in/i }).click();
  await page.getByRole("button", { name: "New note" }).first().click();
  await expect(page).toHaveURL(/\/_\/items\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.type("Before");
  await expect.poll(() => api().text(id)).toContain("Before");

  await sendPng(page, "drop", "Red Dot.png");
  await expect.poll(() => api().text(id)).toContain("![Red Dot](./media/red-dot.png)");

  // A clipboard screenshot: generic name, so a timestamped one.
  await sendPng(page, "paste", "image.png");
  await expect.poll(() => api().text(id)).toMatch(/!\[paste-\d{8}-\d{6}\]\(\.\/media\/paste-\d{8}-\d{6}\.png\)/);

  // The same name again is deduped.
  await sendPng(page, "drop", "Red Dot.png");
  await expect.poll(() => api().text(id)).toContain("![Red Dot](./media/red-dot-2.png)");

  const body = await api().text(id);
  expect(body).not.toContain("Uploading");
  // Each image on a line of its own, and the typed text kept whole.
  const lines = body.split("\n");
  expect(lines.filter((l) => l.includes("![")).every((l) => /^!\[[^\]]*\]\(\.\/media\/[a-z0-9.-]+\)$/.test(l))).toBe(true);
  expect(lines).toContain("Before");
  const files = (await api().json<{ files: { path: string; contentType: string }[] }>("GET", `/api/items/${id}?body=0&data=0`)).files;
  const paths = files.map((f) => f.path).sort();
  expect(paths).toHaveLength(3);
  expect(paths).toContain("media/red-dot.png");
  expect(paths).toContain("media/red-dot-2.png");
  expect(paths.some((p) => /^media\/paste-\d{8}-\d{6}\.png$/.test(p))).toBe(true);

  // The Files button counts them, and the preview (hidden until asked for) loads the images.
  await expect(page.getByRole("button", { name: "Files (3)" })).toBeVisible();
  await page.getByRole("button", { name: "Preview" }).click();
  const img = page.locator(".prose img[src*='/media/red-dot.png']");
  await expect(img).toHaveCount(1);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(2);
  expect(errors).toEqual([]);
});

test("a dropped non-image file becomes a link", async ({ page, context }) => {
  await logIn(context);
  await page.goto(base() + "/_/");
  await page.getByRole("button", { name: "New note" }).first().click();
  await expect(page).toHaveURL(/\/_\/items\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await page.locator(".cm-content").click();

  await page.locator(".cm-content").evaluate((el) => {
    const dt = new DataTransfer();
    dt.items.add(new File(["hello"], "Notes (draft).txt", { type: "text/plain" }));
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, composed: true, clientX: r.left + 5, clientY: r.top + 5, dataTransfer: dt }));
  });
  await expect.poll(() => api().text(id)).toContain("[Notes (draft).txt](./media/notes-draft.txt)");
  // CodeMirror's own drop handler (which inserts a file's text) stayed out of it.
  expect(await api().text(id)).not.toContain("hello");
});

test("a failed upload takes its placeholder back out and says why", async ({ page, context }) => {
  await logIn(context);
  await page.route("**/api/items/*/files/**", (route) =>
    route.fulfill({ status: 413, contentType: "application/json", body: JSON.stringify({ error: { code: "too_large", message: "item files would exceed 1 bytes" } }) }),
  );
  await page.goto(base() + "/_/");
  await page.getByRole("button", { name: "New note" }).first().click();
  await expect(page).toHaveURL(/\/_\/items\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await page.locator(".cm-content").click();
  await page.keyboard.type("Kept");
  await expect.poll(() => api().text(id)).toBe("Kept");

  await sendPng(page, "paste", "chart.png");
  await expect(page.getByText("Couldn't upload chart.png: item files would exceed 1 bytes")).toBeVisible();
  await expect(page.locator(".cm-content")).toHaveText("Kept");
  await expect.poll(() => api().text(id)).toBe("Kept");
});
