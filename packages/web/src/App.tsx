import type { ComponentType } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Api, ApiError, setUnauthorizedHandler } from "./lib/api";
import { devicePage, invitePage, itemPage, type Loader, reloadForNewBuild, settingsPage } from "./lib/lazy";
import { setMe, toMe } from "./lib/me";
import { matchPath, navigate, PUBLIC_PAGES, useLocation } from "./lib/router";
import { hasUnsaved } from "./lib/unsaved";
import { Dashboard } from "./pages/Dashboard";
import { Login, nextPath } from "./pages/Login";
import { Missing } from "./pages/Missing";
import { Offline } from "./pages/Offline";
import { Button, ConfirmHost, ToastHost } from "./ui/kit";

// "offline": the session check never reached the server (the installed app, opened offline).
type Auth = "unknown" | "in" | "out" | "offline";

/** A page from its own chunk (lazy.ts). */
function Lazy<P extends object>({ page, props }: { page: Loader<P>; props: P }) {
  const [Page, setPage] = useState<ComponentType<P> | null>(() => page.loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Page) return;
    page.load().then(
      (p) => setPage(() => p),
      () => reloadForNewBuild() || setFailed(true),
    );
  }, []);
  if (failed) {
    return (
      <main class="empty-page">
        <h1>Couldn't load this page</h1>
        <Button onClick={() => location.reload()}>Reload</Button>
      </main>
    );
  }
  return Page ? <Page {...props} /> : <div class="loading">Loading…</div>;
}

export function App() {
  const { path } = useLocation();
  const route = matchPath(path);
  const [auth, setAuth] = useState<Auth>("unknown");
  // The session ran out on a page with edits the server doesn't have yet: stay,
  // and ask for a login in another tab rather than unmounting the page.
  const [expired, setExpired] = useState(false);

  const checkSession = (): Promise<void> =>
    Api.session()
      .then((s) => {
        const me = toMe(s);
        setMe(me);
        setAuth(me ? "in" : "out");
      })
      .catch((e: unknown) => setAuth(e instanceof ApiError ? "out" : "offline"));

  const signedOut = () => {
    setMe(null);
    setAuth("out");
  };

  useEffect(() => {
    setUnauthorizedHandler(() => (hasUnsaved() ? setExpired(true) : signedOut()));
    void checkSession();
  }, []);

  useEffect(() => {
    if (auth !== "offline") return;
    const retry = () => void checkSession();
    addEventListener("online", retry);
    return () => removeEventListener("online", retry);
  }, [auth]);

  // Back from logging in elsewhere: drop the banner once the session is good again.
  useEffect(() => {
    if (!expired) return;
    const onFocus = () =>
      void Api.session()
        .then((s) => s.authenticated && setExpired(false))
        .catch(() => {});
    addEventListener("focus", onFocus);
    return () => removeEventListener("focus", onFocus);
  }, [expired]);

  // Login (and an invite) only sign in; this moves on once the session is read.
  useEffect(() => {
    if (auth === "in" && route.name === "login") navigate(nextPath(), { replace: true });
    if (auth === "out" && !PUBLIC_PAGES.has(route.name)) {
      navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    }
  }, [auth, route.name]);

  let page;
  if (route.name === "login") page = <Login onLogin={checkSession} />;
  else if (route.name === "invite") page = <Lazy page={invitePage} props={{ onSignedIn: checkSession }} />;
  else if (auth === "offline") page = <Offline onRetry={() => void checkSession()} />;
  else if (auth !== "in") page = <div class="loading">Loading…</div>;
  else if (route.name === "dashboard") page = <Dashboard onLogout={signedOut} />;
  else if (route.name === "item") page = <Lazy key={route.id} page={itemPage} props={{ id: route.id }} />;
  else if (route.name === "settings") page = <Lazy page={settingsPage} props={{ section: route.section }} />;
  else if (route.name === "device") page = <Lazy page={devicePage} props={{}} />;
  else page = <Missing />;

  return (
    <>
      {expired && route.name !== "login" && (
        <div class="banner" role="alert">
          Session expired.{" "}
          <a href="/_/login" target="_blank" rel="noopener">
            Log in again
          </a>{" "}
          to save your edits.
        </div>
      )}
      {page}
      <ConfirmHost />
      <ToastHost />
    </>
  );
}
