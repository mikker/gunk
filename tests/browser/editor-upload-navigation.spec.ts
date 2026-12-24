import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

for (const success of [true, false]) {
  test(`a synced upload placeholder blocks navigation until ${success ? "success" : "failure"}`, async ({ page, context }) => {
    await logIn(context);
    const { item } = await api().create({ title: `Upload ${crypto.randomUUID()}` });
    const target = `Target ${crypto.randomUUID()}`;
    await api().create({ title: target });
    const gate = Promise.withResolvers<void>();
    await page.route("**/files/media/note.txt", async route => {
      await gate.promise;
      if (success) await route.continue();
      else await route.fulfill({ status: 500 });
    });
    await page.goto(base() + "/_/");
    await page.locator(`a[href="/_/items/${item.id}"]`).first().click();
    const editor = page.locator(".cm-content");
    await editor.focus();
    const url = page.url();
    const crumb = page.locator("a.crumb");
    try {
      await editor.evaluate(el => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File(["notes"], "note.txt", { type: "text/plain" }));
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, composed: true, cancelable: true }));
      });
      await expect.poll(() => api().text(item.id)).toContain("Uploading note.txt");
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox", { name: "Find or run a command" }).fill(target);
      await page.getByRole("option", { name: target, exact: true }).click();
      await expect(page.getByText(/Wait for your edits/)).toBeVisible();
      await expect(page).toHaveURL(url);
      await page.goBack();
      await expect(page).toHaveURL(url);
      await crumb.click();
      await expect(page).toHaveURL(url);
    } finally {
      gate.resolve();
    }
    const settled = success ? "[note.txt](./media/note.txt)" : "";
    await expect.poll(() => api().text(item.id)).toBe(settled);
    await crumb.click();
    await expect(page).toHaveURL(base() + "/_/");
  });
}
