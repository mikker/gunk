// API tokens: yours, and team service tokens for teams you own (PLAN-AUTH §4.1).
// Admins can list everyone's. The plaintext shows once, at creation.

import type { ApiTokenRecord, TokenScope, UserRecord } from "@gunk/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { relativeTime } from "../lib/format";
import { useMe } from "../lib/me";
import { TOKEN_TTLS } from "../lib/settings";
import { useTeams } from "../lib/teams";
import { Button, confirmDialog, Select } from "../ui/kit";
import { Reveal, Section, shortDate, useAction, useLoad } from "./common";

const SCOPE_LABEL: Record<TokenScope, string> = { ro: "Read only", rw: "Read and write", admin: "Admin" };

export function Tokens() {
  const me = useMe()!;
  const [all, setAll] = useState(false);
  const { data: tokens, reload } = useLoad(() => Api.tokens(all), [] as ApiTokenRecord[], [all]);
  const teams = useTeams(!me.legacy);
  const { data: users } = useLoad(() => (all ? Api.users() : Promise.resolve([])), [] as UserRecord[], [all]);
  const userName = (id: string) => users?.find((u) => u.id === id)?.name ?? "someone";
  const [revealed, setRevealed] = useState<string | null>(null);
  const teamName = (id: string) => teams?.find((t) => t.id === id)?.name ?? "a team";

  const revoke = async (t: ApiTokenRecord, run: ReturnType<typeof useAction>[1]) => {
    const ok = await confirmDialog({ title: `Revoke "${t.name}"?`, body: "Anything using it stops working within a minute.", confirm: "Revoke", danger: true });
    if (ok && (await run(() => Api.deleteToken(t.id), "Revoked"))) reload();
  };
  const [busy, run] = useAction();

  return (
    <>
      <Section title="New token">
        {revealed ? (
          <Reveal label="Token" value={revealed} note="Copy the token now. It won't be shown again." onDone={() => setRevealed(null)} />
        ) : (
          <NewToken
            onCreated={(token) => {
              setRevealed(token);
              reload();
            }}
          />
        )}
      </Section>
      <Section
        title="Tokens"
        actions={
          me.admin && !me.legacy ? (
            <label class="set-toggle">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.currentTarget.checked)} />
              Everyone's
            </label>
          ) : undefined
        }
      >
        {tokens === null ? (
          <p class="muted">Loading…</p>
        ) : tokens.length === 0 ? (
          <p class="muted">No tokens.</p>
        ) : (
          <ul class="set-list">
            {tokens.map((t) => (
              <li key={t.id}>
                <div class="set-item">
                  <strong>{t.name}</strong>
                  <span class="muted">
                    {SCOPE_LABEL[t.scope]}
                    {t.teamId ? ` · for ${teamName(t.teamId)}` : ""}
                    {all && t.userId && t.userId !== me.uid ? ` · ${userName(t.userId)}'s` : ""}
                    {" · "}made {shortDate(t.createdAt)}
                    {t.expiresAt ? ` · expires ${relativeTime(t.expiresAt)}` : ""}
                    {t.lastUsedAt ? ` · used ${relativeTime(t.lastUsedAt)}` : " · never used"}
                  </span>
                </div>
                <Button disabled={busy} onClick={() => void revoke(t, run)}>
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

function NewToken({ onCreated }: { onCreated: (token: string) => void }) {
  const me = useMe()!;
  const teams = useTeams(!me.legacy);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<TokenScope>("rw");
  const [team, setTeam] = useState("");
  const [ttl, setTtl] = useState("");
  const [busy, run] = useAction();
  // Team service tokens: for teams you own, or any team for an admin.
  const ownTeams = (teams ?? []).filter((t) => me.admin || me.teams[t.id] === "owner");

  const create = (e: Event) => {
    e.preventDefault();
    void run(async () => {
      const r = await Api.createToken({ name: name.trim(), scope, ...(team ? { teamId: team } : {}), ...(ttl ? { ttl } : {}) });
      setName("");
      onCreated(r.token);
    });
  };

  return (
    <form class="set-form" onSubmit={create}>
      <label class="set-row">
        <span>Name</span>
        <input value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="laptop, ci, codex…" required maxLength={64} />
      </label>
      <div class="set-row">
        <span>Access</span>
        <Select
          label="Access"
          value={scope}
          onChange={setScope}
          options={[
            { value: "ro", label: SCOPE_LABEL.ro },
            { value: "rw", label: SCOPE_LABEL.rw },
            ...(me.admin && !team ? [{ value: "admin" as const, label: SCOPE_LABEL.admin }] : []),
          ]}
        />
      </div>
      {ownTeams.length > 0 && (
        <div class="set-row">
          <span>Acts as</span>
          <Select
            label="Acts as"
            value={team}
            onChange={(v) => {
              setTeam(v);
              if (v && scope === "admin") setScope("rw");
            }}
            options={[{ value: "", label: "You" }, ...ownTeams.map((t) => ({ value: t.id, label: `The ${t.name} team` }))]}
          />
        </div>
      )}
      <div class="set-row">
        <span>Expires</span>
        <Select label="Expires" value={ttl} onChange={setTtl} options={TOKEN_TTLS} />
      </div>
      <div class="set-actions">
        <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
          Create token
        </Button>
      </div>
    </form>
  );
}
