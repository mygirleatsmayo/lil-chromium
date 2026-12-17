#!/usr/bin/env node
// bench-palette-settings.mjs [label=baseline] [historyCount=40000] [reps=7]
// Measures live on real Chrome with synthetic SQLite history + Lil Chromium Perf.app:
//   1. Palette cold refresh (1st open) & warm refreshes (5 consecutive opens):
//      - SW chrome.history.search time + JSON payload bytes + round-trip
//      - LilChromiumApp & lilchromium-host steady & peak phys_footprint
//   2. Palette shortcut (⌃⌥⇧⌘P) -> visible & typeable (real keystroke in AXTextField)
//   3. Palette keystroke -> rows updated (live AX poll + micro ranking)
//   4. Settings window open (all 5 panes ⌘1..⌘5) -> memory open -> close -> memory after 2s -> reopen time

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Chrome, Probe, Stub, ScreenGuard, cua, launchPerfApp, footprintMB,
  PERF_BUNDLE, RIG_DIR, sleep, stats,
} from "./harness.mjs";
import { createProfileWithHistory } from "./gen-history.mjs";

const label = process.argv[2] ?? "baseline";
const historyCount = +(process.argv[3] ?? 40000);
const reps = +(process.argv[4] ?? 7);

const probe = new Probe();
const guard = new ScreenGuard(probe);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lil-perf-pal-"));

let appProc, chrome, hostPid, E;

function findAxTextField(node) {
  if (!node) return null;
  if (node.role === "AXTextField") return node;
  for (const ch of node.c || []) {
    const r = findAxTextField(ch);
    if (r) return r;
  }
  return null;
}

function countAxRows(node) {
  if (!node) return 0;
  let n = 0;
  // PaletteRowView exposes AXButton / AXStaticText inside palette panel
  if (node.role === "AXButton" && node.desc && !["Settings", "Close", "Actions"].includes(node.desc)) n++;
  for (const ch of node.c || []) n += countAxRows(ch);
  return n;
}

function collectRowTitles(node, out = []) {
  if (!node) return out;
  if (node.role === "AXButton" && node.desc) out.push(node.desc);
  for (const ch of node.c || []) collectRowTitles(ch, out);
  return out;
}

