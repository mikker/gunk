// Share (PLAN-AUTH §4.4): the people inside (owner, team and its access, the
// whole org) and the external link (None / View / Edit, copy, rotate). One
// change is one POST …/share, one accessVersion bump. Read-only below role owner.

import type { LinkAccess, MemberAccess, OwnerItemMeta, ResolvedAccess, ShareInput, UserSummary } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { canManage, MEMBER_ACCESS_LABEL, teamChange, teamChoices } from "../lib/access";
import { Api, linkUrl } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { loadProviders, useMe } from "../lib/me";
import { useTeams } from "../lib/teams";
import { Button, confirmDialog, Segmented, Select, toast, toastError } from "../ui/kit";

const MEMBER_OPTIONS: { value: MemberAccess; label: string }[] = [
  { value: "none", label: MEMBER_ACCESS_LABEL.none },
  { value: "read", label: MEMBER_ACCESS_LABEL.read },
  { value: "write", label: MEMBER_ACCESS_LABEL.write },
];

export function SharePanel({ meta, access, onChange }: { meta: OwnerItemMeta; access: ResolvedAccess; onChange: (m: OwnerItemMeta) => void }) {
  const [busy, setBusy] = useState(false);
  const manage = canManage(access);
  const view = linkUrl(meta.viewToken);
  const edit = linkUrl(meta.editToken);

  const share = async (change: ShareInput, done?: string) => {
    setBusy(true);
    try {
      const r = await Api.share(meta.id, change);
      onChange(r.item);
      if (done) toast(done);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const link = (linkAccess: LinkAccess, rotate?: "view" | "edit") =>
    share(rotate ? { linkAccess, rotate } : { linkAccess }, rotate ? `New ${rotate} link. The old one no longer works.` : undefined);

  return (
    <div class="share">
      <People meta={meta} manage={manage} busy={busy} share={share} />
      <section class="share-section">
        <h3>External link</h3>
        <Segmented
          label="Link access"
          value={meta.linkAccess}
          disabled={!manage}
          onChange={(v) => !busy && v !== meta.linkAccess && void link(v)}
          options={[
            { value: "none", label: "None" },
            { value: "read", label: "View" },
            // A document's links open it to read (it's edited here); an edit link is for an app.
            ...(meta.hasIndexHtml || meta.linkAccess === "write" ? [{ value: "write" as const, label: "Edit" }] : []),
          ]}
        />
        <p class="muted share-hint">
          {meta.linkAccess === "none"
            ? "No one outside can open it."
            : meta.linkAccess === "read"
              ? "Anyone with the link can view it."
              : meta.hasIndexHtml
                ? "The view link lets anyone view it. The edit link lets them edit it."
                : "Both links open it to read. The edit link can still write to it through the API."}
        </p>
        {manage && view && <LinkField label="View" url={view} onRotate={() => link(meta.linkAccess, "view")} busy={busy} />}
        {manage && edit && <LinkField label="Edit" url={edit} onRotate={() => link(meta.linkAccess, "edit")} busy={busy} />}
      </section>
      {!manage && <p class="muted share-hint">Only its owner can change who has access.</p>}
    </div>
  );
}

function People({ meta, manage, busy, share }: {
  meta: OwnerItemMeta;
  manage: boolean;
  busy: boolean;
  share: (c: ShareInput, done?: string) => Promise<void>;
}) {
  const me = useMe()!;
  const teams = useTeams();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [org, setOrg] = useState(location.host);

  useEffect(() => {
    void loadProviders().then((p) => p.orgName && setOrg(p.orgName), () => {});
    Api.users().then(setUsers, () => setUsers([]));
  }, []);

  const team = teams?.find((t) => t.id === meta.teamId) ?? null;
  const choices = teamChoices(teams ?? [], me, meta.teamId);
  const ownerValue = meta.ownerId === null ? "team" : `user:${meta.ownerId}`;
  const ownerName = (id: string) => (id === me.uid ? `${me.name} (you)` : (users?.find((u) => u.id === id)?.name ?? "Someone"));
  const owners = [
    ...(meta.ownerId ? [{ value: `user:${meta.ownerId}`, label: ownerName(meta.ownerId) }] : []),
    ...(meta.teamId ? [{ value: "team", label: `The ${team?.name ?? "item's"} team` }] : []),
    ...(users ?? [])
      .filter((u) => u.status === "active" && u.id !== meta.ownerId)
      .map((u) => ({ value: `user:${u.id}`, label: u.id === me.uid ? `${u.name} (you)` : u.name })),
  ];

  const transfer = async (v: string) => {
    if (v === ownerValue) return;
    const to = v === "team" ? null : v.slice(5);
    const label = owners.find((o) => o.value === v)?.label ?? "them";
    const ok = await confirmDialog({
      title: to === null ? `Hand this item to the ${team?.name ?? ""} team?` : `Transfer this item to ${label}?`,
      body: "The new owner decides who has access. You keep whatever your team or the org gives you.",
      confirm: "Transfer",
    });
    if (ok) await share({ ownerId: to }, "Transferred");
  };

  return (
    <section class="share-section">
      <h3>People</h3>
      <div class="share-row">
        <span>Owner</span>
        <Select label="Owner" value={ownerValue} disabled={!manage || busy} onChange={(v) => void transfer(v)} options={owners} />
      </div>
      <div class="share-row">
        <span>Team</span>
        <Select
          label="Team"
          value={meta.teamId ?? ""}
          disabled={!manage || busy}
          onChange={(v) => void share(teamChange(meta, v || null))}
          options={[
            // A team-owned item can't leave its team; transfer it to a person first.
            { value: "", label: "No team", disabled: meta.ownerId === null },
            ...choices.map((t) => ({ value: t.id, label: t.name })),
            ...(meta.teamId && !choices.some((t) => t.id === meta.teamId) ? [{ value: meta.teamId, label: "A team" }] : []),
          ]}
        />
      </div>
      {meta.teamId && (
        <div class="share-row">
          <span />
          <Segmented
            label="Team access"
            value={meta.teamAccess}
            disabled={!manage}
            onChange={(v) => !busy && v !== meta.teamAccess && void share({ teamAccess: v })}
            options={MEMBER_OPTIONS}
          />
        </div>
      )}
      <div class="share-row share-org">
        <span title={`Everyone at ${org}`}>Everyone</span>
        <Segmented
          label={`Everyone at ${org}`}
          value={meta.orgAccess}
          disabled={!manage}
          onChange={(v) => !busy && v !== meta.orgAccess && void share({ orgAccess: v })}
          options={MEMBER_OPTIONS}
        />
      </div>
    </section>
  );
}

function LinkField({ label, url, onRotate, busy }: { label: string; url: string; onRotate: () => void; busy: boolean }) {
  return (
    <div class="link-field">
      <span class="link-label">{label}</span>
      <input readOnly value={url} aria-label={`${label} link`} onFocus={(e) => e.currentTarget.select()} />
      <Button
        variant="ghost"
        icon="link"
        title="Copy link"
        aria-label={`Copy ${label.toLowerCase()} link`}
        onClick={async () => toast((await copyText(url)) ? `${label} link copied` : "Couldn't copy. Select the link and copy it.", "info")}
      />
      <Button variant="ghost" icon="rotate" title="New link. The old one stops working." aria-label={`New ${label.toLowerCase()} link`} disabled={busy} onClick={onRotate} />
    </div>
  );
}
