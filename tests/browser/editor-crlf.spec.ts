import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

test("CRLF offsets survive task undo, typing and remote multiline paste", async ({ page, context }) => {
  await logIn(context);
  const body = "🌊 Walk\r\n\r\n- [ ] Bread\r\n- [ ] Coffee\r\n\r\nEnd";
  const { item } = await api().create({ title: "CRLF", body });
  const peer = await context.newPage();
  const url = `${base()}/_/items/${item.id}`;
  await Promise.all([page.goto(url), peer.goto(url)]);
  const editor = page.locator(".cm-content");
  const box = editor.getByRole("checkbox", { name: "Coffee" });
  const remote = peer.locator(".cm-content");
  const remoteBox = remote.getByRole("checkbox", { name: "Coffee" });
  await expect(remoteBox).toBeVisible();
  await box.click();
  await expect(remoteBox).toBeChecked();
  await expect.poll(() => api().text(item.id)).toBe(body.replace("[ ] Coffee", "[x] Coffee"));
  await editor.locator(".cm-line").last().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(remoteBox).not.toBeChecked();
  await expect.poll(() => api().text(item.id)).toBe(body);

  // Edit opposite ends; then type after the other writer's CRLF insertion.
  await remote.locator(".cm-line").first().click();
  await peer.keyboard.press("Home");
  await editor.locator(".cm-line").last().click();
  await page.keyboard.press("End");
  const prefix = "Morning\r\nRoute\r\n";
  await Promise.all([
    remote.evaluate((el, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, prefix),
    page.keyboard.type("ing"),
  ]);
  await expect(editor).toContainText("Morning");
  await page.keyboard.type("!");
  await expect(remote).toContainText("Ending!");
  await expect.poll(() => api().text(item.id)).toBe(prefix + body + "ing!");
});

test.describe("typing over multiple lines", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 740 } });

  for (const eol of ["\r\n", "\n"]) {
    test(`preserves the unselected suffix and undoes exactly (${eol === "\n" ? "LF" : "CRLF"})`, async ({ page, context }) => {
      await logIn(context);
      const body = `Ferry${eol}next`;
      const { item } = await api().create({ body });
      await page.goto(`${base()}/_/items/${item.id}`);
      const lines = page.locator(".cm-line");
      await expect(lines.last()).toHaveText("next");
      await lines.first().click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.type("X");
      await expect.poll(() => api().text(item.id)).toBe("Xext");
      await expect(lines).toHaveCount(1);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => api().text(item.id)).toBe(body);

      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("Y");
      await expect.poll(() => api().text(item.id)).toBe("Y");
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => api().text(item.id)).toBe(body);
    });
  }
});

test.describe("list Return", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 740 } });

  test("keyboard and insertParagraph stage one task, exit and undo", async ({ page, context }) => {
    await logIn(context);
    const body = "- [x] Coffee\r\n- [x] Tea";
    const { item } = await api().create({ body });
    await page.goto(`${base()}/_/items/${item.id}`);
    const editor = page.locator(".cm-content");
    // The initial empty line can be visible before the Yjs body arrives.
    await editor.locator(".cm-line").filter({ hasText: "Tea" }).tap();
    await page.keyboard.press("End");
    const paragraph = (isComposing = false) => editor.evaluate((el, isComposing) =>
      !el.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true, isComposing })), isComposing);
    expect(await paragraph(true)).toBe(false);
    await page.keyboard.down("Enter");
    expect(await paragraph()).toBe(true);
    await page.keyboard.up("Enter");
    const staged = body + "\r\n- [ ] ";
    await expect.poll(() => api().text(item.id)).toBe(staged);
    expect(await paragraph()).toBe(true);
    await expect.poll(() => api().text(item.id)).toBe(body + "\r\n");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(staged);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api().text(item.id)).toBe(body);
    expect(await paragraph()).toBe(true);
    await page.keyboard.type("Milk");
    await expect.poll(() => api().text(item.id)).toBe(staged + "Milk");
  });
});
