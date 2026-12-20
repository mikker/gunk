import { DocumentIconView } from "../ui/DocumentIcon";
// Dashboard feed: notes open the item; apps open live, with details beside the menu.

import type { IndexRow, LinkAccess, ListRow } from "@gunk/shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { audience, canEditMeta, canManage, rowAccess } from "../lib/access";
import { Api, type CreateInput, linkUrl, type ListParams, openBest } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { relativeTime, shortUntil } from "../lib/format";
import { beginTitle, passTitle, takeTitle } from "../lib/newNote";
import { loadItemPage } from "../lib/lazy";
import { type Me, useMe } from "../lib/me";
import { Jump } from "../ui/Jump";
import { forgetDocument, seedSearch } from "../lib/documentSearch";
import { currentEntry, linkClick, useRestoreScroll, navigate } from "../lib/router";
import { readScope, type ScopeKey, scopeParams, scopeTeam, validScope, writeScope } from "../lib/scope";
import { createFromTemplate, preloadTemplate, TEMPLATES } from "../lib/templates";
import { Icon, Logo } from "../ui/icons";
import { Button, confirmDialog, Menu, Select, toast, toastError } from "../ui/kit";
import { Avatar } from "../ui/Avatar";
import { UserMenu } from "../ui/UserMenu";
import { AccessBadge } from "./AccessBadge";
import { AppPreview } from "./AppPreview";
import { Excerpt } from "./Excerpt";

