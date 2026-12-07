// An invite link (PLAN-AUTH §2.4): `/_/invite#<inv_id>.<secret>`. The code
// rides in the fragment, so it never reaches a log or a Referer. A join invite
// makes an account (name, email, password, or GitHub); a reset invite sets a
// new password for an existing one.

import { isValidEmail, LIMITS } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api, ApiError, type InvitePreview, type Providers } from "../lib/api";
import { githubUrl, inviteCode, passwordProblem } from "../lib/auth";
import { relativeTime } from "../lib/format";
import { loadProviders } from "../lib/me";
import { navigate } from "../lib/router";
import { Icon, Logo } from "../ui/icons";
import { Button } from "../ui/kit";

function peekError(e: unknown): string {
  if (e instanceof ApiError && e.code === "gone") return "This invite was used, revoked or has expired. Ask for a new one.";
  if (e instanceof ApiError && (e.code === "not_found" || e.code === "bad_request")) return "This invite link isn't valid. Check you copied all of it.";
  return e instanceof Error ? e.message : String(e);
}

export function Invite({ onSignedIn }: { onSignedIn: () => Promise<void> | void }) {
  const [code] = useState(() => inviteCode(location.hash));
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [providers, setProviders] = useState<Providers | null>(null);
  const [problem, setProblem] = useState<string | null>(code ? null : "This invite link is incomplete. Check you copied all of it.");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!code) return;
    void loadProviders().then(setProviders);
    Api.peekInvite(code).then(
      (p) => {
        setPreview(p);
        if (p.email) setEmail(p.email);
      },
      (e) => setProblem(peekError(e)),
    );
  }, [code]);

  const reset = preview?.kind === "reset";
  const org = providers?.orgName || location.host;

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!code) return;
    const bad = passwordProblem(password) ?? (!reset && !isValidEmail(email.trim()) ? "Enter a valid email." : null);
    if (bad) return setError(bad);
    setBusy(true);
    setError(null);
    try {
      await Api.register(reset ? { invite: code, password } : { invite: code, name: name.trim(), email: email.trim(), password });
      await onSignedIn();
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.code === "gone" ? peekError(err) : err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <main class="login">
      <form class="login-card" onSubmit={submit}>
        <Logo size={44} />
        <h1>{reset ? "Set a new password" : `Join ${org}`}</h1>
        <p class="login-host">{location.host}</p>
        {problem ? (
          <>
            <p class="error">{problem}</p>
            <a href="/_/login">Go to login</a>
          </>
        ) : !preview ? (
          <p class="muted">Checking the invite…</p>
        ) : (
          <>
            <p class="invite-what">
              {reset ? "Choose a new password for your account." : <InviteSummary p={preview} />}{" "}
              <span class="muted">Expires {relativeTime(preview.expiresAt)}.</span>
            </p>
            {!reset && providers?.github && (
              <>
                <a class="btn btn-plain login-github" href={githubUrl({ returnTo: "/_/", invite: code! })}>
                  <Icon name="github" />
                  Continue with GitHub
                </a>
                <p class="login-or">or</p>
              </>
            )}
            {!reset && (
              <>
                <input
                  name="name"
                  autoComplete="name"
                  placeholder="Your name"
                  aria-label="Name"
                  value={name}
                  onInput={(e) => setName(e.currentTarget.value)}
                  required
                  maxLength={100}
                />
                <input
                  type="email"
                  name="email"
                  autoComplete="username"
                  placeholder="Email"
                  aria-label="Email"
                  value={email}
                  readOnly={!!preview.email}
                  onInput={(e) => setEmail(e.currentTarget.value)}
                  required
                />
              </>
            )}
            <input
              type="password"
              name="new-password"
              autoComplete="new-password"
              placeholder={`New password (${LIMITS.passwordMin}+ characters)`}
              aria-label="New password"
              value={password}
              onInput={(e) => setPassword(e.currentTarget.value)}
              required
            />
            {error && <p class="error">{error}</p>}
            <Button type="submit" variant="primary" disabled={busy || !password}>
              {busy ? "Saving…" : reset ? "Set password" : "Create account"}
            </Button>
          </>
        )}
      </form>
    </main>
  );
}

function InviteSummary({ p }: { p: InvitePreview }) {
  return (
    <>
      {p.invitedBy ? <strong>{p.invitedBy}</strong> : "You're"}
      {p.invitedBy ? " invited you" : " invited"}
      {p.role === "admin" ? " as an admin" : ""}
      {p.teamName ? (
        <>
          {" "}
          to the <strong>{p.teamName}</strong> team
        </>
      ) : (
        ""
      )}
      .
    </>
  );
}
