#!/usr/bin/env node
/**
 * Alternating A/B link-click -> lil visible & typeable + close benchmark.
 * Swaps pre-built stage-base (5c6383d) and stage-combined (12a5b45) perf apps
 * & extensions in alternating rounds (ABBA+AB) so thermal/OS drift hits both equally.
 *
 * Usage: node bench-link-ab.mjs [rounds=3] [repsPerLayoutPerRound=2]
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PERF_EXT, RIG_DIR, stats } from "./harness.mjs";

const rounds = Number(process.argv[2] || 3);
const repsPerRound = Number(process.argv[3] || 2);
const PERF_APP = "/Applications/Lil Chromium Perf.app";

function activateStage(kind) {
  try { execFileSync("pkill", ["-f", "Lil Chromium Perf.app"]); } catch {}
  execFileSync("rm", ["-rf", PERF_APP]);
  execFileSync("cp", ["-R", path.join(RIG_DIR, `stage-${kind}/app`), PERF_APP]);
  // Chrome loads the extension from the state folder, not from the app, so both
  // have to change together or the two arms run the same extension.
  execFileSync("rm", ["-rf", PERF_EXT]);
  execFileSync("cp", ["-R", path.join(PERF_APP, "Contents/Resources/extension"), PERF_EXT]);
}

const schedule = [];
for (let r = 0; r < rounds; r++) {
  if (r % 2 === 0) schedule.push({ r, kind: "base" }, { r, kind: "combined" });
  else schedule.push({ r, kind: "combined" }, { r, kind: "base" });
}

const collected = { base: [], combined: [] };
let aborted = null;

for (const { r, kind } of schedule) {
  const label = `ab-r${r}-${kind}`;
  console.error(`\n=== [AB] round ${r + 1}/${rounds}: ${kind} (${repsPerRound} reps/layout) ===`);
  activateStage(kind);
  try {
    execFileSync("node", [path.join(RIG_DIR, "bench-link-close.mjs"), label, String(repsPerRound)], {
      stdio: ["ignore", "pipe", "inherit"],
      encoding: "utf8",
    });
    const resPath = path.join(RIG_DIR, "results", `link-close-${label}.json`);
    const data = JSON.parse(fs.readFileSync(resPath, "utf8"));
    collected[kind].push(data);
  } catch (e) {
    aborted = { round: r, kind, message: String(e.stderr || e.message).slice(0, 400) };
    console.error(`[AB] Stopped early at round ${r} ${kind}:`, aborted.message);
    break;
  }
}

function aggregate(blocks) {
  const layouts = ["near", "far-click", "far-kbd"];
  const closeModes = ["cmdw", "red", "hover"];
  const allTrials = blocks.flatMap((b) => b.trials || []);
  const byLayout = {};
  for (const l of layouts) {
    const ts = allTrials.filter((t) => t.layout === l);
    byLayout[l] = {
      n: ts.length,
      openPass: ts.filter((t) => t.openPass).length,
      closePass: ts.filter((t) => t.closePass).length,
      viaUsed: ts.filter((t) => t.viaUsed).length,
      visAndTypeableMs: stats(ts.map((t) => t.visAndTypeableMs).filter(Number.isFinite)),
      pageKeydownMs: stats(ts.map((t) => t.pageKeydownMs).filter(Number.isFinite)),
      wsVisibleMs: stats(ts.map((t) => t.wsVisibleMs).filter(Number.isFinite)),
      toSWMs: stats(ts.map((t) => t.toSWMs).filter(Number.isFinite)),
      swPreCreateMs: stats(ts.map((t) => t.swPreCreateMs).filter(Number.isFinite)),
      winCreateMs: stats(ts.map((t) => t.winCreateMs).filter(Number.isFinite)),
      frontRoundTripMs: stats(ts.map((t) => t.frontRoundTripMs).filter(Number.isFinite)),
    };
  }
  const byClose = {};
  for (const m of closeModes) {
    const ts = allTrials.filter((t) => t.closeMode === m);
    byClose[m] = {
      n: ts.length,
      pass: ts.filter((t) => t.closePass).length,
      closeToKeyMs: stats(ts.map((t) => t.closeToKeyMs).filter(Number.isFinite)),
    };
  }
  return {
    blocksCompleted: blocks.length,
    totalTrials: allTrials.length,
    openPassTotal: allTrials.filter((t) => t.openPass).length,
    closePassTotal: allTrials.filter((t) => t.closePass).length,
    byLayout,
    byClose,
  };
}

const summary = {
  roundsRequested: rounds,
  repsPerRound,
  aborted,
  base: aggregate(collected.base),
  combined: aggregate(collected.combined),
};

const outPath = path.join(RIG_DIR, "results", "link-close-ab-summary.json");
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
