// The desk UI — one self-contained page: no build step, no framework, no
// external assets. Served by the worker at GET /desk (format=html). The inline
// renderer is the single source of truth for the visual book; it re-renders on
// every poll, so the page and the `npm run desk` CLI always agree.

import type { DeskBook } from "./book";

const SHELL = String.raw`
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Gate Ledger</title>
<style>
  :root { --bg:#0b0f17; --panel:#131a26; --line:#232c3d; --text:#e5e7eb; --muted:#94a3b8;
          --green:#34d399; --amber:#fbbf24; --red:#f87171; --accent:#60a5fa; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--bg); color:var(--text); font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; padding:32px 20px; }
  .wrap { max-width:880px; margin:0 auto; }
  header { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:4px; }
  h1 { font-size:20px; letter-spacing:.2px; font-weight:700; }
  h1 .glyph { color:var(--accent); }
  .instance { color:var(--muted); font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
  .meta { color:var(--muted); font-size:12px; margin-bottom:18px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  .live { display:inline-flex; align-items:center; gap:8px; color:var(--muted); font-size:12px; margin-left:auto; }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--green); animation:pulse 1.6s infinite; }
  .dot.paused { background:var(--muted); animation:none; }
  @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:.35; } }
  .banner { background:rgba(248,113,113,.12); border:1px solid rgba(248,113,113,.4); color:var(--red);
            padding:10px 14px; border-radius:8px; margin-bottom:16px; font-weight:600; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(300px,1fr)); gap:14px; }
  .key { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:16px; }
  .key-head { display:flex; justify-content:space-between; align-items:baseline; gap:8px; margin-bottom:10px; }
  .key-name { font-weight:650; }
  .key-id { color:var(--muted); font-family:ui-monospace,Menlo,monospace; font-size:11px; margin-left:6px; }
  .key-spend { font-size:13px; color:var(--muted); white-space:nowrap; }
  .key-spend b { color:var(--text); }
  .pct { margin-left:6px; color:var(--text); font-weight:700; }
  .bar { height:6px; background:#1c2534; border-radius:4px; overflow:hidden; margin:6px 0 10px; }
  .bar-fill { height:100%; border-radius:4px; transition:width .4s ease; }
  .key-foot { display:flex; flex-wrap:wrap; gap:6px; }
  .key-meta { color:var(--muted); font-size:11px; margin-top:10px; font-family:ui-monospace,Menlo,monospace; }
  .chip { font-size:11px; padding:2px 8px; border-radius:99px; border:1px solid; white-space:nowrap; }
  .chip.ok { color:var(--green); border-color:rgba(52,211,153,.4); }
  .chip.warn { color:var(--amber); border-color:rgba(251,191,36,.45); }
  .chip.exceed { color:#fff; background:var(--red); border-color:var(--red); }
  .chip.blocked { color:var(--red); border-color:rgba(248,113,113,.45); }
  .chip.muted { color:var(--muted); border-color:var(--line); }
  .chip.violation { color:var(--red); border-color:var(--red); font-weight:700; }
  .totals { margin-top:18px; color:var(--muted); font-size:13px; }
  .totals b { color:var(--text); }
  .empty { color:var(--muted); background:var(--panel); border:1px dashed var(--line); border-radius:12px; padding:28px; text-align:center; }
  button { background:#1c2534; color:var(--text); border:1px solid var(--line); border-radius:8px; padding:5px 12px; font-size:12px; cursor:pointer; }
  button:hover { border-color:var(--accent); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1><span class="glyph">&#129524;</span> Gate Ledger <span class="instance" id="instance"></span></h1>
    <span class="live">
      <span class="dot" id="dot"></span>
      <label><input type="checkbox" id="auto" checked/> auto 15s</label>
      <button id="refresh" type="button">refresh</button>
    </span>
  </header>
  <div class="meta" id="meta"></div>
  <main id="book"><div class="empty">loading&#8230;</div></main>
</div>
<script>
  window.__BOOK__ = __BOOK_JSON__;
</script>
<script>
  (function () {
    "use strict";
    var bookEl = document.getElementById("book");
    var metaEl = document.getElementById("meta");
    var dot = document.getElementById("dot");
    var timer = null;

    function esc(s) {
      return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "": "&quot;", "'": "&#39;" }[c];
      });
    }
    function usd(n) {
      if (n === null || n === undefined) return "—";
      return "$" + Number(n).toFixed(4);
    }
    function chip(cls, text) { return '<span class="chip ' + cls + '">' + text + "</span>"; }
    function keyChips(k) {
      var out = "";
      if (k.flags.warn) out += chip("warn", "&#9888; 80% warn");
      if (k.flags.budgetExceeded) out += chip("exceed", "&#10005; budget_exceeded");
      if (k.blocked) out += chip("blocked", "&#9935; blocked");
      if (k.flags.dormant) out += chip("muted", "zzz dormant");
      if (k.violation) out += chip("violation", "&#128680; violation");
      return out || chip("ok", "&#10003; clear");
    }
    function over(k) {
      return k.flags.budgetExceeded || (k.maxBudget !== null && k.spendUsd >= k.maxBudget);
    }
    function keyRow(k) {
      var pct = k.pctOfBudget == null ? 0 : k.pctOfBudget;
      var color = over(k) ? "var(--red)" : k.flags.warn ? "var(--amber)" : "var(--green)";
      return '<div class="key">'
        + '<div class="key-head"><span class="key-name">' + esc(k.name || k.keyId.slice(0, 12))
        + '<span class="key-id">' + esc(k.keyId.slice(0, 10)) + '&#8230;</span></span>'
        + '<span class="key-spend"><b>' + usd(k.spendUsd) + "</b> / "
        + (k.maxBudget === null ? "no budget" : usd(k.maxBudget))
        + (k.pctOfBudget === null ? "" : ' <span class="pct">' + k.pctOfBudget.toFixed(1) + "%</span>")
        + "</span></div>"
        + '<div class="bar"><div class="bar-fill" style="width:' + Math.min(100, pct).toFixed(1) + "%;background:" + color + '"></div></div>'
        + '<div class="key-foot">' + keyChips(k)
        + (k.violation ? chip("violation", "&#128680; " + esc(k.violation)) : "")
        + "</div>"
        + '<div class="key-meta">' + (k.blocked ? "blocked" : "active") + " · resets " + (k.budgetResetsAt ? esc(k.budgetResetsAt) : "never") + "</div>"
        + "</div>";
    }
    function render(b) {
      if (!b || !b.instanceId) return;
      document.getElementById("instance").textContent = b.instanceId;
      metaEl.textContent = "adopted " + (b.adoptedAt || "—") + " · sweeps " + b.sweepCount
        + " · cursor " + (b.cursors && b.cursors.spendLogs ? b.cursors.spendLogs : "none");
      if (!b.keys.length) {
        bookEl.innerHTML = '<div class="empty">no keys filed yet &#8212; POST /adopt first, then wait for a sweep</div>';
        return;
      }
      var violations = b.keys.filter(function (k) { return k.violation; });
      var banner = violations.length
        ? '<div class="banner">&#128680; ' + violations.length + " blocked-key violation: "
          + violations.map(function (k) { return esc(k.name) + " served traffic after the grace window"; }).join("; ") + "</div>"
        : "";
        var body = banner + '<div class="grid">' + b.keys.map(keyRow).join("") + "</div>"
        + '<div class="totals">total spend <b>' + usd(b.totals.spendUsd) + "</b> · keys " + b.totals.keys
        + " · flagged " + b.totals.flagged + " · violations " + b.totals.violations + "</div>";
      bookEl.innerHTML = body;
    }
    async function refresh() {
      try {
        dot.classList.remove("paused");
        var r = await fetch(location.pathname + location.search, { headers: { Accept: "application/json" } });
        if (r.ok) render(await r.json());
      } catch (e) {
        dot.classList.add("paused");
      }
    }
    function arm() {
      if (timer) clearInterval(timer);
      if (document.getElementById("auto").checked) timer = setInterval(refresh, 15000);
    }
    document.getElementById("refresh").addEventListener("click", refresh);
    document.getElementById("auto").addEventListener("change", arm);
    render(window.__BOOK__);
    arm();
  })();
</script>
</body>
</html>
`;

export function deskPage(book: DeskBook): string {
  const json = JSON.stringify(book).replace(/</g, "\\u003c");
  return SHELL.replace("__BOOK_JSON__", json);
}
