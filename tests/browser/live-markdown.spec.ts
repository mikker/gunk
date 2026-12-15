import { expect, test } from "@playwright/test";
import { invitePerson, rand, teamOf } from "../lib/auth";
import { api, base, logIn } from "./env";

const body = `## Saturday morning

Start at **Nyhavn** and follow the *harbour* south.

> Meet by the yellow house at nine.

- [ ] Pick up bread
- [x] Pack coffee
- Bring a raincoat

See the [route](https://example.org) or use \`meet\`.

![Coast](./media/coast.svg)`;
const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 180" width="600" height="180"><path fill="#f4ddb9" d="M0 0h600v180H0z"/><circle fill="#ef7950" cx="411" cy="78" r="44"/><path fill="#638481" d="M0 94H600V180H0z"/><path fill="#294954" d="M0 60L270 180H0zM600 83L390 180H600z"/><path fill="white" d="M301 63v62h-34zM307 80v45h22z"/></svg>`;

for (const mobile of [false, true]) test.describe(mobile ? "phone" : "desktop", () => {
  test.use({ isMobile: mobile, hasTouch: mobile, viewport: { width: mobile ? 390 : 1100, height: 844 } });
  test("active and Preview tasks toggle independently of typing and HTML", async ({ page, context }) => {
    await logIn(context);
    const seed = '```\r\n- [ ] Same\r\n```\r\n\r\nRaw: <input type="checkbox" data-task="0">\r\n\r\n- [ ] Same\r\n  - [ ] Same';
    const { item } = await api().create({ title: "Checklist", body: seed });
    await page.goto(`${base()}/_/items/${item.id}`);
    const editor = page.locator(".cm-content");
    const box = editor.getByRole("checkbox").last();
    await expect(editor.getByRole("checkbox")).toHaveCount(2);
    await editor.locator(".cm-line").last().click();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await page.keyboard.press("Home");
    await expect(editor.locator(".cm-line").last()).toContainText("[ ]");
    await page.keyboard.press("End");
    await expect(editor.getByRole("checkbox")).toHaveCount(2);
    const edited = seed + "!";
    const done = edited.replace("  - [ ]", "  - [x]");
    if (mobile) await box.tap(); else await box.click();
    await expect.poll(() => api().text(item.id)).toBe(done);
    await expect(editor).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(edited);
    if (mobile) {
      await page.getByRole("button", { name: "More actions" }).tap();
      await page.getByRole("menuitem", { name: "Show preview" }).tap();
    } else await page.getByRole("button", { name: "Preview", exact: true }).click();
    const boxes = page.locator(".pane-side input");
    await expect(boxes.first()).toBeDisabled();
    await expect(boxes).toHaveCount(3);
    const preview = boxes.last();
    if (mobile) await preview.tap(); else await preview.click();
    await expect.poll(() => api().text(item.id)).toBe(done);
    await expect(box).toBeChecked();
    if (process.env.GUNK_E2E_SHOTS) await page.screenshot({ path: `${process.env.GUNK_E2E_SHOTS}/tasks-${mobile}.png` });
    if (mobile) await preview.tap(); else await preview.click();
    await expect.poll(() => api().text(item.id)).toBe(edited);
    await editor.locator(".cm-line").last().click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(done);
    if (mobile) await box.tap(); else await box.click();
    await expect.poll(() => api().text(item.id)).toBe(edited);
  });

  test("live Markdown edits and undo share the same body as source", async ({ page, context }) => {
    await logIn(context);
    const { item } = await api().create({ title: "Harbour walk", body });
    await api().putFile(item.id, "media/coast.svg", art, "image/svg+xml");
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(`${base()}/_/items/${item.id}`);
    const editor = page.locator(".cm-content");
    const box = editor.getByRole("checkbox", { name: "Pick up bread" });
    await expect(box).toBeVisible();
    await expect(editor.getByRole("link", { name: "route" })).toHaveAttribute("href", "https://example.org");
    await expect.poll(() => editor.locator("img.md-picture").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(600);
    await expect(editor).not.toContainText("**");
    if (process.env.GUNK_E2E_SHOTS) await page.screenshot({ path: `${process.env.GUNK_E2E_SHOTS}/${mobile ? "mobile" : "desktop"}.png` });
    if (mobile) await box.tap(); else await box.click();
    await expect.poll(() => api().text(item.id)).toBe(body.replace("[ ]", "[x]"));
    const line = editor.locator(".cm-line").filter({ hasText: "Nyhavn" });
    if (mobile) await line.tap(); else await line.click();
    await expect(line).toContainText("**Nyhavn**");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(body);
    const source = page.getByRole("button", { name: "Source" });
    await source.click();
    await expect(editor).toContainText("![Coast](./media/coast.svg)");
    await source.click();
    await expect(box).not.toBeChecked();
    // Serve the link locally, including the popup's first request.
    await context.route("https://example.org/**", route => route.fulfill({ body: "Local route" }));
    const opened = context.waitForEvent("page", { timeout: 3000 });
    const link = editor.getByRole("link", { name: "route" });
    if (mobile) await link.tap(); else await link.click();
    await expect(await opened).toHaveURL("https://example.org/");
    expect(errors).toEqual([]);
  });
});

test("team reader can inspect Markdown but not toggle tasks", async ({ page }) => {
  const team = teamOf(await api().json("POST", "/api/teams", { slug: `md-${rand()}`, name: "Walks" }));
  const owner = await invitePerson(api(), { name: "Jo", teamId: team.id, teamRole: "owner" });
  const reader = await invitePerson(api(), { name: "Lee", teamId: team.id, teamRole: "member" });
  const { item } = await owner.api.create({ title: "Walk", teamId: team.id, teamAccess: "read", body: "- [ ] Walk" });
  await page.goto(base() + "/_/login");
  await page.getByLabel(/email/i).fill(reader.email);
  await page.getByLabel(/^password/i).fill(reader.password);
  await page.getByRole("button", { name: /log in|sign in/i }).click();
  await expect(page).not.toHaveURL(/\/_\/login/);
  await page.goto(`${base()}/_/items/${item.id}`);
  await expect(page.locator(".cm-content input")).toBeDisabled();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.locator(".pane-side input")).toBeDisabled();
  await page.getByRole("button", { name: "Source" }).click();
  await expect(page.locator(".cm-content")).toHaveText("- [ ] Walk");
  await expect(page.locator(".cm-content")).not.toBeEditable();
});

