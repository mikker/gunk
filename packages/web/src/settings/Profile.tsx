// Profile: name, email, password, GitHub, and logging out everywhere. Admins
// also see the OWNER_PASSWORD banner while it's on (PLAN-AUTH §2.5).

import { type AuthProviders, isValidEmail } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { githubUrl, passwordProblem } from "../lib/auth";
import { loadProviders, refreshMe, setMe, useMe } from "../lib/me";
import { Icon } from "../ui/icons";
import { Button, confirmDialog, toast } from "../ui/kit";
import { Section, useAction } from "./common";

export function Profile() {
  const me = useMe()!;
  const [providers, setProviders] = useState<AuthProviders | null>(null);
  useEffect(() => void loadProviders().then(setProviders, () => {}), []);

  return (
    <>
      {me.admin && providers?.legacyPassword && (
        <div class="callout">
          <strong>The owner password is on.</strong> Anyone with it signs in as Owner. Once you can sign in with an email
          and password or GitHub, set <code>OWNER_PASSWORD=</code> (empty) in the secrets file and redeploy.
        </div>
      )}
      <Details />
      <Password />
      {(providers?.github || me.user?.identities.some((i) => i.provider === "github")) && <GitHub />}
      <Sessions />
    </>
  );
}

function Details() {
  const me = useMe()!;
  const [name, setName] = useState(me.name);
  const [email, setEmail] = useState(me.email ?? "");
  const [current, setCurrent] = useState("");
  const [busy, run] = useAction();
  const emailChanged = email.trim().toLowerCase() !== (me.email ?? "");
  const changed = name.trim() !== me.name || emailChanged;
  // A new email needs the password, when there is one.
  const askPassword = emailChanged && (me.user?.hasPassword ?? true);

  const save = (e: Event) => {
    e.preventDefault();
    const em = email.trim();
    if (em && !isValidEmail(em)) return toast("Enter a valid email.", "error");
    void run(async () => {
      await Api.patchMe({
        name: name.trim(),
        ...(emailChanged ? { email: em || null, ...(askPassword ? { currentPassword: current } : {}) } : {}),
      });
      setCurrent("");
      await refreshMe();
    }, "Saved");
  };

  return (
    <Section title="Profile">
      <form class="set-form" onSubmit={save}>
        <label class="set-row">
          <span>Name</span>
          <input value={name} onInput={(e) => setName(e.currentTarget.value)} required maxLength={100} autoComplete="name" />
        </label>
        <label class="set-row">
          <span>Email</span>
          <input type="email" value={email} onInput={(e) => setEmail(e.currentTarget.value)} autoComplete="email" />
        </label>
        {askPassword && (
          <label class="set-row">
            <span>Password</span>
            <input type="password" value={current} onInput={(e) => setCurrent(e.currentTarget.value)} autoComplete="current-password" required />
          </label>
        )}
        <div class="set-actions">
          <Button type="submit" variant="primary" disabled={busy || !changed || !name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Section>
  );
}

function Password() {
  const me = useMe()!;
  // Unknown (the session had no full record): ask for the current one; the server ignores it if there's none.
  const hasPassword = me.user?.hasPassword ?? true;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, run] = useAction();

  const save = (e: Event) => {
    e.preventDefault();
    const bad = passwordProblem(next);
    if (bad) return toast(bad, "error");
    void run(async () => {
      await Api.patchMe({ password: hasPassword ? { current, next } : { next } });
      setCurrent("");
      setNext("");
      // A new password logs out every other session, and may have rotated ours.
      await refreshMe().catch(() => {});
    }, "Password changed");
  };

  return (
    <Section title={hasPassword ? "Change password" : "Set a password"}>
      <form class="set-form" onSubmit={save}>
        {/* For password managers: which account this is. */}
        <input type="email" class="offscreen" autoComplete="username" value={me.email ?? ""} readOnly tabIndex={-1} aria-hidden="true" />
        {hasPassword && (
          <label class="set-row">
            <span>Current</span>
            <input type="password" value={current} onInput={(e) => setCurrent(e.currentTarget.value)} autoComplete="current-password" required />
          </label>
        )}
        <label class="set-row">
          <span>New</span>
          <input type="password" value={next} onInput={(e) => setNext(e.currentTarget.value)} autoComplete="new-password" required />
        </label>
        <div class="set-actions">
          <Button type="submit" variant="primary" disabled={busy || !next}>
            {hasPassword ? "Change password" : "Set password"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function GitHub() {
  const me = useMe()!;
  const gh = me.user?.identities.find((i) => i.provider === "github") ?? null;
  const [busy, run] = useAction();

  const unlink = async () => {
    const ok = await confirmDialog({ title: "Unlink GitHub?", body: "You won't be able to sign in with it until you link it again.", confirm: "Unlink" });
    if (ok) await run(async () => (await Api.unlinkIdentity("github"), await refreshMe()), "GitHub unlinked");
  };

  return (
    <Section title="GitHub">
      <div class="set-row">
        <span>
          <Icon name="github" />
        </span>
        {gh ? (
          <>
            <span class="set-value">Linked{gh.login ? ` as @${gh.login}` : ""}</span>
            <Button disabled={busy} onClick={() => void unlink()}>
              Unlink
            </Button>
          </>
        ) : (
          <a class="btn btn-plain set-link" href={githubUrl({ returnTo: "/_/settings/profile", mode: "link" })}>
            Link GitHub
          </a>
        )}
      </div>
    </Section>
  );
}

function Sessions() {
  const [busy, run] = useAction();
  const everywhere = async () => {
    const ok = await confirmDialog({
      title: "Log out everywhere?",
      body: "Every browser signed in to this account is logged out, this one too. API tokens keep working.",
      confirm: "Log out everywhere",
      danger: true,
    });
    if (ok && (await run(() => Api.logout(true)))) setMe(null);
  };
  return (
    <Section title="Sessions">
      <div class="set-actions">
        <Button disabled={busy} onClick={() => void everywhere()}>
          Log out everywhere
        </Button>
      </div>
    </Section>
  );
}
