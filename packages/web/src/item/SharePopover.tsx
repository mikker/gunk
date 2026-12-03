// Share: None / Read / Write, copy the view and edit links, rotate them.

import type { LinkAccess, OwnerItemMeta } from "@toilet/shared";
import { useState } from "preact/hooks";
import { Api, linkUrl } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { Button, Segmented, toast, toastError } from "../ui/kit";

export function SharePanel({ meta, onChange }: { meta: OwnerItemMeta; onChange: (m: OwnerItemMeta) => void }) {
  const [busy, setBusy] = useState(false);
  const view = linkUrl(meta.viewToken);
  const edit = linkUrl(meta.editToken);

  const share = async (linkAccess: LinkAccess, rotate?: "view" | "edit" | "both") => {
    setBusy(true);
    try {
      const r = await Api.share(meta.id, linkAccess, rotate);
      onChange(r.item);
      if (rotate) toast(rotate === "both" ? "Both links rotated; the old ones stop working" : `New ${rotate} link; the old one stops working`);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="share">
      <Segmented
        label="Link access"
        value={meta.linkAccess}
        onChange={(v) => !busy && v !== meta.linkAccess && void share(v)}
        options={[
          { value: "none", label: "None" },
          { value: "read", label: "Read" },
          { value: "write", label: "Write" },
        ]}
      />
      <p class="muted share-hint">
        {meta.linkAccess === "none"
          ? "Only you, logged in, can open this."
          : meta.linkAccess === "read"
            ? "Anyone with the view link can read it."
            : "Anyone with the view link can read it; the edit link lets them change it."}
      </p>
      {view && <LinkField label="View" url={view} onRotate={() => share(meta.linkAccess, "view")} busy={busy} />}
      {edit && <LinkField label="Edit" url={edit} onRotate={() => share(meta.linkAccess, "edit")} busy={busy} />}
    </div>
  );
}

function LinkField({ label, url, onRotate, busy }: { label: string; url: string; onRotate: () => void; busy: boolean }) {
  return (
    <div class="link-field">
      <span class="link-label">{label}</span>
      <input readOnly value={url} aria-label={`${label} link`} onFocus={(e) => e.currentTarget.select()} />
      <Button
        icon="link"
        title="Copy"
        aria-label={`Copy ${label.toLowerCase()} link`}
        onClick={async () => toast((await copyText(url)) ? `${label} link copied` : "Couldn't copy; select it instead", "info")}
      />
      <Button icon="rotate" title="Rotate: make a new link and stop the old one" aria-label={`Rotate ${label.toLowerCase()} link`} disabled={busy} onClick={onRotate} />
    </div>
  );
}
