import { expect, test } from "bun:test";
import { injectHead, scanHead } from "./head-inject";

const X = "<!--X-->";
const put = (html: string) => injectHead(html, () => X);

test("inserts at the end of the head", () => {
  expect(put("<!doctype html><html><head><title>t</title></head><body>b</body></html>")).toBe(
    `<!doctype html><html><head><title>t</title>${X}</head><body>b</body></html>`,
  );
  expect(put("<HTML><HEAD><TITLE>t</TITLE>\n</HEAD>")).toBe(`<HTML><HEAD><TITLE>t</TITLE>\n${X}</HEAD>`);
});

test("without </head>: before <body>, the first body element, or text", () => {
  expect(put("<!doctype html><title>t</title><body><p>x")).toBe(`<!doctype html><title>t</title>${X}<body><p>x`);
  expect(put("<!doctype html><meta charset=utf-8><title>plain</title><p>plain")).toBe(
    `<!doctype html><meta charset=utf-8><title>plain</title>${X}<p>plain`,
  );
  expect(put("<!doctype html><title>t</title>\n  Hello")).toBe(`<!doctype html><title>t</title>\n  ${X}Hello`);
  expect(put("<!doctype html><h1>Hi</h1>")).toBe(`<!doctype html>${X}<h1>Hi</h1>`);
  expect(put("<!doctype html><title>t</title>")).toBe(`<!doctype html><title>t</title>${X}`);
  expect(put("")).toBe(X);
});

test("never inside comments, scripts, styles, titles or attribute values", () => {
  const html =
    `<!doctype html><head><!-- </head> <body> --><script>if (a < b) document.write("</head><body>")</script>` +
    `<style>body > p { }</style><title>a </head> b</title><meta content="</head>" name=x></head><body>`;
  const at = html.lastIndexOf("</head>");
  expect(put(html)).toBe(html.slice(0, at) + X + html.slice(at));
});

test("keeps a byte order mark and the doctype first", () => {
  expect(put("\ufeff<!DOCTYPE html><p>x")).toBe(`\ufeff<!DOCTYPE html>${X}<p>x`);
});

test("finds the page's own links and metas, however written", () => {
  const head = scanHead(
    `<head><link REL="Apple-Touch-Icon icon" href=x><link rel='manifest' href="m.json"><meta name=Theme-Color content=#000>` +
      `<meta name="color-scheme" content="light dark"><meta name="theme-color" content="#fff"><!-- <meta name="apple-mobile-web-app-title" content=x> --></head>` +
      `<body><meta name="late" content=x>`,
  );
  expect([...head.rels].sort()).toEqual(["apple-touch-icon", "icon", "manifest"]);
  expect(Object.fromEntries(head.metas)).toEqual({ "theme-color": "#000", "color-scheme": "light dark" });
});

test("tags may be none: the page comes back as it was", () => {
  const html = "<!doctype html><head></head>";
  expect(injectHead(html, () => "")).toBe(html);
});

test("odd HTML doesn't throw", () => {
  for (const html of ["<", "<!--", "<script>", "<head", "<meta name='x", "<<<>>>", "</>", "<a b=\"c", "<!doctype"]) {
    expect(() => put(html)).not.toThrow();
  }
});
