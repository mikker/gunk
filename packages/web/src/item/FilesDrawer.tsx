// Files: list, preview, upload (PUT with Content-Length), delete.

import type { FileEntry } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api, encodePath } from "../lib/api";
import { formatBytes, relativeTime } from "../lib/format";
import { Icon } from "../ui/icons";
import { Button, confirmDialog, toast, toastError } from "../ui/kit";

type Kind = "image" | "text" | "frame" | "other";

export function fileKind(f: Pick<FileEntry, "path" | "contentType">): Kind {
  const ct = f.contentType.toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("text/html") || ct === "application/pdf" || ct.startsWith("video/") || ct.startsWith("audio/")) return "frame";
  if (ct.startsWith("text/") || /json|javascript|xml|yaml|toml|csv/.test(ct) || /\.(md|txt|json|js|ts|css|csv|ya?ml|toml)$/i.test(f.path)) {
    return "text";
  }
  return "other";
}

export function FilesDrawer({ id, files, root, canEdit = true, onChanged }: {
  id: string;
  files: FileEntry[];
  root: string | null;
  /** Upload and delete: an org member with write (PLAN-AUTH §3.2). */
  canEdit?: boolean;
  onChanged: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const sel = files.find((f) => f.path === selected) ?? null;

  const upload = async (list: FileList | File[]) => {
    const all = [...list];
    if (!all.length) return;
    setUploading((n) => n + all.length);
    let done = 0;
    for (const f of all) {
      const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      try {
        await Api.putFile(id, path, f);
        done++;
      } catch (e) {
        toast(`Couldn't upload ${path}: ${e instanceof Error ? e.message : String(e)}`, "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (done === all.length) toast(done === 1 ? `Uploaded ${all[0]!.name}` : `Uploaded ${done} files`);
    else if (done) toast(`Uploaded ${done} of ${all.length}`);
    onChanged();
  };

  const remove = async (f: FileEntry) => {
    if (!(await confirmDialog({ title: `Delete ${f.path}?`, confirm: "Delete", danger: true }))) return;
    try {
      await Api.deleteFile(id, f.path);
      if (selected === f.path) setSelected(null);
      onChanged();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div
      class={`files${dragging ? " dragging" : ""}`}
      onDragOver={(e) => {
        if (!canEdit) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!canEdit) return;
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer?.files) void upload(e.dataTransfer.files);
      }}
    >
      {canEdit && (
      <label class="upload">
        <Icon name="upload" />
        <span>{uploading ? `Uploading ${uploading === 1 ? "1 file" : `${uploading} files`}…` : "Upload files"}</span>
        <input type="file" multiple aria-label="Upload files" onChange={(e) => (void upload(e.currentTarget.files ?? []), (e.currentTarget.value = ""))} />
      </label>
      )}
      {files.length === 0 ? (
        <p class="muted">{canEdit ? "No files yet. An index.html turns this item into an app." : "No files."}</p>
      ) : (
        <ul class="file-list">
          {files.map((f) => (
            <li key={f.path} class={f.path === selected ? "on" : ""}>
              <button type="button" class="bare file-name" onClick={() => setSelected(f.path === selected ? null : f.path)}>
                <span>{f.path}</span>
                <span class="muted">
                  {formatBytes(f.size)} · {relativeTime(f.updatedAt)}
                </span>
              </button>
              {root && (
                <a class="button ghost icon" href={root + encodePath(f.path)} target="_blank" rel="noopener" title="Open file" aria-label={`Open ${f.path}`}>
                  <Icon name="external" />
                </a>
              )}
              {canEdit && <Button variant="ghost" icon="trash" title="Delete" aria-label={`Delete ${f.path}`} onClick={() => remove(f)} />}
            </li>
          ))}
        </ul>
      )}
      {sel && root && <FilePreview file={sel} url={root + encodePath(sel.path)} />}
    </div>
  );
}

function FilePreview({ file, url }: { file: FileEntry; url: string }) {
  const kind = fileKind(file);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    setText(null);
    if (kind !== "text") return;
    const ctl = new AbortController();
    fetch(url, { signal: ctl.signal, headers: { Range: "bytes=0-65535" } })
      .then((r) => r.text())
      .then(setText)
      .catch(() => {});
    return () => ctl.abort();
  }, [url, kind, file.etag]);

  if (kind === "image") return <img class="file-preview" src={url} alt={file.path} />;
  // The artifact is served with a CSP sandbox, so framing it is safe.
  if (kind === "frame") return <iframe class="file-preview frame" src={url} title={file.path} sandbox="allow-scripts allow-forms" />;
  if (kind === "text") return <pre class="file-preview">{text ?? "Loading…"}</pre>;
  return <p class="muted file-preview">No preview for {file.contentType}.</p>;
}