test("typing in a long note keeps the DOM bounded", async ({ page, context }) => {
  await logIn(context);
  const seed = "Start here\n\n" + "## Walk\n\n- [ ] Pack **lunch**\n- Check the `route`\n\n".repeat(2000);
  const { item } = await api().create({ title: "Field notes", body: seed });
  await page.goto(`${base()}/_/items/${item.id}`);
  await page.getByText("Start here", { exact: true }).click();
  const sample = "abcdefghijklmnopqrstuvwxyz".repeat(3);
  await page.evaluate(() => {
    document.addEventListener("keydown", () => performance.mark("down"));
    document.addEventListener("keyup", () => performance.measure("key", "down"));
  });
  await page.keyboard.type(sample);
  const times = await page.evaluate(() => performance.getEntriesByName("key").map(e => e.duration).sort((a,b) => a-b));
  expect(times).toHaveLength(sample.length);
  console.log(`10k lines, ${times.length} keydown→keyup samples: median ${times[39]?.toFixed(1)} ms, p95 ${times[74]?.toFixed(1)} ms`);
  expect(await page.locator(".cm-line").count()).toBeLessThan(500);
  await expect.poll(() => api().text(item.id).then(s => s.includes(sample))).toBe(true);
});

test("copy includes the Markdown and composition commits once", async ({ page, context }) => {
  await logIn(context);
  const text = "## Hello\n\n**World**\n\n- [ ] Task";
  const { item } = await api().create({ title: "Composition", body: text });
  await page.goto(`${base()}/_/items/${item.id}`);
  const editor = page.locator(".cm-content");
  await editor.getByText("World", { exact: true }).first().click();
  await page.keyboard.press("ControlOrMeta+a");
  const copied = await editor.evaluate(el => {
    const clipboardData = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData("text/plain");
  });
  expect(copied).toBe(text);
  await page.keyboard.press("ArrowRight");
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "日本" });
  await expect.poll(() => api().text(item.id)).toBe(text + "日本");
});
