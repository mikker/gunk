// The live Markdown editor served at `<root>/` for an item without index.html
// when the link or capability can write (role "edit" or "owner"). A view link
// still gets the static page from renderIndexPage (artifact.ts).
//
// It lives entirely inside the artifact sandbox (D4): the router applies
// ARTIFACT_HEADERS, and the page talks to the item only through /_sdk.js
// (`goop.text`, `goop.presence`) and, as a last resort, `PUT ./_text` with
// If-Match. The inline script is two plain-JS strings:
//
//   DOC_LIB_SOURCE  pure helpers (`window.goopDoc`): the Markdown renderer
//                   (a port of markdown.ts, kept identical by a parity test),
//                   diffs, the three-way merge of remote text into the
//                   textarea, and the { oldText, newText } patch for a change.
//   DOC_APP_SOURCE  the DOM wiring.
//
// Sync model: `server` is the last text the SDK delivered. At most one write
// is in flight; `localBase` is `server` with that write applied, and the
// textarea is `localBase` plus what was typed since. Remote text is merged
// into the textarea three-way (base `localBase`): remote hunks that don't
// overlap the local edit apply, overlapping ones yield to it. The ack of a
// write comes before its echo (the server throttles text_delta), so the write
// counts as landed once the text's revision reaches the ack's.

import type { FileEntry, PublicItemMeta } from "@goop/shared";
import { escapeHtml, renderMarkdown } from "./markdown";

