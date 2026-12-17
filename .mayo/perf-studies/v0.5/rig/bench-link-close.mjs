#!/usr/bin/env node
// bench-link-close.mjs [label=baseline] [reps=8]
// Measures live end-to-end:
//   1. Link click -> lil visible & takes typing (near / far-click / far-kbd)
//   2. Lil close -> previous window taking keys (cmdw / red / hover)
//   3. Internal SW/host hop breakdown + focus-discipline pass rate (zero sibling rise)
//
// Safety: checks HIDIdleTime before every run; confirms our own test window is
// frontmost before every keystroke or pointer action; uses throwaway Chrome profile.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Chrome, Probe, Stub, ScreenGuard, cua, launchPerfApp,
  PERF_BUNDLE, RIG_DIR, sleep, stats, fmtStats,
} from "./harness.mjs";
import { startServer } from "./server.mjs";

const label = process.argv[2] ?? "baseline";
const reps = +(process.argv[3] ?? 8);
const layoutsArg = (process.argv[4] ?? "near,far-click,far-kbd").split(",");
const closesArg = (process.argv[5] ?? "cmdw,red,hover").split(",");

const probe = new Probe();
const guard = new ScreenGuard(probe);
const srv = await startServer();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lil-perf-link-"));

let appProc, chrome, E, X;

