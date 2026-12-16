#!/usr/bin/env node
// How long one keystroke takes to rank 20,000 history items, in the palette
// (Swift, release build) and in the hoverbar (Node, which has Chromium's
// JavaScript engine). Run: `node scripts/ranking-timing.mjs`.
//
// The items and queries are generated from a fixed seed, so two runs, or two
// versions of the ranking, time the same work.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ITEMS = 20_000;
const NOW_MS = 1_700_000_000_000;

// The worst case: nothing here fills the list, so the ranking can't stop early
// and reads the whole history. A rare word is on 5 pages, "zyzzyva" on none,
// and "git" only on one site, which gets 3 rows.
const RARE = ["gizmo", "periscope", "quokka", "marzipan"];
const QUERIES = {
  "one word": [...RARE, "git", "zyzzyva"],
  "multi-word": ["gizmo release", "fix periscope", "quokka gizmo", "review the marzipan", "git zyzzyva", "zyzzyva review"],
};

/** Deterministic history: a few busy sites, many quiet ones, skewed visits. */
function generateItems() {
  let seed = 42;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const common = ("the fix release review app team notes guide issue pull request project design status report " +
    "weekly plan docs search music video travel recipe budget photo market python swift browser window").split(" ");
  const word = () => common[Math.floor(random() ** 1.5 * common.length)];
  const words = (n) => Array.from({ length: n }, word);
  const hosts = Array.from({ length: 1500 }, (_, i) => {
    const site = i === 0 ? "github" : `${word()}${word()}${i}`;
    return `${["", "www.", "", "docs."][i % 4]}${site}.${["com", "org", "dev", "co.uk"][i % 4]}`;
  });
  return Array.from({ length: ITEMS }, (_, i) => {
    const title = words(3 + Math.floor(random() * 6));
    if (i % (ITEMS / 5) < RARE.length) title.push(RARE[i % (ITEMS / 5)]);
    const query = random() < 0.3 ? `?id=${i}&ref=${word()}` : "";
    const visits = 1 + Math.floor(40 * random() ** 6);
    return {
      url: `https://${hosts[Math.floor(random() ** 3 * hosts.length)]}/${words(2).join("/")}/${words(2).join("-")}-${i}${query}`,
      title: title.map((w) => w[0].toUpperCase() + w.slice(1)).join(" "),
      lastVisitTime: NOW_MS - Math.floor(random() * 90 * 86_400_000),
      visitCount: visits,
      typedCount: random() < 0.05 ? Math.ceil(visits / 2) : 0,
    };
  });
}

/** `RankingTimingTests` ranks the same work with the app's own code. */
function timeSwift(work) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ranking-timing-"));
  try {
    const file = path.join(directory, "work.json");
    fs.writeFileSync(file, JSON.stringify(work));
    const run = spawnSync(
      "swift",
      ["test", "-c", "release", "-Xswiftc", "-enable-testing", "--filter", "RankingTimingTests"],
      { cwd: path.join(ROOT, "mac"), encoding: "utf8", env: { ...process.env, RANKING_TIMING_WORK: file } }
    );
    const line = run.stdout?.split("\n").find((l) => l.startsWith("RANKING_TIMING "));
    if (!line) throw new Error(`no timing from swift test:\n${run.stdout}${run.stderr}`.slice(0, 4000));
    return JSON.parse(line.slice("RANKING_TIMING ".length));
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
}

/** The service worker's own code, on the same work. */
function timeNode({ items, queries, nowMs }) {
  const file = path.join(ROOT, "extension", "ranking.js");
  vm.runInThisContext(fs.readFileSync(file, "utf8"), { filename: file });
  let index;
  const buildMs = medianMs(5, () => (index = buildHistoryIndex(items, nowMs)));
  const time = (query) => medianMs(21, () => rankHistory(index, query, { rows: 7, perHost: 3 }));
  return { buildMs, queryMs: Object.fromEntries(queries.map((query) => [query, time(query)])) };
}

function medianMs(runs, body) {
  const times = Array.from({ length: runs }, () => {
    const start = performance.now();
    body();
    return performance.now() - start;
  });
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)];
}

function report(name, { buildMs, queryMs }) {
  console.log(`\n${name}: index ${buildMs.toFixed(0)} ms, once per history load. Per keystroke, median ms:`);
  for (const [kind, queries] of Object.entries(QUERIES)) {
    const times = queries.map((q) => queryMs[q]);
    const mean = times.reduce((a, b) => a + b) / times.length;
    const each = queries.map((q, i) => `${q} ${times[i].toFixed(2)}`).join(", ");
    console.log(`  ${kind.padEnd(10)} mean ${mean.toFixed(2)}, slowest ${Math.max(...times).toFixed(2)}  (${each})`);
  }
}

const work = { items: generateItems(), queries: Object.values(QUERIES).flat(), nowMs: NOW_MS };
console.log(`${ITEMS} generated history items`);
report("Palette (Swift, release)", timeSwift(work));
report("Hoverbar (Node)", timeNode(work));
