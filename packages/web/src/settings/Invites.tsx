// Invites (admins; team owners for their own teams, as members): make a link
// to hand over (nothing sends email, A9), see the open ones, revoke.

import { isValidEmail, type InviteRecord, type TeamRole, type UserRole } from "@gunk/shared";
import { useState } from "preact/hooks";
import { Api, type InviteInput } from "../lib/api";
import { relativeTime } from "../lib/format";
import { useMe } from "../lib/me";
import { INVITE_TTLS } from "../lib/settings";
import { useTeams } from "../lib/teams";
import { Button, confirmDialog, Select, toast } from "../ui/kit";
import { Reveal, Section, useAction, useLoad } from "./common";

export function Invites() {
  const me = useMe()!;
  const teams = useTeams();
  const { data: invites, reload } = useLoad(() => Api.invites(), [] as InviteRecord[]);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, run] = useAction();
  const teamName = (id: string) => teams?.find((t) => t.id === id)?.name ?? "a team";

  const revoke = async (i: InviteRecord) => {
    const ok = await confirmDialog({ title: "Revoke this invite?", body: "Its link stops working.", confirm: "Revoke", danger: true });
    if (ok && (await run(() => Api.revokeInvite(i.id), "Revoked"))) reload();
  };

  return (
    <>
      <Section title="Invite someone">
        {url ? (
          <Reveal label="Invite link" value={url} note="Send this link to the person you're inviting. It works once." onDone={() => setUrl(null)} />
        ) : (
          <NewInvite
            onCreated={(u) => {
              setUrl(u);
              reload();
            }}
          />
        )}
      </Section>
      <Section title="Open invites">
        {invites === null ? (
          <p class="muted">Loading…</p>
        ) : invites.length === 0 ? (
          <p class="muted">None.</p>
        ) : (
          <ul class="set-list">
            {invites.map((i) => (
              <li key={i.id}>
                <div class="set-item">
                  <span>{i.kind === "reset" ? "Password reset" : (i.email ?? "Anyone with the link")}</span>
                  <span class="muted">
                    {i.kind === "join" && (i.role === "admin" ? "admin" : "member")}
                    {i.teamId ? ` · ${teamName(i.teamId)}${i.teamRole === "owner" ? " (owner)" : ""}` : ""}
                    {" · "}expires {relativeTime(i.expiresAt)}
                  </span>
                </div>
                <Button disabled={busy || !(me.admin || (i.teamId !== null && me.teams[i.teamId] === "owner"))} onClick={() => void revoke(i)}>
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function NewInvite({ onCreated }: { onCreated: (url: string) => void }) {
  const me = useMe()!;
  const teams = useTeams();
  // Team owners invite into their own teams only, as members (PLAN-AUTH §2.4).
  const choices = (teams ?? []).filter((t) => me.admin || me.teams[t.id] === "owner");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [team, setTeam] = useState(me.admin ? "" : (choices[0]?.id ?? ""));
  const [teamRole, setTeamRole] = useState<TeamRole>("member");
  const [ttl, setTtl] = useState("7d");
  const [busy, run] = useAction();
  const chosenTeam = team || (me.admin ? "" : (choices[0]?.id ?? ""));

  const create = (e: Event) => {
    e.preventDefault();
    const em = email.trim();
    if (em && !isValidEmail(em)) return toast("Enter a valid email, or leave it empty.", "error");
    if (!me.admin && !chosenTeam) return toast("Pick one of your teams.", "error");
    const input: InviteInput = { ttl, ...(em ? { email: em } : {}) };
    if (me.admin) input.role = role;
    if (chosenTeam) {
      input.teamId = chosenTeam;
      input.teamRole = me.admin ? teamRole : "member";
    }
    void run(async () => {
      const r = await Api.createInvite(input);
      setEmail("");
      onCreated(r.url);
    });
  };

  return (
    <form class="set-form" onSubmit={create}>
      <label class="set-row">
        <span>Email</span>
        <input type="email" value={email} onInput={(e) => setEmail(e.currentTarget.value)} placeholder="Optional: only this address can use it" />
      </label>
      {me.admin && (
        <div class="set-row">
          <span>Role</span>
          <Select
            label="Role"
            value={role}
            onChange={setRole}
            options={[
              { value: "member", label: "Member" },
              { value: "admin", label: "Admin" },
            ]}
          />
        </div>
      )}
      {choices.length > 0 && (
        <div class="set-row">
          <span>Team</span>
          <Select
            label="Team"
            value={chosenTeam}
            onChange={setTeam}
            options={[...(me.admin ? [{ value: "", label: "No team" }] : []), ...choices.map((t) => ({ value: t.id, label: t.name }))]}
          />
          {me.admin && chosenTeam && (
            <Select
              label="Team role"
              value={teamRole}
              onChange={setTeamRole}
              options={[
                { value: "member", label: "Member" },
                { value: "owner", label: "Owner" },
              ]}
            />
          )}
        </div>
      )}
      <div class="set-row">
        <span>Expires</span>
        <Select label="Expires" value={ttl} onChange={setTtl} options={INVITE_TTLS} />
      </div>
      <div class="set-actions">
        <Button type="submit" variant="primary" disabled={busy}>
          Create invite link
        </Button>
      </div>
    </form>
  );
}
