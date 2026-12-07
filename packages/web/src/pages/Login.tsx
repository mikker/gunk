// Sign in (PLAN-AUTH §4.4): GitHub when the server has it, email and password,
// and the owner password while OWNER_PASSWORD is set. A server from before
// users and teams has no /api/auth/providers: then it's the owner password only.

import { useEffect, useState } from "preact/hooks";
import { Api, ApiError, type Providers } from "../lib/api";
import { githubUrl, loginError } from "../lib/auth";
import { loadProviders } from "../lib/me";
import { Icon, Logo } from "../ui/icons";
import { Button } from "../ui/kit";

/** Only same-app paths are followed after login. */
export function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next") ?? "/_/";
  return next.startsWith("/_/") && !next.startsWith("/_/login") ? next : "/_/";
}

type Mode = "email" | "owner";

export function Login({ onLogin, host = location.host }: { onLogin: () => Promise<void>; host?: string }) {
  // undefined: still asking; null: an older server (owner password only).
  const [providers, setProviders] = useState<Providers | null | undefined>(undefined);
  const [mode, setMode] = useState<Mode>("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(() => loginError(new URLSearchParams(location.search).get("error")));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadProviders().then(setProviders);
  }, []);

  const users = !!providers;
  const showEmail = users && mode === "email";

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!users) await Api.login(password);
      else await Api.signIn(password, showEmail && email.trim() ? email.trim() : undefined);
      await onLogin();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "unauthorized"
          ? showEmail && email.trim()
            ? "Wrong email or password."
            : "Wrong password."
          : err instanceof Error
            ? err.message
            : String(err),
      );
      setBusy(false);
    }
  };

  const org = providers?.orgName;

  return (
    <main class="login">
      <form class="login-card" onSubmit={submit}>
        <Logo size={44} />
        <h1>{org || "Gunk"}</h1>
        {/* The domain is shown prominently: a shared artifact could mimic this page (PLAN §4.3). */}
        <p class="login-host">{host}</p>
        {providers?.github && (
          <>
            <a class="btn btn-plain login-github" href={githubUrl({ returnTo: nextPath() })}>
              <Icon name="github" />
              Continue with GitHub
            </a>
            <p class="login-or">or</p>
          </>
        )}
        {showEmail && (
          <input
            type="email"
            name="email"
            autoComplete="username"
            placeholder="Email"
            aria-label="Email"
            value={email}
            onInput={(e) => setEmail(e.currentTarget.value)}
            autoFocus
            required={!providers?.legacyPassword}
          />
        )}
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          placeholder={mode === "owner" ? "Owner password" : "Password"}
          aria-label="Password"
          value={password}
          onInput={(e) => setPassword(e.currentTarget.value)}
          autoFocus={!showEmail}
          required
        />
        {error && <p class="error">{error}</p>}
        <Button type="submit" variant="primary" disabled={busy || !password}>
          {busy ? "Checking…" : "Log in"}
        </Button>
        {providers?.legacyPassword && (
          <button type="button" class="login-switch" onClick={() => setMode(mode === "email" ? "owner" : "email")}>
            {mode === "email" ? "Owner password" : "Email and password"}
          </button>
        )}
      </form>
    </main>
  );
}