// Plain JS for the browser. String.raw keeps backslashes as written; a
// backtick is spelled \x60. It must not contain "</script" or "<!--".
export const DOC_LIB_SOURCE = String.raw`var goopDoc = (function () {
  "use strict";
  var MAX_QUOTE_DEPTH = 32;
  var MAX_MARKDOWN_BYTES = 256 * 1024;

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; });
  }

  function safeUrl(url) {
    var u = url.trim();
    if (u === "") return null;
    if (/[\u0000-\u001f\u007f\s\\]/.test(u)) return null;
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(u);
    if (scheme) return /^(https?|mailto)$/i.test(scheme[1]) ? u : null;
    if (u.indexOf("//") === 0) return null;
    return u;
  }

  function inline(src) {
    var held = [];
    function hold(html) { held.push(html); return "\u0000" + (held.length - 1) + "\u0000"; }
    var s = src.replace(/\u0000/g, "");
    s = s.replace(/\x60([^\x60\n]+)\x60/g, function (_m, c) { return hold("<code>" + escapeHtml(c) + "</code>"); });
    s = s.replace(/!\[([^[\]\n]*)\]\(([^()\s]+)\)/g, function (m, alt, url) {
      var safe = safeUrl(url);
      return safe ? hold('<img alt="' + escapeHtml(alt) + '" src="' + escapeHtml(safe) + '">') : m;
    });
    s = s.replace(/\[([^[\]\n]+)\]\(([^()\s]+)\)/g, function (m, text, url) {
      var safe = safeUrl(url);
      return safe ? hold('<a href="' + escapeHtml(safe) + '" rel="noopener noreferrer">' + escapeHtml(text) + "</a>") : m;
    });
    s = escapeHtml(s)
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
      .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1<em>$2</em>")
      .replace(/(^|[^\w])_(?!\s)([^_\n]+?)_(?!\w)/g, "$1<em>$2</em>");
    function restore(t) {
      return t.replace(/\u0000(\d+)\u0000/g, function (_m, i) { return restore(held[Number(i)] || ""); });
    }
    return restore(s);
  }

  function renderMarkdown(md) {
    if (md.length > MAX_MARKDOWN_BYTES || new TextEncoder().encode(md).byteLength > MAX_MARKDOWN_BYTES) {
      return "<p><em>This note is over " + MAX_MARKDOWN_BYTES / 1024 + " KB, too large to show here.</em></p>";
    }
    return renderBlocks(md, 0);
  }

  function renderBlocks(md, depth) {
    var lines = md.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").split("\n");
    var out = [], para = [], list = null, quote = null;
    function flushPara() {
      if (para.length) out.push("<p>" + inline(para.join("\n")).replace(/\n/g, "<br>\n") + "</p>");
      para = [];
    }
    function flushList() {
      if (list) out.push("<" + list.tag + ">" + list.items.map(function (i) { return "<li>" + inline(i) + "</li>"; }).join("") + "</" + list.tag + ">");
      list = null;
    }
    function flushQuote() {
      if (quote) out.push("<blockquote>" + renderBlocks(quote.join("\n"), depth + 1) + "</blockquote>");
      quote = null;
    }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var fence = /^(\x60{3,}|~{3,})/.exec(line);
      if (fence) {
        flushPara(); flushList(); flushQuote();
        var code = [];
        i++;
        while (i < lines.length && lines[i].indexOf(fence[1]) !== 0) code.push(lines[i++]);
        out.push("<pre><code>" + escapeHtml(code.join("\n")) + "</code></pre>");
        continue;
      }
      if (depth < MAX_QUOTE_DEPTH && /^>\s?/.test(line)) {
        flushPara(); flushList();
        (quote = quote || []).push(line.replace(/^>\s?/, ""));
        continue;
      }
      flushQuote();
      if (line.trim() === "") { flushPara(); flushList(); continue; }
      var h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) {
        flushPara(); flushList();
        out.push("<h" + h[1].length + ">" + inline(h[2]) + "</h" + h[1].length + ">");
        continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flushPara(); flushList();
        out.push("<hr>");
        continue;
      }
      var li = /^\s*(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        var tag = li[1] ? "ul" : "ol";
        if (!list || list.tag !== tag) { flushList(); list = { tag: tag, items: [] }; }
        list.items.push(li[3]);
        continue;
      }
      if (list) {
        if (/^\s+\S/.test(line)) { list.items[list.items.length - 1] += " " + line.trim(); continue; }
        flushList();
      }
      para.push(line);
    }
    flushPara(); flushList(); flushQuote();
    return out.join("\n");
  }

  // ---- text sync --------------------------------------------------------

  /** The single changed span from a to b: { start, end } in a, replaced by text. Null when equal. */
  function hunk(a, b) {
    if (a === b) return null;
    var n = Math.min(a.length, b.length), p = 0, s = 0;
    while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
    return { start: p, end: a.length - s, text: b.slice(p, b.length - s) };
  }

  var MAX_DIFF = 4000, MAX_EDITS = 200, JOIN_GAP = 8;

  /**
   * The changed spans from a to b, in order and apart. Myers' diff on the
   * middle (after the common prefix and suffix), bounded; a big or messy
   * change is one span. Spans closer than JOIN_GAP are joined.
   */
  function hunks(a, b) {
    var one = hunk(a, b);
    if (!one) return [];
    var x = a.slice(one.start, one.end), y = one.text, N = x.length, M = y.length;
    if (N === 0 || M === 0 || N + M > MAX_DIFF) return [one];
    var max = Math.min(N + M, MAX_EDITS), off = max + 1, v = new Int32Array(2 * max + 3), trace = [], d, k, xi, yi, done = false;
    for (d = 0; d <= max && !done; d++) {
      trace.push(v.slice());
      for (k = -d; k <= d; k += 2) {
        xi = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        yi = xi - k;
        while (xi < N && yi < M && x.charCodeAt(xi) === y.charCodeAt(yi)) { xi++; yi++; }
        v[off + k] = xi;
        if (xi >= N && yi >= M) { done = true; break; }
      }
    }
    if (!done) return [one];
    // Walk back to the edit script: a list of [xFrom, xTo, yFrom, yTo] edits.
    var edits = [];
    xi = N; yi = M;
    for (d = trace.length - 1; d > 0; d--) {
      var pv = trace[d];
      k = xi - yi;
      var pk = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]) ? k + 1 : k - 1;
      var px = pv[off + pk], py = px - pk;
      while (xi > px && yi > py) { xi--; yi--; } // the snake after this edit
      if (pk === k + 1) edits.push([px, px, py, py + 1]); // insert y[py]
      else edits.push([px, px + 1, py, py]); // delete x[px]
      xi = px; yi = py;
    }
    edits.reverse();
    var out = [];
    edits.forEach(function (e) {
      var last = out[out.length - 1];
      if (last && e[0] - last.xe <= JOIN_GAP) { last.xe = e[1]; last.ye = e[3]; }
      else out.push({ xs: e[0], xe: e[1], ys: e[2], ye: e[3] });
    });
    return out.map(function (h) {
      return { start: one.start + h.xs, end: one.start + h.xe, text: y.slice(h.ys, h.ye) };
    });
  }

  /**
   * Merges remote's changes to base into local (also derived from base), and
   * maps local's selection. Remote spans that overlap local's change yield to it.
   */
  function merge(base, local, remote, selStart, selEnd) {
    var L = hunk(base, local);
    var R = hunks(base, remote);
    var keep = L ? R.filter(function (h) {
      var empty = h.start === h.end;
      return empty ? h.start <= L.start || h.start >= L.end : h.end <= L.start || h.start >= L.end;
    }) : R;
    var all = keep.slice();
    if (L) all.push({ start: L.start, end: L.end, text: L.text, local: true });
    // At one position: insertions first, the remote one before the local one.
    all.sort(function (p, q) {
      return p.start - q.start || (p.end - p.start) - (q.end - q.start) || (p.local ? 1 : 0) - (q.local ? 1 : 0);
    });
    var out = "", i = 0, at = [], li = -1;
    all.forEach(function (h, j) {
      out += base.slice(i, h.start);
      at.push(out.length);
      if (h.local) li = j;
      out += h.text;
      i = h.end;
    });
    out += base.slice(i);
    function map(pos) {
      if (L && pos >= L.start && pos <= L.start + L.text.length) return at[li] + (pos - L.start);
      var b = L && pos > L.start ? pos - L.text.length + (L.end - L.start) : pos;
      var shift = 0;
      for (var j = 0; j < all.length; j++) {
        var h = all[j];
        if (h.end <= b && !(h.start === b && h.end === b)) shift += h.text.length - (h.end - h.start);
        else if (h.start < b) return at[j] + h.text.length;
        else break;
      }
      return b + shift;
    }
    return { text: out, selStart: map(selStart), selEnd: map(selEnd) };
  }

  function count(hay, needle) {
    var i = hay.indexOf(needle);
    if (i < 0) return 0;
    return hay.indexOf(needle, i + 1) < 0 ? 1 : 2;
  }

  function replaceOnce(text, oldText, newText) {
    if (!oldText || count(text, oldText) !== 1) return null;
    var i = text.indexOf(oldText);
    return text.slice(0, i) + newText + text.slice(i + oldText.length);
  }

  /**
   * The { oldText, newText } patch that turns from into to: the changed span
   * widened until oldText is non-empty and occurs once in from. Null when
   * equal or from is empty (nothing to anchor on).
   */
  function patchFor(from, to) {
    var h = hunk(from, to);
    if (!h || from.length === 0) return null;
    var lo = h.start, hi = h.end, step = 8;
    while (hi - lo === 0 || count(from, from.slice(lo, hi)) !== 1) {
      lo = Math.max(0, lo - step);
      hi = Math.min(from.length, hi + step);
      step *= 2;
    }
    return { oldText: from.slice(lo, hi), newText: from.slice(lo, h.start) + h.text + from.slice(h.end, hi) };
  }

  return { escapeHtml: escapeHtml, safeUrl: safeUrl, renderMarkdown: renderMarkdown, hunk: hunk, hunks: hunks, merge: merge, replaceOnce: replaceOnce, patchFor: patchFor };
})();
`;

