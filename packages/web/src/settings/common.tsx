// Bits every Settings section uses.

import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import { copyText } from "../lib/clipboard";
import { Button, toast, toastError } from "../ui/kit";

/** Signed out from Settings (the menu, or "log out everywhere"): start over at the login page. */
export const toLogin = () => location.assign("/_/login");

export function Section({ title, children, actions }: { title: string; children: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <section class="set-section">
      <div class="set-head">
        <h2>{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A secret or link shown once (a new token, an invite or reset link), with Copy. */
export function Reveal({ label, value, note, onDone }: { label: string; value: string; note: string; onDone: () => void }) {
  return (
    <div class="reveal" role="status">
      <p>{note}</p>
      <div class="link-field">
        <input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <Button
          variant="ghost"
          icon="link"
          title="Copy"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={async () => toast((await copyText(value)) ? "Copied" : "Couldn't copy. Select it and copy it.")}
        />
      </div>
      <Button onClick={onDone}>Done</Button>
    </div>
  );
}

/** Loads `f` on mount, when `deps` change, and on `reload()`; errors toast and leave `empty`. */
export function useLoad<T>(f: () => Promise<T>, empty: T, deps: unknown[] = []): { data: T | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    f().then(
      (d) => live && setData(d),
      (e: unknown) => {
        if (!live) return;
        toastError(e);
        setData(empty);
      },
    );
    return () => {
      live = false;
    };
  }, [n, ...deps]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { data, reload };
}

/** Runs an action with a busy flag; errors toast. Resolves to whether it worked. */
export function useAction(): [boolean, (f: () => Promise<unknown>, done?: string) => Promise<boolean>] {
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await f();
      if (done) toast(done);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
}

export function shortDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";
}
