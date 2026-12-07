// The Canvas template: a board of rounds (the brief, then Round 1, 2, …) with
// notes and image frames to mark up with pins, circles and pen strokes, live
// for everyone on the link. Its app is one file, ../canvas/index.html; the
// comment at its top describes its data.

/// <reference path="./html.d.ts" />
import page from "../canvas/index.html" with { type: "text" };
import { findTemplate, type Template } from "./index";

// A string at runtime (Bun's text import; Vite's ?raw). bun-types declares
// every *.html import an HTMLBundle (for Bun.serve), whatever the attribute.
const html = page as unknown as string;

export const canvas: Template = {
  ...findTemplate("canvas")!,
  itemTitle: "Canvas",
  tags: ["canvas"],
  data: {
    canvas: { v: 1, title: "" },
    rounds: { brief: { id: "brief", n: 0, kind: "The ask", ask: "", at: 0 } },
    cards: {},
    frames: {},
    images: {},
    marks: {},
  },
  files: [{ path: "index.html", contentType: "text/html; charset=utf-8", content: html }],
};