type AccessFilter = "any" | LinkAccess;
type Lifecycle = "all" | "pinned" | "expiring";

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
  // Save depth, never rows or cursors. Replay only on return to this entry,
  // not when changing filters, accounts or opening a new dashboard.
  const restorePages = useRef(prior?.pages ?? 1);
  const [items, setItems] = useState<ListRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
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

  /** Filtered to a team: new items go to it, editable by the team (PLAN-AUTH §4.1). */
  const newIn = (): Partial<CreateInput> => (team ? { teamId: team, teamAccess: "write" } : {});

  const starting = useRef<ReturnType<typeof beginTitle> | null>(null);
  useLayoutEffect(() => () => starting.current?.field.remove(), []);

  const newNote = async () => {
    if (creating) return;
    const draft = beginTitle();
    starting.current = draft;
    setCreating(true);
    // Warm the chunk so ItemPage can claim the field in the navigation commit.
    const page = loadItemPage().catch(() => null);
    try {
      const { item } = await Api.create({ title: "Untitled", ...newIn() });
      await page;
      if (!draft.field.isConnected) return;
      starting.current = null;
      passTitle(item.id, draft);
      navigate(`/items/${item.id}?new`);
      // Blocked navigation, login redirect or chunk failure: nobody claimed it.
      queueMicrotask(() => takeTitle(item.id)?.field.remove());
    } catch (e) {
      draft.field.remove();
      toastError(e);
    } finally {
      setCreating(false);
    }
  };

  /**
   * A new item from a template: the app opens in a new tab (opened now, so it isn't blocked as a popup), and this
   * tab goes to the item.
   */
  const newFromTemplate = async (name: string) => {
    const tab = window.open("about:blank", "_blank");
    setCreating(true);
    try {
      const item = await createFromTemplate(name, newIn());
      if (tab) {
        const { url } = await Api.open(item.id, "write");
        tab.opener = null;
        tab.location.href = url;
      }
      navigate(`/items/${item.id}`);
    } catch (e) {
      tab?.close();
      toastError(e);
      setCreating(false);
    }
  };

  const fromTemplate = TEMPLATES.map((t) => ({
    label: `New ${t.title.toLowerCase()}`,
    icon: "canvas" as const,
    hint: t.description,
    onSelect: () => void newFromTemplate(t.name),
  }));

  const update = (id: string, patch: Partial<ListRow>) =>
    setItems((xs) => xs?.map((x) => (x.id === id ? { ...x, ...patch } : x)) ?? null);

  const filtered = !!(q || tag || access !== "any" || life !== "all");
  const clearFilters = () => {
    setQ("");
    setTag("");
    setAccess("any");
    setLife("all");
  };

  return (
    <div class="dash">
      <header class="dash-bar">
        <a class="brand" href="/_/" onClick={(e) => linkClick(e, "/")}>
          <Logo />
          <span>Gunk</span>
        </a>
        <div class="spacer" />
        <Jump />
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
          <Button variant="primary" icon="plus" onClick={newNote} disabled={creating} aria-label="New note">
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
              <button type="button" role="radio" aria-checked={life === value} onClick={() => setLife(value)}>
                <Icon name={icon} />
                {label}
              </button>
            ))}
          </div>
          <Select
            pill
            on={access !== "any"}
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
          <Select pill on={!!tag} label="Tag" value={tag} onChange={setTag} options={[{ value: "", label: "All tags" }, ...tags.map((t) => ({ value: t, label: `#${t}` }))]} />
        </div>

        {me && (
          <h1 class="dash-scope">
            <Select label="Whose items" value={scope} onChange={setScope} options={scopeOptions(me)} />
          </h1>
        )}
        {visible === null ? (
          <p class="loading">Loading…</p>
        ) : visible.length === 0 ? (
          <div class="empty">
            <Logo size={40} />
            <p>{filtered ? "Nothing matches." : "No gunk yet. Make a note, or push something with the CLI."}</p>
            {filtered ? (
              <Button onClick={clearFilters}>Clear filters</Button>
            ) : (
              <div class="empty-actions">
                <Button variant="primary" icon="plus" onClick={newNote} disabled={creating}>
                  New note
                </Button>
                {TEMPLATES.map((t) => (
                  <Button icon="canvas" title={t.description} onClick={() => void newFromTemplate(t.name)} disabled={creating}>
                    New {t.title.toLowerCase()}
                  </Button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <ul class="cards">
            {visible.map((it) => (
              <Card key={it.id} item={it} me={me} onChange={(p) => update(it.id, p)} onDeleted={() => {
                forgetDocument(it.id);
                setItems((xs) => xs?.filter((x) => x.id !== it.id) ?? null);
              }} />
            ))}
          </ul>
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

function Card({ item, me, onChange, onDeleted }: {
  item: ListRow;
  me: Me | null;
  onChange: (p: Partial<IndexRow>) => void;
  onDeleted: () => void;
}) {
  const href = `/_/items/${item.id}`;
  const app = item.hasIndexHtml;
  const files = item.fileCount === 1 ? "1 file" : `${item.fileCount} files`;
  // What the menu offers; the server decides. Unknown (no session yet): offer everything.
  const access = me ? rowAccess(item, me) : null;
  const manage = !me || (access !== null && canManage(access));
  const editMeta = !me || (access !== null && canEditMeta(access));
  const showOwner = !!me && item.ownerId !== me.uid && (item.ownerName || item.ownerId === null);

  const togglePin = async () => {
    const pinned = !item.pinned;
    onChange({ pinned, expiresAt: pinned ? null : item.expiresAt });
    try {
      const r = await Api.patch(item.id, pinned ? { pinned: true, ttl: null } : { pinned: false });
      onChange({ pinned: r.item.pinned, expiresAt: r.item.expiresAt });
    } catch (e) {
      onChange({ pinned: item.pinned, expiresAt: item.expiresAt });
      toastError(e);
    }
  };

  const copyLink = async (kind: "view" | "edit") => {
    try {
      const { item: meta } = await Api.get(item.id);
      const url = linkUrl(kind === "view" ? meta.viewToken : meta.editToken);
      if (!url) return toast("This item isn't shared.");
      toast((await copyText(url)) ? `${kind === "view" ? "View" : "Edit"} link copied` : `Couldn't copy. The link is ${url}`);
    } catch (e) {
      toastError(e);
    }
  };

  const open = async () => {
    // Opened synchronously so the popup isn't blocked, then pointed at the capability.
    const w = window.open("about:blank", "_blank");
    try {
      const { url } = await openBest(item.id);
      if (w) {
        w.opener = null;
        w.location.href = url;
      } else window.location.href = url;
    } catch (e) {
      w?.close();
      toastError(e);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Delete "${item.title || "Untitled"}"?`,
      body: "This deletes its body, data and files for good. Its links stop working.",
      confirm: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await Api.remove(item.id);
      onDeleted();
      toast("Deleted");
    } catch (e) {
      toastError(e);
    }
  };

  const [menu, setMenu] = useState(false);
  const title = item.title || "Untitled";

  return (
    <li class={`card${menu ? " menu-open" : ""}`} onPointerEnter={() => void loadItemPage().catch(() => {})}>
      <div class="card-frame">
        {app ? (
          <AppPreview id={item.id} metaVersion={item.metaVersion} fallback={files} />
        ) : item.excerpt ? (
          <Excerpt md={item.excerpt} title={item.title} />
        ) : (
          <p class="card-empty">Empty</p>
        )}
      </div>
      <div class="card-actions">
        {app && (
          <a
            class="btn btn-ghost btn-icon card-details"
            href={href}
            title="Details & files"
            aria-label={`Details & files for ${title}`}
            onClick={(e) => linkClick(e, `/items/${item.id}`)}
          >
            <Icon name="files" />
          </a>
        )}
        <Menu
          label={`Actions for ${title}`}
          onOpenChange={setMenu}
          items={[
            ...(app ? [{ label: "Details & files", icon: "files" as const, onSelect: () => navigate(`/items/${item.id}`) }] : []),
            { label: item.pinned ? "Unpin" : "Pin", icon: "pin", disabled: !editMeta, onSelect: togglePin },
            { label: "Copy view link", icon: "link", disabled: !manage || item.linkAccess === "none", onSelect: () => void copyLink("view") },
            { label: "Copy edit link", icon: "pencil", disabled: !manage || item.linkAccess !== "write", onSelect: () => void copyLink("edit") },
            { label: app ? "Open app" : "Open page", icon: "external", onSelect: () => void open() },
            { label: "Delete", icon: "trash", danger: true, disabled: !manage, onSelect: () => void remove() },
          ]}
        />
      </div>
      <h2 class="card-title">
        <DocumentIconView icon={item.icon} hasIndexHtml={app} size={20} />
        {app ? (
          // The app, in a new tab. A button: where it goes is minted on click.
          <button type="button" class="card-link" title="Open app" onClick={() => void open()}>
            {title}
          </button>
        ) : (
          <a class="card-link" href={href} onClick={(e) => linkClick(e, `/items/${item.id}`)}>
            {title}
          </a>
        )}
      </h2>
      <p class="card-meta">
        {showOwner && (
          <Avatar
            size="sm"
            name={item.ownerName ?? item.teamSlug ?? "Team"}
            id={item.ownerId ?? item.teamId ?? ""}
            title={item.ownerId === null ? `Owned by the ${item.teamSlug ?? ""} team` : `${item.ownerName}'s`}
          />
        )}
        <span>Updated {relativeTime(item.updatedAt)}</span>
        {item.teamSlug && audience(item) !== "team" && (
          <span class="team-chip" title={`Filed in team ${item.teamSlug}`}>
            {item.teamSlug}
          </span>
        )}
        <AccessBadge item={item} teamSlug={item.teamSlug} />
        {item.pinned && (
          <span class="meta-icon" title="Pinned">
            <Icon name="pin" size={12} />
            <span class="sr-only">Pinned</span>
          </span>
        )}
        {item.expiresAt && (
          <span class="expiry" title={`Expires ${new Date(item.expiresAt).toLocaleString()}`}>
            <Icon name="hourglass" size={12} />
            {shortUntil(item.expiresAt)}
          </span>
        )}
      </p>
    </li>
  );
}
