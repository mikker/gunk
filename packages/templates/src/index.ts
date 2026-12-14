// @goop/templates: starter items. A template is an app (its files, served at
// the item's root) plus the data it starts with. The CLI (`goop new
// --template`) and the dashboard ("New canvas") make items from them the same
// way: create the item with `createInput()`, then PUT each of `files`.
//
// The list (TEMPLATES) is tiny and safe to import anywhere. A template's files
// load on demand (`loadTemplate`), so the dashboard's first bundle doesn't
// carry them: Vite splits each loader into its own chunk.

/** Plain JSON, as @goop/shared's (this package has no dependencies). */
export type Json = null | boolean | number | string | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };

export type TemplateFile = {
  /** Path under the item's root, e.g. "index.html". */
  path: string;
  contentType: string;
  content: string;
};

export type TemplateInfo = {
  /** What `--template` takes, lowercase. */
  name: string;
  /** For people: "Canvas". */
  title: string;
  /** One line, for `goop templates` and the dashboard's menu. */
  description: string;
};

export type Template = TemplateInfo & {
  /** The new item's title unless one is given. */
  itemTitle: string;
  tags: string[];
  /** Seed `data` (keyed maps; see the template's own notes). */
  data: JsonObject;
  /** Seed Markdown body, if any. */
  body?: string;
  files: TemplateFile[];
};

/** Every template, in menu order. */
export const TEMPLATES: readonly TemplateInfo[] = [
  {
    name: "canvas",
    title: "Canvas",
    description: "A board of rounds: a brief, notes and image frames to pin, circle and draw on, live with everyone on the link.",
  },
];

const LOADERS: Record<string, () => Promise<Template>> = {
  canvas: () => import("./canvas").then((m) => m.canvas),
};

/** The template called `name` (any case), or undefined. */
export function findTemplate(name: string): TemplateInfo | undefined {
  const key = name.trim().toLowerCase();
  return TEMPLATES.find((t) => t.name === key);
}

export class UnknownTemplateError extends Error {
  constructor(readonly template: string) {
    super(`no template called "${template}" (there's ${TEMPLATES.map((t) => t.name).join(", ")})`);
  }
}

/** A template with its files. Throws UnknownTemplateError for a name not in TEMPLATES. */
export async function loadTemplate(name: string): Promise<Template> {
  const info = findTemplate(name);
  const load = info && LOADERS[info.name];
  if (!load) throw new UnknownTemplateError(name);
  return load();
}

export type CreateOverrides = { title?: string; tags?: string[]; body?: string; data?: JsonObject };

/**
 * The `POST /api/items` body for a new item from `t`: its title (unless given),
 * its tags plus any given, and its seed data with given data merged over the
 * top level. Lifecycle and sharing (ttl, pinned, linkAccess, slug) are the
 * caller's to add.
 */
export function createInput(t: Template, o: CreateOverrides = {}): { title: string; tags: string[]; data: JsonObject; body?: string } {
  const tags = [...new Set([...t.tags, ...(o.tags ?? [])])];
  const body = o.body ?? t.body;
  return {
    title: o.title?.trim() || t.itemTitle,
    tags,
    data: { ...structuredClone(t.data), ...(o.data ?? {}) },
    ...(body !== undefined ? { body } : {}),
  };
}
