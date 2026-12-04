import { useEffect, useState } from "preact/hooks";
import { Api, ApiError, setUnauthorizedHandler } from "./lib/api";
import { type ItemPageType, itemPageLoaded, loadItemPage, reloadForNewBuild } from "./lib/lazy";
import { matchPath, navigate, useLocation } from "./lib/router";
import { hasUnsaved } from "./lib/unsaved";
import { Dashboard } from "./pages/Dashboard";
import { Login, nextPath } from "./pages/Login";
import { Missing } from "./pages/Missing";
import { Offline } from "./pages/Offline";
import { Button, ConfirmHost, ToastHost } from "./ui/kit";

// "offline": the session check never reached the server (the installed app, opened offline).
type Auth = "unknown" | "in" | "out" | "offline";

function LazyItemPage({ id }: { id: string }) {
  const [Page, setPage] = useState<ItemPageType | null>(() => itemPageLoaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Page) return;
    loadItemPage().then(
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
  return Page ? <Page id={id} /> : <div class="loading">Loading…</div>;
}

export function App() {
  const { path } = useLocation();
  const route = matchPath(path);
  const [auth, setAuth] = useState<Auth>("unknown");
  // The session ran out on a page with edits the server doesn't have yet: stay,
  // and ask for a login in another tab rather than unmounting the page.
  const [expired, setExpired] = useState(false);

  const checkSession = () =>
    void Api.session()
      .then((s) => setAuth(s.authenticated ? "in" : "out"))
      .catch((e: unknown) => setAuth(e instanceof ApiError ? "out" : "offline"));

  useEffect(() => {
    setUnauthorizedHandler(() => (hasUnsaved() ? setExpired(true) : setAuth("out")));
    checkSession();
  }, []);

  useEffect(() => {
    if (auth !== "offline") return;
    addEventListener("online", checkSession);
    return () => removeEventListener("online", checkSession);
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

  useEffect(() => {
    if (auth === "in" && route.name === "login") navigate(nextPath(), { replace: true });
    if (auth === "out" && route.name !== "login") {
      navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    }
  }, [auth, route.name]);

  let page;
  if (route.name === "login") page = <Login onLogin={() => setAuth("in")} />;
  else if (auth === "offline") page = <Offline onRetry={checkSession} />;
  else if (auth !== "in") page = <div class="loading">Loading…</div>;
  else if (route.name === "dashboard") page = <Dashboard onLogout={() => setAuth("out")} />;
  else if (route.name === "item") page = <LazyItemPage key={route.id} id={route.id} />;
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
