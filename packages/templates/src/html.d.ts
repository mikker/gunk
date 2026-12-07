// Template apps are imported as text: Bun with `with { type: "text" }`, Vite
// through packages/web's templateText() plugin (as `?raw`).
declare module "*.html" {
  const text: string;
  export default text;
}
