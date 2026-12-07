// The item page carries CodeMirror and Yjs (most of the bundle). It loads on
// demand, so login and the dashboard stay small; hovering an item prefetches it.

import type { ComponentType } from "preact";

/** A page in its own chunk: loads once, retries after a failure. */
export type Loader<P> = { load(): Promise<ComponentType<P>>; loaded: ComponentType<P> | null };

export function loader<P>(f: () => Promise<ComponentType<P>>): Loader<P> {
  let loading: Promise<ComponentType<P>> | null = null;
  const l: Loader<P> = {
    loaded: null,
    load() {
      loading ??= f().then(
        (c) => (l.loaded = c),
        (e: unknown) => {
          loading = null; // so a later call tries again
          throw e;
        },
      );
      return loading;
    },
  };
  return l;
}

export type ItemPageType = ComponentType<{ id: string }>;

export const itemPage: Loader<{ id: string }> = loader(() => import("../pages/ItemPage").then((m) => m.ItemPage));
/** Settings (profile, tokens, teams and the admin's pages) are rare: their own chunk. */
export const settingsPage: Loader<{ section: string | null }> = loader(() => import("../pages/Settings").then((m) => m.Settings));
export const invitePage: Loader<{ onSignedIn: () => void }> = loader(() => import("../pages/Invite").then((m) => m.Invite));
export const devicePage: Loader<object> = loader(() => import("../pages/Device").then((m) => m.Device));

export function loadItemPage(): Promise<ItemPageType> {
  return itemPage.load();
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
