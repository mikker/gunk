import { render } from "preact";
import { App } from "./App";
import { adoptAppearance, applyAppearance, readCached } from "./lib/appearance";
import { getMe, subscribeMe } from "./lib/me";
import { registerServiceWorker } from "./sw/register";
import "./styles.css";

// The user's accent and theme, from the last visit, before anything renders;
// then whatever their session says (another device may have changed it).
applyAppearance(readCached());
subscribeMe(() => {
  const user = getMe()?.user;
  if (user) adoptAppearance(user.appearance ?? {});
});

render(<App />, document.getElementById("app")!);
if (import.meta.env.PROD) registerServiceWorker();
