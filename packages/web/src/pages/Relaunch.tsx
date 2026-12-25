// `/_/open/<id>?path=…`: back into an app whose private link stopped working, or
// the start of one added to a home screen (shared relaunch.ts). The server
// answers it with a redirect when the session cookie is good (server open.ts);
// this page is what's left: after a sign-in (App sends it through Login and
// back), or to say why it can't.

import { useEffect, useState } from "preact/hooks";
import { ApiError, openBest } from "../lib/api";
import { appUrl } from "../lib/cap";
import { isGoneError } from "../lib/gone";
import { useMe } from "../lib/me";
import { linkClick } from "../lib/router";
import { Logo } from "../ui/icons";
import { Button } from "../ui/kit";

/** As long as the server lets this user's capability live (30 days, 24 hours from a team). */
export const RELAUNCH_TTL = "30d";

/** "denied": 404, 410 or 403 (the API doesn't say which of deleted and no access, on purpose). */
type Problem = "denied" | "failed";

export function Relaunch({ id }: { id: string }) {
  const me = useMe();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setProblem(null);
    const path = new URLSearchParams(location.search).get("path");
    openBest(id, RELAUNCH_TTL).then(
      (r) => location.replace(appUrl(r.url, path)),
      (e: unknown) => setProblem(isGoneError(e) || (e instanceof ApiError && e.status === 403) ? "denied" : "failed"),
    );
  }, [id, attempt]);

  if (!problem) return <div class="loading">Opening…</div>;
  const who = me?.email ?? me?.name;
  return (
    <main class="empty empty-page">
      <Logo size={48} />
      <h1>Couldn't open this app</h1>
      {problem === "denied" ? (
        <p class="muted">It was deleted, or {who ? <strong>{who}</strong> : "this account"} has no access to it.</p>
      ) : (
        <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
      )}
      <a href="/_/" onClick={(e) => linkClick(e, "/")}>
        All items
      </a>
    </main>
  );
}
