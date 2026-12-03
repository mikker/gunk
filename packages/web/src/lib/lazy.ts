// The item page carries CodeMirror and Yjs (most of the bundle). It loads on
// demand, so login and the dashboard stay small; hovering an item prefetches it.

import type { ComponentType } from "preact";

export type ItemPageType = ComponentType<{ id: string }>;

export let itemPageLoaded: ItemPageType | null = null;
let loading: Promise<ItemPageType> | null = null;

export function loadItemPage(): Promise<ItemPageType> {
  loading ??= import("../pages/ItemPage").then((m) => (itemPageLoaded = m.ItemPage));
  return loading;
}
