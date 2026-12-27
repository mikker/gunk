// Key bindings as actions write them ("mod+k", "mod+shift+\\"): parsed, matched
// against a keydown and shown as a hint. `mod` is ⌘ or Ctrl, on any platform.

export type Chord = { mod: boolean; shift: boolean; alt: boolean; key: string };

export function parseKeys(keys: string): Chord {
  // The key itself may be "+": take the last part as is.
  const parts = keys.toLowerCase().split(/\+(?!$)/);
  const key = parts.pop() ?? "";
  return { mod: parts.includes("mod"), shift: parts.includes("shift"), alt: parts.includes("alt"), key };
}

// With Option, a Mac types another character (⌥M is "µ"): a letter chord with ⌘⌥ matches by its key code.
// Only with ⌘: elsewhere Ctrl+Alt is AltGr, which types that character (AltGr+M is "µ" on a German layout).
type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"> & { code?: string };

export function matchesKeys(chord: Chord, e: KeyLike): boolean {
  return (e.metaKey || e.ctrlKey) === chord.mod && e.shiftKey === chord.shift && e.altKey === chord.alt &&
    (e.key.toLowerCase() === chord.key || (chord.alt && e.metaKey && e.code === `Key${chord.key.toUpperCase()}`));
}

/** "⌘K" on a Mac, "Ctrl+K" elsewhere. */
export function formatKeys(keys: string, mac: boolean): string {
  const { mod, shift, alt, key } = parseKeys(keys);
  const k = key.length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1);
  if (mac) return `${alt ? "⌥" : ""}${shift ? "⇧" : ""}${mod ? "⌘" : ""}${k}`;
  return [mod && "Ctrl", alt && "Alt", shift && "Shift", k].filter(Boolean).join("+");
}

/** For aria-keyshortcuts: both of mod's keys. */
export function ariaKeys(keys: string): string {
  const { mod, shift, alt, key } = parseKeys(keys);
  const rest = [alt && "Alt", shift && "Shift", key].filter(Boolean).join("+");
  return mod ? `Meta+${rest} Control+${rest}` : rest;
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Typing goes here: a field, a text area, the editor. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");
}
