// Whether ⌘K is open: its trigger buttons and the key toggle it; the dialog (App) shows it.

import { useEffect, useState } from "preact/hooks";

let open = false;
const listeners = new Set<() => void>();

export function setPaletteOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}

export function togglePalette(): void {
  setPaletteOpen(!open);
}

export function usePaletteOpen(): boolean {
  const [on, set] = useState(open);
  useEffect(() => {
    const l = () => set(open);
    listeners.add(l);
    l();
    return () => void listeners.delete(l);
  }, []);
  return on;
}
