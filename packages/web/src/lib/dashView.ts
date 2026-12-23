// The dashboard's layout, grid (cards with previews) or list (one row each).
// Remembered per browser, as the scope is.

export type DashView = "grid" | "list";

const KEY = "gunk.dashView";

export function parseView(v: string | null | undefined): DashView {
  return v === "list" ? "list" : "grid";
}

export function readView(): DashView {
  try {
    return parseView(localStorage.getItem(KEY));
  } catch {
    return "grid";
  }
}

export function writeView(v: DashView): void {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // Storage blocked: it holds for this page only.
  }
}
