// The item page (PLAN §6.3): a document (title, stamp, editor) under a thin bar
// of breadcrumbs and actions; the preview and data pane, files, share, history.

import type { FileEntry, OwnerItemMeta, ResolvedAccess } from "@gunk/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { canEditMeta } from "../lib/access";
import { Api, ApiError } from "../lib/api";
import { isGoneError } from "../lib/gone";
import { docStamp, shortUntil } from "../lib/format";
import { useMe } from "../lib/me";
import { linkClick } from "../lib/router";
import { DataPanel } from "../item/DataPanel";
import { DetailsPanel } from "../item/DetailsPanel";
import { Editor } from "../item/Editor";
import { FilesDrawer } from "../item/FilesDrawer";
import { HistoryDrawer } from "../item/HistoryDrawer";
import { Peers } from "../item/Peers";
import { Preview } from "../item/Preview";
import { type BodyStatus, ItemSession } from "../item/session";
import type { UploadProgress } from "../item/uploads";
import { SharePanel } from "../item/SharePopover";
import { Icon, Logo } from "../ui/icons";
import { Button, Popover, toastError } from "../ui/kit";
import { Missing } from "./Missing";

type Pane = "preview" | "data";
type Drawer = "files" | "history" | null;
type Pop = "share" | "details" | null;

// The side pane (Preview, Data) starts hidden; showing it sticks, per browser.
const SIDE_KEY = "gunk.sidePane";
function readSide(): boolean {
  try {
    return localStorage.getItem(SIDE_KEY) === "1";
  } catch {
    return false;
  }
}
function writeSide(open: boolean): void {
  try {
    localStorage.setItem(SIDE_KEY, open ? "1" : "0");
  } catch {
    // Storage blocked: it holds for this page only.
  }
}

