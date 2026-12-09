// The header's avatar (PLAN-AUTH §4.4, A10: initials, no remote images) and
// its menu: who you are, Settings, Log out.

import { Api } from "../lib/api";
import { setMe, useMe } from "../lib/me";
import { navigate } from "../lib/router";
import { Avatar } from "./Avatar";
import { Menu } from "./kit";

export function UserMenu() {
  const me = useMe();
  if (!me) return null;

  const logout = async () => {
    await Api.logout().catch(() => {});
    setMe(null);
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
          {me.admin && <span class="muted">Admin</span>}
        </div>
      }
      items={[
        { label: "Settings", icon: "settings", onSelect: () => navigate("/settings") },
        { label: "Log out", icon: "logout", onSelect: () => void logout() },
      ]}
    />
  );
}
