// An anchored panel, used on the item page only (so in its chunk, not the first one).

import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ComponentChildren, VNode } from "preact";
import { useRef } from "preact/hooks";
import "./effects";

/**
 * A panel anchored to `trigger` (a <Button>, which it opens and closes). Base UI
 * portals it to <body>, flips it at the viewport's edges, and closes it on
 * outside click and Escape, giving focus back to the trigger. Opened from the
 * keyboard, focus goes to its first control; from the pointer, to the panel
 * itself, so no field lights up unasked.
 */
export function Popover({ open, onOpenChange, trigger, children, class: cls }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: VNode;
  children: ComponentChildren;
  class?: string;
}) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <BasePopover.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner className="floating" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
          <BasePopover.Popup
            ref={popup}
            className={`popover${cls ? ` ${cls}` : ""}`}
            initialFocus={(type) => (type === "keyboard" ? true : popup.current)}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
