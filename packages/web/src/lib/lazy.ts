// The item page carries CodeMirror and Yjs (most of the bundle). It loads on
// demand, so login and the dashboard stay small; hovering an item prefetches it.

import type { ComponentType } from "preact";

export type ItemPageType = ComponentType<{ id: string }>;

export let itemPageLoaded: ItemPageType | null = null;
let loading: Promise<ItemPageType> | null = null;

export function loadItemPage(): Promise<ItemPageType> {
  loading ??= import("../pages/ItemPage").then(
    (m) => (itemPageLoaded = m.ItemPage),
    (e: unknown) => {
      loading = null; // so a later call tries again
      throw e;
    },
  );
  return loading;
}

const RELOADED_AT = "gunk.chunkReloadAt";

/**
 * After a deploy, a tab still running the old build asks for a chunk the
 * server (and the new service worker) no longer has. Reloads into the new
 * build, at most once a minute so a chunk that's really missing doesn't loop.
 * False when it didn't.
 */
export function reloadForNewBuild(): boolean {
  const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
  if (Date.now() - last < 60_000) return false;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  location.reload();
  return true;
}
