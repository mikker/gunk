// Fixture data for the harness: realistic, stable within a page load.

import type { FileEntry, HistoryEntry, IndexRow, Json, LinkAccess, OwnerItemMeta } from "@gunk/shared";

const now = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(now - ms).toISOString();
const ahead = (ms: number) => new Date(now + ms).toISOString();

/** The item the item pages show. */
export const NOTE_ID = "01JDX4Q8M7ZK2V9R3T6W1YB5C8launch";
/** A bundled website: index.html and its assets (page=site). */
export const SITE_ID = "01JDX4Q8M7ZK2V9R3T6W1YB5C8site00";

/** Where an item's files are served from, under public/fixture/. */
export function fixtureDir(id: string): string {
  return id === SITE_ID ? "site" : "note";
}

type Row = Partial<IndexRow> & Pick<IndexRow, "id" | "title">;

const row = (r: Row): IndexRow => ({
  slug: null,
  excerpt: "",
  tags: [],
  linkAccess: "none",
  pinned: false,
  expiresAt: null,
  hasIndexHtml: false,
  fileCount: 0,
  totalBytes: 0,
  createdBy: "owner",
  createdAt: ago(3 * DAY),
  updatedAt: ago(2 * HOUR),
  metaVersion: 1,
  ...r,
});


const token = (id: string, kind: string) => `${id.slice(0, 10)}.${kind}x7Qm2Lp9Vt4Kc`;

export function metaFor(r: IndexRow): OwnerItemMeta {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    tags: r.tags,
    linkAccess: r.linkAccess,
    accessVersion: 3,
    pinned: r.pinned,
    expiresAt: r.expiresAt,
    deletingAt: null,
    textRev: 42,
    dataRev: 12,
    metaVersion: r.metaVersion,
    hasIndexHtml: r.hasIndexHtml,
    fileCount: r.fileCount,
    totalBytes: r.totalBytes,
    createdBy: { actor: r.createdBy },
    updatedBy: { actor: "owner", harness: "web" },
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    viewToken: r.linkAccess === "none" ? null : token(r.id, "v"),
    editToken: r.linkAccess === "write" ? token(r.id, "e") : null,
  };
}

export function withAccess(m: OwnerItemMeta, linkAccess: LinkAccess): OwnerItemMeta {
  return {
    ...m,
    linkAccess,
    accessVersion: m.accessVersion + 1,
    viewToken: linkAccess === "none" ? null : token(m.id, "v"),
    editToken: linkAccess === "write" ? token(m.id, "e") : null,
  };
}

export const NOTE_BODY = `The goal is one calm week: ship the CLI, the share links and the new dashboard, then **stop**.

## This week

- Cut the release on Tuesday, after the smoke test
- Write the changelog with \`gunk text\`
- Move the old links over, then rotate them
- [ ] Ask Ana for a second look at the onboarding

## Rollout

Publish the binaries first, the Worker second:

\`\`\`bash
bun run release:cli
bun run deploy:cloudflare --dry-run
\`\`\`

![Whiteboard from Monday](./media/whiteboard.svg)

> Keep the blob. Everything else can change.

### Open questions

1. Do we keep the seven-day default for new notes?
2. Who owns the status page?
`;

export const SITE_BODY = `A one-page site for the launch, pushed with \`gunk push ./site\`. **Open app** shows it.

## Files

- \`index.html\`: the page
- \`style.css\`: warm paper, one orange
- \`app.js\`: copies the install line and draws the visitor chart
- \`assets/blob.svg\`: the logo

## To do

- [x] Hero and the three points
- [ ] Real visitor numbers from \`data.visits\`
- [ ] Ask for a review before sharing the edit link
`;

export const SITE_DATA: Json = { visits: [12, 19, 15, 31, 44, 38, 52], published: false };

/** As the index cuts a body: its opening, at most 600 chars. */
const cut = (md: string) => md.slice(0, 600);

const STANDUP = `A tiny poll for the morning standup. Everyone votes on **what to talk about first**; the top three win.

- Votes reset at midnight
- Results live in \`data.votes\``;

const READING = `## Now

- *The Mythical Man-Month*, Fred Brooks
- *A Pattern Language*, Christopher Alexander

## Next

- [ ] *Thinking in Systems*, Donella Meadows
- [ ] *The Design of Everyday Things*
- [x] *Working in Public*, Nadia Eghbal`;

const INTERVIEW = `Ana runs ops at Brickwise, 14 people, mostly remote. They share **everything** as Google Docs today and lose track of what's current.

> "I don't need another wiki. I need a place where the agent's output lands and I can fix it."

## Pains

- Agent reports end up in Slack threads
- Nobody knows which version is the real one`;

const GIFTS = `- Mum: the blue teapot from the market
- Jonas: climbing chalk bag
  - the one with the zip pocket
- Ida: *anything* with otters`;

