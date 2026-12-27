import { DocumentIconView, DocumentIconPicker } from "../ui/DocumentIcon";
// The item page (PLAN §6.3): a document (title, stamp, editor) under a thin bar
// of breadcrumbs and actions; the preview and data pane, files, share, history.

import type { FileEntry, OwnerItemMeta, ResolvedAccess } from "@gunk/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { canEditMeta, canManage } from "../lib/access";
import { Api, ApiError } from "../lib/api";
import { isGoneError } from "../lib/gone";
import { docStamp, shortUntil } from "../lib/format";
import { beginBody, takeTitle, type NoteDraft } from "../lib/newNote";
import { recoverText } from "../ui/DraftRecovery";
import { takeJumpOpen } from "../lib/jumpOpen";
import { useMe } from "../lib/me";
import { PaletteTrigger } from "../ui/Palette";
import { actionMenuItems, type ItemDrawer, type ItemPageUi, type ItemSubject, runAction, useActionPart } from "../actions";
import type { AgentDrawerProps } from "../agent/AgentDrawer";
import { agentAvailable, subscribeAvailability } from "../agent/available";
import { formatKeys, isMac } from "../actions/keys";
import { loader } from "../lib/lazy";
import { rememberDocument, clearSearch, forgetDocument, warmSearch } from "../lib/documentSearch";
import { guardUnsaved } from "../lib/unsaved";
import { useRestoreScroll, linkClick, navigate } from "../lib/router";
import { ArtifactFrame, type ItemView, ViewSwitch } from "../item/AppView";
import { DataPanel } from "../item/DataPanel";
import { DetailsPanel } from "../item/DetailsPanel";
import { Editor } from "../item/Editor";
import { FilesDrawer } from "../item/FilesDrawer";
import { ForkedFrom } from "../item/ForkedFrom";
import { HistoryDrawer } from "../item/HistoryDrawer";
import { CommentsDrawer, useOpenThreads } from "../item/comments/CommentsDrawer";
import { Peers } from "../item/Peers";
import { Preview } from "../item/Preview";
import { type BodyStatus, ItemSession } from "../item/session";
import type { UploadProgress } from "../item/uploads";
import { SharePanel } from "../item/SharePopover";
import { InstallPanel } from "../item/InstallPanel";
import { Icon, Logo } from "../ui/icons";
import { Button, Menu, toastError } from "../ui/kit";
import { Popover } from "../ui/Popover";
import { Missing } from "./Missing";

type Pane = "preview" | "data";
type Drawer = ItemDrawer | null;
type Pop = "share" | "details" | "install" | null;
const DRAWER_TITLES: Record<ItemDrawer, string> = { files: "Files", history: "History", comments: "Comments", agent: "Agent" };
type Snap = { meta: OwnerItemMeta; access: ResolvedAccess; files: FileEntry[] };

// Any file can be an app dependency. The manifest comes in path order;
// re-uploading identical bytes with the same MIME type needn't restart the app.
function appKey(files: FileEntry[]) {
  return JSON.stringify(files.map(({ path, etag, contentType }) => [path, etag, contentType]));
}

// The agent drawer is its own chunk, loaded when it first opens.
const agentDrawer = loader<AgentDrawerProps>(() => import("../agent/AgentDrawer").then((m) => m.AgentDrawer));

function AgentDrawerLazy(props: AgentDrawerProps) {
  const [Drawer, setDrawer] = useState(() => agentDrawer.loaded);
  useEffect(() => {
    if (!Drawer) agentDrawer.load().then((d) => setDrawer(() => d), toastError);
  }, []);
  return Drawer ? <Drawer {...props} /> : <p class="muted">Loading…</p>;
}

