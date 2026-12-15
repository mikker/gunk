// The Canvas template (packages/templates/canvas/index.html), made from the
// dashboard's "New canvas": the board pans and zooms, takes notes, images
// (picked, dropped, and pushed to ./frames/) and marks, keeps it all in
// gunk.data across a reload, shows an agent's rounds once there are several
// (with no duplicate for a pushed file the agent placed itself, nor anything
// written for a pushed file until someone touches it), and a view
// link can look but not change.

import { expect, type Page, test } from "@playwright/test";
import { api, base, fromPreview, logIn } from "./env";

// A 2x2 orange PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGN44GAARAwQCgAnjgVBWSiMTQAAAABJRU5ErkJggg==";

type Data = {
  rounds: Record<string, { n: number; ask?: string; kind?: string }>;
  cards: Record<string, { text: string; pos: { x: number; y: number; w: number } }>;
  frames: Record<string, { src: string; label: string; round?: string; pos?: { x: number; y: number; w: number }; pick?: string; auto?: boolean }>;
  images: Record<string, string>;
  marks: Record<string, { on: string; shape: { kind: string; x?: number; y?: number }; text?: string; status: string }>;
};

const data = async (id: string) => (await api().data(id)) as Data;
type Shown = { frames: Record<string, { src: string; removed?: boolean }>; marks: Record<string, { on: string; text?: string }> };
/** What the board draws: the data, with the files in ./frames/ and auto frames that gave way to an agent's. */
const shown = (page: Page) => page.evaluate(() => (window as unknown as { canvasDebug: { doc(): Shown } }).canvasDebug.doc());
const heroFrames = (frames: Shown["frames"]) => Object.entries(frames).filter(([, f]) => /hero/.test(f.src) && !f.removed).map(([k]) => k);
const view = (page: Page) => page.evaluate(() => (window as unknown as { canvasDebug: { view(): { x: number; y: number; z: number } } }).canvasDebug.view());
const connected = (page: Page) => page.waitForFunction(() => (window as unknown as { gunk: { status: string } }).gunk.status === "connected");

async function fit(canvas: Page) {
  await canvas.locator("#zoom-fit").click();
  // Fit updates the view immediately but paints the transform on the next frame.
  const z = (await view(canvas)).z;
  await expect(canvas.locator("#zoom-pct")).toHaveText(`${Math.round(z * 100)}%`);
  return z;
}

/** The frame on the board whose label reads `label`. */
async function frameBox(page: Page, label: string) {
  const id = await page.locator(".sc-label", { hasText: label }).getAttribute("data-id");
  const box = await page.locator(`.sc-frame[data-id="${id}"]`).boundingBox();
  if (!box) throw new Error(`no frame labelled ${label}`);
  return box;
}

