// New note and New <template>, from anywhere: the dashboard's buttons, ⌘K on any page.

import { useEffect, useState } from "preact/hooks";
import { Api, type CreateInput } from "../lib/api";
import { loadItemPage } from "../lib/lazy";
import { beginTitle, type NoteDraft, passTitle, takeTitle } from "../lib/newNote";
import { navigate } from "../lib/router";
import { createFromTemplate } from "../lib/templates";
import { toastError } from "../ui/kit";

let creating = false;
const listeners = new Set<() => void>();
function setCreating(on: boolean) {
  creating = on;
  for (const l of listeners) l();
}
export const isCreating = () => creating;

export function useCreating(): boolean {
  const [on, set] = useState(creating);
  useEffect(() => {
    const l = () => set(creating);
    listeners.add(l);
    l();
    return () => void listeners.delete(l);
  }, []);
  return on;
}

/** Filtered to a team: new items go to it, editable by the team (PLAN-AUTH §4.1). */
const newIn = (team: string | null | undefined): Partial<CreateInput> => (team ? { teamId: team, teamAccess: "write" } : {});

let starting: NoteDraft | null = null;
/** The page that started a note went away before it opened: keep what was typed. */
export function abandonNewNote() {
  starting?.recover();
  starting = null;
}

export async function newNote(team?: string | null): Promise<void> {
  if (creating) return;
  // Synchronously, in the tap: iOS opens the keyboard only for focus inside it.
  const draft = beginTitle();
  starting = draft;
  setCreating(true);
  // Warm the chunk so ItemPage can claim the field in the navigation commit.
  const page = loadItemPage().catch(() => null);
  try {
    const { item } = await Api.create({ title: "Untitled", ...newIn(team) });
    await page;
    if (!draft.field.isConnected) return;
    starting = null;
    passTitle(item.id, draft);
    navigate(`/items/${item.id}?new`);
    // Blocked navigation, login redirect or chunk failure: nobody claimed it.
    queueMicrotask(() => takeTitle(item.id)?.recover());
  } catch (e) {
    draft.recover();
    toastError(e);
  } finally {
    if (starting === draft) starting = null;
    setCreating(false);
  }
}

/**
 * A new item from a template: the app opens in a new tab (opened now, so it isn't blocked as a popup), and this
 * tab goes to the item.
 */
export async function newFromTemplate(name: string, team?: string | null): Promise<void> {
  const tab = window.open("about:blank", "_blank");
  setCreating(true);
  try {
    const item = await createFromTemplate(name, newIn(team));
    if (tab) {
      const { url } = await Api.open(item.id, "write");
      tab.opener = null;
      tab.location.href = url;
    }
    navigate(`/items/${item.id}`);
  } catch (e) {
    tab?.close();
    toastError(e);
  } finally {
    setCreating(false);
  }
}
