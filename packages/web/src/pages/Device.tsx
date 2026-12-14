// Approve a CLI login (PLAN-AUTH §2.6): `goop login` prints a code and opens
// `/_/device?code=BCDF-GHJK`. Approving mints a token for the signed-in user
// that the CLI picks up on its next poll.

import { type DevicePeek, normalizeUserCode } from "@goop/shared";
import { useEffect, useState } from "preact/hooks";
import { Api, ApiError } from "../lib/api";
import { useMe } from "../lib/me";
import { linkClick } from "../lib/router";
import { Logo } from "../ui/icons";
import { Button } from "../ui/kit";

type Done = { approved: boolean; clientName: string };

function approveError(e: unknown): string {
  if (e instanceof ApiError && e.code === "not_found") return "No login is waiting for this code. Check it against your terminal.";
  if (e instanceof ApiError && e.code === "gone") return "This code has expired. Run goop login again.";
  return e instanceof Error ? e.message : String(e);
}

export function Device() {
  const me = useMe();
  const [input, setInput] = useState(() => new URLSearchParams(location.search).get("code") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [peek, setPeek] = useState<DevicePeek | null>(null);
  const code = normalizeUserCode(input);

  // What's asking, once the code is whole.
  useEffect(() => {
    setPeek(null);
    if (!code) return;
    let live = true;
    Api.device(code).then(
      (d) => {
        if (!live) return;
        setError(d.status === "pending" ? null : d.status === "denied" ? "This login was denied." : "This code was already used.");
        setPeek(d);
      },
      (e) => live && setError(approveError(e)),
    );
    return () => {
      live = false;
    };
  }, [code]);

  const decide = async (approve: boolean) => {
    if (!code) return setError("A code is 8 letters, like BCDF-GHJK.");
    setBusy(true);
    setError(null);
    try {
      const d = await Api.device(code, approve);
      setDone({ approved: approve, clientName: d.clientName ?? peek?.clientName ?? "" });
    } catch (e) {
      setError(approveError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="login">
      <form
        class="login-card"
        onSubmit={(e) => {
          e.preventDefault();
          void decide(true);
        }}
      >
        <Logo size={44} />
        <h1>Log in the CLI</h1>
        <p class="login-host">{location.host}</p>
        {done ? (
          <>
            <p class="device-done">
              {done.approved
                ? `Approved${done.clientName ? ` ${done.clientName}` : ""}. Go back to your terminal.`
                : "Denied. The CLI won't get a token."}
            </p>
            <a href="/_/" onClick={(e) => linkClick(e, "/")}>
              Go to the dashboard
            </a>
          </>
        ) : (
          <>
            <p class="invite-what">
              {peek ? <strong>{peek.clientName}</strong> : "A CLI"} asks to act as <strong>{me?.name ?? "you"}</strong>
              {peek?.scope === "admin" ? ", with admin rights" : peek?.scope === "ro" ? ", read only" : ""}. Approve only if the code
              matches the one in your terminal.
            </p>
            {peek?.ip && <p class="muted device-ip">From {peek.ip}</p>}
            <input
              class="device-code"
              name="code"
              autoComplete="off"
              autoCapitalize="characters"
              spellcheck={false}
              placeholder="BCDF-GHJK"
              aria-label="Code"
              value={input}
              onInput={(e) => setInput(e.currentTarget.value)}
              autoFocus={!input}
              required
            />
            {error && <p class="error">{error}</p>}
            <Button type="submit" variant="primary" disabled={busy || !code || peek?.status !== "pending"}>
              Approve
            </Button>
            <Button disabled={busy || !code || peek?.status !== "pending"} onClick={() => void decide(false)}>
              Deny
            </Button>
          </>
        )}
      </form>
    </main>
  );
}