try {
  await guard.assertOwnerAway();
  console.error(`[${label}] Seeding throwaway Chrome profile with ${historyCount} synthetic history items...`);
  const seeded = await createProfileWithHistory(profile, historyCount);
  console.error(`[${label}] Seeded ${seeded.count} URLs into throwaway History DB.`);

  // Start perf app & throwaway Chrome
  appProc = launchPerfApp();
  await sleep(1000);
  const appPid = appProc.pid;

  const appMemFresh = footprintMB(appPid);
  console.error(`[${label}] LilChromiumApp fresh launch: phys=${appMemFresh.physMB.toFixed(1)}MB peak=${appMemFresh.peakMB.toFixed(1)}MB`);

  chrome = await Chrome.start({ profile });
  await sleep(1500);

  for (let i = 0; i < 40; i++) {
    const ok = await chrome.ev(`Boolean(port && typeof browserPid === "number")`).catch(() => false);
    if (ok) break;
    await sleep(150);
  }

  // Locate perf lilchromium-host PID
  const psHost = execFileSync("pgrep", ["-f", "Lil Chromium Perf.app/Contents/MacOS/lilchromium-host"], { encoding: "utf8" }).trim().split("\n")[0];
  hostPid = +psHost;
  const hostMemFresh = footprintMB(hostPid);
  console.error(`[${label}] lilchromium-host fresh: phys=${hostMemFresh.physMB.toFixed(2)}MB peak=${hostMemFresh.peakMB.toFixed(2)}MB`);

  // Hook SW history-query to measure real chrome.history.search time + JSON payload bytes
  await chrome.ev(`(() => {
    self.__histLog = [];
    const origSearch = chrome.history.search.bind(chrome.history);
    chrome.history.search = async (q) => {
      const t0 = performance.now();
      const items = await origSearch(q);
      const searchMs = performance.now() - t0;
      self.__histLog.push({ ts: Date.now(), q, count: items.length, searchMs });
      return items;
    };
    const origPost = port.postMessage.bind(port);
    port.postMessage = (m) => {
      if (m && m.type === "history-result") {
        const t0 = performance.now();
        const bytes = JSON.stringify(m).length;
        const serMs = performance.now() - t0;
        const last = self.__histLog.at(-1);
        if (last) { last.bytes = bytes; last.serMs = serMs; last.delta = Boolean(m.delta); last.replyTs = Date.now(); }
      }
      return origPost(m);
    };
    return true;
  })()`);

  // Start dummy external app E so palette opens cleanly over a known window
  E = await Stub.start("E", "300,900,1000,800");
  await sleep(600);
  guard.markOwnInput();
  await cua("bring_to_front", { pid: E.pid, window_id: E.wins[0] });
  await sleep(300);

  const shortcutTimes = [];
  const typeableTimes = [];
  const keystrokeTimes = [];
  const refreshLogs = [];

  for (let i = 0; i < reps; i++) {
    await guard.assertOwnerAway();
    // Ensure E is front before pressing palette shortcut
    guard.markOwnInput();
    await cua("bring_to_front", { pid: E.pid, window_id: E.wins[0] });
    await sleep(200);

    await chrome.ev(`self.__histLog.splice(0)`);
    const existingWins = (await probe.snap({ pids: [appPid], allLayers: true })).w.map((w) => w.id);

    guard.markOwnInput();
    // ⌃⌥⇧⌘P = keyCode 35, flags = cmd|opt|ctrl|shift = 0x1E0000
    const keyRes = await probe.call({ c: "key", code: 35, flags: 0x1E0000, pid: 0 });
    const tPress = keyRes.epoch;
    const visRes = await probe.call({ c: "wait-window", pid: appPid, timeoutMs: 1500, allLayers: true, excludeIds: existingWins });
    const visibleMs = visRes.found ? (visRes.t - keyRes.t) : NaN;
    if (visRes.found) shortcutTimes.push(visibleMs);

    // Wait for first open's history load to finish on i === 0, or capture refresh on every open
    let histEntry = null;
    for (let w = 0; w < 60; w++) {
      const hl = await chrome.ev(`self.__histLog`);
      if (hl.length && hl[0].replyTs) { histEntry = hl[0]; break; }
      await sleep(50);
    }

    // Also wait until AX tree shows rows updated after reply (or settle)
    let rowsSettledMs = NaN;
    if (i === 0) {
      // On cold open, poll AX tree until history rows appear (initial state is "Loading history…")
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const ax = await probe.call({ c: "ax-tree", pid: appPid, depth: 5 });
        const titles = collectRowTitles(ax);
        if (titles.length >= 4) {
          rowsSettledMs = Date.now() - tPress;
          break;
        }
        await sleep(20);
      }
      await sleep(300);
    } else {
      await sleep(350);
      rowsSettledMs = histEntry ? (histEntry.replyTs - tPress) : NaN;
    }

    // Measure typeability + live keystroke -> rows update (only when palette window is confirmed up!)
    if (visRes.found) {
      await guard.assertOwnerAway();
      // Confirm palette panel still visible
      const panelCheck = await probe.snap({ pids: [appPid], allLayers: true });
      if (panelCheck.w.some((w) => w.b[2] >= 500)) {
        const axBefore = await probe.call({ c: "ax-tree", pid: appPid, depth: 5 });
        const titlesBefore = collectRowTitles(axBefore).join("|");
        const tTypeStart = (await probe.now()).t;
        guard.markOwnInput();
        // Type 'g' (keyCode 5)
        await probe.call({ c: "key", code: 5, flags: 0, pid: 0 });
        let tFieldHasG = NaN, tRowsChanged = NaN;
        const pollEnd = Date.now() + 800;
        while (Date.now() < pollEnd) {
          const axNow = await probe.call({ c: "ax-tree", pid: appPid, depth: 5 });
          const tf = findAxTextField(axNow);
          const nowT = (await probe.now()).t;
          if (!Number.isFinite(tFieldHasG) && tf && String(tf.value || "").toLowerCase().startsWith("g")) {
            tFieldHasG = nowT - tTypeStart;
          }
          const titlesNow = collectRowTitles(axNow).join("|");
          if (!Number.isFinite(tRowsChanged) && titlesNow !== titlesBefore && titlesNow.length > 0) {
            tRowsChanged = nowT - tTypeStart;
          }
          if (Number.isFinite(tFieldHasG) && Number.isFinite(tRowsChanged)) break;
          await sleep(5);
        }
        if (Number.isFinite(tFieldHasG)) typeableTimes.push(tFieldHasG);
        if (Number.isFinite(tRowsChanged)) keystrokeTimes.push(tRowsChanged);

        // Dismiss palette with Escape (keyCode 53)
        guard.markOwnInput();
        await probe.call({ c: "key", code: 53, flags: 0, pid: 0 });
        await sleep(250);
      }
    }

    const appMemNow = footprintMB(appPid);
    const hostMemNow = footprintMB(hostPid);
    refreshLogs.push({
      openIdx: i,
      kind: i === 0 ? "cold" : "warm",
      visibleMs,
      histSearchMs: histEntry?.searchMs ?? null,
      histSerMs: histEntry?.serMs ?? null,
      histCount: histEntry?.count ?? null,
      histBytes: histEntry?.bytes ?? null,
      delta: histEntry?.delta ?? false,
      rowsSettledMs,
      appPhysMB: +appMemNow.physMB.toFixed(2),
      appPeakMB: +appMemNow.peakMB.toFixed(2),
      hostPhysMB: +hostMemNow.physMB.toFixed(2),
      hostPeakMB: +hostMemNow.peakMB.toFixed(2),
    });
    console.error(
      `[${label}] palette#${i} (${i === 0 ? "cold" : "warm"}) vis=${visibleMs?.toFixed(1)}ms ` +
      `search=${histEntry?.searchMs?.toFixed(1)}ms count=${histEntry?.count} bytes=${histEntry?.bytes} delta=${histEntry?.delta} ` +
      `app=${appMemNow.physMB.toFixed(1)}MB(pk ${appMemNow.peakMB.toFixed(1)}) host=${hostMemNow.physMB.toFixed(2)}MB(pk ${hostMemNow.peakMB.toFixed(2)})`
    );

    // Wait briefly so warm opens are distinct
    await sleep(300);
  }

  // --- SETTINGS WINDOW MEMORY & REOPEN MEASUREMENT ---
  if (process.argv.includes("--dump-heap")) {
    const dump = (name, cmd, args) => {
      try {
        const out = execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 24 });
        fs.writeFileSync(path.join(RIG_DIR, "results", `${name}-${label}.txt`), out);
      } catch (e) {
        fs.writeFileSync(path.join(RIG_DIR, "results", `${name}-${label}.txt`), String(e.stdout || e.message));
      }
    };
    dump("app-vmmap", "vmmap", ["-summary", String(appPid)]);
    dump("app-heap", "heap", ["-s", String(appPid)]);
    dump("host-vmmap", "vmmap", ["-summary", String(hostPid)]);
    dump("host-heap", "heap", ["-s", String(hostPid)]);
  }
  await guard.assertOwnerAway();
  const appMemBeforeSettings = footprintMB(appPid);

  // Open Settings via dedicated URL scheme lilchromium-perf://settings
  const tSettingsOpen0 = (await probe.now()).t;
  spawn("open", ["-b", PERF_BUNDLE, "lilchromium-perf://settings"], { stdio: "ignore" });
  const settingsWin = await probe.call({ c: "wait-window", pid: appPid, timeoutMs: 2500, allLayers: false });
  const settingsFirstOpenMs = settingsWin.found ? settingsWin.t - tSettingsOpen0 : NaN;
  await sleep(600);

  // Visit all 5 panes (⌘1..⌘5: keyCodes 18, 19, 20, 21, 23) while Settings is front
  const snapSet = await probe.snap();
  if (snapSet.front === appPid) {
    for (const kc of [18, 19, 20, 21, 23]) {
      await guard.assertOwnerAway();
      guard.markOwnInput();
      await probe.call({ c: "key", code: kc, flags: 0x100000, pid: 0 });
      await sleep(220);
    }
  }
  await sleep(400);
  const appMemSettingsOpen = footprintMB(appPid);

  // Close Settings with ⌘W (keyCode 13)
  const snapSet2 = await probe.snap();
  if (snapSet2.front === appPid) {
    await guard.assertOwnerAway();
    guard.markOwnInput();
    await probe.call({ c: "key", code: 13, flags: 0x100000, pid: 0 });
  }
  await sleep(2500);
  const appMemSettingsClosed = footprintMB(appPid);

  // Reopen Settings to measure reopen latency
  const tSettingsReopen0 = (await probe.now()).t;
  spawn("open", ["-b", PERF_BUNDLE, "lilchromium-perf://settings"], { stdio: "ignore" });
  const settingsReopenWin = await probe.call({ c: "wait-window", pid: appPid, timeoutMs: 2500, allLayers: false });
  const settingsReopenMs = settingsReopenWin.found ? settingsReopenWin.t - tSettingsReopen0 : NaN;
  await sleep(400);
  const snapSet3 = await probe.snap();
  if (snapSet3.front === appPid) {
    guard.markOwnInput();
    await probe.call({ c: "key", code: 13, flags: 0x100000, pid: 0 });
  }
  await sleep(2000);
  const appMemSettingsClosed2 = footprintMB(appPid);

  console.error(
    `[${label}] Settings: open1=${settingsFirstOpenMs?.toFixed(1)}ms reopen=${settingsReopenMs?.toFixed(1)}ms | ` +
    `before=${appMemBeforeSettings.physMB.toFixed(1)}MB open=${appMemSettingsOpen.physMB.toFixed(1)}MB ` +
    `closed1=${appMemSettingsClosed.physMB.toFixed(1)}MB closed2=${appMemSettingsClosed2.physMB.toFixed(1)}MB`
  );

  const warmLogs = refreshLogs.slice(1);
  const summary = {
    label,
    historyCount: seeded.count,
    reps,
    shortcutToVisibleMs: stats(shortcutTimes),
    keystrokeToFieldMs: stats(typeableTimes),
    keystrokeToRowsLiveMs: stats(keystrokeTimes),
    coldRefresh: refreshLogs[0] || null,
    warmRefresh: {
      searchMs: stats(warmLogs.map((r) => r.histSearchMs).filter((x) => x !== null)),
      replyBytes: stats(warmLogs.map((r) => r.histBytes).filter((x) => x !== null)),
      rowsSettledMs: stats(warmLogs.map((r) => r.rowsSettledMs).filter(Number.isFinite)),
      deltaCount: warmLogs.filter((r) => r.delta).length,
    },
    memory: {
      appFreshMB: +appMemFresh.physMB.toFixed(2),
      appAfterColdMB: refreshLogs[0]?.appPhysMB,
      appAfterWarmMB: refreshLogs.at(-1)?.appPhysMB,
      appPeakMB: +Math.max(...refreshLogs.map((r) => r.appPeakMB), appMemSettingsClosed2.peakMB).toFixed(2),
      appBeforeSettingsMB: +appMemBeforeSettings.physMB.toFixed(2),
      appSettingsOpenMB: +appMemSettingsOpen.physMB.toFixed(2),
      appSettingsClosed1MB: +appMemSettingsClosed.physMB.toFixed(2),
      appSettingsClosed2MB: +appMemSettingsClosed2.physMB.toFixed(2),
      hostFreshMB: +hostMemFresh.physMB.toFixed(2),
      hostAfterColdMB: refreshLogs[0]?.hostPhysMB,
      hostAfterWarmMB: refreshLogs.at(-1)?.hostPhysMB,
      hostPeakMB: +Math.max(...refreshLogs.map((r) => r.hostPeakMB)).toFixed(2),
    },
    settingsLatency: {
      firstOpenMs: +settingsFirstOpenMs.toFixed(1),
      reopenMs: +settingsReopenMs.toFixed(1),
    },
  };

  const outPath = path.join(RIG_DIR, "results", `palette-settings-${label}.json`);
  fs.writeFileSync(outPath, JSON.stringify({ summary, refreshLogs }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  E?.kill();
  if (chrome) await chrome.close();
  try { appProc?.kill(); } catch {}
  probe.kill();
  fs.rmSync(profile, { recursive: true, force: true });
}
