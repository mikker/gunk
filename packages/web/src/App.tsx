import type { ComponentType } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Api, setUnauthorizedHandler } from "./lib/api";
import { devicePage, invitePage, itemPage, type Loader, reloadForNewBuild, settingsPage } from "./lib/lazy";
import { checkSession, getMe, setMe, toMe, useAuth, useMe } from "./lib/me";
import { matchPath, navigate, PUBLIC_PAGES, useLocation } from "./lib/router";
import { hasUnsaved } from "./lib/unsaved";
import { DraftRecovery } from "./ui/DraftRecovery";
import { Dashboard } from "./pages/Dashboard";
import { Login, nextPath } from "./pages/Login";
import { Missing } from "./pages/Missing";
import { Offline } from "./pages/Offline";
import { Relaunch } from "./pages/Relaunch";
import { clearSearch, SearchEnabled } from "./lib/documentSearch";
import { Button, toast, ConfirmHost, ToastHost } from "./ui/kit";
import { Palette } from "./ui/Palette";
import { useKeyBindings } from "./actions";

/** ⌘K and every action's keys, while signed in. */
function Actions({ docs }: { docs: boolean }) {
  useKeyBindings();
  return <Palette docs={docs} />;
}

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
      <main class="empty empty-page">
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
  const auth = useAuth();
  const me = useMe();
  // The session ran out on a page with edits the server doesn't have yet: stay,
  // and ask for a login in another tab rather than unmounting the page.
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    // On a direct item URL overlap chunk download with session lookup.
    if (route.name === "item") void itemPage.load().catch(() => {});
    setUnauthorizedHandler(() => {
      clearSearch();
      if (hasUnsaved()) setExpired(true);
      else setMe(null);
    });
    const blocked = () => toast("Wait for your edits to sync before leaving.");
    addEventListener("navigationblocked", blocked);
    addEventListener("blur", clearSearch);
    void checkSession();
    return () => {
      removeEventListener("navigationblocked", blocked);
      removeEventListener("blur", clearSearch);
    };
  }, []);

  useEffect(() => {
    if (auth !== "offline") return;
    const retry = () => void checkSession();
    addEventListener("online", retry);
    return () => removeEventListener("online", retry);
  }, [auth]);

  useEffect(() => {
    if (auth !== "in") { clearSearch(); setExpired(false); }
  }, [auth]);

  // The session cookie may have changed in another tab. Never reuse the
  // previous account’s dashboard or item session for a new identity.
  useEffect(() => {
    if (!me) return;
    const onFocus = () =>
      void Api.session()
        .then((s) => {
          if (getMe() !== me) return;
          const next = toMe(s);
          if (!next || next.uid !== me.uid) {
            if (hasUnsaved()) return setExpired(true);
            setMe(next);
          }
          setExpired(false);
        })
        .catch(() => {});
    addEventListener("focus", onFocus);
    return () => removeEventListener("focus", onFocus);
  }, [me]);

  // Login (and an invite) only sign in; this moves on once the session is read.
  useEffect(() => {
    if (auth === "in" && route.name === "login") navigate(nextPath(), { replace: true });
    if (auth === "out" && !PUBLIC_PAGES.has(route.name)) {
      navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    }
  }, [auth, route.name]);

  let page;
  if (route.name === "login") page = <Login />;
  else if (route.name === "invite") page = <Lazy page={invitePage} props={{}} />;
  else if (auth === "offline") page = <Offline onRetry={() => void checkSession()} />;
  else if (auth !== "in") page = <div class="loading">Loading…</div>;
  else if (route.name === "dashboard") page = <Dashboard key={me?.uid} />;
  else if (route.name === "item") page = <Lazy key={`${me?.uid}:${route.id}`} page={itemPage} props={{ id: route.id }} />;
  else if (route.name === "settings") page = <Lazy page={settingsPage} props={{ section: route.section }} />;
  else if (route.name === "open") page = <Relaunch key={`${me?.uid}:${route.id}`} id={route.id} />;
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
      <SearchEnabled.Provider value={!expired}>{page}</SearchEnabled.Provider>
      {auth === "in" && <Actions key={me?.uid} docs={!expired} />}
      <DraftRecovery />
      <ConfirmHost />
      <ToastHost />
    </>
  );
}
