import { useEffect, useState } from "preact/hooks";
import { Api, setUnauthorizedHandler } from "./lib/api";
import { type ItemPageType, itemPageLoaded, loadItemPage } from "./lib/lazy";
import { matchPath, navigate, useLocation } from "./lib/router";
import { Dashboard } from "./pages/Dashboard";
import { Login, nextPath } from "./pages/Login";
import { Missing } from "./pages/Missing";
import { ConfirmHost, ToastHost } from "./ui/kit";

type Auth = "unknown" | "in" | "out";

function LazyItemPage({ id }: { id: string }) {
  const [Page, setPage] = useState<ItemPageType | null>(() => itemPageLoaded);
  useEffect(() => {
    if (!Page) void loadItemPage().then((p) => setPage(() => p));
  }, []);
  return Page ? <Page id={id} /> : <div class="loading">Unrolling…</div>;
}

export function App() {
  const { path } = useLocation();
  const route = matchPath(path);
  const [auth, setAuth] = useState<Auth>("unknown");

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth("out"));
    Api.session()
      .then((s) => setAuth(s.authenticated ? "in" : "out"))
      .catch(() => setAuth("out"));
  }, []);

  useEffect(() => {
    if (auth === "in" && route.name === "login") navigate(nextPath(), { replace: true });
    if (auth === "out" && route.name !== "login") {
      navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    }
  }, [auth, route.name]);

  let page;
  if (route.name === "login") page = <Login onLogin={() => setAuth("in")} />;
  else if (auth !== "in") page = <div class="loading">Unrolling…</div>;
  else if (route.name === "dashboard") page = <Dashboard onLogout={() => setAuth("out")} />;
  else if (route.name === "item") page = <LazyItemPage key={route.id} id={route.id} />;
  else page = <Missing />;

  return (
    <>
      {page}
      <ConfirmHost />
      <ToastHost />
    </>
  );
}
