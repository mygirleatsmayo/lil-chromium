import { spawn, execFile, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RIG_DIR = path.dirname(new URL(import.meta.url).pathname);
export const REPO_ROOT = "/Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-4d5a7273-0b37746805021978";
export const PERF_APP = "/Applications/Lil Chromium Perf.app";
export const PERF_BUNDLE = "com.lilchromium.perf";
export const PERF_STATE = path.join(os.homedir(), ".lilchromium-perf");
export const PERF_EXT = path.join(PERF_STATE, "extension");
export const CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function stats(nums) {
  if (!nums.length) return { n: 0, median: NaN, mean: NaN, min: NaN, max: NaN, p90: NaN, iqr: NaN };
  const s = [...nums].sort((a, b) => a - b);
  const q = (p) => {
    const idx = (s.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return s[lo] + (s[hi] - s[lo]) * (idx - lo);
  };
  return {
    n: s.length,
    median: q(0.5),
    mean: s.reduce((a, b) => a + b, 0) / s.length,
    min: s[0],
    max: s[s.length - 1],
    p90: q(0.9),
    iqr: q(0.75) - q(0.25),
  };
}

export function fmtStats(st, unit = "ms", dec = 1) {
  if (!st.n) return "n=0";
  return `${st.median.toFixed(dec)}${unit} (n=${st.n}, min–max ${st.min.toFixed(dec)}–${st.max.toFixed(dec)}, p90 ${st.p90.toFixed(dec)}, IQR ${st.iqr.toFixed(dec)})`;
}

export const cua = (tool, args = {}) =>
  new Promise((ok, no) =>
    execFile("cua-driver", ["call", tool, JSON.stringify(args)], { maxBuffer: 1 << 28 }, (e, out, err) =>
      e ? no(new Error(err || out)) : ok(out)
    )
  );

export class Probe {
  constructor() {
    this.p = spawn(path.join(RIG_DIR, "bin/perf-probe"), [], { stdio: ["pipe", "pipe", "inherit"] });
    this.w = [];
    createInterface({ input: this.p.stdout }).on("line", (l) => {
      const fn = this.w.shift();
      if (fn) fn(JSON.parse(l));
    });
  }
  call(o) {
    return new Promise((r) => {
      this.w.push(r);
      this.p.stdin.write(JSON.stringify(o) + "\n");
    });
  }
  snap(opts = {}) { return this.call({ c: "snap", ...opts }); }
  now() { return this.call({ c: "now" }); }
  idle() { return this.call({ c: "idle" }); }
  rusage(pids) { return this.call({ c: "rusage", pids }); }
  kill() { try { this.p.kill(); } catch {} }
}

/**
 * Guard against owner returning to the Mac. Tracks timestamp of our last
 * synthetic input; if HIDIdleTime is unexpectedly small (< 1.0s) when we did
 * NOT send input in the last 3s, abort screen driving cleanly.
 */
export class ScreenGuard {
  constructor(probe) {
    this.probe = probe;
    this.lastOwnInputMs = Date.now();
  }
  markOwnInput() { this.lastOwnInputMs = Date.now(); }
  async assertOwnerAway() {
    // The owner asked for the run to finish even when they use the Mac, so wait
    // for a quiet moment instead of aborting. Frontmost checks still apply.
    for (let waited = 0; ; waited += 250) {
      const { idleSec } = await this.probe.idle();
      const sinceOwnSec = (Date.now() - this.lastOwnInputMs) / 1000;
      if (sinceOwnSec <= 3.5 || idleSec >= 1.5) return;
      if (waited >= 120_000) throw new Error("No quiet moment in 2 minutes");
      await sleep(250);
    }
  }
}

export class Stub {
  static async start(name, ...rects) {
    const s = new Stub();
    s.p = spawn(path.join(RIG_DIR, "bin/stub"), [name, ...rects], { stdio: ["ignore", "pipe", "inherit"] });
    s.log = [];
    s.pid = s.p.pid;
    await new Promise((r) =>
      createInterface({ input: s.p.stdout }).on("line", (l) => {
        const parts = l.split(" ");
        const t = +parts[0], epoch = +parts[1], rest = parts.slice(2).join(" ");
        s.log.push({ t, epoch, msg: rest });
        if (parts[2] === "ready") {
          s.wins = parts[3].split(",").map(Number);
          r();
        }
      })
    );
    return s;
  }
  kill() { try { this.p.kill(); } catch {} }
}

export class Chrome {
  static async start({ bin = CHROME_BIN, profile, ext = PERF_EXT, args = [] }) {
    const c = new Chrome();
    c.id = 0;
    c.pend = new Map();
    c.on = [];
    c.profile = profile;
    fs.mkdirSync(profile, { recursive: true });
    if (ext) {
      const extId = fs.readFileSync(path.join(RIG_DIR, "perf-ext-id.txt"), "utf8").trim();
      const nmhDir = path.join(profile, "NativeMessagingHosts");
      fs.mkdirSync(nmhDir, { recursive: true });
      fs.writeFileSync(
        path.join(nmhDir, "com.lilchromium.relay.perf.json"),
        JSON.stringify(
          {
            name: "com.lilchromium.relay.perf",
            description: "lil-chromium perf relay",
            path: path.join(PERF_APP, "Contents/MacOS/lilchromium-host"),
            type: "stdio",
            allowed_origins: [`chrome-extension://${extId}/`],
          },
          null,
          2
        )
      );
    }
    c.p = spawn(
      bin,
      [
        `--user-data-dir=${profile}`,
        "--remote-debugging-pipe",
        "--enable-unsafe-extension-debugging",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-search-engine-choice-screen",
        "--hide-crash-restore-bubble",
        "--use-mock-keychain",
        ...args,
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
    );
    c.pid = c.p.pid;
    let buf = "";
    c.p.stdio[4].on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\0")) >= 0) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (m.id) {
          const h = c.pend.get(m.id);
          c.pend.delete(m.id);
          if (h) m.error ? h.no(new Error(JSON.stringify(m.error))) : h.ok(m.result);
        } else {
          c.on.forEach((f) => f(m));
        }
      }
    });
    await c.send("Browser.getVersion");
    if (ext) {
      await c.send("Extensions.loadUnpacked", { path: ext });
      await sleep(500);
      c.extId = (await c.send("Extensions.loadUnpacked", { path: ext })).id;
      await sleep(500);
      await c.attachSW();
    }
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((ok, no) => {
      this.pend.set(id, { ok, no });
      this.p.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }
  async attachSW() {
    for (let i = 0; i < 60; i++) {
      const t = (await this.send("Target.getTargets", { filter: [{}] })).targetInfos.find(
        (t) => t.type === "service_worker" && t.url.includes(this.extId)
      );
      if (t) {
        this.sw = (await this.send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
        return;
      }
      await sleep(100);
    }
    throw new Error("no service worker for " + this.extId);
  }
  async ev(expr) {
    const r = await this.send("Runtime.evaluate", { expression: `(async()=>(${expr}))()`, awaitPromise: true, returnByValue: true }, this.sw);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async close() {
    try { await this.send("Browser.close"); } catch {}
    await sleep(300);
    try { this.p.kill("SIGKILL"); } catch {}
  }
}

export function launchPerfApp() {
  // Kill any stale perf app first
  try { execFileSync("pkill", ["-f", `${PERF_APP}/Contents/MacOS/LilChromiumApp`]); } catch {}
  const p = spawn(path.join(PERF_APP, "Contents/MacOS/LilChromiumApp"), [], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });
  return p;
}

/** Collect entire process tree rooted at `rootPid` with role classification and rusage. */
export async function measureChromeTree(probe, rootPid) {
  const psOut = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  const rows = psOut.trim().split("\n").map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    return m ? { pid: +m[1], ppid: +m[2], cmd: m[3] } : null;
  }).filter(Boolean);

  const byParent = new Map();
  for (const r of rows) {
    if (!byParent.has(r.ppid)) byParent.set(r.ppid, []);
    byParent.get(r.ppid).push(r);
  }
  const tree = [];
  const queue = [rootPid];
  const seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const r = rows.find((x) => x.pid === pid);
    if (r) tree.push(r);
    for (const ch of byParent.get(pid) || []) queue.push(ch.pid);
  }

  const { stats: rusages } = await probe.rusage(tree.map((x) => x.pid));
  const byPid = new Map(rusages.map((s) => [s.pid, s]));

  const classified = tree.map((r) => {
    let role = "other";
    if (r.pid === rootPid) role = "browser";
    else if (r.cmd.includes("lilchromium-host")) role = "host";
    else if (r.cmd.includes("--type=gpu-process")) role = "gpu";
    else if (r.cmd.includes("--type=renderer") && r.cmd.includes("--extension-process")) role = "ext-renderer";
    else if (r.cmd.includes("--type=renderer")) role = "renderer";
    else if (r.cmd.includes("--type=utility")) role = "utility";
    return { ...r, role, ru: byPid.get(r.pid) || null };
  });

  const sumRole = (role) => {
    const list = classified.filter((x) => x.role === role && x.ru);
    return {
      count: list.length,
      physMB: list.reduce((a, b) => a + b.ru.phys, 0) / (1024 * 1024),
      maxPhysMB: list.reduce((a, b) => a + b.ru.maxPhys, 0) / (1024 * 1024),
      diskWriteKB: list.reduce((a, b) => a + b.ru.diskWrite, 0) / 1024,
      pids: list.map((x) => x.pid),
    };
  };

  return {
    browser: sumRole("browser"),
    gpu: sumRole("gpu"),
    extRenderer: sumRole("ext-renderer"),
    renderer: sumRole("renderer"),
    utility: sumRole("utility"),
    host: sumRole("host"),
    totalPhysMB: classified.filter((x) => x.ru).reduce((a, b) => a + b.ru.phys, 0) / (1024 * 1024),
    processes: classified.map((x) => ({ pid: x.pid, role: x.role, physMB: x.ru ? +(x.ru.phys / 1048576).toFixed(2) : 0 })),
  };
}

export function footprintMB(pid) {
  const out = execFileSync("footprint", ["-p", String(pid), "--swapped"], { encoding: "utf8" });
  const cur = out.match(/phys_footprint:\s+([\d.]+)\s*(MB|KB|GB|B)/i);
  const peak = out.match(/phys_footprint_peak:\s+([\d.]+)\s*(MB|KB|GB|B)/i);
  const toMB = (m) => {
    if (!m) return NaN;
    const v = parseFloat(m[1]);
    const u = m[2].toUpperCase();
    return u === "GB" ? v * 1024 : u === "MB" ? v : u === "KB" ? v / 1024 : v / 1048576;
  };
  return { physMB: toMB(cur), peakMB: toMB(peak), raw: out };
}
