// Small UI primitives: buttons, popovers, a confirm dialog and toasts.

import type { ButtonHTMLAttributes, ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./icons";

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "icon"> & {
  icon?: IconName;
  variant?: "primary" | "danger" | "ghost" | "plain";
  disabled?: boolean;
  type?: "button" | "submit";
};

export function Button({ icon, variant = "plain", children, class: cls, type = "button", ...rest }: ButtonProps) {
  const iconOnly = icon && (children === undefined || children === null);
  return (
    <button type={type} class={`btn btn-${variant}${iconOnly ? " btn-icon" : ""}${cls ? ` ${cls}` : ""}`} {...rest}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

/** Closes on outside click and Escape. */
export function Popover({ open, onClose, children, align = "right", class: cls }: {
  open: boolean;
  onClose: () => void;
  children: ComponentChildren;
  align?: "left" | "right";
  class?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const el = ref.current;
      if (el && !el.contains(e.target as Node) && !(e.target as Element).closest?.("[data-popover-anchor]")) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={ref} class={`popover popover-${align}${cls ? ` ${cls}` : ""}`} role="dialog">
      {children}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={o.value === value}
          class={o.value === value ? "on" : ""}
          title={o.title}
          data-label={o.label}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A native select with a chevron that follows the theme. */
export function Select<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <span class="select">
      <select aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map((o) => (
          <option value={o.value}>{o.label}</option>
        ))}
      </select>
      <Icon name="chevron" size={14} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Confirm dialog

type ConfirmReq = { title: string; body?: string; confirm: string; danger?: boolean; resolve: (ok: boolean) => void };
let pushConfirm: ((r: ConfirmReq) => void) | null = null;

export function confirmDialog(opts: Omit<ConfirmReq, "resolve">): Promise<boolean> {
  return new Promise((resolve) => {
    if (!pushConfirm) return resolve(window.confirm(opts.title));
    pushConfirm({ ...opts, resolve });
  });
}

export function ConfirmHost() {
  const [req, setReq] = useState<ConfirmReq | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    pushConfirm = setReq;
    return () => {
      pushConfirm = null;
    };
  }, []);
  useEffect(() => {
    if (req) ref.current?.showModal();
  }, [req]);
  const done = (ok: boolean) => {
    ref.current?.close();
    req?.resolve(ok);
    setReq(null);
  };
  return (
    <dialog ref={ref} class="dialog" onCancel={() => done(false)}>
      {req && (
        <form method="dialog" onSubmit={(e) => (e.preventDefault(), done(true))}>
          <h2>{req.title}</h2>
          {req.body && <p class="muted">{req.body}</p>}
          <div class="dialog-actions">
            <Button onClick={() => done(false)}>Cancel</Button>
            <Button type="submit" variant={req.danger ? "danger" : "primary"} autoFocus>
              {req.confirm}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

// ---------------------------------------------------------------------------
// Toasts

type Toast = { id: number; text: string; tone: "info" | "error" };
let pushToast: ((t: Toast) => void) | null = null;
let toastSeq = 0;

export function toast(text: string, tone: Toast["tone"] = "info"): void {
  pushToast?.({ id: ++toastSeq, text, tone });
}

export function toastError(e: unknown): void {
  toast(e instanceof Error ? e.message : String(e), "error");
}

export function ToastHost() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    pushToast = (t) => {
      setToasts((ts) => [...ts.slice(-3), t]);
      setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== t.id)), t.tone === "error" ? 5000 : 2200);
    };
    return () => {
      pushToast = null;
    };
  }, []);
  return (
    <div class="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={`toast toast-${t.tone}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
