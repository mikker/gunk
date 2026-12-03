// The dashboard (PLAN §6.2): search, filters, New Note, and per-item controls.

import type { IndexRow, LinkAccess } from "@gunk/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Api, linkUrl, type ListParams } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { relativeTime, shortUntil } from "../lib/format";
import { loadItemPage } from "../lib/lazy";
import { linkClick, navigate } from "../lib/router";
import { Icon, Logo } from "../ui/icons";
import { Button, confirmDialog, Segmented, toast, toastError } from "../ui/kit";
import { AccessBadge } from "./AccessBadge";

type AccessFilter = "any" | LinkAccess;
type Lifecycle = "all" | "pinned" | "expiring";

export function Dashboard({ onLogout }: { onLogout: () => void }) {
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [access, setAccess] = useState<AccessFilter>("any");
  const [life, setLife] = useState<Lifecycle>("all");
  const [items, setItems] = useState<IndexRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const seq = useRef(0);

  const params = useMemo((): ListParams => {
    const p: ListParams = {};
    if (q.trim()) p.q = q.trim();
    if (tag) p.tag = tag;
    if (access !== "any") p.linkAccess = access;
    if (life === "pinned") p.pinned = true;
    if (life === "expiring") p.pinned = false;
    return p;
  }, [q, tag, access, life]);

  const load = useCallback(
    async (more?: string) => {
      const n = ++seq.current;
      try {
        const r = await Api.list(more ? { ...params, cursor: more } : params);
        if (n !== seq.current) return;
        setItems((prev) => (more && prev ? [...prev, ...r.items] : r.items));
        setCursor(r.cursor);
        setTags((prev) => [...new Set([...prev, ...r.items.flatMap((i) => i.tags)])].sort());
      } catch (e) {
        toastError(e);
      }
    },
    [params],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 180 : 0);
    return () => clearTimeout(t);
  }, [load]);

  const visible = useMemo(() => (life === "expiring" ? items?.filter((i) => i.expiresAt) : items) ?? null, [items, life]);

  const newNote = async () => {
    setCreating(true);
    try {
      const { item } = await Api.create({ title: "Untitled" });
      navigate(`/items/${item.id}?new`);
    } catch (e) {
      toastError(e);
      setCreating(false);
    }
  };

  const logout = async () => {
    await Api.logout().catch(() => {});
    onLogout();
  };

  const update = (id: string, patch: Partial<IndexRow>) =>
    setItems((xs) => xs?.map((x) => (x.id === id ? { ...x, ...patch } : x)) ?? null);

  const filtered = !!(q || tag || access !== "any" || life !== "all");
  const clearFilters = () => {
    setQ("");
    setTag("");
    setAccess("any");
    setLife("all");
  };

  return (
    <div class="page">
      <header class="topbar">
        <a class="brand" href="/_/" onClick={(e) => linkClick(e, "/")}>
          <Logo />
          <span>Gunk</span>
        </a>
        <div class="spacer" />
        <Button variant="primary" icon="plus" onClick={newNote} disabled={creating}>
          New note
        </Button>
        <Button variant="ghost" icon="logout" title="Log out" aria-label="Log out" onClick={logout} />
      </header>
      {location.protocol === "http:" && (
        <p class="notice">
          This page is on plain HTTP, so the session cookie isn't Secure. Put a TLS proxy in front of Gunk.
        </p>
      )}
      <div class="filters">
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
        <select aria-label="Tag" value={tag} onChange={(e) => setTag(e.currentTarget.value)}>
          <option value="">All tags</option>
          {tags.map((t) => (
            <option value={t}>#{t}</option>
          ))}
        </select>
        <Segmented
          label="Link access"
          value={access}
          onChange={setAccess}
          options={[
            { value: "any", label: "Any" },
            { value: "none", label: "Private" },
            { value: "read", label: "View" },
            { value: "write", label: "Edit" },
          ]}
        />
        <Segmented
          label="Lifecycle"
          value={life}
          onChange={setLife}
          options={[
            { value: "all", label: "All" },
            { value: "pinned", label: "Pinned" },
            { value: "expiring", label: "Expiring" },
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
            <Button onClick={clearFilters}>Clear filters</Button>
          ) : (
            <Button variant="primary" icon="plus" onClick={newNote}>
              New note
            </Button>
          )}
        </div>
      ) : (
        <ul class="items">
          {visible.map((it) => (
            <Row key={it.id} item={it} onChange={(p) => update(it.id, p)} onDeleted={() => setItems((xs) => xs?.filter((x) => x.id !== it.id) ?? null)} onTag={setTag} />
          ))}
        </ul>
      )}
      {cursor && (
        <div class="more">
          <Button onClick={() => load(cursor)}>Load more</Button>
        </div>
      )}
    </div>
  );
}

function Row({ item, onChange, onDeleted, onTag }: {
  item: IndexRow;
  onChange: (p: Partial<IndexRow>) => void;
  onDeleted: () => void;
  onTag: (t: string) => void;
}) {
  const href = `/_/items/${item.id}`;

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
      const { url } = await Api.open(item.id, "write");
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

  return (
    <li class="item-row">
      <a class="item-main" href={href} onPointerEnter={() => void loadItemPage()} onClick={(e) => linkClick(e, `/items/${item.id}`)}>
        <span class="item-title">{item.title || "Untitled"}</span>
        <span class="item-sub">
          {item.tags.map((t) => (
            <button
              type="button"
              class="tag"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onTag(t);
              }}
            >
              #{t}
            </button>
          ))}
          <AccessBadge access={item.linkAccess} />
          {item.pinned && (
            <span class="pinned">
              <Icon name="pin" size={12} />
              Pinned
            </span>
          )}
          <span>{relativeTime(item.updatedAt)}</span>
          {item.fileCount > 0 && <span>{item.fileCount === 1 ? "1 file" : `${item.fileCount} files`}</span>}
          {item.expiresAt && (
            <span class="expiry" title={`Expires ${new Date(item.expiresAt).toLocaleString()}`}>
              <Icon name="hourglass" size={12} />
              {shortUntil(item.expiresAt)}
            </span>
          )}
        </span>
      </a>
      <div class="item-actions">
        <Button
          variant="ghost"
          icon="pin"
          title={item.pinned ? "Unpin" : "Pin"}
          aria-label={item.pinned ? "Unpin" : "Pin"}
          aria-pressed={item.pinned}
          onClick={togglePin}
        />
        <Button
          variant="ghost"
          icon="link"
          title="Copy view link"
          aria-label="Copy view link"
          disabled={item.linkAccess === "none"}
          onClick={() => copyLink("view")}
        />
        <Button
          variant="ghost"
          icon="pencil"
          title="Copy edit link"
          aria-label="Copy edit link"
          disabled={item.linkAccess !== "write"}
          onClick={() => copyLink("edit")}
        />
        <Button variant="ghost" icon="external" title="Open page" aria-label="Open page" onClick={open} />
        <Button variant="ghost" icon="trash" title="Delete" aria-label="Delete" class="danger-hover" onClick={remove} />
      </div>
    </li>
  );
}
