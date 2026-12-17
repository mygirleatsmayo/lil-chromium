import http from "node:http";

/**
 * Start a lightweight local HTTP server serving:
 *  - /input?tag=... : auto-focused input page that reports focus/keydown/input via POST /ev
 *  - /rich?tag=...  : rich visual page for lil / Lil Nap screenshot & memory tests
 *  - /page/:id      : ordinary web page (~8 KB HTML + CSS + interactive form) for multi-tab tests
 *  - /ev            : collects timestamped events from pages
 */
export async function startServer() {
  const events = [];
  const waiters = [];

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/ev" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          const ev = JSON.parse(body);
          ev.serverTs = Date.now();
          events.push(ev);
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].pred(ev)) {
              const w = waiters.splice(i, 1)[0];
              w.resolve(ev);
            }
          }
        } catch {}
        res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
        res.end();
      });
      return;
    }

    if (u.pathname === "/input") {
      const tag = u.searchParams.get("tag") || "default";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<!doctype html>
<html><head><title>Lil Perf Input ${tag}</title>
<style>body{font-family:-apple-system,sans-serif;padding:40px;background:#1e1e2e;color:#cdd6f4}
input{font-size:24px;padding:12px;width:420px;background:#313244;color:#fff;border:2px solid #89b4fa;border-radius:8px}</style>
</head><body>
<h1>Lil Perf Input (${tag})</h1>
<input id="box" autofocus placeholder="type here">
<script>
const tag = ${JSON.stringify(tag)};
const post = (kind, extra = {}) => {
  const ts = performance.timeOrigin + performance.now();
  fetch("/ev", { method: "POST", body: JSON.stringify({ tag, kind, ts, hasFocus: document.hasFocus(), ...extra }), keepalive: true }).catch(() => {});
};
const box = document.getElementById("box");
box.focus();
post("load");
if (document.hasFocus()) post("focused-on-load");
window.addEventListener("focus", () => { box.focus(); post("win-focus"); });
box.addEventListener("focus", () => post("input-focus"));
box.addEventListener("keydown", (e) => post("keydown", { key: e.key, code: e.code }));
box.addEventListener("input", () => post("input", { value: box.value }));
requestAnimationFrame(() => post("raf"));
</script></body></html>`);
      return;
    }

    if (u.pathname === "/rich") {
      const tag = u.searchParams.get("tag") || "rich";
      const cards = Array.from({ length: 24 }, (_, i) =>
        `<div class="card"><h3>Card ${i + 1} — ${tag}</h3><p>Realistic page content with layout, typography, gradients, and structured DOM nodes for memory and screenshot testing.</p></div>`
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html><head><title>Rich Page ${tag}</title>
<style>
body{margin:0;font-family:-apple-system,sans-serif;background:linear-gradient(135deg,#0f172a,#1e293b,#312e81);color:#f8fafc;padding:24px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.card{background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.16);border-radius:12px;padding:16px}
h1{margin-top:0;font-size:28px}
</style></head><body>
<h1>Lil Perf Rich Page (${tag})</h1>
<div class="grid">${cards}</div>
</body></html>`);
      return;
    }

    // Default /page/*
    const id = u.pathname;
    const paras = Array.from({ length: 30 }, (_, i) =>
      `<p>Paragraph ${i + 1} on ${req.headers.host}${id}: synthetic web document used to measure ordinary browser tab memory and extension overhead without touching user browsing data.</p>`
    ).join("\n");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html><head><title>Tab ${req.headers.host}${id}</title>
<style>body{font-family:system-ui;max-width:760px;margin:24px auto;line-height:1.5;color:#222;background:#fafafa}</style>
</head><body><h1>${req.headers.host}${id}</h1>
<form><input type="text" value="default"><input type="checkbox"></form>
${paras}
</body></html>`);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    events,
    clearEvents() { events.length = 0; },
    waitFor(pred, timeoutMs = 5000) {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const entry = { pred, resolve: null };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error("waitFor event timeout"));
        }, timeoutMs);
        entry.resolve = (ev) => { clearTimeout(timer); resolve(ev); };
        waiters.push(entry);
      });
    },
    close() { return new Promise((r) => server.close(r)); },
  };
}
