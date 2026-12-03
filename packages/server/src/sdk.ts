// /_sdk.js (PLAN §4.4): plain JS that artifact pages load with
// <script src="/_sdk.js"></script> (or as a module). It exposes `window.toilet`:
//
//   toilet.root                  "/c/<cap>" or "/s/<token>" (first two path segments)
//   toilet.url(name)             absolute http(s) URL under the root, e.g. toilet.url("_data")
//   toilet.wsUrl(name)           absolute ws(s) URL, e.g. toilet.wsUrl("_yjs")
//   toilet.role                  "owner" | "edit" | "view" once connected, else null
//   toilet.data.get(ptr?)        -> Promise<value> (HTTP)
//   toilet.data.set(ptr, v, ifRev?) / merge(ptr, v) / del(ptr) / push(ptr, v)
//                                -> Promise<ack> over _ws
//   toilet.data.subscribe(fn)    fn(data, { dataRev, op? }) now and on every change; returns unsubscribe
//   toilet.text.get()            -> Promise<string> (HTTP)
//   toilet.text.patch(old, new)  -> Promise<ack> over _ws
//   toilet.text.subscribe(fn)    fn(text, { textRev }) ; returns unsubscribe
//   toilet.presence.set(state)   shared with peers, re-sent after reconnects
//   toilet.presence.subscribe(fn) fn(peers) ; returns unsubscribe
//   toilet.on("status", fn)      "connecting" | "open" | "closed"
//
// One `_ws` socket is opened lazily on first use and reconnects with backoff
// (not after 4003 revoked, 4004 gone, or 1001 deleted). It also installs an
// in-memory localStorage/sessionStorage when touching the real ones throws, as
// it does in the opaque origin of the artifact sandbox.

