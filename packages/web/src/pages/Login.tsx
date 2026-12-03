import { useState } from "preact/hooks";
import { Api, ApiError } from "../lib/api";
import { navigate } from "../lib/router";
import { Logo } from "../ui/icons";
import { Button } from "../ui/kit";

/** Only same-app paths are followed after login. */
export function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next") ?? "/_/";
  return next.startsWith("/_/") && !next.startsWith("/_/login") ? next : "/_/";
}

export function Login({ onLogin, host = location.host }: { onLogin: () => void; host?: string }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await Api.login(password);
      onLogin();
      navigate(nextPath(), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.code === "unauthorized" ? "Wrong password." : err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <main class="login">
      <form class="login-card" onSubmit={submit}>
        <Logo size={44} />
        <h1>Gunk</h1>
        {/* The domain is shown prominently: a shared artifact could mimic this page (PLAN §4.3). */}
        <p class="login-host">{host}</p>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          placeholder="Password"
          aria-label="Password"
          value={password}
          onInput={(e) => setPassword(e.currentTarget.value)}
          autoFocus
          required
        />
        {error && <p class="error">{error}</p>}
        <Button type="submit" variant="primary" disabled={busy || !password}>
          {busy ? "Checking…" : "Log in"}
        </Button>
      </form>
    </main>
  );
}
