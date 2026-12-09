// Users (admins): role, disable, revoke sessions, and a password-reset link
// to hand over (nothing sends email, A9).

import { LEGACY_OWNER_ID, type UserRecord, type UserRole } from "@gunk/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { relativeTime } from "../lib/format";
import { useMe } from "../lib/me";
import { linkClick } from "../lib/router";
import { confirmDialog, Menu, Select } from "../ui/kit";
import { Avatar } from "../ui/Avatar";
import { Reveal, Section, useAction, useLoad } from "./common";

export function Users() {
  const me = useMe()!;
  const { data: users, reload } = useLoad(() => Api.allUsers(), [] as UserRecord[]);
  const [reset, setReset] = useState<{ name: string; url: string } | null>(null);
  const [busy, run] = useAction();

  const sorted = [...(users ?? [])].sort((a, b) => Number(a.status === "disabled") - Number(b.status === "disabled") || a.name.localeCompare(b.name));

  const setRole = async (u: UserRecord, role: UserRole) => {
    if (u.id === me.uid && role !== "admin") {
      const ok = await confirmDialog({ title: "Stop being an admin?", body: "You can't undo this yourself.", confirm: "Make me a member", danger: true });
      if (!ok) return reload();
    }
    if (await run(() => Api.patchUser(u.id, { role }), "Role changed")) reload();
  };

  const toggle = async (u: UserRecord) => {
    const disable = u.status === "active";
    if (disable) {
      const ok = await confirmDialog({
        title: `Disable ${u.name}?`,
        body: "They're logged out, and their tokens stop working. Their items stay.",
        confirm: "Disable",
        danger: true,
      });
      if (!ok) return;
    }
    if (await run(() => Api.patchUser(u.id, { status: disable ? "disabled" : "active" }), disable ? "Disabled" : "Enabled")) reload();
  };

  const revoke = async (u: UserRecord) => {
    const ok = await confirmDialog({ title: `Log ${u.name} out everywhere?`, body: "Their API tokens keep working.", confirm: "Log out" });
    if (ok) await run(() => Api.patchUser(u.id, { revokeSessions: true }), "Logged out everywhere");
  };

  const resetLink = async (u: UserRecord) => {
    await run(async () => {
      const r = await Api.resetUser(u.id);
      setReset({ name: u.name, url: r.url });
    });
  };

  return (
    <Section title="Users">
      {reset && (
        <Reveal
          label="Reset link"
          value={reset.url}
          note={`Send this link to ${reset.name}. It sets a new password, works once, and expires in a day.`}
          onDone={() => setReset(null)}
        />
      )}
      {users === null ? (
        <p class="muted">Loading…</p>
      ) : (
        <ul class="set-list">
          {sorted.map((u) => (
            <li key={u.id} class={u.status === "disabled" ? "disabled" : ""}>
              <Avatar size="sm" name={u.name} id={u.id} />
              <div class="set-item">
                <span>
                  {u.name}
                  {u.id === me.uid ? " (you)" : ""}
                  {u.status === "disabled" ? " · disabled" : ""}
                </span>
                <span class="muted">
                  {u.email ?? (u.id === LEGACY_OWNER_ID ? "owner password" : "no email")}
                  {u.identities.map((i) => ` · ${i.provider}${i.login ? ` @${i.login}` : ""}`).join("")}
                  {u.lastLoginAt ? ` · seen ${relativeTime(u.lastLoginAt)}` : ""}
                </span>
              </div>
              <Select
                label={`${u.name}'s role`}
                value={u.role}
                disabled={busy}
                onChange={(r) => void setRole(u, r)}
                options={[
                  { value: "member", label: "Member" },
                  { value: "admin", label: "Admin" },
                ]}
              />
              <Menu
                label={`Actions for ${u.name}`}
                items={[
                  { label: "Password reset link", icon: "key", onSelect: () => void resetLink(u) },
                  { label: "Log out everywhere", icon: "logout", onSelect: () => void revoke(u) },
                  u.status === "active"
                    ? { label: "Disable", icon: "lock", danger: true, disabled: u.id === me.uid, onSelect: () => void toggle(u) }
                    : { label: "Enable", icon: "lock", onSelect: () => void toggle(u) },
                ]}
              />
            </li>
          ))}
        </ul>
      )}
      <p class="muted">
        Add people with an <a href="/_/settings/invites" onClick={(e) => linkClick(e, "/settings/invites")}>
          invite link
        </a>.
      </p>
    </Section>
  );
}
