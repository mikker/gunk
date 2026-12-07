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

export type MenuItem = { label: string; icon: IconName; onSelect: () => void; disabled?: boolean; danger?: boolean; hint?: string };

/**
 * A "…" button (or `icon`) and its menu of actions. Closes on outside click, Escape and a pick; arrows move between
 * items.
 */
export function Menu({ label, items, onOpenChange, icon = "more", variant = "ghost", disabled, onPointerEnter }: {
  label: string;
  items: MenuItem[];
  onOpenChange?: (open: boolean) => void;
  icon?: IconName;
  variant?: "primary" | "ghost";
  disabled?: boolean;
  onPointerEnter?: () => void;
}) {
  const [open, setOpenState] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    onOpenChange?.(v);
  };
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    const down = (e: PointerEvent) => wrap.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, [open]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
      wrap.current?.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...(wrap.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? [])];
    if (!all.length) return;
    e.preventDefault();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  };
  return (
    <span class="menu-wrap" ref={wrap} onKeyDown={onKey}>
      <Button
        variant={variant}
        icon={icon}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onPointerEnter={onPointerEnter}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <div class="menu" role="menu" aria-label={label}>
          {items.map((it) => (
            <button
              type="button"
              role="menuitem"
              class={it.danger ? "danger" : ""}
              disabled={it.disabled}
              title={it.hint}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              <Icon name={it.icon} />
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, pills, disabled }: {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  /** Rounded tabs, as the dashboard's filters. */
  pills?: boolean;
  disabled?: boolean;
}) {
  return (
    <div class={pills ? "segmented pills" : "segmented"} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={o.value === value}
          class={o.value === value ? "on" : ""}
          title={o.title}
          data-label={o.label}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A native select with a chevron that follows the theme. */
export function Select<T extends string>({ value, options, onChange, label, pill, on, disabled }: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  label: string;
  /** Rounded, as the dashboard's filters; `on` while it filters. */
  pill?: boolean;
  on?: boolean;
  disabled?: boolean;
}) {
  return (
    <span class={pill ? `select pill${on ? " on" : ""}` : "select"}>
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map((o) => (
          <option value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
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
