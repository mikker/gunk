// The item page (PLAN §6.3): editor, live preview, data, files, share, history.

import type { FileEntry, OwnerItemMeta } from "@gunk/shared";
import { useEffect, useRef, useState } from "preact/hooks";
import { Api, ApiError } from "../lib/api";
import { isGoneError } from "../lib/gone";
import { shortUntil } from "../lib/format";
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
import { Icon } from "../ui/icons";
import { Button, Popover, toastError } from "../ui/kit";
import { Missing } from "./Missing";

type Pane = "preview" | "data";
type Drawer = "files" | "history" | null;
type Pop = "share" | "details" | null;

export function ItemPage({ id }: { id: string }) {
  // Set by New note: start with the title selected.
  const [fresh] = useState(() => {
    const isNew = new URLSearchParams(location.search).has("new");
    if (isNew) history.replaceState(null, "", location.pathname);
    return isNew;
  });
  const [meta, setMeta] = useState<OwnerItemMeta | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [missing, setMissing] = useState(false);
  const [session, setSession] = useState<ItemSession | null>(null);
  const [root, setRoot] = useState<string | null>(null);
  const [status, setStatus] = useState<BodyStatus>("connecting");
  const [pane, setPane] = useState<Pane>("preview");
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [pop, setPop] = useState<Pop>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);

  const reload = () =>
    Api.get(id)
      .then((r) => {
        setMeta(r.item);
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
    // A share change bumps accessVersion, which retires our capability for HTTP.
    if (accessChanged) void session?.cap.refresh().catch(() => {});
  };

  return (
    <div class="item-page">
      <header class="item-bar">
        <a class="btn btn-ghost btn-icon" href="/_/" onClick={(e) => linkClick(e, "/")} title="All items" aria-label="All items">
          <Icon name="back" />
        </a>
        {meta ? <TitleInput meta={meta} onChange={setMeta} fresh={fresh} /> : <span class="title-input muted">…</span>}
        <span class={`dot ${status}`} title={status === "connected" ? "Live" : status === "connecting" ? "Connecting…" : "Offline, reconnecting…"} />
        {uploading && <UploadStatus p={uploading} />}
        <div class="spacer" />
        {session && <Peers session={session} sock={session.json} />}
        {meta && (
          <div class="bar-actions">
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
            <Popover open={pop === "details"} onClose={() => setPop(null)}>
              <DetailsPanel meta={meta} onChange={onMeta} />
            </Popover>
            <span class="anchor" data-popover-anchor>
              <Button
                variant="ghost"
                icon={meta.linkAccess === "none" ? "lock" : meta.linkAccess === "read" ? "eye" : "pencil"}
                class={meta.linkAccess === "none" ? "" : "is-on"}
                title={meta.linkAccess === "none" ? "Private" : meta.linkAccess === "read" ? "Anyone with the link can view" : "Anyone with the edit link can edit"}
                onClick={() => setPop(pop === "share" ? null : "share")}
                aria-expanded={pop === "share"}
              >
                Share
              </Button>
            </span>
            <Popover open={pop === "share"} onClose={() => setPop(null)}>
              <SharePanel meta={meta} onChange={onMeta} />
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
            {meta.hasIndexHtml && root && (
              <a class="btn btn-primary" href={root} target="_blank" rel="noopener">
                <Icon name="app" /> Open app
              </a>
            )}
          </div>
        )}
      </header>

      <div class={`item-body${drawer ? " with-drawer" : ""}`}>
        <section class="pane-editor">{session ? <Editor session={session} files={files} onUploaded={reload} onProgress={setUploading} /> : <p class="loading">Loading…</p>}</section>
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
        {drawer && (
          <aside class="drawer" aria-label={drawer === "files" ? "Files" : "History"}>
            <div class="drawer-head">
              <h2>{drawer === "files" ? "Files" : "History"}</h2>
              <Button variant="ghost" icon="close" aria-label="Close" onClick={() => setDrawer(null)} />
            </div>
            {drawer === "files" ? <FilesDrawer id={id} files={files} root={root} onChanged={reload} /> : <HistoryDrawer id={id} />}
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

function TitleInput({ meta, onChange, fresh }: { meta: OwnerItemMeta; onChange: (m: OwnerItemMeta) => void; fresh: boolean }) {
  const [title, setTitle] = useState(meta.title);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (fresh) ref.current?.select();
  }, []);
  useEffect(() => setTitle(meta.title), [meta.title]);
  const save = async () => {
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
    <input
      ref={ref}
      class="title-input"
      value={title}
      aria-label="Title"
      maxLength={200}
      onInput={(e) => setTitle(e.currentTarget.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setTitle(meta.title);
          e.currentTarget.blur();
        }
      }}
    />
  );
}