try {
  await guard.assertOwnerAway();
  appProc = launchPerfApp();
  await sleep(1000);

  chrome = await Chrome.start({ profile });
  await sleep(1200);

  // Wait for relay-chrome.sock and extension host handshake
  for (let i = 0; i < 40; i++) {
    const ok = await chrome.ev(`Boolean(port && typeof browserPid === "number")`).catch(() => false);
    if (ok) break;
    await sleep(150);
  }
  const bpid = await chrome.ev(`browserPid`);
  if (!bpid) throw new Error("Perf extension did not connect to perf host");

  // Clean up extra windows, keep one normal window n0 on display 0
  for (const w of (await chrome.ev(`chrome.windows.getAll()`)).slice(1)) {
    await chrome.ev(`chrome.windows.remove(${w.id})`);
  }
  const [n0] = await chrome.ev(`chrome.windows.getAll()`);
  await chrome.ev(`chrome.windows.update(${n0.id}, { left: 100, top: 1300, width: 900, height: 700 })`);
  const n1 = await chrome.ev(`chrome.windows.create({ url: "http://127.0.0.1:${srv.port}/page/n1", left: 500, top: 200, width: 1000, height: 800 })`);

  // Dummy external apps E (on display 0 and display 2) and X (on display 2)
  E = await Stub.start("E", "300,900,1000,800", "900,3100,900,700");
  X = await Stub.start("X", "450,2900,1200,1100");
  await sleep(1000);

  const pids = [chrome.pid, E.pid, X.pid];
  const nameByWid = { [E.wins[0]]: "E", [E.wins[1]]: "E2", [X.wins[0]]: "X" };
  const initSnap = await probe.snap();
  for (const w of initSnap.w.filter((w) => w.pid === chrome.pid)) {
    nameByWid[w.id] = w.b[0] < 300 ? "N0" : "N1";
  }

  // Install non-invasive timestamp hook inside the SW (records perf hops only)
  await chrome.ev(`(() => {
    if (self.__perfHooked) return true;
    self.__perfHooked = true;
    self.__perfEvents = [];
    const rec = (ev, extra) => self.__perfEvents.push({ ts: Date.now(), ev, ...extra });
    const origCreate = chrome.windows.create.bind(chrome.windows);
    chrome.windows.create = async (...args) => {
      rec("win_create_start");
      const r = await origCreate(...args);
      rec("win_create_done", { wid: r?.id });
      return r;
    };
    const origUpdate = chrome.windows.update.bind(chrome.windows);
    chrome.windows.update = async (...args) => {
      rec("win_update_start", { wid: args[0], focused: args[1]?.focused, left: args[1]?.left });
      const r = await origUpdate(...args);
      rec("win_update_done", { wid: args[0] });
      return r;
    };
    const origPost = port.postMessage.bind(port);
    port.postMessage = (m) => {
      if (m && (m.type === "front-lil" || m.type === "restore-focus")) rec("to_host_" + m.type, { id: m.id, raise: m.raise });
      return origPost(m);
    };
    port.onMessage.addListener((m) => {
      if (m && (m.type === "open" || m.type === "focus-lil" || m.type === "close-button")) {
        rec("from_host_" + m.type, { id: m.id, via: Boolean(m.via), pressed: m.pressed });
      }
    });
    return true;
  })()`);

  // Move pointer onto E (Screen 0, x=600, y=600) so lils always open on Screen 0
  await guard.assertOwnerAway();
  guard.markOwnInput();
  await cua("move_cursor", { x: 600, y: 600 });
  await sleep(150);

  const fmtOrder = (ids) => ids.map((id) => nameByWid[id] ?? "LIL").join(" ");
  const getOrder = (snap) => snap.w.filter((w) => pids.includes(w.pid)).map((w) => w.id);

  const results = { label, reps, open: {}, close: {}, rawRuns: [] };

  for (const layout of layoutsArg) {
    // Move n1 to display 0 (near) or display 2 (far)
    const n1Top = layout === "near" ? 200 : -1800;
    await chrome.ev(`chrome.windows.update(${n1.id}, { left: 500, top: ${n1Top}, width: 1000, height: 800 })`);
    await sleep(300);

    results.open[layout] = [];

    for (let i = 0; i < reps; i++) {
      // Keep far-kbd strictly free of mouse clicks so WindowFocus stays in keyboard-only `via` mode!
      const closePool = layout === "far-kbd" ? closesArg.filter((c) => c !== "red") : closesArg;
      const closeMethod = (closePool.length ? closePool : closesArg)[i % (closePool.length || closesArg.length)];
      await guard.assertOwnerAway();

      // Reset deterministic baseline stacking: N1 -> E2 -> X -> E
      await chrome.ev(`chrome.windows.update(${n1.id}, { focused: true }).then(() => 1)`);
      await sleep(250);
      guard.markOwnInput();
      await cua("bring_to_front", { pid: E.pid, window_id: E.wins[1] });
      await sleep(180);
      await cua("bring_to_front", { pid: X.pid, window_id: X.wins[0] });
      await sleep(180);
      await cua("bring_to_front", { pid: E.pid, window_id: E.wins[0] });
      await sleep(350);

      // Keep pointer on E (display 0)
      guard.markOwnInput();
      await probe.call({ c: "mouse-move", x: 600, y: 600 });
      await sleep(60);

      if (layout === "far-click") {
        guard.markOwnInput();
        await probe.call({ c: "midup" });
      }

      const beforeSnap = await probe.snap();
      const beforeOrder = fmtOrder(getOrder(beforeSnap));
      const oldWinIds = new Set((await chrome.ev(`chrome.windows.getAll()`)).map((w) => w.id));
      await chrome.ev(`self.__perfEvents.splice(0)`);
      srv.clearEvents();
      E.log.length = 0;

      // Start recording window order at 0.7ms resolution
      await probe.call({ c: "rec", pids });
      const tag = `${layout}-${i}-${Date.now()}`;
      const url = `http://127.0.0.1:${srv.port}/input?tag=${tag}`;

      // Trigger real macOS link-click path via NSWorkspace.open targeted at Lil Chromium Perf
      const launchRes = await probe.call({ c: "open-url", bundleId: PERF_BUNDLE, url });
      const t0Epoch = launchRes.epoch;
      const t0Now = launchRes.t;

      // Wait until page renders + receives focus OR timeout 2200ms
      let rafEv = null, focusEv = null, keyEv = null;
      const deadline = Date.now() + 2200;
      while (Date.now() < deadline) {
        if (!rafEv) rafEv = srv.events.find((e) => e.tag === tag && e.kind === "raf");
        if (!focusEv) focusEv = srv.events.find((e) => e.tag === tag && (e.kind === "win-focus" || e.kind === "focused-on-load"));
        if (rafEv && focusEv) break;
        await sleep(15);
      }

      // Let any via-hop settle before posting probe keystroke
      await sleep(250);
      const { log: openLog } = await probe.call({ c: "stop" });
      const swOpenEvents = await chrome.ev(`self.__perfEvents.splice(0)`);
      const allWins = await chrome.ev(`chrome.windows.getAll()`);
      const lil = allWins.find((w) => !oldWinIds.has(w.id));

      // Verify our lil is frontmost before typing a test key to prove it takes typing
      const afterOpenSnap = await probe.snap();
      const afterOpenOrder = getOrder(afterOpenSnap);
      const lilIsFront = afterOpenSnap.front === chrome.pid && !nameByWid[afterOpenOrder[0]];
      const openFocusPass = Boolean(lil?.focused && lilIsFront && fmtOrder(afterOpenOrder.slice(1)) === beforeOrder);

      let keyAccepted = false;
      if (lilIsFront && lil) {
        await guard.assertOwnerAway();
        guard.markOwnInput();
        await probe.call({ c: "key", code: 0, flags: 0, pid: 0 }); // 'a'
        try {
          keyEv = await srv.waitFor((e) => e.tag === tag && e.kind === "keydown" && e.key === "a", 500);
          keyAccepted = true;
        } catch {}
      }

      // Compute settled visible+front time from probe log
      const lastOpenEntry = openLog.at(-1);
      const settledIdx = openLog.findIndex((_, idx) =>
        openLog.slice(idx).every((e) => e.front === lastOpenEntry.front && fmtOrder(e.order) === fmtOrder(lastOpenEntry.order))
      );
      const tVisibleSettledMs = settledIdx >= 0 ? openLog[settledIdx].t - t0Now : NaN;
      const tFirstVisibleEntry = openLog.find((e) => !nameByWid[e.order[0]]);
      const tFirstVisibleMs = tFirstVisibleEntry ? tFirstVisibleEntry.t - t0Now : NaN;
      const tDomFocusMs = focusEv ? focusEv.serverTs - t0Epoch : NaN;
      const tRafMs = rafEv ? rafEv.serverTs - t0Epoch : NaN;
      const tVisibleAndTypeableMs = Number.isFinite(tVisibleSettledMs) && Number.isFinite(tDomFocusMs)
        ? Math.max(tVisibleSettledMs, tDomFocusMs, Number.isFinite(tRafMs) ? tRafMs : 0)
        : tVisibleSettledMs;

      const swByEv = (name) => swOpenEvents.find((e) => e.ev === name)?.ts;
      const hops = {
        toSwOpenMs: swByEv("from_host_open") ? swByEv("from_host_open") - t0Epoch : null,
        preCreateMs: (swByEv("win_create_start") && swByEv("from_host_open")) ? swByEv("win_create_start") - swByEv("from_host_open") : null,
        winCreateMs: (swByEv("win_create_done") && swByEv("win_create_start")) ? swByEv("win_create_done") - swByEv("win_create_start") : null,
        frontRoundTripMs: (swByEv("from_host_focus-lil") && swByEv("to_host_front-lil")) ? swByEv("from_host_focus-lil") - swByEv("to_host_front-lil") : null,
        usedVia: Boolean(swOpenEvents.find((e) => e.ev === "from_host_focus-lil")?.via),
        usedRaise: Boolean(swOpenEvents.find((e) => e.ev === "to_host_front-lil" && e.raise)),
      };

      const openRec = {
        layout,
        i,
        openFocusPass,
        keyAccepted,
        tFirstVisibleMs,
        tVisibleSettledMs,
        tRafMs,
        tDomFocusMs,
        tVisibleAndTypeableMs,
        hops,
      };
      results.open[layout].push(openRec);

      // --- CLOSE MEASUREMENT ---
      let closeRec = null;
      if (lil) {
        await sleep(250);
        const beforeCloseSnap = await probe.snap();
        const beforeCloseOrder = fmtOrder(getOrder(beforeCloseSnap));
        const lilStillFront = beforeCloseSnap.front === chrome.pid && !nameByWid[getOrder(beforeCloseSnap)[0]];

        if (lilStillFront) {
          E.log.length = 0;
          await chrome.ev(`self.__perfEvents.splice(0)`);
          await probe.call({ c: "rec", pids });
          const tCloseEpoch = Date.now();
          const tCloseNow = (await probe.now()).t;

          await guard.assertOwnerAway();
          guard.markOwnInput();
          let tCloseEpochActual = tCloseEpoch;
          let tCloseNowActual = tCloseNow;
          let tReleaseEpoch = null;
          if (closeMethod === "hover") {
            tCloseEpochActual = Date.now();
            tCloseNowActual = (await probe.now()).t;
            await chrome.ev(`closeLil(${lil.id}, "perf-bench")`);
          } else if (closeMethod === "cmdw") {
            // Confirm lil is still front right before key
            const chk = await probe.snap();
            if (chk.front === chrome.pid && !nameByWid[getOrder(chk)[0]]) {
              const kr = await probe.call({ c: "key", code: 13, flags: 0x100000, pid: 0 }); // ⌘W
              tCloseEpochActual = kr.epoch;
              tCloseNowActual = kr.t;
            }
          } else if (closeMethod === "red") {
            const x = lil.left + 16, y = lil.top + 16;
            const chk = await probe.snap();
            if (chk.front === chrome.pid && !nameByWid[getOrder(chk)[0]]) {
              const mr = await probe.call({ c: "mouse-press-release", x, y, holdMs: 85 });
              tCloseEpochActual = mr.epochDown;
              tCloseNowActual = mr.tDown;
              tReleaseEpoch = mr.epochUp;
            }
          }

          // Wait up to 900ms for E to become key
          const closeDeadline = Date.now() + 900;
          while (Date.now() < closeDeadline) {
            if (E.log.some((e) => e.msg.startsWith("key "))) break;
            await sleep(10);
          }
          await sleep(550);
          const { log: closeLog } = await probe.call({ c: "stop" });
          const afterCloseSnap = await probe.snap();
          const afterCloseOrder = fmtOrder(getOrder(afterCloseSnap));
          const expectedAfterClose = beforeCloseOrder.split(" ").slice(1).join(" ");

          // Verify E actually takes a keystroke now
          let priorKeyAccepted = false;
          if (afterCloseSnap.front === E.pid) {
            await guard.assertOwnerAway();
            guard.markOwnInput();
            await probe.call({ c: "key", code: 6, flags: 0, pid: 0 }); // 'z'
            await sleep(80);
            priorKeyAccepted = E.log.some((e) => e.msg.startsWith("keydown 6"));
          }

          const eKeyEv = E.log.find((e) => e.msg.startsWith("key "));
          const eActiveEv = E.log.find((e) => e.msg === "active");
          const closeFocusPass = afterCloseSnap.front === E.pid && afterCloseOrder === expectedAfterClose;
          const lastClose = closeLog.at(-1);
          const closeSettledIdx = closeLog.findIndex((_, idx) =>
            closeLog.slice(idx).every((e) => e.front === lastClose.front && fmtOrder(e.order) === fmtOrder(lastClose.order))
          );

          closeRec = {
            layout,
            closeMethod,
            i,
            closeFocusPass,
            beforeCloseOrder,
            afterCloseOrder,
            expectedAfterClose,
            priorKeyAccepted,
            tPriorKeyMs: eKeyEv ? eKeyEv.epoch - tCloseEpochActual : NaN,
            tPriorActiveMs: eActiveEv ? eActiveEv.epoch - tCloseEpochActual : NaN,
            tSettledMs: closeSettledIdx >= 0 ? closeLog[closeSettledIdx].t - tCloseNowActual : NaN,
            tFromReleaseMs: tReleaseEpoch && eKeyEv ? (eKeyEv.epoch - tReleaseEpoch) : undefined,
          };
          if (!results.close[closeMethod]) results.close[closeMethod] = [];
          results.close[closeMethod].push(closeRec);
        }

        // Cleanup any leftover popups
        for (const w of await chrome.ev(`chrome.windows.getAll().then(a => a.filter(w => w.type === "popup"))`)) {
          await chrome.ev(`chrome.windows.remove(${w.id})`).catch(() => {});
        }
        await sleep(200);
      }

      results.rawRuns.push({ open: openRec, close: closeRec });
      console.error(
        `[${label}] ${layout}#${i} open=${openRec.openFocusPass ? "PASS" : "FAIL"}(key=${openRec.keyAccepted}) ` +
        `vis+type=${openRec.tVisibleAndTypeableMs?.toFixed(0)}ms (toSW=${hops.toSwOpenMs}ms swPre=${hops.preCreateMs}ms create=${hops.winCreateMs}ms front=${hops.frontRoundTripMs}ms via=${hops.usedVia}) | ` +
        `close:${closeMethod}=${closeRec?.closeFocusPass ? "PASS" : "FAIL"}(key=${closeRec?.priorKeyAccepted}) priorKey=${closeRec?.tPriorKeyMs?.toFixed(0)}ms` +
        (closeRec && !closeRec.closeFocusPass ? ` [got="${closeRec.afterCloseOrder}" want="${closeRec.expectedAfterClose}"]` : "")
      );
    }
  }

  // Summarize
  const summary = { label, reps, open: {}, close: {} };
  for (const [layout, arr] of Object.entries(results.open)) {
    const ok = arr.filter((r) => r.openFocusPass);
    summary.open[layout] = {
      pass: `${ok.length}/${arr.length}`,
      keyAccepted: `${arr.filter((r) => r.keyAccepted).length}/${arr.length}`,
      visibleAndTypeable: stats(ok.map((r) => r.tVisibleAndTypeableMs).filter(Number.isFinite)),
      visibleSettled: stats(ok.map((r) => r.tVisibleSettledMs).filter(Number.isFinite)),
      domFocus: stats(ok.map((r) => r.tDomFocusMs).filter(Number.isFinite)),
      preCreate: stats(ok.map((r) => r.hops.preCreateMs).filter((x) => x !== null)),
      winCreate: stats(ok.map((r) => r.hops.winCreateMs).filter((x) => x !== null)),
      frontRoundTrip: stats(ok.map((r) => r.hops.frontRoundTripMs).filter((x) => x !== null)),
      viaCount: ok.filter((r) => r.hops.usedVia).length,
      raiseCount: ok.filter((r) => r.hops.usedRaise).length,
    };
  }
  for (const [m, arr] of Object.entries(results.close)) {
    const ok = arr.filter((r) => r.closeFocusPass);
    summary.close[m] = {
      pass: `${ok.length}/${arr.length}`,
      priorKeyAccepted: `${arr.filter((r) => r.priorKeyAccepted).length}/${arr.length}`,
      priorKeyMs: stats(ok.map((r) => r.tPriorKeyMs).filter(Number.isFinite)),
      settledMs: stats(ok.map((r) => r.tSettledMs).filter(Number.isFinite)),
    };
  }

  const outPath = path.join(RIG_DIR, "results", `link-close-${label}.json`);
  fs.writeFileSync(outPath, JSON.stringify({ summary, results }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  E?.kill();
  X?.kill();
  if (chrome) await chrome.close();
  try { appProc?.kill(); } catch {}
  probe.kill();
  await srv.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
