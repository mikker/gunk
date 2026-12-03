// Share: None / Read / Write, copy the view and edit links, rotate them.

import type { LinkAccess, OwnerItemMeta } from "@gunk/shared";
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
      if (rotate) toast(`New ${rotate} link. The old one no longer works.`);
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
          { value: "none", label: "Private" },
          { value: "read", label: "View" },
          { value: "write", label: "Edit" },
        ]}
      />
      <p class="muted share-hint">
        {meta.linkAccess === "none"
          ? "Only you can open it."
          : meta.linkAccess === "read"
            ? "Anyone with the link can view it."
            : "The view link lets anyone view it. The edit link lets them edit it."}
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
        variant="ghost"
        icon="link"
        title="Copy link"
        aria-label={`Copy ${label.toLowerCase()} link`}
        onClick={async () => toast((await copyText(url)) ? `${label} link copied` : "Couldn't copy. Select the link and copy it.", "info")}
      />
      <Button variant="ghost" icon="rotate" title="New link. The old one stops working." aria-label={`New ${label.toLowerCase()} link`} disabled={busy} onClick={onRotate} />
    </div>
  );
}
