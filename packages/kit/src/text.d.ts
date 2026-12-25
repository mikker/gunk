// The kit's files are imported as text: Bun with `with { type: "text" }`.
// (A bundler would resolve them as `?raw`, like packages/web's templateText().)
declare module "*.css" {
  const text: string;
  export default text;
}
declare module "*.md" {
  const text: string;
  export default text;
}
