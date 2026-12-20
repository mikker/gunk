// iOS only opens the keyboard for focus inside the tap. Keep an editable
// textarea outside the routed tree until the real title can take focus.
function focusField(label: string) {
  const field = document.createElement("textarea");
  field.spellcheck = false;
  field.setAttribute("aria-label", label);
  Object.assign(field.style, {
    position: "fixed", top: "0", left: "0", opacity: "0", pointerEvents: "none", fontSize: "16px",
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
  return field;
}

export function beginBody() {
  return focusField("Body");
}

export function beginTitle() {
  const field = focusField("Title");
  field.value = "Untitled";
  field.maxLength = 200;
  field.select();
  const draft: DraftTitle = { field };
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

export type DraftTitle = { field: HTMLTextAreaElement; title?: string };
let pending: { id: string; draft: DraftTitle } | undefined;

export function passTitle(id: string, draft: DraftTitle) {
  pending = { id, draft };
}

export function takeTitle(id: string) {
  if (pending?.id !== id) return;
  const { draft } = pending;
  pending = undefined;
  return draft;
}