export const DOC_APP_SOURCE = String.raw`(function () {
  "use strict";
  var D = window.goopDoc, g = window.goop;
  function $(id) { return document.getElementById(id); }
  var ta = $("src"), pv = $("preview"), dot = $("dot"), label = $("status"), peersEl = $("peers"), banner = $("banner");
  if (!g || !ta) return;

  // ---- sync ----
  var server = ta.value, serverRev = -1, localBase = ta.value;
  var inflight = null, ackRev = null, timer = 0, conflicts = 0, ready = false, final = null;
  ta.readOnly = true;

  function landed(rev) { return ackRev !== null && rev >= ackRev; }
  function virtualBase() {
    if (!inflight) return server;
    if (inflight.put !== undefined) return inflight.put;
    var next = D.replaceOnce(server, inflight.oldText, inflight.newText);
    return next === null ? server : next;
  }
  function rebase() {
    var nb = virtualBase();
    if (nb === localBase) return;
    var m = D.merge(localBase, ta.value, nb, ta.selectionStart, ta.selectionEnd);
    localBase = nb;
    if (m.text !== ta.value) {
      var top = ta.scrollTop;
      ta.value = m.text;
      ta.setSelectionRange(m.selStart, m.selEnd);
      ta.scrollTop = top;
      render();
    }
  }
  function onText(text, meta) {
    server = text; serverRev = meta.textRev;
    if (inflight && landed(serverRev)) { inflight = null; ackRev = null; conflicts = 0; }
    rebase();
    if (!ready && !final) { ready = true; ta.readOnly = false; }
    if (!inflight && ta.value !== server) schedule(0);
    showStatus();
  }
  function settle() { inflight = null; ackRev = null; localBase = server; }
  function acked(rev) {
    ackRev = rev;
    if (landed(serverRev)) onText(server, { textRev: serverRev });
    showStatus();
  }
  function failed(e) {
    settle();
    var code = e && e.code;
    if (code === "revoked" || code === "gone" || final) return;
    if (code === "disconnected") return; // the hello after reconnecting re-syncs and flushes
    if (code === "conflict" || code === "precondition_failed") {
      conflicts++;
      return schedule(300 * conflicts);
    }
    showBanner(code === "too_large" ? "This doc is over the size limit. Your last change wasn't saved." : "Couldn't save: " + ((e && e.message) || "error"), false);
  }
  function flush() {
    clearTimeout(timer); timer = 0;
    if (!ready || final || inflight || ta.value === server) return showStatus();
    var next = ta.value, p = conflicts < 3 ? D.patchFor(server, next) : null;
    localBase = next;
    if (p) {
      inflight = p;
      g.text.patch(p.oldText, p.newText).then(function (ack) { acked(ack.textRev); }, failed);
    } else {
      // An empty body has nothing to anchor a patch on; after repeated
      // conflicts, replace the body only if nothing changed since serverRev.
      inflight = { put: next };
      fetch(g.url("_text"), { method: "PUT", headers: { "Content-Type": "text/plain; charset=utf-8", "If-Match": '"t' + serverRev + '"' }, body: next })
        .then(function (r) {
          if (r.ok) return r.json().then(function (b) { conflicts = 0; acked(b.textRev); });
          return r.json().catch(function () { return {}; }).then(function (b) {
            var e = new Error((b.error && b.error.message) || r.statusText); e.code = r.status === 409 || r.status === 412 ? "conflict" : b.error && b.error.code; throw e;
          });
        })
        .catch(function (e) { if (inflight && inflight.put === next) { conflicts = 0; failed(e); } });
    }
    showStatus();
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(flush, ms);
  }

  ta.addEventListener("input", function () { schedule(200); render(); showStatus(); });
  ta.addEventListener("blur", function () { schedule(0); });
  ta.addEventListener("keydown", function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); flush(); }
  });
  window.addEventListener("beforeunload", function (e) {
    if (!final && ta.value !== server) { flush(); e.preventDefault(); }
  });

  // ---- preview ----
  var rendered = null, frame = 0;
  function render() {
    if (frame || document.body.dataset.mode === "write") return;
    frame = requestAnimationFrame(function () {
      frame = 0;
      if (rendered === ta.value) return;
      rendered = ta.value;
      pv.innerHTML = D.renderMarkdown(ta.value);
    });
  }
  rendered = ta.value; // the server rendered the seed

  // ---- mode: Write / Split / Preview ----
  var wide = matchMedia("(min-width: 1000px)");
  function setMode(m) {
    if (m === "split" && !wide.matches) m = "write";
    document.body.dataset.mode = m;
    document.querySelectorAll("[data-set-mode]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.setMode === m)); });
    render();
  }
  document.querySelectorAll("[data-set-mode]").forEach(function (b) {
    b.addEventListener("click", function () { setMode(b.dataset.setMode); if (b.dataset.setMode !== "preview") ta.focus(); });
  });
  wide.addEventListener("change", function () { setMode(wide.matches && document.body.dataset.mode === "write" ? "split" : document.body.dataset.mode); });
  setMode(wide.matches ? "split" : "write");

  // ---- status, banner ----
  var LABELS = { connecting: "Connecting", connected: "Live", reconnecting: "Reconnecting", revoked: "Access revoked", gone: "Deleted" };
  function showStatus() {
    var s = g.status || "connecting";
    var saving = s === "connected" && ready && (inflight || ta.value !== server);
    dot.className = "dot " + s;
    label.textContent = saving ? "Saving" : LABELS[s] || s;
    document.body.classList.toggle("unsaved", ta.value !== server);
  }
  function showBanner(text, isFinal) {
    banner.textContent = text;
    banner.hidden = false;
    banner.classList.toggle("final", isFinal);
  }
  g.on("status", function (s) {
    if (s === "revoked" || s === "gone") {
      final = s;
      clearTimeout(timer);
      ta.readOnly = true;
      ta.setAttribute("aria-disabled", "true");
      showBanner(s === "revoked" ? "Your access to this doc was revoked. Changes are no longer saved." : "This doc was deleted.", true);
    } else if (s === "connected" && !final && !banner.classList.contains("final")) {
      banner.hidden = true;
    }
    showStatus();
  });

  // ---- presence ----
  var me = Math.random().toString(36).slice(2, 10);
  function tone(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) % 8; }
  function who(p) { return p.name || (/^guest:/.test(p.actor) ? "Guest " + p.actor.slice(6, 10) : p.actor); }
  g.presence.subscribe(function (peers) {
    var others = (peers || []).filter(function (p) { return !(p.state && p.state.client === me); });
    peersEl.textContent = "";
    others.slice(0, 4).forEach(function (p) {
      var el = document.createElement("span");
      el.className = "pill tc" + tone(p.actor || p.id);
      el.textContent = who(p);
      el.title = who(p) + " (" + p.role + ")";
      peersEl.appendChild(el);
    });
    if (others.length > 4) {
      var more = document.createElement("span");
      more.className = "pill more";
      more.textContent = "+" + (others.length - 4);
      peersEl.appendChild(more);
    }
  });
  g.presence.set({ client: me, view: "doc" });

  g.text.subscribe(onText);
  showStatus();
})();
`;

