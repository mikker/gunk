import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { copyText } from "../lib/clipboard";
import { guardUnsaved } from "../lib/unsaved";
import { Button, toast } from "./kit";

// Keep failed drafts in memory, not in browser storage shared across logins.
let show: ((text: string) => void) | undefined;
export function recoverText(text: string) {
  if (text) show?.(text);
}

export function DraftRecovery() {
  const [text, setText] = useState("");
  useEffect(() => {
    show = (next) => setText((prev) => prev ? `${prev}\n\n${next}` : next);
    return () => { show = undefined; };
  }, []);
  useLayoutEffect(() => guardUnsaved(() => !!text), [text]);
  if (!text) return null;
  return (
    <AlertDialog.Root open>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="dialog-backdrop" />
        <AlertDialog.Popup className="dialog">
          <AlertDialog.Title>Couldn’t save your text</AlertDialog.Title>
          <textarea class="draft-recovery" aria-label="Unsaved text" readOnly rows={5} value={text} />
          <div class="dialog-actions">
            <Button variant="primary" onClick={async () => {
              if (await copyText(text)) {
                setText("");
                toast("Copied");
              } else toast("Select and copy the text instead.", "error");
            }}>Copy text</Button>
            <Button onClick={() => setText("")}>Discard</Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
