// The header's avatar (PLAN-AUTH §4.4, A10: initials, no remote images) and
// its menu: who you are, Settings, Log out.

import { Api } from "../lib/api";
import { hueIndex } from "../lib/format";
import { PALETTE_SIZE } from "../lib/identity";
import { useMe } from "../lib/me";
import { navigate } from "../lib/router";
import { initials } from "@gunk/shared";
import { Menu } from "./kit";

export function Avatar({ name, id, size = "md", title }: { name: string; id: string; size?: "sm" | "md"; title?: string }) {
  return (
    <span class={`avatar avatar-${size} tc${hueIndex(id, PALETTE_SIZE)}`} title={title ?? name} aria-hidden={title ? undefined : "true"}>
      {initials(name)}
    </span>
  );
}

export function UserMenu({ onLogout }: { onLogout: () => void }) {
  const me = useMe();
  if (!me) return null;

  const logout = async () => {
    await Api.logout().catch(() => {});
    onLogout();
  };

  return (
    <Menu
      label="Account"
      title={me.name}
      trigger={<Avatar name={me.name} id={me.uid ?? me.name} />}
      triggerClass="user-menu"
      class="user-menu-popup"
      head={
        <div class="menu-head">
          <strong>{me.name}</strong>
          {me.email && <span class="muted">{me.email}</span>}
          {me.admin && !me.legacy && <span class="muted">Admin</span>}
        </div>
      }
      items={[
        { label: "Settings", icon: "settings", onSelect: () => navigate("/settings") },
        { label: "Log out", icon: "logout", onSelect: () => void logout() },
      ]}
    />
  );
}