export const SDK_SOURCE = `/* Toilet Store SDK */
(function () {
  "use strict";
  var w = window;
  ["localStorage", "sessionStorage"].forEach(function (name) {
    try { w[name].getItem("_"); } catch (e) {
      var m = new Map();
      var s = {
        getItem: function (k) { k = String(k); return m.has(k) ? m.get(k) : null; },
        setItem: function (k, v) { m.set(String(k), String(v)); },
        removeItem: function (k) { m.delete(String(k)); },
        clear: function () { m.clear(); },
        key: function (i) { return Array.from(m.keys())[i] ?? null; }
      };
      Object.defineProperty(s, "length", { get: function () { return m.size; } });
      try { Object.defineProperty(w, name, { value: s, configurable: true }); } catch (e2) {}
    }
  });
  if (w.toilet) return;

  var match = /^\\/([cs])\\/([^/]+)/.exec(location.pathname);
  var root = match ? "/" + match[1] + "/" + match[2] : null;
  var base = location.protocol + "//" + location.host;
  function url(name) { return base + root + "/" + (name || ""); }
  function wsUrl(name) { return (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + root + "/" + name; }
  function ptr(p) { return p ? (p.charAt(0) === "/" ? p : "/" + p) : ""; }
  function unesc(t) { return t.replace(/~1/g, "/").replace(/~0/g, "~"); }
  function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

  function listeners() {
    var fns = new Set();
    return {
      add: function (fn) { fns.add(fn); return function () { fns.delete(fn); }; },
      emit: function () { var a = arguments; fns.forEach(function (fn) { try { fn.apply(null, a); } catch (e) { console.error(e); } }); },
      size: function () { return fns.size; }
    };
  }
  var onData = listeners(), onText = listeners(), onPeers = listeners(), onStatus = listeners();
  var state = { data: undefined, dataRev: 0, text: undefined, textRev: 0, peers: [], role: null };

  // Keys come from other peers: read only own properties and define "__proto__"
  // as a plain property, so a guest's op can't reach Object.prototype.
  var own = Object.prototype.hasOwnProperty;
  function get(o, k) { return own.call(o, k) ? o[k] : undefined; }
  function put(o, k, v) { Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true }); }
  function merge(t, p) {
    if (!isObj(p)) return p;
    if (!isObj(t)) t = {};
    Object.keys(p).forEach(function (k) { if (p[k] === null) delete t[k]; else put(t, k, merge(get(t, k), p[k])); });
    return t;
  }
  function apply(doc, m) {
    var toks = m.path === "" ? [] : m.path.slice(1).split("/").map(unesc);
    if (!toks.length) {
      if (m.op === "set") return m.value;
      if (m.op === "merge") return merge(doc, m.value);
      if (m.op === "push") { doc.push(m.value); return doc; }
      return null;
    }
    if (!isObj(doc) && !Array.isArray(doc)) doc = {};
    var cur = doc;
    for (var i = 0; i < toks.length - 1; i++) {
      var k = Array.isArray(cur) && toks[i] === "-" ? cur.length : toks[i];
      var next = get(cur, k);
      if (next === null || typeof next !== "object") put(cur, k, next = {});
      cur = next;
    }
    var last = toks[toks.length - 1];
    if (Array.isArray(cur) && last === "-") last = cur.length;
    var v = get(cur, last);
    if (m.op === "set") put(cur, last, m.value);
    else if (m.op === "merge") put(cur, last, merge(v, m.value));
    else if (m.op === "push") { if (!Array.isArray(v)) put(cur, last, v = []); v.push(m.value); }
    else if (Array.isArray(cur)) cur.splice(Number(last), 1);
    else if (own.call(cur, last)) delete cur[last];
    return doc;
  }
  function applyDelta(text, delta) {
    var out = "", i = 0;
    delta.forEach(function (d) {
      if (d.retain) { out += text.slice(i, i + d.retain); i += d.retain; }
      else if (d.insert) out += d.insert;
      else if (d.delete) i += d.delete;
    });
    return out + text.slice(i);
  }

  var ws = null, seq = 0, pending = new Map(), queue = [], backoff = 500, stopped = false, presence = null;
  function status(s) { onStatus.emit(s); }
  function connect() {
    if (ws || stopped || !root) return;
    status("connecting");
    ws = new WebSocket(wsUrl("_ws") + "?subscribe=data,text,presence");
    ws.onopen = function () {
      backoff = 500;
      status("open");
      if (presence) ws.send(JSON.stringify({ type: "presence", state: presence }));
      var q = queue; queue = [];
      q.forEach(function (f) { ws.send(f); });
    };
    ws.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === "hello") {
        state.role = api.role = m.role; state.dataRev = m.dataRev; state.textRev = m.textRev; state.peers = m.peers || [];
        if (m.tooLarge && m.tooLarge.data) getJSON("_data").then(function (d) { state.data = d; onData.emit(d, { dataRev: state.dataRev }); });
        else { state.data = m.data; onData.emit(state.data, { dataRev: m.dataRev }); }
        if (m.tooLarge && m.tooLarge.text) api.text.get().then(function (t) { state.text = t; onText.emit(t, { textRev: state.textRev }); });
        else { state.text = m.text == null ? "" : m.text; onText.emit(state.text, { textRev: m.textRev }); }
        onPeers.emit(state.peers);
      } else if (m.type === "op") {
        state.data = apply(state.data, m); state.dataRev = m.dataRev;
        onData.emit(state.data, { dataRev: m.dataRev, op: m });
      } else if (m.type === "text_delta") {
        state.text = applyDelta(state.text || "", m.delta); state.textRev = m.textRev;
        onText.emit(state.text, { textRev: m.textRev, actor: m.actor });
      } else if (m.type === "presence") {
        state.peers = m.peers; onPeers.emit(m.peers);
      } else if ((m.type === "ack" || m.type === "error") && m.id && pending.has(m.id)) {
        var p = pending.get(m.id); pending.delete(m.id);
        if (m.type === "ack") p.resolve(m);
        else { var e = new Error(m.message); e.code = m.code; p.reject(e); }
      }
    };
    ws.onclose = function (ev) {
      ws = null;
      status("closed");
      pending.forEach(function (p) { var e = new Error("connection closed"); e.code = "disconnected"; p.reject(e); });
      pending.clear();
      if (ev.code === 4003 || ev.code === 4004 || ev.code === 1001) { stopped = true; return; }
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 10000);
    };
  }
  function send(msg) {
    connect();
    if (!msg.id) { var f0 = JSON.stringify(msg); ws && ws.readyState === 1 ? ws.send(f0) : queue.push(f0); return Promise.resolve(); }
    return new Promise(function (resolve, reject) {
      pending.set(msg.id, { resolve: resolve, reject: reject });
      var f = JSON.stringify(msg);
      if (ws && ws.readyState === 1) ws.send(f); else queue.push(f);
    });
  }
  function op(name, p, value, ifRev) {
    var m = { type: "op", id: "c" + ++seq, op: name, path: ptr(p) };
    if (name !== "del") m.value = value;
    if (ifRev != null) m.ifRev = ifRev;
    return send(m);
  }
  function check(r) {
    if (r.ok) return r;
    return r.json().catch(function () { return {}; }).then(function (b) {
      var e = new Error((b.error && b.error.message) || r.statusText); e.code = b.error && b.error.code; e.status = r.status; throw e;
    });
  }
  function getJSON(path) { return fetch(url(path)).then(check).then(function (r) { return r.json(); }); }
  function sub(set, fn, now) { connect(); var off = set.add(fn); if (now) now(); return off; }

  var api = {
    root: root, url: url, wsUrl: wsUrl, role: null,
    data: {
      get: function (p) { return getJSON("_data" + ptr(p)); },
      set: function (p, v, ifRev) { return op("set", p, v, ifRev); },
      merge: function (p, v) { return op("merge", p, v); },
      del: function (p) { return op("del", p); },
      push: function (p, v) { return op("push", p, v); },
      subscribe: function (fn) { return sub(onData, fn, function () { if (state.data !== undefined) fn(state.data, { dataRev: state.dataRev }); }); }
    },
    text: {
      get: function () { return fetch(url("_text")).then(check).then(function (r) { return r.text(); }); },
      patch: function (o, n) { return send({ type: "text_patch", id: "c" + ++seq, oldText: o, newText: n }); },
      subscribe: function (fn) { return sub(onText, fn, function () { if (state.text !== undefined) fn(state.text, { textRev: state.textRev }); }); }
    },
    presence: {
      set: function (s) { presence = s; return send({ type: "presence", state: s }); },
      subscribe: function (fn) { return sub(onPeers, fn, function () { fn(state.peers); }); }
    },
    on: function (ev, fn) { return ev === "status" ? onStatus.add(fn) : function () {}; }
  };
  w.toilet = api;
})();
`;

/** The /_sdk.js response. Cached for a day, revalidated in the background for a week. */
export function sdkResponse(method: string): Response {
  return new Response(method.toUpperCase() === "HEAD" ? null : SDK_SOURCE, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
