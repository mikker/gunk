import { DocumentIconView } from "../ui/DocumentIcon";
// Dashboard feed, as tiles or rows: notes open the item; apps open live, with details in the menu.

import type { IndexRow, LinkAccess, ListRow } from "@gunk/shared";
import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { audience, canEditMeta, canManage, rowAccess } from "../lib/access";
import { actionMenuItems, type DashboardPart, type ItemSubject, type Lifecycle, runAction, useActionPart } from "../actions";
import { abandonNewNote, useCreating } from "../actions/create";
import { Api, type ListParams } from "../lib/api";
import { type DashView, readView, writeView } from "../lib/dashView";
import { excerptLine } from "../lib/excerpt";
import { relativeTime, shortAgo, shortUntil } from "../lib/format";
import { loadItemPage } from "../lib/lazy";
import { type Me, useMe } from "../lib/me";
import { PaletteTrigger } from "../ui/Palette";
import { forgetDocument, seedSearch } from "../lib/documentSearch";
import { currentEntry, linkClick, useRestoreScroll } from "../lib/router";
import { readScope, type ScopeKey, scopeParams, scopeTeam, validScope, writeScope } from "../lib/scope";
import { preloadTemplate, TEMPLATES } from "../lib/templates";
import { Icon, Logo } from "../ui/icons";
import { Button, Menu, Segmented, Select, toastError } from "../ui/kit";
import { Avatar } from "../ui/Avatar";
import { UserMenu } from "../ui/UserMenu";
import { AccessBadge } from "./AccessBadge";
import { AppPreview } from "./AppPreview";
import { Excerpt } from "./Excerpt";

type AccessFilter = "any" | LinkAccess;

