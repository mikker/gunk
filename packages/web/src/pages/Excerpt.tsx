// A card's preview: the excerpt's blocks as plain nodes (lib/excerpt), no HTML.

import { useMemo } from "preact/hooks";
import { type Block, type Inline, parseExcerpt } from "../lib/excerpt";

function Runs({ runs }: { runs: Inline[] }) {
  return (
    <>
      {runs.map((r) => {
        let n: preact.ComponentChild = r.text;
        if (r.code) n = <code>{n}</code>;
        if (r.em) n = <em>{n}</em>;
        if (r.strong) n = <strong>{n}</strong>;
        if (r.strike) n = <s>{n}</s>;
        return n;
      })}
    </>
  );
}

function BlockView({ b }: { b: Block }) {
  switch (b.kind) {
    case "heading":
      return (
        <p class={`x-h x-h${Math.min(b.level, 3)}`}>
          <Runs runs={b.text} />
        </p>
      );
    case "p":
      return (
        <p>
          <Runs runs={b.text} />
        </p>
      );
    case "li":
      return (
        <p class={`x-li x-d${b.depth}${b.checked ? " x-done" : ""}`}>
          {b.checked === undefined ? (
            <span class={b.ordered ? "x-num" : "x-dot"}>{b.marker}</span>
          ) : (
            <span class={b.checked ? "x-box on" : "x-box"} />
          )}
          <span>
            <Runs runs={b.text} />
          </span>
        </p>
      );
    case "quote":
      return (
        <p class="x-quote">
          <Runs runs={b.text} />
        </p>
      );
    case "code":
      return <pre>{b.text}</pre>;
    case "hr":
      return <hr />;
  }
}

/** Decorative: the card's title link names it, so readers skip the preview. */
export function Excerpt({ md, title }: { md: string; title: string }) {
  const blocks = useMemo(() => parseExcerpt(md, title), [md, title]);
  return (
    <div class="excerpt" aria-hidden="true">
      {blocks.map((b) => (
        <BlockView b={b} />
      ))}
    </div>
  );
}
