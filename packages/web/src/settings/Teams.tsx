// Teams: every team in the org (A1), making one, and for its owners (and
// admins) its name, members and their roles. Anyone can leave a team.

import { isValidSlug, type TeamMember, type TeamRecord, type TeamRole, type UserRecord } from "@gunk/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { refreshMe, useMe } from "../lib/me";
import { slugify } from "../lib/settings";
import { invalidateTeams, useTeams } from "../lib/teams";
import { Button, confirmDialog, Select, toast } from "../ui/kit";
import { Avatar } from "../ui/UserMenu";
import { Section, useAction, useLoad } from "./common";

const ROLE_OPTIONS: { value: TeamRole; label: string }[] = [
  { value: "member", label: "Member" },
  { value: "owner", label: "Owner" },
];

export function Teams() {
  const me = useMe()!;
  const teams = useTeams();
  const [open, setOpen] = useState<string | null>(null);
  const sorted = [...(teams ?? [])].sort((a, b) => Number(b.id in me.teams) - Number(a.id in me.teams) || a.name.localeCompare(b.name));

  return (
    <>
      <Section title="Teams">
        {teams === null ? (
          <p class="muted">Loading…</p>
        ) : sorted.length === 0 ? (
          <p class="muted">No teams yet.</p>
        ) : (
          <ul class="set-list">
            {sorted.map((t) => (
              <li key={t.id} class={open === t.id ? "open" : ""}>
                <div class="set-item">
                  <strong>{t.name}</strong>
                  <span class="muted">
                    {t.slug}
                    {me.teams[t.id] ? ` · ${me.teams[t.id] === "owner" ? "you own it" : "you're in it"}` : ""}
                  </span>
                </div>
                <Button onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
                  {open === t.id ? "Close" : me.admin || me.teams[t.id] === "owner" ? "Manage" : "Members"}
                </Button>
                {open === t.id && <TeamDetail team={t} onClose={() => setOpen(null)} />}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <NewTeam onCreated={(t) => setOpen(t.id)} />
    </>
  );
}

function NewTeam({ onCreated }: { onCreated: (t: TeamRecord) => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [busy, run] = useAction();
  const s = slugEdited ? slug : slugify(name);

  const create = (e: Event) => {
    e.preventDefault();
    if (!isValidSlug(s)) return toast("The short name takes lowercase letters, digits and dashes.", "error");
    void run(async () => {
      const t = await Api.createTeam({ name: name.trim(), slug: s });
      setName("");
      setSlug("");
      setSlugEdited(false);
      invalidateTeams();
      await refreshMe().catch(() => {});
      onCreated(t);
    }, "Team created");
  };

  return (
    <Section title="New team">
      <form class="set-form" onSubmit={create}>
        <label class="set-row">
          <span>Name</span>
          <input value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="Design" required maxLength={100} />
        </label>
        <label class="set-row">
          <span>Short name</span>
          <input
            class="mono"
            value={s}
            onInput={(e) => {
              setSlug(e.currentTarget.value);
              setSlugEdited(true);
            }}
            placeholder="design"
            required
          />
        </label>
        <div class="set-actions">
          <Button type="submit" variant="primary" disabled={busy || !name.trim() || !s}>
            Create team
          </Button>
        </div>
      </form>
    </Section>
  );
}

function TeamDetail({ team, onClose }: { team: TeamRecord; onClose: () => void }) {
  const me = useMe()!;
  const manage = me.admin || me.teams[team.id] === "owner";
  const { data, reload } = useLoad(() => Api.team(team.id), null);
  const { data: users } = useLoad(() => (manage ? Api.users() : Promise.resolve([])), [] as UserRecord[]);
  const [name, setName] = useState(team.name);
  const [adding, setAdding] = useState("");
  const [addRole, setAddRole] = useState<TeamRole>("member");
  const [busy, run] = useAction();
  const members = data?.members ?? null;

  const afterChange = async (self: boolean) => {
    reload();
    if (self) await refreshMe().catch(() => {});
  };

  const setRole = (m: TeamMember, role: TeamRole) =>
    void run(async () => (await Api.setMember(team.id, m.userId, role), await afterChange(m.userId === me.uid)));

  const remove = async (m: TeamMember) => {
    const self = m.userId === me.uid;
    const ok = await confirmDialog({
      title: self ? `Leave ${team.name}?` : `Remove ${m.name} from ${team.name}?`,
      body: self ? "You lose what the team gives you on its items." : "They lose what the team gives them on its items.",
      confirm: self ? "Leave" : "Remove",
      danger: true,
    });
    if (!ok) return;
    if (await run(() => Api.removeMember(team.id, m.userId), self ? "Left the team" : "Removed")) {
      await afterChange(self);
      if (self && !me.admin) onClose();
    }
  };

  const add = (e: Event) => {
    e.preventDefault();
    if (!adding) return;
    void run(async () => {
      await Api.setMember(team.id, adding, addRole);
      setAdding("");
      await afterChange(adding === me.uid);
    }, "Added");
  };

  const rename = (e: Event) => {
    e.preventDefault();
    void run(async () => (await Api.patchTeam(team.id, { name: name.trim() }), invalidateTeams()), "Renamed");
  };

  const archive = async () => {
    const ok = await confirmDialog({
      title: `Archive ${team.name}?`,
      body: "It disappears from pickers and its members lose what it gives them. Its items stay with their owners.",
      confirm: "Archive",
      danger: true,
    });
    if (ok && (await run(() => Api.patchTeam(team.id, { archived: true }), "Archived"))) {
      invalidateTeams();
      await refreshMe().catch(() => {});
      onClose();
    }
  };

  const candidates = (users ?? []).filter((u) => u.status === "active" && !members?.some((m) => m.userId === u.id));

  return (
    <div class="team-detail">
      {members === null ? (
        <p class="muted">Loading…</p>
      ) : (
        <ul class="set-list members">
          {members.map((m) => (
            <li key={m.userId}>
              <Avatar size="sm" name={m.name} id={m.userId} />
              <div class="set-item">
                <span>
                  {m.name}
                  {m.userId === me.uid ? " (you)" : ""}
                </span>
                {m.email && <span class="muted">{m.email}</span>}
              </div>
              {manage ? (
                <Select label={`${m.name}'s role`} value={m.role} disabled={busy} onChange={(r) => setRole(m, r)} options={ROLE_OPTIONS} />
              ) : (
                <span class="muted">{m.role === "owner" ? "Owner" : "Member"}</span>
              )}
              {(manage || m.userId === me.uid) && (
                <Button variant="ghost" icon="close" title={m.userId === me.uid ? "Leave" : "Remove"} aria-label={`Remove ${m.name}`} disabled={busy} onClick={() => void remove(m)} />
              )}
            </li>
          ))}
        </ul>
      )}
      {manage && (
        <>
          <form class="set-row" onSubmit={add}>
            <span>Add</span>
            <Select
              label="Person to add"
              value={adding}
              onChange={setAdding}
              options={[{ value: "", label: users === null ? "Loading…" : candidates.length ? "Pick someone…" : "Everyone's in" }, ...candidates.map((u) => ({ value: u.id, label: u.email ? `${u.name} (${u.email})` : u.name }))]}
            />
            <Select label="Their role" value={addRole} onChange={setAddRole} options={ROLE_OPTIONS} />
            <Button type="submit" disabled={busy || !adding}>
              Add
            </Button>
          </form>
          <form class="set-row" onSubmit={rename}>
            <span>Name</span>
            <input value={name} onInput={(e) => setName(e.currentTarget.value)} required maxLength={100} />
            <Button type="submit" disabled={busy || !name.trim() || name.trim() === team.name}>
              Rename
            </Button>
          </form>
          <div class="set-actions">
            <Button disabled={busy} onClick={() => void archive()}>
              Archive team
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