const INCIDENT = `# Incident 2026-11-28: R2 timeouts

From 14:02 to 14:31 UTC uploads over 5 MB failed with a 504. Reads were fine.

## Timeline

1. 14:02 first alerts from the upload probe
2. 14:09 traced to the multipart path
3. 14:31 retry with backoff deployed`;

const SCRATCH = `Working notes for the excerpt task.

\`\`\`
bun run typecheck && bun run test
\`\`\`

- [x] add the field
- [ ] fill it in the index`;

export const ROWS: IndexRow[] = [
  row({ id: NOTE_ID, title: "Launch plan for 0.2", excerpt: cut(NOTE_BODY), tags: ["launch", "plans"], linkAccess: "write", expiresAt: ahead(6 * DAY + 3 * HOUR), fileCount: 4, updatedAt: ago(4 * MIN) }),
  row({ id: SITE_ID, title: "Gunk landing page", excerpt: cut(SITE_BODY), tags: ["site", "launch"], linkAccess: "read", hasIndexHtml: true, fileCount: 4, totalBytes: 4_420, updatedAt: ago(55 * MIN), createdBy: "token:codex" }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8standup", title: "Standup poll", excerpt: STANDUP, tags: ["team"], linkAccess: "read", pinned: true, hasIndexHtml: true, fileCount: 3, updatedAt: ago(40 * MIN) }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8reading", title: "Reading list", excerpt: READING, tags: ["books"], pinned: true, updatedAt: ago(1 * DAY) }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8interv", title: "Interview notes, Ana from Brickwise", excerpt: INTERVIEW, tags: ["research"], expiresAt: ahead(20 * HOUR), fileCount: 1, updatedAt: ago(3 * HOUR) }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8metric", title: "Q3 metrics dashboard", tags: ["metrics", "team"], linkAccess: "read", hasIndexHtml: true, fileCount: 6, updatedAt: ago(2 * DAY), createdBy: "token:codex" }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8gifts0", title: "Gift ideas", excerpt: GIFTS, updatedAt: ago(5 * DAY) }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8incid0", title: "Incident 2026-11-28: R2 timeouts", excerpt: INCIDENT, tags: ["ops"], linkAccess: "write", fileCount: 2, updatedAt: ago(5 * DAY + 4 * HOUR) }),
  row({ id: "01JDX4Q8M7ZK2V9R3T6W1YB5C8scratc", title: "Agent scratchpad", excerpt: SCRATCH, tags: ["agents"], expiresAt: ahead(2 * HOUR), updatedAt: ago(12 * MIN), createdBy: "token:codex" }),
];

export const OTHER_BODY = `# Notes

A short note, with a [link](https://gunk.work) and a list:

- one
- two
`;

export const NOTE_DATA: Json = {
  status: "draft",
  votes: 12,
  owners: ["mikkel", "codex"],
  checklist: { changelog: true, binaries: false, worker: false },
  launch: { date: "2026-12-09", regions: ["eu", "us"], dryRun: null },
};

const file = (path: string, contentType: string, size: number, age: number): FileEntry => ({
  path,
  contentType,
  size,
  etag: `"${path.length}${size}"`,
  updatedAt: ago(age),
});

export const NOTE_FILES: FileEntry[] = [
  file("media/whiteboard.svg", "image/svg+xml", 2_310, 2 * HOUR),
  file("notes/changelog.md", "text/markdown", 1_204, 30 * MIN),
  file("data/signups.csv", "text/csv", 18_402, 1 * DAY),
  file("media/demo.mp4", "video/mp4", 8_391_220, 2 * DAY),
];

export const SITE_FILES: FileEntry[] = [
  file("index.html", "text/html", 1_473, 55 * MIN),
  file("style.css", "text/css", 1_836, 55 * MIN),
  file("app.js", "text/javascript", 569, 55 * MIN),
  file("assets/blob.svg", "image/svg+xml", 542, 2 * HOUR),
];

export const HISTORY: HistoryEntry[] = [
  { id: "h4", createdAt: ago(25 * MIN), actor: "owner", textRev: 41, dataRev: 12, preview: "# Launch plan for 0.2\n\nThe goal is one calm week: ship the CLI, the share links and the new dashboard, then stop." },
  { id: "h3", createdAt: ago(3 * HOUR), actor: "token:codex", textRev: 30, dataRev: 9, preview: "# Launch plan for 0.2\n\nShip the CLI and the share links.\n\n## This week\n\n- Cut the release" },
  { id: "h2", createdAt: ago(1 * DAY), actor: "guest:3fa2", textRev: 18, dataRev: 4, preview: "# Launch plan\n\n- release\n- changelog" },
  { id: "h1", createdAt: ago(2 * DAY), actor: "owner", textRev: 1, dataRev: 0, preview: "" },
];
