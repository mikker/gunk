// The registry: every action, run by id from buttons, menus, keys and ⌘K.

import { useEffect } from "preact/hooks";
import { type MenuItem, toastError } from "../ui/kit";
import { appActions } from "./app";
import { itemActions } from "./item";
import { isEditable, matchesKeys, parseKeys } from "./keys";
import { type Action, type ActionContext, allowed, applies, currentContext, iconOf, offered, titleOf } from "./registry";

export * from "./registry";

export const ACTIONS: readonly Action[] = [...itemActions, ...appActions];
const byId = new Map(ACTIONS.map((a) => [a.id, a]));

export function action(id: string): Action {
  const a = byId.get(id);
  if (!a) throw new Error(`No action ${id}`);
  return a;
}

/**
 * Run `id` with the context as it is, plus `extra` (a page's or card's own part). From code (a button, a menu)
 * it runs regardless of `when`: what offered it decided.
 */
export function runAction(id: string, extra?: Partial<ActionContext>): void {
  const ctx = currentContext(extra);
  try {
    void Promise.resolve(action(id).run(ctx)).catch(toastError);
  } catch (e) {
    toastError(e);
  }
}

/** Menu items for these actions: left out where they don't apply, disabled where they may not run. */
export function actionMenuItems(ids: readonly string[], extra?: Partial<ActionContext>): MenuItem[] {
  const ctx = currentContext(extra);
  return ids.flatMap((id) => {
    const a = action(id);
    if (!applies(a, ctx)) return [];
    const item: MenuItem = { label: titleOf(a, ctx), icon: iconOf(a, ctx), onSelect: () => runAction(id, extra) };
    if (!allowed(a, ctx)) item.disabled = true;
    if (a.danger) item.danger = true;
    if (a.hint) item.hint = a.hint;
    return [item];
  });
}

const bound = ACTIONS.filter((a) => a.keys).map((a) => ({ a, chord: parseKeys(a.keys!) }));

/**
 * The one keyboard dispatcher: binds every action's `keys`, in the capture phase so it comes before the editor.
 * In a field or the editor only chords with ⌘/Ctrl or Alt fire: plain keys there are typing.
 */
export function useKeyBindings(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const hit = bound.find(({ chord }) => matchesKeys(chord, e));
      if (!hit || (!hit.chord.mod && !hit.chord.alt && isEditable(e.target))) return;
      const ctx = currentContext();
      if (!offered(hit.a, ctx)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) runAction(hit.a.id);
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);
}