/** The live editor page for an item without index.html, opened with a link or capability that can write. */
export function renderDocEditorPage(meta: Pick<PublicItemMeta, "title" | "files">, body: string): string {
  const title = escapeHtml(meta.title || "Untitled");
  const files = meta.files.length
    ? `<footer class="files"><details><summary>Files <span class="n">${meta.files.length}</span></summary><ul>${meta.files.map(fileItem).join("")}</ul></details></footer>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${DOC_CSS}</style></head>
<body data-mode="write">
<header class="bar">
<h1 class="title">${title}</h1>
<div class="tools">
<div id="peers" class="peers" aria-label="Also here"></div>
<span class="conn"><span id="dot" class="dot connecting"></span><span id="status">Connecting</span></span>
<div class="seg" role="group" aria-label="View">
<button type="button" data-set-mode="write" aria-pressed="true">Write</button><button type="button" data-set-mode="split" aria-pressed="false" class="split-only">Split</button><button type="button" data-set-mode="preview" aria-pressed="false">Preview</button>
</div>
</div>
</header>
<div id="banner" class="banner" role="alert" hidden></div>
<main class="panes">
<textarea id="src" aria-label="Markdown" placeholder="Write Markdown…" spellcheck="true">${escapeHtml(body)}</textarea>
<article id="preview" class="doc" aria-label="Preview">${renderMarkdown(body)}</article>
</main>
${files}
<script src="/_sdk.js"></script>
<script>
${DOC_LIB_SOURCE}
${DOC_APP_SOURCE}
</script>
</body></html>`;
}

