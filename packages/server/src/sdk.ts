// /_sdk.js (PLAN §4.4): plain JS that artifact pages load with
// <script src="/_sdk.js"></script> (or as a module). It exposes `window.toilet`:
//
//   toilet.root                  "/c/<cap>" or "/s/<token>" (first two path segments)
//   toilet.url(name)             absolute http(s) URL under the root, e.g. toilet.url("_data")
//   toilet.wsUrl(name)           absolute ws(s) URL, e.g. toilet.wsUrl("_yjs")
//   toilet.role                  "owner" | "edit" | "view" once connected, else null
//   toilet.data.get(ptr?)        -> Promise<value> (HTTP)
//   toilet.data.set(ptr, v, ifRev?) / merge(ptr, v, ifRev?) / del(ptr, ifRev?) / push(ptr, v, ifRev?)
//                                -> Promise<ack> over _ws; ifRev makes the write conditional on dataRev
//   toilet.data.subscribe(fn)    fn(data, { dataRev, op? }) now and on every change; returns unsubscribe
//   toilet.text.get()            -> Promise<string> (HTTP)
//   toilet.text.patch(old, new)  -> Promise<ack> over _ws
//   toilet.text.subscribe(fn)    fn(text, { textRev }) ; returns unsubscribe
//   toilet.presence.set(state)   shared with peers, re-sent after reconnects
//   toilet.presence.subscribe(fn) fn(peers) ; returns unsubscribe
//   toilet.status                the connection's status (below), null before first use
//   toilet.on("status", fn)      fn(status) on each change; returns unsubscribe. Statuses:
//                                  "connecting"    first connect
//                                  "connected"     hello received; writes flow
//                                  "reconnecting"  the socket dropped; retrying with backoff
//                                  "revoked"       final (4003): access was revoked
//                                  "gone"          final (4004, 1001): the item was deleted
//
// A write settles exactly once. It resolves with the server's ack once
// committed, or rejects with an Error whose `code` is the server's error code,
// "disconnected" if the socket closed before the ack (the write may or may not
// have committed; it is never re-sent), or "revoked"/"gone" once the
// connection is final (then every later write rejects at once).
//
// One `_ws` socket is opened lazily on first use and reconnects with backoff
// (not after 4003 revoked, 4004 gone, or 1001 deleted). When hello says data or
// text is too large to inline, the SDK fetches it over HTTP and holds incoming
// changes until it arrives, then applies those newer than the fetched revision.
// It also installs an in-memory localStorage/sessionStorage when touching the
// real ones throws, as it does in the opaque origin of the artifact sandbox.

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
      emit: function () { var a = arguments; fns.forEach(function (fn) { try { fn.apply(null, a); } catch (e) { console.error(e); } }); }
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

  // pending: id -> { resolve, reject, f }, f being the frame while it waits for
  // the socket to open. A close rejects and drops them all, sent or not.
  // wait: while a tooLarge hello's HTTP fetch runs, the ops/deltas that arrive.
  var ws = null, seq = 0, pending = new Map(), wait = {}, backoff = 500, stopped = root ? null : "gone", presence = null;
  function status(s) { if (api.status !== s) onStatus.emit(api.status = s); }
  function err(code) { var e = new Error("toilet: " + code); e.code = code; return e; }
  function got(k, v, rev) {
    state[k] = v; state[k + "Rev"] = rev;
    (k === "data" ? onData : onText).emit(v, k === "data" ? { dataRev: rev } : { textRev: rev });
  }
  function load(k, s) {
    wait[k] = [];
    fetch(url("_" + k)).then(check).then(function (r) {
      return (k === "data" ? r.json() : r.text()).then(function (v) {
        if (ws !== s) return; // reconnected since: its hello loads afresh
        var q = wait[k]; delete wait[k];
        got(k, v, Number((/\\d+/.exec(r.headers.get("ETag")) || [0])[0]));
        q.forEach(handle); // only those newer than the fetch apply
      });
    }).catch(function (e) { console.error(e); if (ws === s) s.close(); });
  }
  function handle(m) {
    var k = m.type === "op" ? "data" : "text";
    if (wait[k]) return wait[k].push(m);
    if (m[k + "Rev"] <= state[k + "Rev"]) return;
    state[k + "Rev"] = m[k + "Rev"];
    if (k === "data") { state.data = apply(state.data, m); onData.emit(state.data, { dataRev: m.dataRev, op: m }); }
    else { state.text = applyDelta(state.text || "", m.delta); onText.emit(state.text, { textRev: m.textRev, actor: m.actor }); }
  }
  function connect() {
    if (ws || stopped) return;
    if (!api.status) status("connecting");
    var s = ws = new WebSocket(wsUrl("_ws") + "?subscribe=data,text,presence");
    s.onopen = function () {
      backoff = 500;
      if (presence) s.send(JSON.stringify({ type: "presence", state: presence }));
      pending.forEach(function (p) { if (p.f) { s.send(p.f); p.f = null; } });
    };
    s.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === "hello") {
        var big = m.tooLarge || {};
        wait = {};
        state.role = api.role = m.role; state.peers = m.peers || [];
        status("connected");
        if (big.data) load("data", s); else got("data", m.data, m.dataRev);
        if (big.text) load("text", s); else got("text", m.text == null ? "" : m.text, m.textRev);
        onPeers.emit(state.peers);
      } else if (m.type === "op" || m.type === "text_delta") handle(m);
      else if (m.type === "presence") {
        state.peers = m.peers; onPeers.emit(m.peers);
      } else if ((m.type === "ack" || m.type === "error") && m.id && pending.has(m.id)) {
        var p = pending.get(m.id); pending.delete(m.id);
        if (m.type === "ack") p.resolve(m);
        else { var e = err(m.code); e.message = m.message; p.reject(e); }
      }
    };
    s.onclose = function (ev) {
      var c = ev.code;
      ws = null;
      stopped = c === 4003 ? "revoked" : c === 4004 || c === 1001 ? "gone" : null;
      pending.forEach(function (p) { p.reject(err(stopped || "disconnected")); });
      pending.clear();
      status(stopped || "reconnecting");
      if (stopped) return;
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 10000);
    };
  }
  function send(msg) {
    if (stopped) return msg.id ? Promise.reject(err(stopped)) : Promise.resolve();
    connect();
    var f = JSON.stringify(msg), open = ws && ws.readyState === 1;
    if (open) ws.send(f);
    // Presence has no id: it waits in \`presence\`, sent on open.
    return msg.id ? new Promise(function (resolve, reject) { pending.set(msg.id, { resolve: resolve, reject: reject, f: open ? null : f }); }) : Promise.resolve();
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
    root: root, url: url, wsUrl: wsUrl, role: null, status: null,
    data: {
      get: function (p) { return getJSON("_data" + ptr(p)); },
      set: function (p, v, ifRev) { return op("set", p, v, ifRev); },
      merge: function (p, v, ifRev) { return op("merge", p, v, ifRev); },
      del: function (p, ifRev) { return op("del", p, void 0, ifRev); },
      push: function (p, v, ifRev) { return op("push", p, v, ifRev); },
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