test("a canvas from the dashboard: pan, zoom, notes, frames, marks, kept across a reload", async ({ page, context, browser }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  const watch = (p: Page) => {
    p.on("pageerror", (e) => errors.push(String(e)));
    p.on("console", (m) => m.type() === "error" && !fromPreview(m) && errors.push(m.text()));
  };
  watch(page);
  await logIn(context);
  await page.goto(base() + "/_/");

  // New canvas: from the menu beside New note. The app opens in a new tab; this one goes to the item.
  await page.getByRole("button", { name: "New from a template" }).click();
  const [canvas] = await Promise.all([context.waitForEvent("page"), page.getByRole("menuitem", { name: "New canvas" }).click()]);
  watch(canvas);
  await expect(page).toHaveURL(/\/_\/items\/[^/?]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await canvas.setViewportSize({ width: 1280, height: 800 });
  await canvas.waitForURL(/\/c\/[^/]+\/$/);
  await connected(canvas);
  const item = await api().json<{ item: { title: string; tags: string[]; hasIndexHtml: boolean } }>("GET", `/api/items/${id}?body=0&data=0`);
  expect(item.item).toMatchObject({ title: "Canvas", tags: ["canvas"], hasIndexHtml: true });
  await expect(canvas.locator(".sc-sticky")).toBeVisible();
  await expect(canvas.locator("#readonly")).toBeHidden();

  // The brief.
  await canvas.locator(".sc-sticky").dblclick();
  await expect(canvas.locator(".sc-sticky textarea")).toBeFocused();
  await canvas.keyboard.type("Logo directions");
  await canvas.keyboard.press("Control+Enter");
  await expect.poll(async () => (await data(id)).rounds.brief?.ask).toBe("Logo directions");

  // Zoom: the buttons, ⌘/Ctrl+wheel about the pointer, and Fit. Pan: Space+drag.
  const z0 = (await view(canvas)).z;
  await canvas.locator("#zoom-in").click();
  await expect.poll(async () => (await view(canvas)).z).toBeCloseTo(z0 * 1.25, 3);
  await canvas.mouse.move(640, 400);
  await canvas.keyboard.down("Control");
  await canvas.mouse.wheel(0, 40);
  await canvas.keyboard.up("Control");
  await expect.poll(async () => (await view(canvas)).z).toBeLessThan(z0 * 1.25);
  const before = await view(canvas);
  await canvas.keyboard.down(" ");
  await canvas.mouse.move(600, 600);
  await canvas.mouse.down();
  await canvas.mouse.move(700, 650, { steps: 4 });
  await canvas.mouse.up();
  await canvas.keyboard.up(" ");
  const panned = await view(canvas);
  expect(panned.x - before.x).toBeCloseTo(100, 0);
  expect(panned.y - before.y).toBeCloseTo(50, 0);
  await expect(canvas.locator("#zoom-pct")).toHaveText(`${Math.round(panned.z * 100)}%`);

  // A note.
  await canvas.locator("#add-note").click();
  await expect(canvas.locator(".sc-note textarea")).toBeFocused();
  await canvas.keyboard.type("**B** reads best");
  await canvas.keyboard.press("Control+Enter");
  await expect(canvas.locator(".sc-note strong")).toHaveText("B");
  await expect.poll(async () => Object.values((await data(id)).cards).map((c) => c.text)).toEqual(["**B** reads best"]);

  // A frame from the image picker, and one dropped on the board: both kept in data as images.
  const bytes = Buffer.from(PNG, "base64");
  await canvas.locator("#file").setInputFiles({ name: "Picked.png", mimeType: "image/png", buffer: bytes });
  await expect(canvas.locator(".sc-label", { hasText: "Picked" })).toBeVisible();
  await canvas.locator("#board").evaluate((el, png) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "Dropped.png", { type: "image/png" }));
    const at = { clientX: 900, clientY: 500, bubbles: true, cancelable: true, dataTransfer: dt };
    el.dispatchEvent(new DragEvent("dragenter", at));
    el.dispatchEvent(new DragEvent("dragover", at));
    el.dispatchEvent(new DragEvent("drop", at));
  }, PNG);
  await expect(canvas.locator(".sc-label", { hasText: "Dropped" })).toBeVisible();
  await expect.poll(async () => {
    const d = await data(id);
    return Object.values(d.frames).map((f) => [f.label, f.src.startsWith("image:") && d.images[f.src.slice(6)]?.startsWith("data:image/")]);
  }).toEqual([["Picked", true], ["Dropped", true]]);
  await expect(canvas.locator(".sc-label", { hasText: "Picked" }).locator(".sc-label__badge")).toHaveText("A");
  await expect(canvas.locator(".sc-label", { hasText: "Dropped" }).locator(".sc-label__badge")).toHaveText("B");
  // People never deal in rounds: the frames went in one quietly, with no head over it.
  await expect(canvas.locator("#add-round")).toHaveCount(0);
  await expect(canvas.locator(".sc-head")).toHaveCount(0);

  // Move a frame by dragging it.
  const z = await fit(canvas);
  let box = await frameBox(canvas, "Dropped");
  const startPos = Object.values((await data(id)).frames).find((f) => f.label === "Dropped")!.pos!;
  await canvas.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await canvas.mouse.down();
  await canvas.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 5 });
  await canvas.mouse.up();
  await expect.poll(async () => Object.values((await data(id)).frames).find((f) => f.label === "Dropped")!.pos!.x).toBeCloseTo(startPos.x + 80 / z, -1);

  // Pick it.
  await canvas.locator(".sc-label", { hasText: "Dropped" }).getByRole("button", { name: /Pick/ }).click();
  await expect.poll(async () => Object.values((await data(id)).frames).find((f) => f.label === "Dropped")!.pick).toBe("chosen");

  // A pin on the picked frame, with a note.
  await canvas.keyboard.press("c");
  box = await frameBox(canvas, "Picked");
  await canvas.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await expect(canvas.locator(".sc-pop textarea")).toBeFocused();
  await canvas.keyboard.type("Bigger header");
  await canvas.keyboard.press("Enter");
  await expect(canvas.locator(".sc-pin__dot", { hasText: "1" })).toBeVisible();
  await expect.poll(async () => Object.values((await data(id)).marks)).toEqual([
    expect.objectContaining({ shape: expect.objectContaining({ kind: "note", x: 0.25, y: 0.5 }), text: "Bigger header", status: "pending" }),
  ]);
  await expect(canvas.locator("#marks-count")).toHaveText("1");

  // Resolve it from the tray.
  await canvas.keyboard.press("v");
  await canvas.locator("#marks-toggle").click();
  await expect(canvas.locator(".sc-tray__mark")).toContainText("Bigger header");
  await canvas.getByRole("checkbox", { name: "Resolve mark 1" }).click();
  await expect.poll(async () => Object.values((await data(id)).marks)[0]?.status).toBe("resolved");
  await expect(canvas.locator("#marks-count")).toHaveText("");

  // An image pushed to ./frames/ (as an agent would) turns up as a frame of its own: drawn, not written to data.
  await api().putFile(id, "frames/hero.png", bytes, "image/png");

  // All of it, after a reload.
  await canvas.reload();
  await connected(canvas);
  await expect(canvas.locator(".sc-sticky")).toContainText("Logo directions");
  await expect(canvas.locator(".sc-note")).toContainText("B reads best");
  await expect(canvas.locator(".sc-label", { hasText: "Picked" })).toBeVisible();
  await expect(canvas.locator(".sc-label.is-chosen", { hasText: "Dropped" })).toBeVisible();
  await expect(canvas.locator(".sc-pin.is-resolved")).toHaveCount(1);
  await expect(canvas.locator(".sc-label", { hasText: "hero" })).toBeVisible();
  await expect(canvas.locator(".sc-frame").filter({ has: canvas.locator('img[src="./frames/hero.png"]') })).toBeVisible();
  expect(Object.values((await data(id)).frames).filter((f) => /hero/.test(f.src))).toEqual([]);

  // A mark on hero writes its frame to data. Then an agent places the same file itself, in a second round, written
  // without "./": the auto frame gives way (its mark shows on the agent's), and both rounds get their heads.
  // The pushed frame can be outside the restored viewport.
  await fit(canvas);
  await canvas.keyboard.press("c");
  box = await frameBox(canvas, "hero");
  await canvas.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(canvas.locator(".sc-pop textarea")).toBeFocused();
  await canvas.keyboard.type("Hero note");
  await canvas.keyboard.press("Enter");
  await canvas.keyboard.press("v");
  await expect.poll(async () => Object.values((await data(id)).marks).some((m) => m.text === "Hero note")).toBe(true);
  expect(Object.values((await data(id)).frames).filter((f) => /hero/.test(f.src))).toEqual([
    expect.objectContaining({ src: "./frames/hero.png", label: "hero", auto: true, round: "r1" }),
  ]);
  await api().json("PATCH", `/api/items/${id}/data`, {
    rounds: { r2: { id: "r2", n: 2, kind: "Hero pass", at: Date.now() } },
    frames: { r2a: { id: "r2a", round: "r2", src: "frames/hero.png", label: "Hero", at: Date.now() } },
  });
  await expect.poll(async () => heroFrames((await shown(canvas)).frames)).toEqual(["r2a"]);
  expect(Object.values((await shown(canvas)).marks).find((m) => m.text === "Hero note")?.on).toBe("r2a");
  await expect(canvas.locator(".sc-label__text", { hasText: /^hero$/ })).toHaveCount(0);
  await expect(canvas.locator(".sc-label__text", { hasText: /^Hero$/ })).toHaveCount(1);
  await expect(canvas.locator(".sc-head", { hasText: "Round 1" })).toBeVisible();
  await expect(canvas.locator(".sc-head", { hasText: "Round 2" })).toContainText("Hero pass");
  // Nor after a reload.
  await canvas.reload();
  await connected(canvas);
  await expect(canvas.locator(".sc-label__text", { hasText: /^Hero$/ })).toBeVisible();
  await expect(canvas.locator(".sc-label__text", { hasText: /^hero$/ })).toHaveCount(0);
  await expect.poll(async () => heroFrames((await shown(canvas)).frames)).toEqual(["r2a"]);
  await expect.poll(async () => Object.values((await shown(canvas)).marks).find((m) => m.text === "Hero note")?.on).toBe("r2a");

  // A view link: everything shows, nothing can change; the owner sees the viewer arrive.
  // Sharing changes the item's access, which fences the canvas tab's capability (4003):
  // reopen it with a fresh one, so the owner is surely connected when the viewer arrives.
  const share = await api().share(id, "read");
  await canvas.goto(await api().open(id));
  await connected(canvas);
  const viewer = await browser.newPage();
  watch(viewer);
  await viewer.goto(share.viewUrl! + "#as=Viewer");
  await connected(viewer);
  await expect(viewer.locator("#readonly")).toBeVisible();
  await expect(viewer.locator("#add-note")).toBeHidden();
  await expect(viewer.locator("#add-image")).toBeHidden();
  await expect(viewer.locator('[data-tool="comment"]')).toBeHidden();
  await expect(viewer.locator(".sc-note")).toContainText("B reads best");
  await viewer.locator(".sc-sticky").dblclick();
  await expect(viewer.locator(".sc-sticky textarea")).toHaveCount(0);
  await expect(canvas.locator(".sc-face", { hasText: "V" })).toBeVisible();
  await viewer.close();

  expect(errors).toEqual([]);
});
