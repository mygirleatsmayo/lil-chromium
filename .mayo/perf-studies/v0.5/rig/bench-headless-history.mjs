#!/usr/bin/env node
/**
 * Completely headless, zero-screen-impact end-to-end benchmark for the
 * LilChromiumApp <-> lilchromium-host <-> extension/background.js pipeline!
 *
 * Uses the REAL production Swift code (linked into Lil Chromium Perf.app's
 * headless-driver + real lilchromium-host binary) talking over a REAL Unix
 * socket (~/.lilchromium-perf/relay-unknown.sock) and REAL 4-byte native-
 * messaging stdin/stdout pipe to the REAL extension/background.js (in Node VM)
 * backed by 40,000 deterministic synthetic history items (~7.1 MB JSON).
 *
 * Usage: node bench-headless-history.mjs <label> [itemCount=40000] [opens=6] [--dump-heap]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RIG_DIR, footprintMB, stats, sleep } from "./harness.mjs";
const WORKTREE = process.env.LIL_WORKTREE || process.cwd();

const label = process.argv[2] || "headless";
const itemCount = Number(process.argv[3] || 40000);
const opens = Number(process.argv[4] || 6);
const dumpHeap = process.argv.includes("--dump-heap");
const skipBuild = process.argv.includes("--skip-build");

const PERF_APP = "/Applications/Lil Chromium Perf.app";
const HOST_BIN = path.join(PERF_APP, "Contents/MacOS/lilchromium-host");
const DRIVER_BIN = path.join(PERF_APP, "Contents/MacOS/headless-driver");
const PERF_STATE = path.join(os.homedir(), ".lilchromium-perf");
const SOCK_PATH = path.join(PERF_STATE, "relay-unknown.sock");

const RARE = ["gizmo", "periscope", "quokka", "marzipan"];
const QUERIES = [
  ...RARE, "git", "zyzzyva",
  "gizmo release", "fix periscope", "quokka gizmo",
  "review the marzipan", "git zyzzyva", "zyzzyva review",
];

function generateItems(n) {
  const nowMs = Date.now();
  let seed = 42;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const common = ("the fix release review app team notes guide issue pull request project design status report " +
    "weekly plan docs search music video travel recipe budget photo market python swift browser window").split(" ");
  const word = () => common[Math.floor(random() ** 1.5 * common.length)];
  const words = (k) => Array.from({ length: k }, word);
  const hosts = Array.from({ length: 1500 }, (_, i) => {
    const site = i === 0 ? "github" : `${word()}${word()}${i}`;
    return `${["", "www.", "", "docs."][i % 4]}${site}.${["com", "org", "dev", "co.uk"][i % 4]}`;
  });
  return Array.from({ length: n }, (_, i) => {
    const title = words(3 + Math.floor(random() * 6));
    if (i % Math.max(1, Math.floor(n / 5)) < RARE.length) title.push(RARE[i % Math.max(1, Math.floor(n / 5))]);
    const query = random() < 0.3 ? `?id=${i}&ref=${word()}` : "";
    const visits = 1 + Math.floor(40 * random() ** 6);
    return {
      url: `https://${hosts[Math.floor(random() ** 3 * hosts.length)]}/${words(2).join("/")}/${words(2).join("-")}-${i}${query}`,
      title: title.map((w) => w[0].toUpperCase() + w.slice(1)).join(" "),
      lastVisitTime: nowMs - Math.floor(random() * 85 * 86_400_000) - 60_000,
      visitCount: visits,
      typedCount: random() < 0.05 ? Math.ceil(visits / 2) : 0,
    };
  });
}

function buildDriver() {
  const srcDir = path.join(WORKTREE, "mac/Sources/LilChromiumApp");
  const swiftFiles = fs.readdirSync(srcDir)
    .filter((f) => f.endsWith(".swift") && f !== "main.swift")
    .map((f) => path.join(srcDir, f));
  const releaseDir = path.join(WORKTREE, "mac/.build/release");
  const sharedObj = path.join(releaseDir, "LilShared.o");
  if (!fs.existsSync(sharedObj)) {
    throw new Error(`Missing ${sharedObj} — run channel-perf.sh install first`);
  }
  const sdk = execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }).trim();
  const args = [
    "-O",
    "-sdk", sdk,
    "-target", "arm64-apple-macosx14.0",
    "-I", releaseDir,
    sharedObj,
    ...swiftFiles,
    path.join(RIG_DIR, "headless-driver.swift"),
    "-framework", "AppKit",
    "-framework", "SwiftUI",
    "-framework", "Carbon",
    "-framework", "ServiceManagement",
    "-framework", "Security",
    "-o", DRIVER_BIN,
  ];
  execFileSync("swiftc", args, { stdio: "pipe" });
}

function writeNativeMsg(stream, obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(payload.length, 0);
  stream.write(hdr);
  stream.write(payload);
  return payload.length;
}

class NativeReader {
  constructor(stream, onMsg) {
    this.buf = Buffer.alloc(0);
    stream.on("data", (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (this.buf.length >= 4) {
        const len = this.buf.readUInt32LE(0);
        if (this.buf.length < 4 + len) break;
        const payload = this.buf.subarray(4, 4 + len);
        this.buf = this.buf.subarray(4 + len);
        try {
          onMsg(JSON.parse(payload.toString("utf8")), len);
        } catch (e) {
          console.error("NativeReader JSON error:", e);
        }
      }
    });
  }
}

class DriverClient {
  constructor(bin) {
    this.proc = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stderr.on("data", (d) => process.stderr.write(`[driver] ${d}`));
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.queue = [];
    this.rl.on("line", (line) => {
      const w = this.queue.shift();
      if (w) w(JSON.parse(line));
    });
    this.readyPromise = new Promise((r) => this.queue.push(r));
  }
  get pid() { return this.proc.pid; }
  async waitReady() { return await this.readyPromise; }
  call(obj) {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this.proc.stdin.write(JSON.stringify(obj) + "\n");
    });
  }
  async quit() {
    try { await this.call({ c: "quit" }); } catch {}
    try { this.proc.kill(); } catch {}
  }
}

function seedPerfConfig() {
  fs.mkdirSync(PERF_STATE, { recursive: true });
  const cfgPath = path.join(PERF_STATE, "config.json");
  fs.writeFileSync(cfgPath, JSON.stringify({
    primaryBrowser: "unknown",
    linkBehavior: "ephemeral",
    ephemeralDefault: "never",
    history: { windowDays: 90 },
    palette: { maxResults: 7, opening: "frecent", wordMatch: "any-order", searchRow: "first" },
  }, null, 2));
}

function liveHeapMB(pid) {
  try {
    const out = execFileSync("heap", ["-s", String(pid)], { encoding: "utf8", maxBuffer: 1 << 24 });
    const m = out.match(/All zones:\s+(\d+)\s+nodes\s+\((\d+)\s+bytes\)/);
    return m ? { nodes: Number(m[1]), mb: +(Number(m[2]) / 1048576).toFixed(2) } : null;
  } catch {
    return null;
  }
}

async function main() {
  let driverBuildMs = 0;
  if (!skipBuild) {
    const tBuild0 = performance.now();
    buildDriver();
    driverBuildMs = +(performance.now() - tBuild0).toFixed(0);
  }
  seedPerfConfig();

  // Remove any stale perf socket from prior runs
  try { fs.unlinkSync(SOCK_PATH); } catch {}

  const items = generateItems(itemCount);
  const fullJsonBytes = Buffer.byteLength(JSON.stringify({ type: "history-result", id: "00000000-0000-0000-0000-000000000000", items }), "utf8");
  console.error(`[${label}] Built headless-driver in ${driverBuildMs}ms; ${items.length} items (~${(fullJsonBytes / 1048576).toFixed(2)} MB JSON)`);

  // Start the REAL lilchromium-host binary (piped native messaging, no Chrome!)
  const hostProc = spawn(HOST_BIN, [], { stdio: ["pipe", "pipe", "pipe"] });
  const hostPid = hostProc.pid;
  let hostWireOutBytes = [];

  // Load the REAL production extension/background.js via extension/test/harness.js
  const { boot } = await import(pathToFileURL(path.join(WORKTREE, "extension/test/harness.js")).href);
  const swEnv = await boot({
    history: [], // overridden below with 40k synthetic items honoring startTime
  });

  // Override chrome.history.search in the worker sandbox to serve our 40k synthetic items
  // honoring `startTime` (critical for Idea 3 incremental delta!).
  let historyStore = items;
  let searchLog = [];
  swEnv.chrome.history.search = async ({ text = "", maxResults = 100, startTime = 0 } = {}) => {
    const t0 = performance.now();
    const matched = [];
    for (let i = 0; i < historyStore.length; i++) {
      const h = historyStore[i];
      if (startTime && h.lastVisitTime < startTime) continue;
      matched.push(h);
      if (maxResults > 0 && matched.length >= maxResults) break;
    }
    searchLog.push({ startTime, count: matched.length, filterMs: +(performance.now() - t0).toFixed(2) });
    return matched;
  };

  // Bridge SW outgoing() -> real lilchromium-host stdin by intercepting outgoing.push
  const outgoing = swEnv.outgoing();
  const origPush = outgoing.push.bind(outgoing);
  outgoing.push = (msg) => {
    const bytes = writeNativeMsg(hostProc.stdin, msg);
    if (msg && msg.type === "history-result") {
      hostWireOutBytes.push({ id: msg.id, bytes, count: msg.items?.length ?? 0, delta: !!msg.delta, epoch: msg.epoch ?? null });
    }
    return origPush(msg);
  };
  // Flush any initial get-context the SW sent at boot
  for (const m of outgoing) writeNativeMsg(hostProc.stdin, m);

  // Bridge real lilchromium-host stdout -> SW deliver()
  new NativeReader(hostProc.stdout, (msg) => {
    void swEnv.deliver(msg);
  });

  // Wait for relay-unknown.sock to appear
  for (let i = 0; i < 60; i++) {
    if (fs.existsSync(SOCK_PATH)) break;
    await sleep(50);
  }
  if (!fs.existsSync(SOCK_PATH)) throw new Error(`Host socket never appeared at ${SOCK_PATH}`);
  await sleep(200);

  // Start headless-driver (real LilChromiumApp Swift code, no UI)
  const driver = new DriverClient(DRIVER_BIN);
  const ready = await driver.waitReady();
  const driverPid = ready.pid;
  await sleep(250);

  const driverFresh = footprintMB(driverPid);
  const hostFresh = footprintMB(hostPid);
  const driverFreshHeap = liveHeapMB(driverPid);
  const hostFreshHeap = liveHeapMB(hostPid);
  console.error(`[${label}] Fresh: driver=${driverFresh.physMB}MB (heap ${driverFreshHeap?.mb}MB) host=${hostFresh.physMB}MB (heap ${hostFreshHeap?.mb}MB)`);

  // Run `opens` consecutive refreshes! Add 5 brand-new URLs before open #3 to verify delta merging!
  const refreshLogs = [];
  for (let i = 0; i < opens; i++) {
    if (i === 3) {
      const now = Date.now();
      for (let k = 0; k < 5; k++) {
        historyStore.push({
          url: `https://delta-site-${k}.example.com/fresh-article-${k}`,
          title: `Delta Fresh Article ${k} Marzipan`,
          lastVisitTime: now + k,
          visitCount: 2,
          typedCount: 1,
        });
      }
    }
    const prevWireLen = hostWireOutBytes.length;
    const res = await driver.call({ c: "refresh" });
    await sleep(150);
    const wire = hostWireOutBytes[prevWireLen] || null;
    const dMem = footprintMB(driverPid);
    const hMem = footprintMB(hostPid);
    refreshLogs.push({
      openIdx: i,
      kind: i === 0 ? "cold" : (i === 3 ? "warm+5new" : "warm"),
      ok: res.ok,
      refreshMs: +res.ms.toFixed(2),
      originCount: res.originCount,
      wireBytes: wire?.bytes ?? null,
      wireItems: wire?.count ?? null,
      delta: wire?.delta ?? false,
      driverPhysMB: +dMem.physMB.toFixed(2),
      driverPeakMB: +dMem.peakMB.toFixed(2),
      hostPhysMB: +hMem.physMB.toFixed(2),
      hostPeakMB: +hMem.peakMB.toFixed(2),
    });
    console.error(
      `[${label}] open#${i} (${refreshLogs.at(-1).kind}) ms=${res.ms.toFixed(1)} ` +
      `wire=${wire?.bytes}B(${wire?.count} items, delta=${wire?.delta}) ` +
      `driver=${dMem.physMB.toFixed(1)}MB(pk ${dMem.peakMB.toFixed(1)}) ` +
      `host=${hMem.physMB.toFixed(2)}MB(pk ${hMem.peakMB.toFixed(2)})`
    );
  }

  // Verify delta-added page is searchable after open #3!
  const deltaVerify = await driver.call({ c: "rank", queries: ["delta-site-0", ...QUERIES] });
  const deltaFound = (deltaVerify.counts["delta-site-0"] ?? 0) > 0;
  const oneWordQueries = QUERIES.slice(0, 6);
  const multiWordQueries = QUERIES.slice(6);
  const oneWordTimes = oneWordQueries.map((q) => deltaVerify.queryMs[q]);
  const multiWordTimes = multiWordQueries.map((q) => deltaVerify.queryMs[q]);

  const driverAfterHeap = liveHeapMB(driverPid);
  const hostAfterHeap = liveHeapMB(hostPid);

  if (dumpHeap) {
    const dump = (name, cmd, args) => {
      try {
        fs.writeFileSync(path.join(RIG_DIR, "results", `${name}-${label}.txt`), execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 24 }));
      } catch (e) {
        fs.writeFileSync(path.join(RIG_DIR, "results", `${name}-${label}.txt`), String(e.stdout || e.message));
      }
    };
    dump("hl-driver-vmmap", "vmmap", ["-summary", String(driverPid)]);
    dump("hl-driver-heap", "heap", ["-s", String(driverPid)]);
    dump("hl-host-vmmap", "vmmap", ["-summary", String(hostPid)]);
    dump("hl-host-heap", "heap", ["-s", String(hostPid)]);
  }

  // Also test malloc_zone_pressure_relief effect right here (diagnostic!)
  await driver.call({ c: "pressure-relief" });
  await sleep(150);
  const driverAfterRelief = footprintMB(driverPid);

  // Micro benchmarks on same live socket!
  const scanRes = await driver.call({ c: "scan-browsers", reps: 5 });
  const openRes = await driver.call({ c: "send-open", url: "https://example.com/perf", reps: 20 });
  const pingRes = await driver.call({ c: "ping", reps: 20 });

  const warmLogs = refreshLogs.slice(1);
  const summary = {
    label,
    itemCount,
    opens,
    fullJsonBytes,
    fresh: {
      driverPhysMB: +driverFresh.physMB.toFixed(2),
      driverLiveHeapMB: driverFreshHeap?.mb ?? null,
      hostPhysMB: +hostFresh.physMB.toFixed(2),
      hostLiveHeapMB: hostFreshHeap?.mb ?? null,
    },
    cold: refreshLogs[0],
    warm: {
      refreshMs: stats(warmLogs.map((r) => r.refreshMs)),
      wireBytes: stats(warmLogs.map((r) => r.wireBytes).filter((x) => x !== null)),
      deltaCount: warmLogs.filter((r) => r.delta).length,
      driverFinalPhysMB: refreshLogs.at(-1)?.driverPhysMB ?? null,
      driverPeakMB: refreshLogs.at(-1)?.driverPeakMB ?? null,
      driverLiveHeapMB: driverAfterHeap?.mb ?? null,
      driverLiveNodes: driverAfterHeap?.nodes ?? null,
      driverAfterPressureReliefMB: +driverAfterRelief.physMB.toFixed(2),
      hostFinalPhysMB: refreshLogs.at(-1)?.hostPhysMB ?? null,
      hostPeakMB: refreshLogs.at(-1)?.hostPeakMB ?? null,
      hostLiveHeapMB: hostAfterHeap?.mb ?? null,
      hostLiveNodes: hostAfterHeap?.nodes ?? null,
    },
    deltaFoundAfterOpen3: deltaFound,
    ranking40k: {
      oneWordMeanMs: +(oneWordTimes.reduce((a, b) => a + b, 0) / oneWordTimes.length).toFixed(3),
      oneWordMaxMs: +Math.max(...oneWordTimes).toFixed(3),
      multiWordMeanMs: +(multiWordTimes.reduce((a, b) => a + b, 0) / multiWordTimes.length).toFixed(3),
      multiWordMaxMs: +Math.max(...multiWordTimes).toFixed(3),
      queryMs: deltaVerify.queryMs,
    },
    micro: {
      browserCatalogScanMedianMs: +scanRes.medianMs.toFixed(2),
      sendOpenMedianMs: +openRes.medianMs.toFixed(3),
      pingMedianMs: +pingRes.medianMs.toFixed(3),
    },
    refreshLogs,
  };

  await driver.quit();
  try { hostProc.kill(); } catch {}
  try { fs.unlinkSync(SOCK_PATH); } catch {}

  const outPath = path.join(RIG_DIR, "results", `headless-${label}.json`);
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