/** The switcher's choices: All, Mine, your teams, Org, and Everything for admins. */
function scopeOptions(me: Me): { value: ScopeKey; label: string }[] {
  const mine = me.teamList
    .map((t) => ({ value: `team:${t.id}`, label: t.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [
    { value: "visible", label: "All items" },
    { value: "mine", label: "Mine" },
    ...mine,
    { value: "org", label: "Org" },
    ...(me.admin ? [{ value: "all", label: "Every item (admin)" }] : []),
  ];
}

const filters = new WeakMap<ReturnType<typeof currentEntry>, {
  pages: number; me: Me | null; q: string; tag: string; access: AccessFilter; life: Lifecycle; scope: ScopeKey;
}>();

export function Dashboard() {
  useRestoreScroll(".dash");
  const me = useMe();
  const entry = currentEntry();
  const saved = filters.get(entry);
  const prior = saved?.me === me ? saved : undefined;
  const [scope, setScopeState] = useState<ScopeKey>(() =>
    me ? validScope(prior?.scope ?? readScope(), { teams: Object.keys(me.teams), admin: me.admin }) : "visible",
  );
  const setScope = (k: ScopeKey) => {
    setScopeState(k);
    writeScope(k);
  };
  const team = scopeTeam(scope);
  const [q, setQ] = useState(prior?.q ?? "");
  const [tag, setTag] = useState(prior?.tag ?? "");
  const [access, setAccess] = useState<AccessFilter>(prior?.access ?? "any");
  const [life, setLife] = useState<Lifecycle>(prior?.life ?? "all");
  const [view, setViewState] = useState<DashView>(readView);
  const setView = (v: DashView) => {
    setViewState(v);
    writeView(v);
  };
  // Save depth, never rows or cursors. Replay only on return to this entry,
  // not when changing filters, accounts or opening a new dashboard.
  const restorePages = useRef(prior?.pages ?? 1);
  const [items, setItems] = useState<ListRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const creating = useCreating();
  const seq = useRef(0);
  const params = useMemo((): ListParams => {
    const p: ListParams = scopeParams(scope);
    if (q.trim()) p.q = q.trim();
    if (tag) p.tag = tag;
    if (access !== "any") p.linkAccess = access;
    if (life === "pinned") p.pinned = true;
    if (life === "expiring") p.pinned = false;
    return p;
  }, [q, tag, access, life, scope]);

  const load = useCallback(
    async (more?: string, pages = 1) => {
      const n = ++seq.current;
      const view = filters.get(entry)!;
      let next = more ?? null;
      try {
        for (let i = 0; i < pages; i++) {
          const append = !!next;
          const r = await Api.list(next ? { ...params, cursor: next } : params);
          if (n !== seq.current) return;
          if (!append && !Object.keys(params).length) seedSearch(me, r.items);
          setItems((prev) => (append && prev ? [...prev, ...r.items] : r.items));
          setTags((prev) => [...new Set([...prev, ...r.items.flatMap((i) => i.tags)])].sort());
          view.pages = append ? view.pages + 1 : 1;
          next = r.cursor;
          if (!next) break;
        }
      } catch (e) {
        if (n === seq.current) toastError(e);
      } finally {
        if (n === seq.current) setCursor(next);
      }
    },
    [params, me, entry],
  );

  useEffect(() => {
    const pages = restorePages.current;
    restorePages.current = 1;
    filters.set(entry, { me, q, tag, access, life, scope, pages });
    setCursor(null);
    const start = () => void load(undefined, pages);
    const t = q ? setTimeout(start, 180) : undefined;
    if (!q) start();
    return () => { seq.current++; clearTimeout(t); };
  }, [load]);

  const visible = useMemo(() => (life === "expiring" ? items?.filter((i) => i.expiresAt) : items) ?? null, [items, life]);

  useLayoutEffect(() => abandonNewNote, []);

  const update = (id: string, patch: Partial<ListRow>) =>
    setItems((xs) => xs?.map((x) => (x.id === id ? { ...x, ...patch } : x)) ?? null);

  const filtered = !!(q || tag || access !== "any" || life !== "all");
  const part: DashboardPart = {
    team,
    life,
    setLife,
    view,
    setView,
    filtered,
    clearFilters: () => {
      setQ("");
      setTag("");
      setAccess("any");
      setLife("all");
    },
  };
  useActionPart("dashboard", part);
  const run = (id: string) => runAction(id, { dashboard: part });
  const fromTemplate = actionMenuItems(TEMPLATES.map((t) => `template.${t.name}`), { dashboard: part });

  return (
    <div class="dash">
      <header class="dash-bar">
        <a class="brand" href="/_/" onClick={(e) => linkClick(e, "/")}>
          <Logo />
          <span>Gunk</span>
        </a>
        <div class="spacer" />
        <PaletteTrigger />
        <label class="search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Search"
            aria-label="Search"
            value={q}
            onInput={(e) => setQ(e.currentTarget.value)}
          />
        </label>
        <span class="split">
          <Button variant="primary" icon="plus" onClick={() => run("note.new")} disabled={creating} aria-label="New note">
            <span class="label">New note</span>
          </Button>
          <Menu
            label="New from a template"
            icon="chevron"
            variant="primary"
            disabled={creating}
            items={fromTemplate}
            triggerClass="split-more"
            class="template-menu"
            onPointerEnter={() => TEMPLATES.forEach((t) => preloadTemplate(t.name))}
          />
        </span>
        <UserMenu />
      </header>
      {location.protocol === "http:" && (
        <p class="notice">
          This page is on plain HTTP, so the session cookie isn't Secure. Put a TLS proxy in front of Gunk.
        </p>
      )}
      <main class="dash-main">
        <div class="filters">
          <div class="lifecycle" role="radiogroup" aria-label="Lifecycle">
            {([
              ["all", "All", "files"],
              ["pinned", "Pinned", "pin"],
              ["expiring", "Expiring", "hourglass"],
            ] as const).map(([value, label, icon]) => (
              <button type="button" class="ghost" role="radio" aria-checked={life === value} onClick={() => run(`dashboard.${value}`)}>
                <Icon name={icon} />
                {label}
              </button>
            ))}
          </div>
          <Select
            class={access !== "any" ? "on" : undefined}
            label="Link access"
            value={access}
            onChange={setAccess}
            options={[
              { value: "any", label: "Any access" },
              { value: "none", label: "Private" },
              { value: "read", label: "View link" },
              { value: "write", label: "Edit link" },
            ]}
          />
          <Select class={tag ? "on" : undefined} label="Tag" value={tag} onChange={setTag} options={[{ value: "", label: "All tags" }, ...tags.map((t) => ({ value: t, label: `#${t}` }))]} />
        </div>

        <div class="dash-head">
          {me && (
            <h1 class="dash-scope">
              <Select label="Whose items" value={scope} onChange={setScope} options={scopeOptions(me)} />
              <Icon name="chevron" size={14} />
            </h1>
          )}
          <Segmented
            class="layout-switch"
            label="Layout"
            value={view}
            onChange={(v) => run(`dashboard.view.${v}`)}
            options={[
              { value: "grid", label: "Grid", icon: "grid" },
              { value: "list", label: "List", icon: "list" },
            ]}
          />
        </div>
        {visible === null ? (
          <p class="loading">Loading…</p>
        ) : visible.length === 0 ? (
          <div class="empty">
            <Logo size={40} />
            <p>{filtered ? "Nothing matches." : "No gunk yet. Make a note, or push something with the CLI."}</p>
            {filtered ? (
              <Button onClick={() => run("dashboard.clearFilters")}>Clear filters</Button>
            ) : (
              <div class="empty-actions">
                <Button variant="primary" icon="plus" onClick={() => run("note.new")} disabled={creating}>
                  New note
                </Button>
                {TEMPLATES.map((t) => (
                  <Button icon="canvas" title={t.description} onClick={() => run(`template.${t.name}`)} disabled={creating}>
                    New {t.title.toLowerCase()}
                  </Button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <Entries view={view}>
            {visible.map((it) => {
              const Entry = view === "list" ? Row : Card;
              return (
                <Entry key={it.id} item={it} me={me} onChange={(p) => update(it.id, p)} onDeleted={() => {
                  forgetDocument(it.id);
                  setItems((xs) => xs?.filter((x) => x.id !== it.id) ?? null);
                }} />
              );
            })}
          </Entries>
        )}
        {cursor && (
          <div class="more">
            <Button onClick={() => load(cursor)}>Load more</Button>
          </div>
        )}
      </main>
    </div>
  );
}

/** The list is a grid its rows line up on, inside a box its columns collapse by (a container query can't style the container). */
function Entries({ view, children }: { view: DashView; children: ComponentChildren }) {
  return view === "list" ? (
    <div class="lines-box">
      <ul class="lines">{children}</ul>
    </div>
  ) : (
    <ul class="tiles">{children}</ul>
  );
}

type EntryProps = {
  item: ListRow;
  me: Me | null;
  onChange: (p: Partial<IndexRow>) => void;
  onDeleted: () => void;
};

const MENU = ["item.details", "item.pin", "item.copyViewLink", "item.copyEditLink", "item.fork", "item.open", "item.delete"];

/** What a tile and a row share: the item as actions see it, and how it opens. */
function useEntry({ item, me, onChange, onDeleted }: EntryProps) {
  const app = item.hasIndexHtml;
  // What the menu offers; the server decides. Unknown (no session yet): offer everything.
  const access = me ? rowAccess(item, me) : null;
  const manage = !me || (access !== null && canManage(access));
  const editMeta = !me || (access !== null && canEditMeta(access));
  const subject: ItemSubject = {
    id: item.id,
    title: item.title,
    pinned: item.pinned,
    expiresAt: item.expiresAt,
    linkAccess: item.linkAccess,
    hasIndexHtml: app,
    manage,
    editMeta,
    patch: onChange,
    removed: onDeleted,
  };
  const [menu, setMenu] = useState(false);
  return {
    app,
    title: item.title || "Untitled",
    href: `/_/items/${item.id}`,
    showOwner: !!me && item.ownerId !== me.uid && (item.ownerName || item.ownerId === null),
    menu,
    setMenu,
    menuItems: () => actionMenuItems(MENU, { item: subject }),
    open: () => runAction("item.open", { item: subject }),
    preload: () => void loadItemPage().catch(() => {}),
  };
}

/** The title: a link to the item page, or for an app a button that opens it (where it goes is minted on click). */
function EntryLink({ item, cls, e }: { item: ListRow; cls: string; e: ReturnType<typeof useEntry> }) {
  return e.app ? (
    <button type="button" class={`bare ${cls}`} title="Open app" onClick={e.open}>
      {e.title}
    </button>
  ) : (
    <a class={cls} href={e.href} onClick={(ev) => linkClick(ev, `/items/${item.id}`)}>
      {e.title}
    </a>
  );
}

function Owner({ item }: { item: ListRow }) {
  return (
    <Avatar
      size="sm"
      name={item.ownerName ?? item.teamSlug ?? "Team"}
      id={item.ownerId ?? item.teamId ?? ""}
      title={item.ownerId === null ? `Owned by the ${item.teamSlug ?? ""} team` : `${item.ownerName}'s`}
    />
  );
}

function TeamChip({ item }: { item: ListRow }) {
  return item.teamSlug && audience(item) !== "team" ? (
    <span class="team-chip" title={`Filed in team ${item.teamSlug}`}>
      {item.teamSlug}
    </span>
  ) : null;
}

function Pinned() {
  return (
    <span class="meta-icon" title="Pinned">
      <Icon name="pin" size={12} />
      <span class="sr-only">Pinned</span>
    </span>
  );
}

function Expiry({ at }: { at: string }) {
  return (
    <span class="expiry" title={`Expires ${new Date(at).toLocaleString()}`}>
      <Icon name="hourglass" size={12} />
      {shortUntil(at)}
    </span>
  );
}

function Card(props: EntryProps) {
  const { item } = props;
  const e = useEntry(props);
  const files = item.fileCount === 1 ? "1 file" : `${item.fileCount} files`;

  return (
    <li class={`tile${e.menu ? " menu-open" : ""}`} onPointerEnter={e.preload}>
      <div class="tile-frame">
        {e.app ? (
          <AppPreview id={item.id} metaVersion={item.metaVersion} fallback={files} />
        ) : item.excerpt ? (
          <Excerpt md={item.excerpt} title={item.title} />
        ) : (
          <p class="tile-empty">Empty</p>
        )}
      </div>
      <div class="tile-actions">
        {e.app && (
          <a
            class="button ghost icon tile-details"
            href={e.href}
            title="Details & files"
            aria-label={`Details & files for ${e.title}`}
            onClick={(ev) => linkClick(ev, `/items/${item.id}`)}
          >
            <Icon name="files" />
          </a>
        )}
        <Menu label={`Actions for ${e.title}`} onOpenChange={e.setMenu} items={e.menuItems()} />
      </div>
      <h2 class="tile-title">
        <DocumentIconView icon={item.icon} hasIndexHtml={e.app} size={20} />
        <EntryLink item={item} cls="tile-link" e={e} />
      </h2>
      <p class="tile-meta">
        {e.showOwner && <Owner item={item} />}
        <span>Updated {relativeTime(item.updatedAt)}</span>
        <TeamChip item={item} />
        <AccessBadge item={item} teamSlug={item.teamSlug} />
        {item.pinned && <Pinned />}
        {item.expiresAt && <Expiry at={item.expiresAt} />}
      </p>
    </li>
  );
}

/** A list row: no preview, the excerpt as one line, the card's metadata in columns (`.lines` lines them up). */
function Row(props: EntryProps) {
  const { item } = props;
  const e = useEntry(props);
  const files = item.fileCount === 1 ? "1 file" : `${item.fileCount} files`;
  const line = useMemo(() => excerptLine(item.excerpt, item.title), [item.excerpt, item.title]);
  const sub = e.app ? `App · ${files}` : line;

  return (
    <li class={`line${e.menu ? " menu-open" : ""}`} onPointerEnter={e.preload}>
      <DocumentIconView icon={item.icon} hasIndexHtml={e.app} size={18} />
      <div class="line-main">
        <h2 class="line-title">
          <EntryLink item={item} cls="line-link" e={e} />
        </h2>
        {sub && <span class="line-sub">{sub}</span>}
      </div>
      <span class="line-tags">{item.tags.map((t) => `#${t}`).join(" ")}</span>
      <span class="line-access">
        <TeamChip item={item} />
        <AccessBadge item={item} teamSlug={item.teamSlug} />
      </span>
      <span class="line-state">
        {item.pinned && <Pinned />}
        {item.expiresAt && <Expiry at={item.expiresAt} />}
      </span>
      <span class="line-owner">{e.showOwner && <Owner item={item} />}</span>
      <time class="line-time" dateTime={item.updatedAt} title={`Updated ${relativeTime(item.updatedAt)}`}>
        {shortAgo(item.updatedAt)}
      </time>
      <span class="line-actions">
        <Menu label={`Actions for ${e.title}`} onOpenChange={e.setMenu} items={e.menuItems()} />
      </span>
    </li>
  );
}
