import { describe, expect, test } from "bun:test";
import { createInput, findTemplate, loadTemplate, TEMPLATES, UnknownTemplateError } from "./index";

describe("registry", () => {
  test("lists canvas, with lowercase unique names", () => {
    expect(TEMPLATES.map((t) => t.name)).toContain("canvas");
    for (const t of TEMPLATES) {
      expect(t.name).toBe(t.name.toLowerCase());
      expect(t.title.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(0);
    }
    expect(new Set(TEMPLATES.map((t) => t.name)).size).toBe(TEMPLATES.length);
  });

  test("finds a template in any case, with spaces around", () => {
    expect(findTemplate(" Canvas ")?.name).toBe("canvas");
    expect(findTemplate("nope")).toBeUndefined();
  });

  test("every template loads, and matches its listing", async () => {
    for (const info of TEMPLATES) {
      const t = await loadTemplate(info.name);
      expect(t).toMatchObject(info);
      expect(t.files.length).toBeGreaterThan(0);
      expect(t.files.some((f) => f.path === "index.html")).toBe(true);
      for (const f of t.files) {
        expect(f.path).not.toMatch(/^\/|\.\.|^_/);
        expect(f.contentType).toMatch(/^[a-z]+\/[a-z0-9.+-]+/);
        expect(f.content.length).toBeGreaterThan(0);
      }
      // Data stays well under the 2 MB cap, as plain JSON.
      expect(JSON.stringify(t.data).length).toBeLessThan(64 * 1024);
      expect(JSON.parse(JSON.stringify(t.data))).toEqual(t.data);
    }
  });

  test("an unknown template throws a clear error", async () => {
    await expect(loadTemplate("nope")).rejects.toBeInstanceOf(UnknownTemplateError);
    await expect(loadTemplate("nope")).rejects.toThrow(/no template called "nope".*canvas/);
  });
});

describe("createInput", () => {
  test("defaults come from the template, and don't share its data", async () => {
    const t = await loadTemplate("canvas");
    const input = createInput(t);
    expect(input.title).toBe("Canvas");
    expect(input.tags).toEqual(["canvas"]);
    expect(input.data).toEqual(t.data);
    (input.data.rounds as Record<string, unknown>).x = 1;
    expect((t.data.rounds as Record<string, unknown>).x).toBeUndefined();
    expect("body" in input).toBe(false);
  });

  test("a title, tags, body and top-level data override it", async () => {
    const t = await loadTemplate("canvas");
    const input = createInput(t, { title: "  Logo ideas ", tags: ["design", "canvas"], body: "# Hi", data: { canvas: { v: 1, title: "Logos" } } });
    expect(input.title).toBe("Logo ideas");
    expect(input.tags).toEqual(["canvas", "design"]);
    expect(input.body).toBe("# Hi");
    expect(input.data.canvas).toEqual({ v: 1, title: "Logos" });
    expect(input.data.frames).toEqual({});
  });

  test("a blank title falls back to the template's", async () => {
    expect(createInput(await loadTemplate("canvas"), { title: "  " }).title).toBe("Canvas");
  });
});

describe("canvas app", () => {
  test("is one self-contained page on the SDK, keeping collections as keyed maps", async () => {
    const t = await loadTemplate("canvas");
    const html = t.files.find((f) => f.path === "index.html")!.content;
    expect(html).toContain('<script src="/_sdk.js"></script>');
    expect(html).toContain("color-scheme: light dark");
    // Nothing from the network but the SDK: no CDNs, no remote fonts or scripts.
    expect(html).not.toMatch(/<script[^>]+src="(?!\/_sdk\.js)/);
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/@import|url\(https?:/);
    // Collections are maps: it never appends to arrays in data.
    expect(html).not.toMatch(/goop\.data\.push|write\("push"/);
    for (const key of ["rounds", "cards", "frames", "images", "marks"]) expect(t.data[key]).toEqual(expect.any(Object));
    // The scripts parse.
    for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(js!)).not.toThrow();
  });
});
