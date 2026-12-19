// Add to Home Screen: the app's own URL to open and add from the browser. A
// private link lasts as long as the server lets a capability (30 days for an
// owner); the share link, if there is one, lasts as long as sharing does.

import type { OwnerItemMeta } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api, linkUrl } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { longDate } from "../lib/format";
import { Button, Segmented, toast, toastError } from "../ui/kit";

/** The longest a capability may live (LIMITS.ownerCapMaxTtlMs); the server caps it lower for some. */
const HOME_SCREEN_TTL = "30d";

export function InstallPanel({ meta, write }: { meta: OwnerItemMeta; write: boolean }) {
  const shared = linkUrl(write && meta.editToken ? meta.editToken : meta.viewToken);
  const [use, setUse] = useState<"private" | "shared">("private");
  const [cap, setCap] = useState<{ url: string; expiresAt: string } | null>(null);

  useEffect(() => {
    let live = true;
    setCap(null);
    Api.open(meta.id, write ? "write" : "read", HOME_SCREEN_TTL).then((r) => live && setCap(r), toastError);
    return () => {
      live = false;
    };
  }, [meta.id, meta.accessVersion, write]);

  const url = use === "shared" && shared ? shared : (cap?.url ?? null);
  return (
    <div class="share install">
      <h3>Add to Home Screen</h3>
      {shared && (
        <Segmented
          label="Link"
          value={use}
          onChange={setUse}
          options={[
            { value: "private", label: "Private" },
            { value: "shared", label: "Share link" },
          ]}
        />
      )}
      <p class="muted share-hint">
        {use === "shared" && shared ? "Works while the link is shared." : cap ? `Works until ${longDate(cap.expiresAt)}.` : "\u00a0"}
      </p>
      <div class="install-actions">
        <a class={`btn btn-primary${url ? "" : " is-disabled"}`} href={url ?? undefined} target="_blank" rel="noopener" aria-disabled={!url}>
          Open app
        </a>
        <Button
          variant="ghost"
          icon="link"
          disabled={!url}
          onClick={async () => url && toast((await copyText(url)) ? "Link copied" : "Couldn't copy the link.", "info")}
        >
          Copy link
        </Button>
      </div>
      <p class="muted share-hint">Then Share → Add to Home Screen.</p>
    </div>
  );
}