export function fileItem(f: FileEntry): string {
  const href = "./" + f.path.split("/").map(encodeURIComponent).join("/");
  return `<li><a href="${escapeHtml(href)}">${escapeHtml(f.path)}</a> <small>${formatBytes(f.size)}</small></li>`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// Tailwind zinc, as in the web UI (packages/web/src/styles.css).
const DOC_CSS = `
:root{color-scheme:light dark;--font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
--bg:light-dark(#fff,#18181b);--text:light-dark(#18181b,#fafafa);--muted:light-dark(#71717a,#a1a1aa);--faint:light-dark(#a1a1aa,#52525b);
--sunk:light-dark(#fafafa,#27272a);--hover:light-dark(#f4f4f5,rgba(255,255,255,.08));--border:light-dark(#e4e4e7,rgba(255,255,255,.1));
--accent:light-dark(#18181b,#fafafa);--selection:color-mix(in srgb,var(--accent) 18%,transparent)}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{display:flex;flex-direction:column;font:400 14px/1.6 var(--font);background:var(--bg);color:var(--text)}
::selection{background:var(--selection)}
button{font:inherit;color:inherit}
.bar{display:flex;align-items:center;gap:16px;height:52px;padding:0 20px;border-bottom:1px solid var(--border);flex:none}
.title{flex:1;min-width:0;margin:0;font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tools{display:flex;align-items:center;gap:14px}
.peers{display:flex;gap:4px}
.pill{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:11px;font-size:12px;font-weight:600;background:var(--c,var(--hover));color:var(--bg);white-space:nowrap;max-width:9rem;overflow:hidden;text-overflow:ellipsis}
.pill.more{--c:var(--hover);color:var(--muted)}
.tc0{--c:light-dark(#27272a,#e4e4e7)}.tc1{--c:light-dark(#3f3f46,#d4d4d8)}.tc2{--c:light-dark(#52525b,#a1a1aa)}.tc3{--c:light-dark(#71717a,#d4d4d8)}
.tc4{--c:light-dark(#18181b,#fafafa)}.tc5{--c:light-dark(#3f3f46,#e4e4e7)}.tc6{--c:light-dark(#52525b,#d4d4d8)}.tc7{--c:light-dark(#27272a,#a1a1aa)}
.conn{display:inline-flex;align-items:center;gap:6px;color:var(--muted);font-size:13px;white-space:nowrap}
.dot{width:8px;height:8px;border-radius:50%;background:var(--faint);flex:none}
.dot.connected{background:var(--accent)}
.dot.connecting,.dot.reconnecting{animation:pulse 1.2s infinite ease-in-out}
.dot.revoked,.dot.gone{background:transparent;box-shadow:inset 0 0 0 1.5px var(--muted)}
@keyframes pulse{50%{opacity:.3}}
.seg{display:flex;padding:2px;border-radius:5px;background:var(--hover)}
.seg button{border:0;background:transparent;padding:3px 10px;border-radius:3px;color:var(--muted);cursor:pointer}
.seg button:hover{color:var(--text)}
.seg button[aria-pressed=true]{background:var(--bg);color:var(--text);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.banner{padding:10px 20px;background:var(--sunk);border-bottom:1px solid var(--border);color:var(--text);font-weight:600}
.panes{flex:1;min-height:0;display:flex}
#src{flex:1;min-width:0;margin:0;border:0;outline:0;resize:none;background:var(--bg);color:var(--text);caret-color:var(--accent);
font:14px/1.7 var(--mono);tab-size:4;padding:28px max(24px,calc((100% - 80ch)/2))}
#src[readonly]{color:var(--muted)}
#src::placeholder{color:var(--faint)}
.doc{flex:1;min-width:0;overflow:auto;padding:28px max(24px,calc((100% - 72ch)/2));font-size:16px;line-height:1.7}
body[data-mode=write] .doc,body[data-mode=preview] #src{display:none}
body[data-mode=split] #src{border-right:1px solid var(--border);padding:28px 32px}
body[data-mode=split] .doc{padding:28px 32px;background:var(--sunk)}
@media (max-width:999px){.split-only{display:none}}
@media (max-width:600px){.bar{padding:0 12px;gap:10px}.conn #status{display:none}.peers{display:none}}
.doc>:first-child{margin-top:0}
.doc h1,.doc h2,.doc h3{line-height:1.3;margin:1.6em 0 .6em}.doc h1{font-size:1.75em}.doc h2{font-size:1.35em}.doc h3{font-size:1.1em}
.doc a{color:var(--text);text-underline-offset:2px}
.doc pre{overflow:auto;padding:12px 14px;background:var(--hover);border-radius:4px}
.doc code{font:.88em var(--mono)}.doc :not(pre)>code{padding:1px 4px;background:var(--hover);border-radius:3px}
.doc img{max-width:100%}.doc hr{border:0;border-top:1px solid var(--border);margin:2em 0}
.doc blockquote{margin:0;padding-left:1em;border-left:3px solid var(--border);color:var(--muted)}
.files{flex:none;border-top:1px solid var(--border);padding:0 20px;font-size:13px}
.files summary{cursor:pointer;padding:10px 0;color:var(--muted);font-weight:600}.files summary:hover{color:var(--text)}
.files .n{font-weight:400;color:var(--faint)}
.files ul{margin:0 0 12px;padding:0;list-style:none;max-height:30vh;overflow:auto}
.files li{padding:3px 0}.files a{color:var(--text)}.files small{color:var(--muted);margin-left:6px}
`;
