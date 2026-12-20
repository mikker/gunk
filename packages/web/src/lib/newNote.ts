import { recoverText } from "../ui/DraftRecovery";
import { guardUnsaved } from "./unsaved";

// iOS only opens the keyboard for focus inside the tap. Keep an editable
// textarea outside the routed tree until the real title can take focus.
function focusField(label: "Body" | "Title") {
  const field = document.createElement("textarea");
  field.spellcheck = false;
  field.setAttribute("aria-label", label);
  Object.assign(field.style, {
    position: "fixed", top: "0", left: "0", opacity: "0", pointerEvents: "none", fontSize: "16px",
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
  const draft: NoteDraft = {
    field,
    title: label === "Body" ? "" : undefined,
    finish() {
      unguard();
      field.remove();
    },
    recover() {
      if (field.isConnected) recoverText(text());
      draft.finish();
    },
  };
  const text = () => {
    const title = draft.title ?? field.value;
    const body = draft.title === undefined ? "" : field.value;
    return [title === "Untitled" ? "" : title, body].filter(Boolean).join("\n\n");
  };
  // Only the synchronous dashboard → item handoff may leave with this draft.
  const unguard = guardUnsaved(() => pending?.draft !== draft && !!text());
  return draft;
}

export function beginBody() {
  return focusField("Body");
}

export function beginTitle() {
  const draft = focusField("Title");
  const { field } = draft;
  field.value = "Untitled";
  field.maxLength = 200;
  field.select();
  // Once Enter commits the title, subsequent keystrokes belong to the body.
  field.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      draft.title = field.value;
      field.value = "";
      field.removeAttribute("maxlength");
      field.setAttribute("aria-label", "Body");
      field.onkeydown = null;
    } else if (e.key === "Escape") {
      field.value = "Untitled";
      field.blur();
    }
  };
  return draft;
}

export type NoteDraft = { field: HTMLTextAreaElement; title?: string; finish(): void; recover(): void };
let pending: { id: string; draft: NoteDraft } | undefined;

export function passTitle(id: string, draft: NoteDraft) {
  pending = { id, draft };
}

export function takeTitle(id: string) {
  if (pending?.id !== id) return;
  const { draft } = pending;
  pending = undefined;
  return draft;
}
