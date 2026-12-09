// An app card's preview: the app itself, live, laid out at a desktop size and
// scaled into the card. It loads once the card nears the viewport, a few at a
// time, through a read capability; until then (and if it can't) a skeleton.
// Decorative and inert: the card's title names it, and the card opens it.

import { useEffect, useRef, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { capCache, FRAME_H, FRAME_W, LOAD_TIMEOUT_MS, limiter, MAX_LOADING, previewScale } from "../lib/preview";

const readCap = capCache((id) => Api.open(id, "read"));
const queue = limiter(MAX_LOADING);

type State = "waiting" | "loading" | "ready" | "failed";

export function AppPreview({ id, metaVersion, fallback }: { id: string; metaVersion: number; fallback: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [state, setState] = useState<State>("waiting");
  const loaded = useRef<() => void>(() => {});

  // The scale follows the card's width (a CSS variable: no inline style attribute under the CSP).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => el.style.setProperty("--preview-scale", String(previewScale(el.clientWidth)));
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let gone = false;
    const start = () => {
      setState("loading");
      void queue(async () => {
        if (gone) return;
        const url = await readCap(id, metaVersion);
        if (gone) return;
        // The slot is held until the app has loaded (or a while), so only a few boot at once.
        await new Promise<void>((done) => {
          loaded.current = done;
          setTimeout(done, LOAD_TIMEOUT_MS);
          setSrc(url);
        });
      }).catch(() => gone || setState("failed"));
    };
    if (typeof IntersectionObserver === "undefined") {
      start();
      return () => {
        gone = true;
        loaded.current();
      };
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        start();
      },
      { rootMargin: "300px 0px" },
    );
    io.observe(el);
    return () => {
      gone = true;
      io.disconnect();
      loaded.current();
    };
  }, [id, metaVersion]);

  return (
    <div ref={box} class={`app-preview is-${state}`} aria-hidden="true" inert>
      {state === "failed" ? (
        <p class="app-preview-fallback">{fallback}</p>
      ) : (
        src && (
          <iframe
            src={src}
            title=""
            tabIndex={-1}
            loading="lazy"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            width={FRAME_W}
            height={FRAME_H}
            onLoad={() => {
              setState("ready");
              loaded.current();
            }}
          />
        )
      )}
    </div>
  );
}
