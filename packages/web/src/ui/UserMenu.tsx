// The header's avatar (PLAN-AUTH §4.4, A10: initials, no remote images) and
// its menu: who you are, Settings, Log out.

import { useEffect, useRef, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { hueIndex } from "../lib/format";
import { PALETTE_SIZE } from "../lib/identity";
import { useMe } from "../lib/me";
import { navigate } from "../lib/router";
import { initials } from "@gunk/shared";
import { Icon } from "./icons";

export function Avatar({ name, id, size = "md", title }: { name: string; id: string; size?: "sm" | "md"; title?: string }) {
  return (
    <span class={`avatar avatar-${size} tc${hueIndex(id, PALETTE_SIZE)}`} title={title ?? name} aria-hidden={title ? undefined : "true"}>
      {initials(name)}
    </span>
  );
}

export function UserMenu({ onLogout }: { onLogout: () => void }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const down = (e: PointerEvent) => wrap.current?.contains(e.target as Node) || setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  if (!me) return null;

  const logout = async () => {
    setOpen(false);
    await Api.logout().catch(() => {});
    onLogout();
  };

  return (
    <span class="menu-wrap user-menu" ref={wrap}>
      <button
        type="button"
        class="btn btn-ghost btn-icon"
        title={me.name}
        aria-label="Account"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={me.name} id={me.uid ?? me.name} />
      </button>
      {open && (
        <div class="menu" role="menu" aria-label="Account">
          <div class="menu-head">
            <strong>{me.name}</strong>
            {me.email && <span class="muted">{me.email}</span>}
            {me.admin && !me.legacy && <span class="muted">Admin</span>}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate("/settings");
            }}
          >
            <Icon name="settings" />
            Settings
          </button>
          <button type="button" role="menuitem" onClick={() => void logout()}>
            <Icon name="logout" />
            Log out
          </button>
        </div>
      )}
    </span>
  );
}
