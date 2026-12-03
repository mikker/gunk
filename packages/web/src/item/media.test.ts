import { describe, expect, test } from "bun:test";
import { blockSpot, extFor, isGenericPasteName, locate, markdownFor, pasteName, placeholderFor, replacement, sanitizeName, uniquePath } from "./media";
import { pastedFiles } from "./uploads";

describe("sanitizeName", () => {
  test("lowercases, swaps unsafe runs for one dash, keeps the extension", () => {
    expect(sanitizeName("Screen Shot 2026-12-03 at 10.15.30.PNG")).toBe("screen-shot-2026-12-03-at-10.15.30.png");
    expect(sanitizeName("Ångström Plot (v2).jpeg")).toBe("angstrom-plot-v2.jpeg");
    expect(sanitizeName("report final!!.pdf")).toBe("report-final.pdf");
  });
  test("drops directories and leading or trailing junk", () => {
    expect(sanitizeName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeName("C:\\Users\\me\\a b.txt")).toBe("a-b.txt");
    expect(sanitizeName("--__x__--.md")).toBe("x.md");
  });
  test("falls back to `file`, and a leading dot isn't an extension", () => {
    expect(sanitizeName("日本語.png")).toBe("file.png");
    expect(sanitizeName("")).toBe("file");
    expect(sanitizeName(".env")).toBe("env");
    expect(sanitizeName("Makefile")).toBe("makefile");
  });
  test("caps the length", () => {
    expect(sanitizeName("a".repeat(300) + ".png")).toBe("a".repeat(80) + ".png");
  });
});

describe("uniquePath", () => {
  test("media/<name>, then -2, -3 … before the extension", () => {
    expect(uniquePath("cat.png", new Set())).toBe("media/cat.png");
    expect(uniquePath("cat.png", new Set(["media/cat.png"]))).toBe("media/cat-2.png");
    expect(uniquePath("cat.png", new Set(["media/cat.png", "media/cat-2.png"]))).toBe("media/cat-3.png");
    expect(uniquePath("notes", new Set(["media/notes"]))).toBe("media/notes-2");
  });
  test("only the same path counts", () => {
    expect(uniquePath("cat.png", new Set(["cat.png", "other/media/cat.png"]))).toBe("media/cat.png");
  });
});

describe("paste names", () => {
  test("clipboard images with generic names get a timestamp", () => {
    expect(isGenericPasteName("image.png")).toBe(true);
    expect(isGenericPasteName("Image.JPG")).toBe(true);
    expect(isGenericPasteName("")).toBe(true);
    expect(isGenericPasteName("blob")).toBe(true);
    expect(isGenericPasteName("diagram.png")).toBe(false);
    expect(pasteName("image/png", new Date(2026, 11, 3, 10, 15, 30))).toBe("paste-20261203-101530.png");
    expect(pasteName("image/jpeg", new Date(2026, 0, 9, 8, 5, 7))).toBe("paste-20260109-080507.jpg");
  });
  test("extensions from MIME types", () => {
    expect(extFor("image/svg+xml")).toBe("svg");
    expect(extFor("application/pdf")).toBe("pdf");
    expect(extFor("")).toBe("bin");
  });
});

describe("markdownFor", () => {
  test("images embed, with the name sans extension as alt", () => {
    expect(markdownFor("media/cat.png", "My Cat.png", "image/png")).toBe("![My Cat](./media/cat.png)");
  });
  test("everything else links, with the file name as text", () => {
    expect(markdownFor("media/report.pdf", "Report.pdf", "application/pdf")).toBe("[Report.pdf](./media/report.pdf)");
    expect(markdownFor("media/x.bin", "x.bin", "")).toBe("[x.bin](./media/x.bin)");
  });
  test("brackets and line breaks can't end the label early", () => {
    expect(markdownFor("media/a.pdf", "a [draft]\n.pdf", "application/pdf")).toBe("[a \\[draft\\] .pdf](./media/a.pdf)");
    expect(placeholderFor("x].png")).toBe("![Uploading x\\].png…]()");
  });
});

describe("blockSpot", () => {
  test("images get paragraphs of their own", () => {
    expect(blockSpot("", "", true)).toEqual({ toEnd: false, before: "", after: "" });
    expect(blockSpot("Some text", "", true)).toEqual({ toEnd: false, before: "\n\n", after: "" });
    expect(blockSpot("", "# Heading", true)).toEqual({ toEnd: false, before: "", after: "\n\n" });
    expect(blockSpot("  ", " ", true)).toEqual({ toEnd: false, before: "", after: "" });
  });
  test("mid-sentence, they go to the end of the line instead", () => {
    expect(blockSpot("A pictur", "e of the thing", true)).toEqual({ toEnd: true, before: "\n\n", after: "" });
  });
  test("other files link inline", () => {
    expect(blockSpot("See ", " for more", false)).toEqual({ toEnd: false, before: "", after: "" });
  });
});

describe("placeholder replacement", () => {
  const ph = placeholderFor("cat.png");

  test("at its mapped range", () => {
    const doc = `Hi\n${ph}\nbye`;
    expect(locate(doc, ph, { from: 3, to: 3 + ph.length })).toEqual({ from: 3, to: 3 + ph.length });
    const r = replacement(doc, ph, { from: 3, to: 3 + ph.length }, "![cat](./media/cat.png)")!;
    expect(doc.slice(0, r.from) + r.insert + doc.slice(r.to)).toBe("Hi\n![cat](./media/cat.png)\nbye");
  });

  test("a stale range falls back to the nearest copy of the text", () => {
    const doc = `${ph} one\n\ntwo ${ph}`;
    const second = doc.lastIndexOf(ph);
    expect(locate(doc, ph, { from: second - 2, to: second - 2 + ph.length })?.from).toBe(second);
    expect(locate(doc, ph, { from: 1, to: 1 + ph.length })?.from).toBe(0);
    expect(locate(doc, ph, null)?.from).toBe(0);
  });

  test("removal, and nothing once it's gone", () => {
    const doc = `a${ph}b`;
    const r = replacement(doc, ph, { from: 1, to: 1 + ph.length }, "")!;
    expect(doc.slice(0, r.from) + r.insert + doc.slice(r.to)).toBe("ab");
    expect(replacement("someone deleted it", ph, { from: 0, to: ph.length }, "x")).toBeNull();
  });

  test("a placeholder that owns the line break before it takes it along", () => {
    const second = "\n" + placeholderFor("b.png");
    const doc = `![a](./media/a.png)${second}\nafter`;
    const from = doc.indexOf(second);
    const r = replacement(doc, second, { from, to: from + second.length }, "")!;
    expect(doc.slice(0, r.from) + r.insert + doc.slice(r.to)).toBe("![a](./media/a.png)\nafter");
  });
});

describe("pastedFiles", () => {
  const file = new File([new Uint8Array([1])], "image.png", { type: "image/png" });
  const dt = (types: string[], files: File[]) => ({ types, files: Object.assign(files, { item: (i: number) => files[i] ?? null }) }) as unknown as DataTransfer;

  test("a screenshot or a copied image is an upload", () => {
    expect(pastedFiles(dt(["Files"], [file]))).toEqual([file]);
    expect(pastedFiles(dt(["text/html", "Files"], [file]))).toEqual([file]);
  });
  test("rich text with a picture of itself (spreadsheet cells) stays text", () => {
    expect(pastedFiles(dt(["text/plain", "text/html", "Files"], [file]))).toEqual([]);
    expect(pastedFiles(dt(["text/plain"], []))).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });
});