export function ItemPage({ id }: { id: string }) {
  // Set by New note: start with the title selected.
  const [fresh] = useState(() => {
    const isNew = new URLSearchParams(location.search).has("new");
    if (isNew) history.replaceState(null, "", location.pathname);
    return isNew;
  });
  const [meta, setMeta] = useState<OwnerItemMeta | null>(null);
  const [access, setAccess] = useState<ResolvedAccess | null>(null);
  const me = useMe();
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [missing, setMissing] = useState(false);
  const [session, setSession] = useState<ItemSession | null>(null);
  const [root, setRoot] = useState<string | null>(null);
  const [status, setStatus] = useState<BodyStatus>("connecting");
  const [pane, setPane] = useState<Pane>("preview");
  const [sideOpen, setSideOpen] = useState(() => readSide());
  const setSide = (open: boolean) => {
    setSideOpen(open);
    writeSide(open);
  };
  const focusBody = useRef<(() => void) | null>(null);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [pop, setPop] = useState<Pop>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);

  const reload = () =>
    Api.get(id)
      .then((r) => {
        setMeta(r.item);
        setAccess(r.access ?? null);
        setFiles(r.files);
      })
      .catch((e) => {
        if (isGoneError(e)) setMissing(true);
        // A 401 is the app's to handle (login, or the session-expired banner).
        else if (!(e instanceof ApiError && e.status === 401)) toastError(e);
      });

  useEffect(() => {
    void reload();
    const s = new ItemSession(id);
    let live = true;
    s.cap.onChange((c) => live && setRoot(c.root));
    // Deleted while open: the session stops reconnecting; show the Missing view.
    s.onGone(() => live && setMissing(true));
    s.start()
      .then(() => {
        if (!live) return;
        s.provider?.on("status", ({ status }: { status: BodyStatus }) => setStatus(status));
        s.provider?.on("sync", (synced: boolean) => synced && setStatus("connected"));
        setSession(s);
      })
      .catch((e) => {
        if (isGoneError(e)) setMissing(true);
        else toastError(e);
      });
    return () => {
      live = false;
      s.destroy();
    };
  }, [id]);

  // Meta (title, sharing, files) isn't pushed live; catch up when the tab comes back.
  useEffect(() => {
    const onFocus = () => void reload();
    addEventListener("focus", onFocus);
    return () => removeEventListener("focus", onFocus);
  }, [id]);

  useEffect(() => {
    if (meta) document.title = `${meta.title || "Untitled"} · Gunk`;
    return () => {
      document.title = "Gunk";
    };
  }, [meta?.title]);

  if (missing) return <Missing what="item" />;

  const onMeta = (m: OwnerItemMeta) => {
    const accessChanged = meta && m.accessVersion !== meta.accessVersion;
    setMeta(m);
    // A share change bumps accessVersion, which retires our capability for HTTP,
    // and may change what we may do here (a transfer): read both again.
    if (accessChanged) {
      void session?.cap.refresh().catch(() => {});
      void reload();
    }
  };

  // Until the snapshot says otherwise, offer what an owner gets; the server decides anyway.
  const write = access?.write ?? true;
  const editMeta = access ? canEditMeta(access) : true;

  const title = meta ? meta.title || "Untitled" : "…";
  const statusLabel = status === "connected" ? "Live" : status === "connecting" ? "Connecting…" : "Offline, reconnecting…";

  return (
    <div class="item-page">
      <header class="item-bar">
        <nav class="crumbs" aria-label="Breadcrumbs">
          <a class="crumb" href="/_/" onClick={(e) => linkClick(e, "/")}>
            <Logo size={15} />
            <span class="crumb-home">Gunk</span>
          </a>
          <Icon name="crumb" size={14} />
          <span class="crumb crumb-here" aria-current="page">
            <Icon name={meta?.hasIndexHtml ? "app" : "doc"} size={15} />
            <span class="crumb-title">{title}</span>
          </span>
        </nav>
        <span class={`dot ${status}`} title={statusLabel} aria-label={statusLabel} role="status" />
        {uploading && <UploadStatus p={uploading} />}
        <div class="spacer" />
        {session && <Peers session={session} sock={session.json} />}
        {meta && (
          <div class="bar-actions">
            {!write && <span class="badge read-only">View only</span>}
            {editMeta && (
            <span class="anchor" data-popover-anchor>
              <Button
                variant="ghost"
                class={meta.pinned || meta.expiresAt ? "is-on" : ""}
                icon={meta.pinned ? "pin" : meta.expiresAt ? "hourglass" : "sliders"}
                title="Expiry and tags"
                aria-label="Expiry and tags"
                onClick={() => setPop(pop === "details" ? null : "details")}
              >
                {meta.pinned ? null : meta.expiresAt ? shortUntil(meta.expiresAt) : null}
              </Button>
            </span>
            )}
            <Popover open={pop === "details"} onClose={() => setPop(null)}>
              <DetailsPanel meta={meta} onChange={onMeta} />
            </Popover>
            <span class="anchor" data-popover-anchor>
              <Button
                variant="ghost"
                icon={meta.linkAccess === "none" ? "lock" : meta.linkAccess === "read" ? "eye" : "pencil"}
                class={meta.linkAccess === "none" ? "" : "is-on"}
                title={meta.linkAccess === "none" ? "Share: private" : meta.linkAccess === "read" ? "Share: anyone with the link can view" : "Share: anyone with the edit link can edit"}
                aria-label="Share"
                onClick={() => setPop(pop === "share" ? null : "share")}
                aria-expanded={pop === "share"}
              />
            </span>
            <Popover open={pop === "share"} onClose={() => setPop(null)} class="share-pop">
              <SharePanel meta={meta} access={access ?? { role: "owner", write: true, member: true, accessVersion: meta.accessVersion }} onChange={onMeta} />
            </Popover>
            <Button
              variant="ghost"
              icon="files"
              class={drawer === "files" ? "is-on" : ""}
              onClick={() => setDrawer(drawer === "files" ? null : "files")}
              title="Files"
              aria-label={files.length ? `Files (${files.length})` : "Files"}
            >
              {files.length ? String(files.length) : null}
            </Button>
            <Button
              variant="ghost"
              icon="history"
              class={drawer === "history" ? "is-on" : ""}
              title="History"
              aria-label="History"
              onClick={() => setDrawer(drawer === "history" ? null : "history")}
            />
            <Button
              variant="ghost"
              icon="panel"
              class={sideOpen ? "is-on" : ""}
              title={sideOpen ? "Hide preview" : "Show preview"}
              aria-label="Preview"
              aria-pressed={sideOpen}
              onClick={() => setSide(!sideOpen)}
            />
            {meta.hasIndexHtml && root && (
              <a class="btn btn-ghost is-on open-app" href={root} target="_blank" rel="noopener" title="Open app">
                <Icon name="app" />
                <span class="label">Open app</span>
              </a>
            )}
          </div>
        )}
      </header>

      <div class={`item-body${sideOpen ? " with-side" : ""}${drawer ? " with-drawer" : ""}`}>
        <section class="doc-scroll">
          <article class="doc">
            <div class="doc-icon">
              <Icon name={meta?.hasIndexHtml ? "app" : "doc"} size={28} />
            </div>
            {meta ? (
              <TitleInput meta={meta} onChange={setMeta} fresh={fresh} readOnly={!editMeta} onDone={() => focusBody.current?.()} />
            ) : (
              <div class="doc-title muted">…</div>
            )}
            <p class="doc-stamp">{meta ? docStamp(meta, Date.now(), me?.legacy ? null : (me?.uid ?? null)) : "\u00a0"}</p>
            {session ? (
              <Editor
                key={write ? "w" : "r"}
                session={session}
                files={files}
                readOnly={!write}
                onUploaded={reload}
                onProgress={setUploading}
                focusRef={focusBody}
              />
            ) : (
              <p class="loading">Loading…</p>
            )}
          </article>
        </section>
        {sideOpen && (
          <section class="pane-side">
            <div class="tabs" role="tablist">
              <button type="button" role="tab" aria-selected={pane === "preview"} data-label="Preview" onClick={() => setPane("preview")}>
                Preview
              </button>
              <button type="button" role="tab" aria-selected={pane === "data"} data-label="Data" onClick={() => setPane("data")}>
                Data
              </button>
            </div>
            <div class="pane-scroll">
              {session && (pane === "preview" ? <Preview session={session} root={root} /> : <DataPanel sock={session.json} />)}
            </div>
          </section>
        )}
        {drawer && (
          <aside class="drawer" aria-label={drawer === "files" ? "Files" : "History"}>
            <div class="drawer-head">
              <h2>{drawer === "files" ? "Files" : "History"}</h2>
              <Button variant="ghost" icon="close" aria-label="Close" onClick={() => setDrawer(null)} />
            </div>
            {drawer === "files" ? (
              <FilesDrawer id={id} files={files} root={root} canEdit={editMeta} onChanged={reload} />
            ) : (
              <HistoryDrawer id={id} canRestore={editMeta} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function UploadStatus({ p }: { p: UploadProgress }) {
  const pct = p.total ? Math.min(100, Math.round((p.loaded / p.total) * 100)) : 0;
  const bar = useRef<HTMLSpanElement>(null);
  // CSSOM, not a style attribute: the trusted CSP forbids inline styles.
  useEffect(() => bar.current?.style.setProperty("--pct", `${pct}%`), [pct]);
  return (
    <span class="upload-status" role="status">
      <span class="upload-bar" ref={bar} />
      {p.count > 1 ? `Uploading ${p.count} files` : "Uploading"}… {pct}%
    </span>
  );
}

/** The title, typed inline at the top of the document. Enter saves and moves on to the body; Escape puts it back. */
function TitleInput({ meta, onChange, fresh, readOnly, onDone }: {
  meta: OwnerItemMeta;
  onChange: (m: OwnerItemMeta) => void;
  fresh: boolean;
  readOnly: boolean;
  onDone: () => void;
}) {
  const [title, setTitle] = useState(meta.title);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Escape blurs without saving: the blur handler still sees the edited title.
  const cancelled = useRef(false);
  // Grows with the text: CSSOM, not a style attribute (the trusted CSP forbids those).
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useEffect(() => {
    if (fresh) {
      ref.current?.focus();
      ref.current?.select();
    }
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, []);
  useEffect(() => setTitle(meta.title), [meta.title]);
  useLayoutEffect(fit, [title]);
  const save = async () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const t = title.trim() || "Untitled";
    if (t === meta.title) return setTitle(t);
    try {
      onChange((await Api.patch(meta.id, { title: t })).item);
    } catch (e) {
      toastError(e);
      setTitle(meta.title);
    }
  };
  return (
    <textarea
      ref={ref}
      class="doc-title"
      rows={1}
      value={title}
      placeholder="Untitled"
      aria-label="Title"
      maxLength={200}
      readOnly={readOnly}
      spellcheck={false}
      onInput={(e) => setTitle(e.currentTarget.value.replace(/\s*\n\s*/g, " "))}
      onBlur={save}
      onKeyDown={(e) => {
        const el = e.currentTarget;
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          el.blur();
          onDone();
        }
        if (e.key === "ArrowDown" && el.selectionStart === el.value.length) {
          e.preventDefault();
          onDone();
        }
        if (e.key === "Escape") {
          setTitle(meta.title);
          cancelled.current = true;
          el.blur();
        }
      }}
    />
  );
}
