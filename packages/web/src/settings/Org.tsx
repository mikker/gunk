// The org (admins, PLAN-AUTH §1.2 settings): its name, who may sign up with
// GitHub without an invite, what new items give everyone, and who makes teams.

import type { OrgSettings } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { parseList } from "../lib/settings";
import { Button, Select } from "../ui/kit";
import { Section, useAction, useLoad } from "./common";

export function Org() {
  const { data } = useLoad(() => Api.settings(), null as OrgSettings | null);
  if (!data) return <p class="muted">Loading…</p>;
  return <OrgForm initial={data} />;
}

function OrgForm({ initial }: { initial: OrgSettings }) {
  const [saved, setSaved] = useState(initial);
  const [orgName, setOrgName] = useState(initial.orgName);
  const [signup, setSignup] = useState(initial.signup);
  const [orgs, setOrgs] = useState(initial.allowedGithubOrgs.join(", "));
  const [domains, setDomains] = useState(initial.allowedEmailDomains.join(", "));
  const [defaultOrgAccess, setDefaultOrgAccess] = useState(initial.defaultOrgAccess);
  const [membersCreateTeams, setMembersCreateTeams] = useState(initial.membersCreateTeams);
  const [busy, run] = useAction();

  useEffect(() => {
    setOrgName(saved.orgName);
    setOrgs(saved.allowedGithubOrgs.join(", "));
    setDomains(saved.allowedEmailDomains.join(", "));
  }, [saved]);

  const save = (e: Event) => {
    e.preventDefault();
    const patch: Partial<OrgSettings> = {
      orgName: orgName.trim(),
      signup,
      allowedGithubOrgs: parseList(orgs),
      allowedEmailDomains: parseList(domains),
      defaultOrgAccess,
      membersCreateTeams,
    };
    void run(async () => setSaved(await Api.patchSettings(patch)), "Saved");
  };

  return (
    <form onSubmit={save}>
      <Section title="Organization">
        <div class="set-form">
          <label class="set-row">
            <span>Name</span>
            <input value={orgName} onInput={(e) => setOrgName(e.currentTarget.value)} placeholder={location.host} maxLength={100} />
          </label>
        </div>
      </Section>
      <Section title="Signing up">
        <div class="set-form">
          <div class="set-row">
            <span>Who</span>
            <Select
              label="Who can sign up"
              value={signup}
              onChange={setSignup}
              options={[
                { value: "invite", label: "Only people with an invite" },
                { value: "allowlist", label: "Also anyone allowed below" },
              ]}
            />
          </div>
          {signup === "allowlist" && (
            <>
              <label class="set-row">
                <span>GitHub orgs</span>
                <input value={orgs} onInput={(e) => setOrgs(e.currentTarget.value)} placeholder="acme, acme-labs" />
              </label>
              <label class="set-row">
                <span>Email domains</span>
                <input value={domains} onInput={(e) => setDomains(e.currentTarget.value)} placeholder="acme.com" />
              </label>
              <div class="set-row">
                <span />
                <p class="muted set-note">
                  Members of these GitHub orgs, or GitHub users with a verified email at these domains, get an account when they first sign in.
                </p>
              </div>
            </>
          )}
        </div>
      </Section>
      <Section title="Defaults">
        <div class="set-form">
          <div class="set-row">
            <span>New items</span>
            <Select
              label="What new items give everyone"
              value={defaultOrgAccess}
              onChange={setDefaultOrgAccess}
              options={[
                { value: "none", label: "Private to their owner" },
                { value: "read", label: "Everyone can view" },
              ]}
            />
          </div>
          <label class="set-row set-check">
            <span />
            <input type="checkbox" class="switch" checked={membersCreateTeams} onChange={(e) => setMembersCreateTeams(e.currentTarget.checked)} />
            Members can make teams
          </label>
        </div>
      </Section>
      <div class="set-actions">
        <Button type="submit" variant="primary" disabled={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}
