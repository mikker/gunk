// Small UI primitives: buttons, menus, a confirm dialog and toasts. The menu and
// the dialog are Base UI (on preact/compat): it positions, focuses and dismisses them.
// The popover is in Popover.tsx, out of the first chunk.

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ButtonHTMLAttributes, ComponentChildren, Ref } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "./effects";
import { Icon, type IconName } from "./icons";

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "icon"> & {
  icon?: IconName;
  variant?: "primary" | "danger" | "ghost" | "plain";
  disabled?: boolean;
  type?: "button" | "submit";
  ref?: Ref<HTMLButtonElement>;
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

/**
 * Opened by a pointer, a menu focuses itself; from the keyboard (Enter, Space,
 * the arrows), its first or last item. Base UI queues both focus moves, and the
 * later one wins: under React the item's, but under Preact (which renders the
 * popup's state a microtask later) the menu's, and the arrows would start from
 * nowhere. So the menu takes initial focus only after a pointer open.
 * `initialFocus` is a Popup prop Base UI leaves out of its types (menu/popup/MenuPopup.mjs).
 */
const keyboardOpenFocus = { initialFocus: (type: string) => type === "mouse" || type === "touch" || type === "pen" } as object;

export type MenuItem = { label: string; icon: IconName; onSelect: () => void; disabled?: boolean; danger?: boolean; hint?: string };

/**
 * A "…" button (or `icon`, or `trigger`'s content) and its menu of actions. Base UI portals the menu to <body>,
 * keeps it in the viewport, moves between items with the arrows and closes it on outside click, Escape and a pick.
 */
export function Menu({ label, items, onOpenChange, icon = "more", variant = "ghost", disabled, onPointerEnter, title, trigger, triggerClass, head, class: cls }: {
  label: string;
  items: MenuItem[];
  onOpenChange?: (open: boolean) => void;
  icon?: IconName;
  variant?: "primary" | "ghost";
  disabled?: boolean;
  onPointerEnter?: () => void;
  /** The trigger's tooltip, if not `label`. */
  title?: string;
  /** What the trigger shows instead of `icon`. */
  trigger?: ComponentChildren;
  triggerClass?: string;
  /** Shown above the items. */
  head?: ComponentChildren;
  class?: string;
}) {
  return (
    <BaseMenu.Root modal={false} onOpenChange={(o) => onOpenChange?.(o)}>
      <BaseMenu.Trigger
        className={`btn btn-${variant} btn-icon${triggerClass ? ` ${triggerClass}` : ""}`}
        title={title ?? label}
        aria-label={label}
        disabled={disabled}
        onPointerEnter={onPointerEnter}
      >
        {trigger ?? <Icon name={icon} />}
      </BaseMenu.Trigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="floating" side="bottom" align="end" sideOffset={4} collisionPadding={8}>
          <BaseMenu.Popup className={`menu${cls ? ` ${cls}` : ""}`} aria-label={label} {...keyboardOpenFocus}>
            {head}
            {items.map((it) => (
              <BaseMenu.Item
                key={it.label}
                className={`menu-item${it.danger ? " danger" : ""}`}
                disabled={it.disabled}
                title={it.hint}
                label={it.label}
                onClick={() => it.onSelect()}
              >
                <Icon name={it.icon} />
                {it.label}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, pills, disabled, class: cls }: {
  value: T;
  /** With an icon, the label names the button instead of showing. */
  options: { value: T; label: string; title?: string; icon?: IconName }[];
  onChange: (v: T) => void;
  label: string;
  /** Rounded tabs, as the dashboard's filters. */
  pills?: boolean;
  disabled?: boolean;
  class?: string;
}) {
  return (
    <div class={`segmented${pills ? " pills" : ""}${cls ? ` ${cls}` : ""}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={o.value === value}
          class={o.value === value ? "on" : ""}
          title={o.title ?? (o.icon ? o.label : undefined)}
          aria-label={o.icon ? o.label : undefined}
          data-label={o.icon ? undefined : o.label}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.icon ? <Icon name={o.icon} /> : o.label}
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
  const [open, setOpen] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    pushConfirm = (r) => {
      setReq((old) => (old?.resolve(false), r));
      setOpen(true);
    };
    return () => {
      pushConfirm = null;
    };
  }, []);
  const done = (ok: boolean) => {
    req?.resolve(ok);
    setOpen(false);
  };
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => o || done(false)} onOpenChangeComplete={(o) => o || setReq(null)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="dialog-backdrop" />
        <AlertDialog.Popup className="dialog" initialFocus={confirm}>
          {req && (
            <form onSubmit={(e) => (e.preventDefault(), done(true))}>
              <AlertDialog.Title>{req.title}</AlertDialog.Title>
              {req.body && <AlertDialog.Description className="muted">{req.body}</AlertDialog.Description>}
              <div class="dialog-actions">
                <Button onClick={() => done(false)}>Cancel</Button>
                <Button ref={confirm} type="submit" variant={req.danger ? "danger" : "primary"}>
                  {req.confirm}
                </Button>
              </div>
            </form>
          )}
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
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
