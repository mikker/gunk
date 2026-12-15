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