/** Whether to offer the agent here: a model key is set for this user (agent/available.ts asks the server, now and then). */
function useAgentOn(uid: string | undefined, item: string | undefined): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!uid || !item) return;
    let live = true;
    const check = () => void agentAvailable(uid).then((a) => live && setOn(a));
    check();
    const unsub = subscribeAvailability(check);
    return () => {
      live = false;
      unsub();
    };
  }, [uid, item]);
  return on;
}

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
  useRestoreScroll(".doc");
  // Set by New note: start with the title selected.
  const [fresh] = useState(() => {
    const isNew = new URLSearchParams(location.search).has("new");
    if (isNew) history.replaceState(history.state, "", location.pathname);
    return isNew;
  });
  const [draft] = useState(() => takeTitle(id));
  // The item as `GET /api/items/:id` last said, its meta kept up to date by our own edits. Nothing that
  // depends on what we may do (the editor, the controls) shows before it.
  const [snap, setSnap] = useState<Snap | null>(null);
  const meta = snap?.meta ?? null;
  const setMeta = (m: OwnerItemMeta) => setSnap((s) => s && { ...s, meta: m });
  const me = useMe();
  const [missing, setMissing] = useState(false);
  const [session, setSession] = useState<ItemSession | null>(null);
  const [root, setRoot] = useState<string | null>(null);
  const [status, setStatus] = useState<BodyStatus>("connecting");
  const [view, setView] = useState<ItemView>("Document");
  const [pane, setPane] = useState<Pane>("preview");
  const [sideOpen, setSideOpen] = useState(() => readSide());
  const setSide = (open: boolean) => {
    setView("Document");
    setSideOpen(open);
    writeSide(open);
  };
  const focusBody = useRef<((text?: string, focus?: boolean) => boolean) | null>(null);
  const pendingBody = useRef<NoteDraft | null>(null);
  const sessionFailed = useRef(false);
  useLayoutEffect(() => () => {
    draft?.recover();
    pendingBody.current?.recover();
  }, []);
  const moveToBody = (title: HTMLTextAreaElement, early?: NoteDraft) => {
    if (focusBody.current) focusBody.current();
    else if (fresh && !sessionFailed.current) {
      // A second Enter after refocusing the title must reuse the same buffer.
      if (pendingBody.current) pendingBody.current.field.focus();
      else pendingBody.current = early ?? beginBody();
    } else {
      early?.recover();
      title.blur();
    }
  };
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [pop, setPop] = useState<Pop>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);

  const reload = () =>
    Api.get(id)
      .then((r) => setSnap({ meta: r.item, access: r.access, files: r.files }))
      .catch((e) => {
        if (!snap) draft?.recover();
        if (isGoneError(e)) setMissing(true);
        // A 401 is the app's to handle (login, or the session-expired banner).
        else if (!(e instanceof ApiError && e.status === 401)) toastError(e);
      });

  useEffect(() => {
    void reload();
    const s = new ItemSession(id, takeJumpOpen(id));
    let live = true;
    setRoot(s.cap.root);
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
        sessionFailed.current = true;
        pendingBody.current?.recover();
      });
    if (me) warmSearch(me);
    return () => {
      live = false;
      s.destroy();
    };
  }, [id]);

  useEffect(() => {
    if (missing) {
      draft?.recover();
      pendingBody.current?.recover();
      session?.destroy();
      clearSearch();
    }
    else if (meta) {
      if (meta.ownerId !== me?.uid) forgetDocument(id);
      rememberDocument(id);
    }
  }, [missing, session, meta?.id, meta?.ownerId]);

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

  // Removing the entry point ends the choice to run it, even if later re-uploaded.
  useEffect(() => {
    if (!meta?.hasIndexHtml) setView("Document");
  }, [meta?.hasIndexHtml]);

  const access = snap?.access ?? null;
  const files = snap?.files ?? [];
  const agentOn = useAgentOn(me?.uid ?? undefined, meta && !missing ? meta.id : undefined);
  const write = access?.write ?? false;
  const editMeta = access ? canEditMeta(access) : false;
  // Signed-in members comment with any role (comments.ts); a team token has no uid.
  const commentAs = access?.member && me?.uid ? { actor: `user:${me.uid}`, name: me.name, harness: "web" } : null;
  const openThreads = useOpenThreads(session?.comments ?? null);
  useEffect(() => {
    if (!session) return;
    session.comments.onOpen = () => setDrawer("comments");
    return () => void (session.comments.onOpen = null);
  }, [session]);

  const entry = meta?.hasIndexHtml && files.find((file) => file.path === "index.html");
  // A document's links both open it to read (SharePopover).
  const linkEdits = meta?.linkAccess === "write" && meta.hasIndexHtml;
  const appReady = entry && root;
  const mode = appReady ? view : "Document";
  const showSide = mode === "Document" && sideOpen;

  // What the bar, its menu, the keys and ⌘K do here (actions/item.ts).
  const ui: ItemPageUi = {
    files: files.length,
    drawer,
    side: showSide,
    view: appReady ? mode : null,
    root,
    setDrawer,
    comments: openThreads,
    canComment: !!commentAs,
    comment: () => session?.comments.compose?.() ?? false,
    setSide,
    setView,
    open: (panel) => setPop(panel),
    agent: agentOn,
    ask: (text) => {
      if (!meta) return;
      const item = meta.id;
      import("../agent/live").then((m) => m.sendPrompt(item, text), toastError);
      setDrawer("agent");
    },
    rename: () => {
      const el = titleRef.current;
      if (!el) return;
      el.focus();
      el.select();
    },
  };
  const subject: ItemSubject | undefined = meta && access && !missing ? {
    id,
    title: meta.title,
    pinned: meta.pinned,
    expiresAt: meta.expiresAt,
    linkAccess: meta.linkAccess,
    hasIndexHtml: meta.hasIndexHtml,
    manage: canManage(access),
    editMeta,
    patch: (p) => setSnap((s) => s && { ...s, meta: { ...s.meta, ...p } }),
    removed: () => {
      forgetDocument(id);
      navigate("/");
    },
    page: ui,
  } : undefined;
  useActionPart("item", subject);
  const run = (actionId: string) => runAction(actionId, { item: subject });

  if (missing) return <Missing what="item" />;

  const onMeta = (m: OwnerItemMeta) => {
    const accessChanged = meta && m.accessVersion !== meta.accessVersion;
    setMeta(m);
    // A share change may change what we may do here (a transfer): read it again. (It also
    // fences our capability; the sockets' 4003 gets a fresh one, see Capability.onSocketClose.)
    if (accessChanged) void reload();
  };

  const secondary = [
    { id: "item.files", icon: "files" as const, label: files.length ? `Files (${files.length})` : "Files", active: drawer === "files" },
    { id: "item.history", icon: "history" as const, label: "History", active: drawer === "history" },
    { id: "item.comments", icon: "comment" as const, label: openThreads ? `Comments (${openThreads})` : "Comments", active: drawer === "comments" },
    ...(agentOn ? [{ id: "item.agent", icon: "sparkle" as const, label: "Agent", active: drawer === "agent" }] : []),
    { id: "item.preview", icon: "panel" as const, label: showSide ? "Hide preview" : "Show preview", active: showSide },
  ];
  const title = meta ? meta.title || "Untitled" : "…";
  const statusLabel = status === "connected" ? "Live" : status === "connecting" ? "Connecting…" : "Offline, reconnecting…";

  return (
    <div class="item-page">
      <header class="item-bar">
        <nav class="crumbs" aria-label="Breadcrumbs">
          <a class="crumb" aria-label="Gunk" href="/_/" onClick={(e) => linkClick(e, "/")}>
            <Logo size={15} />
            <span class="crumb-home">Gunk</span>
          </a>
          <Icon name="crumb" size={14} />
          <span class="crumb crumb-here" aria-current="page">
            <DocumentIconView icon={meta?.icon} hasIndexHtml={meta?.hasIndexHtml} size={15} />
            <span class="crumb-title">{title}</span>
          </span>
        </nav>
        <span class={`dot ${status}`} title={statusLabel} aria-label={statusLabel} role="status" />
        {uploading && <UploadStatus p={uploading} />}
        <div class="spacer" />
        {appReady && <ViewSwitch view={mode} onChange={(v) => run(`item.view.${v.toLowerCase()}`)} />}
        <PaletteTrigger />
        {session && <Peers session={session} sock={session.json} />}
        {snap && meta && access && (
          <div class="bar-actions">
            {!write && <span class="badge read-only">View only</span>}
            {!write && (
              <Button variant="ghost" icon="fork" class="fork-button" title="Fork: make your own copy" onClick={() => run("item.fork")}>
                Fork
              </Button>
            )}
            {editMeta && (
              <Popover
                open={pop === "details"}
                onOpenChange={(o) => setPop(o ? "details" : null)}
                trigger={
                  <Button
                    variant="ghost"
                    class={meta.pinned || meta.expiresAt ? "is-on" : ""}
                    icon={meta.pinned ? "pin" : meta.expiresAt ? "hourglass" : "sliders"}
                    title="Expiry and tags"
                    aria-label="Expiry and tags"
                  >
                    {meta.pinned ? null : meta.expiresAt ? <span class="expiry-label">{shortUntil(meta.expiresAt)}</span> : null}
                  </Button>
                }
              >
                <DetailsPanel meta={meta} onChange={onMeta} />
              </Popover>
            )}
            <Popover
              open={pop === "share"}
              onOpenChange={(o) => setPop(o ? "share" : null)}
              class="share-pop"
              trigger={
                <Button
                  variant="ghost"
                  icon={meta.linkAccess === "none" ? "lock" : linkEdits ? "pencil" : "eye"}
                  class={meta.linkAccess === "none" ? "" : "is-on"}
                  title={meta.linkAccess === "none" ? "Share: private" : linkEdits ? "Share: anyone with the edit link can edit" : "Share: anyone with the link can view"}
                  aria-label="Share"
                />
              }
            >
              <SharePanel meta={meta} access={access} onChange={onMeta} />
            </Popover>
            {secondary.map(({ id: actionId, icon, label, active }) => (
              <Button key={icon} variant="ghost" icon={icon} class="bar-secondary"
                onClick={() => run(actionId)} title={icon === "files" ? "Files" : icon === "comment" ? "Comments" : icon === "sparkle" ? `Agent (${formatKeys("mod+j", isMac)})` : label}
                aria-label={icon === "panel" ? "Preview" : label} aria-pressed={active}>
                {icon === "files" && files.length ? String(files.length) : icon === "comment" && openThreads ? String(openThreads) : null}
              </Button>
            ))}
            <Menu label="More actions" triggerClass="bar-overflow" items={actionMenuItems(secondary.map((x) => x.id), { item: subject })} />
            {meta.hasIndexHtml && (
              <Popover
                open={pop === "install"}
                onOpenChange={(o) => setPop(o ? "install" : null)}
                class="install-pop"
                trigger={<Button variant="ghost" icon="phone" title="Add to Home Screen" aria-label="Add to Home Screen" />}
              >
                <InstallPanel meta={meta} write={write} />
              </Popover>
            )}
            {meta.hasIndexHtml && root && (
              <a class="button ghost icon open-app" aria-label="Open app" href={root} target="_blank" rel="noopener" title="Open app in new tab">
                <Icon name="external" />
              </a>
            )}
          </div>
        )}
      </header>

      <div class={`item-body${showSide || mode === "Split" ? " with-side" : ""}${drawer ? " with-drawer" : ""}`}>
        <section class="doc-scroll" hidden={mode === "App"}>
          <article class="doc">
            <div class="doc-icon">
              {meta && editMeta ? (
                <DocumentIconPicker icon={meta.icon} hasIndexHtml={meta.hasIndexHtml}
                  onChange={async icon => setMeta((await Api.patch(meta.id, { icon })).item)} />
              ) : <DocumentIconView icon={meta?.icon} hasIndexHtml={meta?.hasIndexHtml} size={24} />}
            </div>
            {meta ? (
              <TitleInput inputRef={titleRef} meta={meta} onChange={setMeta} fresh={fresh} draft={draft} readOnly={!editMeta} onDone={moveToBody} />
            ) : (
              <div class="doc-title muted">…</div>
            )}
            <p class="doc-stamp">
              {meta ? docStamp(meta, Date.now(), me?.uid ?? null) : "\u00a0"}
              {meta?.forkedFrom && <ForkedFrom id={meta.forkedFrom} />}
            </p>
            {session && snap ? (
              <Editor
                key={write ? "w" : "r"}
                session={session}
                files={files}
                readOnly={!write}
                commentAs={commentAs}
                onUploaded={reload}
                onProgress={setUploading}
                onFocusReady={(focus) => {
                  focusBody.current = focus;
                  const body = pendingBody.current;
                  if (!focus || !body) return;
                  if (focus(body.field.value, body.field === document.activeElement)) body.finish();
                  else body.recover();
                  pendingBody.current = null;
                }}
              />
            ) : (
              <p class="loading">Loading…</p>
            )}
          </article>
        </section>
        {mode !== "Document" && entry && root && (
          <section class="item-app">
            <ArtifactFrame key={appKey(files)} root={root} title={`${title} app`} />
          </section>
        )}
        {showSide && (
          <section class="pane-side">
            <div class="pane-head">
              <div class="tabs" role="tablist">
                <button type="button" role="tab" aria-selected={pane === "preview"} onClick={() => setPane("preview")}>
                  Preview
                </button>
                <button type="button" role="tab" aria-selected={pane === "data"} onClick={() => setPane("data")}>
                  Data
                </button>
              </div>
              <Button variant="ghost" icon="close" class="pane-close" aria-label="Hide preview" title="Hide preview" onClick={() => run("item.preview")} />
            </div>
            <div class="pane-scroll">
              {session && (pane === "preview" ? <Preview key={session.id} editable={write} session={session} root={root} /> : <DataPanel sock={session.json} />)}
            </div>
          </section>
        )}
        {drawer && (
          <aside class={`drawer${drawer === "agent" ? " agent-drawer" : ""}`} aria-label={DRAWER_TITLES[drawer]}>
            <div class="drawer-head">
              <h2>{DRAWER_TITLES[drawer]}</h2>
              <Button variant="ghost" icon="close" aria-label="Close" onClick={() => setDrawer(null)} />
            </div>
            {drawer === "files" ? (
              <FilesDrawer id={id} files={files} root={root} canEdit={editMeta} onChanged={reload} />
            ) : drawer === "history" ? (
              <HistoryDrawer id={id} canRestore={editMeta} />
            ) : drawer === "comments" ? (
              session && <CommentsDrawer store={session.comments} by={commentAs} me={me?.uid ?? null} resolveAny={write} />
            ) : meta ? (
              <AgentDrawerLazy item={meta.id} app={meta.hasIndexHtml} onHistory={() => setDrawer("history")} onFilesChanged={reload} />
            ) : null}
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
function TitleInput({ inputRef, meta, onChange, fresh, draft, readOnly, onDone }: {
  inputRef: { current: HTMLTextAreaElement | null };
  meta: OwnerItemMeta;
  onChange: (m: OwnerItemMeta) => void;
  fresh: boolean;
  draft?: NoteDraft;
  readOnly: boolean;
  onDone: (title: HTMLTextAreaElement, early?: NoteDraft) => void;
}) {
  const [title, setTitle] = useState(() => draft?.field.isConnected && !readOnly
    ? (draft.title ?? draft.field.value).replace(/\s*\n\s*/g, " ") : meta.title);
  const ref = inputRef;
  const saving = useRef(0);
  useEffect(() => guardUnsaved(() => saving.current > 0 || title !== meta.title), [title, meta.title]);
  // Escape blurs without saving: the blur handler still sees the edited title.
  const cancelled = useRef(false);
  // Grows with the text: CSSOM, not a style attribute (the trusted CSP forbids those).
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(() => {
    const el = ref.current!;
    if (draft) {
      const { field } = draft;
      if (!field.isConnected) return;
      if (readOnly) return draft.recover();
      if (draft.title !== undefined) {
        void save();
        draft.title = ""; // The title now has its own save and navigation guard.
        onDone(el, draft);
        return;
      }
      if (document.activeElement === field) {
        el.focus();
        el.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection);
      } else void save();
      draft.finish();
    } else if (fresh && !readOnly) {
      el.focus();
      el.select();
    }
  }, []);
  useEffect(() => {
    // Split and drawers also change the available line length without a window resize.
    let width = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width !== width) {
        width = entry.contentRect.width;
        if (width) fit();
      }
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const previousTitle = useRef(meta.title);
  useEffect(() => {
    if (previousTitle.current !== meta.title) setTitle(meta.title);
    previousTitle.current = meta.title;
  }, [meta.title]);
  useLayoutEffect(fit, [title]);
  const save = async () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const t = title.trim() || "Untitled";
    if (t === meta.title) return setTitle(t);
    try {
      saving.current++;
      onChange((await Api.patch(meta.id, { title: t })).item);
    } catch (e) {
      toastError(e);
      if (fresh) recoverText(t);
      setTitle(meta.title);
    } finally {
      saving.current--;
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
          onDone(el);
        }
        if (e.key === "ArrowDown" && el.selectionStart === el.value.length) {
          e.preventDefault();
          onDone(el);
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
