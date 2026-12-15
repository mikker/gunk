// New items from @gunk/templates. The list is tiny; a template's files load
// only when one is used (its own chunk), so the dashboard stays small.

import type { OwnerItemMeta } from "@gunk/shared";
import { createInput, loadTemplate } from "@gunk/templates";
import { Api, type CreateInput } from "./api";

export { TEMPLATES, type TemplateInfo } from "@gunk/templates";

/** Prefetches a template's chunk (on hover), so making one is quick. */
export function preloadTemplate(name: string): void {
  void loadTemplate(name).catch(() => {});
}

/**
 * Creates an item from the template called `name`: its title, tags and seed
 * data (and `extra`: the team it goes to), then its files. An item whose files didn't all upload is deleted, so a
 * half-made app doesn't linger.
 */
export async function createFromTemplate(name: string, extra: Partial<CreateInput> = {}): Promise<OwnerItemMeta> {
  const t = await loadTemplate(name);
  const { item } = await Api.create({ ...createInput(t), ...extra });
  try {
    for (const f of t.files) await Api.putFile(item.id, f.path, new Blob([f.content], { type: f.contentType }));
  } catch (e) {
    await Api.remove(item.id).catch(() => {});
    throw e;
  }
  return item;
}
