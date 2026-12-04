import { render } from "preact";
import { App } from "./App";
import { registerServiceWorker } from "./sw/register";
import "./styles.css";

render(<App />, document.getElementById("app")!);
if (import.meta.env.PROD) registerServiceWorker();
