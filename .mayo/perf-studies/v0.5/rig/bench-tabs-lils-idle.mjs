#!/usr/bin/env node
// bench-tabs-lils-idle.mjs [label=baseline] [--no-ext]
// Measures live on real Chrome + Lil Chromium Perf.app:
//   1. Cost to 20 distinct-origin ordinary browser tabs (renderer/ext-renderer/GPU RAM + SW IPC counts)
//   2. Cost of 1, 5, 10 open lils (renderer + GPU + ext-renderer RAM)
//   3. Cost of 1, 5, 10 napping lils (renderer + GPU + ext-renderer RAM + IndexedDB Blob bytes)
//   4. Idle CPU, wakeups, disk writes (30s window via proc_pid_rusage + SW alarm/IDB counts)
//   5. Window drag write storm (30 onBoundsChanged on normal window & lil window)

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Chrome, Probe, launchPerfApp, measureChromeTree, footprintMB,
  PERF_EXT, RIG_DIR, sleep,
} from "./harness.mjs";
import { startServer } from "./server.mjs";

const label = process.argv[2] ?? "baseline";
const noExt = process.argv.includes("--no-ext");

const probe = new Probe();
const srv = await startServer();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lil-perf-tabs-"));

let appProc, chrome;

async function waitTabsComplete(chrome, tabIds, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const done = await chrome.ev(`(async () => {
      const ids = ${JSON.stringify(tabIds)};
      const tabs = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)));
      return tabs.every(t => t && t.status === "complete");
    })()`);
    if (done) return;
    await sleep(100);
  }
}

try {
  if (!noExt) {
    appProc = launchPerfApp();
    await sleep(900);
  }

  chrome = await Chrome.start({ profile, ext: noExt ? null : PERF_EXT });
  await sleep(1400);

  if (!noExt) {
    for (let i = 0; i < 40; i++) {
      const ok = await chrome.ev(`Boolean(port && typeof browserPid === "number")`).catch(() => false);
      if (ok) break;
      await sleep(150);
    }
  }

  const hostPid = !noExt
    ? +execFileSync("pgrep", ["-f", "Lil Chromium Perf.app/Contents/MacOS/lilchromium-host"], { encoding: "utf8" }).trim().split("\n")[0]
    : null;

  // Instrument SW IPC counters (when extension is loaded)
  if (!noExt) {
    await chrome.ev(`(() => {
      self.__ipc = { storageLocalGet: 0, storageLocalSet: 0, storageSessionGet: 0, storageSessionSet: 0, contextMenusUpdate: 0, isEphemeral: 0, loadHoverbar: 0, idbOpen: 0, displayGetInfo: 0 };
      const wrap = (obj, k, key) => {
        if (!obj || typeof obj[k] !== "function") return;
        const orig = obj[k].bind(obj);
        obj[k] = (...a) => { self.__ipc[key]++; return orig(...a); };
      };
      wrap(chrome.storage.local, "get", "storageLocalGet");
      wrap(chrome.storage.local, "set", "storageLocalSet");
      wrap(chrome.storage.session, "get", "storageSessionGet");
      wrap(chrome.storage.session, "set", "storageSessionSet");
      wrap(chrome.contextMenus, "update", "contextMenusUpdate");
      wrap(chrome.system?.display, "getInfo", "displayGetInfo");
      const origIdb = indexedDB.open.bind(indexedDB);
      indexedDB.open = (...a) => { self.__ipc.idbOpen++; return origIdb(...a); };
      chrome.runtime.onMessage.addListener((m) => {
        if (m?.action === "isEphemeral") self.__ipc.isEphemeral++;
        if (m?.action === "loadHoverbar") self.__ipc.loadHoverbar++;
      });
      self.__resetIpc = () => { for (const k of Object.keys(self.__ipc)) self.__ipc[k] = 0; };
      return true;
    })()`);
  }

  const results = { label, noExt };

  // =========================================================================
  // 1. COST TO ORDINARY BROWSER TABS (20 distinct origins: site-1..20.localhost)
  // =========================================================================
  const beforeTabsTree = await measureChromeTree(probe, chrome.pid);
  if (!noExt) await chrome.ev(`self.__resetIpc()`);

  const N_TABS = 20;
  if (noExt) {
    // Use CDP Target.createTarget when no extension is loaded
    for (let i = 1; i <= N_TABS; i++) {
      await chrome.send("Target.createTarget", { url: `http://site-${i}.localhost:${srv.port}/page/${i}` });
      await sleep(80);
    }
    await sleep(3000);
  } else {
    const tabIds = [];
    for (let i = 1; i <= N_TABS; i++) {
      const t = await chrome.ev(`chrome.tabs.create({ url: "http://site-${i}.localhost:${srv.port}/page/${i}", active: ${i === N_TABS} })`);
      tabIds.push(t.id);
      await sleep(60);
    }
    await waitTabsComplete(chrome, tabIds);
    await sleep(2500);
    results.ordinaryTabsIpc = await chrome.ev(`({ ...self.__ipc })`);
  }

  const afterTabsTree = await measureChromeTree(probe, chrome.pid);
  results.ordinaryTabs = {
    tabCount: N_TABS,
    before: {
      rendererCount: beforeTabsTree.renderer.count,
      rendererPhysMB: +beforeTabsTree.renderer.physMB.toFixed(2),
      extRendererPhysMB: +beforeTabsTree.extRenderer.physMB.toFixed(2),
      gpuPhysMB: +beforeTabsTree.gpu.physMB.toFixed(2),
      browserPhysMB: +beforeTabsTree.browser.physMB.toFixed(2),
      totalPhysMB: +beforeTabsTree.totalPhysMB.toFixed(2),
    },
    after: {
      rendererCount: afterTabsTree.renderer.count,
      rendererPhysMB: +afterTabsTree.renderer.physMB.toFixed(2),
      perRendererAvgMB: +(afterTabsTree.renderer.physMB / Math.max(1, afterTabsTree.renderer.count)).toFixed(2),
      extRendererPhysMB: +afterTabsTree.extRenderer.physMB.toFixed(2),
      gpuPhysMB: +afterTabsTree.gpu.physMB.toFixed(2),
      browserPhysMB: +afterTabsTree.browser.physMB.toFixed(2),
      totalPhysMB: +afterTabsTree.totalPhysMB.toFixed(2),
    },
    deltaTotalMB: +(afterTabsTree.totalPhysMB - beforeTabsTree.totalPhysMB).toFixed(2),
    deltaRendererMB: +(afterTabsTree.renderer.physMB - beforeTabsTree.renderer.physMB).toFixed(2),
  };
  console.error(
    `[${label}] 20 ordinary tabs: renderers=${afterTabsTree.renderer.count} ` +
    `rendererRAM=${afterTabsTree.renderer.physMB.toFixed(1)}MB (avg ${results.ordinaryTabs.after.perRendererAvgMB}MB/proc) ` +
    `total=${afterTabsTree.totalPhysMB.toFixed(1)}MB ipc=${JSON.stringify(results.ordinaryTabsIpc || {})}`
  );

  // Close the 20 tabs back down to 1 about:blank tab
  if (noExt) {
    const targets = (await chrome.send("Target.getTargets", { filter: [{}] })).targetInfos.filter((t) => t.type === "page");
    for (const t of targets.slice(1)) await chrome.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
  } else {
    await chrome.ev(`(async () => {
      const tabs = await chrome.tabs.query({});
      for (const t of tabs.slice(1)) await chrome.tabs.remove(t.id).catch(() => {});
    })()`);
  }
  await sleep(2000);

  if (!noExt) {
    // =========================================================================
    // 2. COST OF OPEN LILS (1, 5, 10) & NAPPING LILS (1, 5, 10)
    // =========================================================================
    const baseBeforeLils = await measureChromeTree(probe, chrome.pid);
    await chrome.ev(`self.__resetIpc()`);

    const openLilIds = [];
    const openSnapshots = {};
    for (const targetCount of [1, 5, 10]) {
      while (openLilIds.length < targetCount) {
        const k = openLilIds.length + 1;
        const win = await chrome.ev(`(async () => {
          const url = "http://lil-${k}.localhost:${srv.port}/rich?tag=open-${k}";
          const w = await chrome.windows.create({ url, type: "popup", left: 200 + (${k} * 30), top: 150 + (${k} * 25), width: 1100, height: 800, focused: true });
          await registerWindow(w.id, { url, bounds: { left: w.left, top: w.top, width: w.width, height: w.height }, expiry: "never", lastInteraction: Date.now() });
          return w;
        })()`);
        openLilIds.push(win.id);
        await sleep(300);
      }
      await sleep(1800);
      const tree = await measureChromeTree(probe, chrome.pid);
      openSnapshots[targetCount] = {
        rendererCount: tree.renderer.count,
        rendererPhysMB: +tree.renderer.physMB.toFixed(2),
        extRendererPhysMB: +tree.extRenderer.physMB.toFixed(2),
        gpuPhysMB: +tree.gpu.physMB.toFixed(2),
        totalPhysMB: +tree.totalPhysMB.toFixed(2),
        deltaTotalMB: +(tree.totalPhysMB - baseBeforeLils.totalPhysMB).toFixed(2),
        deltaRendererMB: +(tree.renderer.physMB - baseBeforeLils.renderer.physMB).toFixed(2),
        deltaGpuMB: +(tree.gpu.physMB - baseBeforeLils.gpu.physMB).toFixed(2),
      };
      console.error(
        `[${label}] ${targetCount} open lils: total=${tree.totalPhysMB.toFixed(1)}MB (+${openSnapshots[targetCount].deltaTotalMB}MB) ` +
        `renderer=${tree.renderer.physMB.toFixed(1)}MB gpu=${tree.gpu.physMB.toFixed(1)}MB ext=${tree.extRenderer.physMB.toFixed(1)}MB`
      );
    }
    const openLilsIpc = await chrome.ev(`({ ...self.__ipc })`);
    results.openLils = {
      baseMB: +baseBeforeLils.totalPhysMB.toFixed(2),
      snapshots: openSnapshots,
      ipc: openLilsIpc,
    };

    // Now NAP those lils (1, 5, 10) using sleepLil!
    const napSnapshots = {};
    let nappedCount = 0;
    for (const targetCount of [1, 5, 10]) {
      while (nappedCount < targetCount) {
        const wid = openLilIds[nappedCount];
        // Focus briefly so captureVisibleTab succeeds reliably
        await chrome.ev(`(async () => {
          await chrome.windows.update(${wid}, { focused: true });
          await new Promise(r => setTimeout(r, 150));
          await sleepLil(${wid}, { manual: true });
        })()`);
        nappedCount++;
        await sleep(700);
      }
      await sleep(2000);
      const tree = await measureChromeTree(probe, chrome.pid);
      // Measure IndexedDB capture blob sizes
      const idbInfo = await chrome.ev(`(async () => {
        const db = await new Promise((ok, no) => {
          const r = indexedDB.open("lil-sleep", 1);
          r.onsuccess = () => ok(r.result);
          r.onerror = () => no(r.error);
        });
        const tx = db.transaction("captures", "readonly");
        const store = tx.objectStore("captures");
        const all = await new Promise((ok, no) => { const r = store.getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        db.close();
        const sizes = all.map(b => b?.size || 0);
        return { count: sizes.length, totalKB: +(sizes.reduce((a, b) => a + b, 0) / 1024).toFixed(1), avgKB: sizes.length ? +(sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024).toFixed(1) : 0 };
      })()`);
      napSnapshots[targetCount] = {
        rendererCount: tree.renderer.count,
        rendererPhysMB: +tree.renderer.physMB.toFixed(2),
        extRendererCount: tree.extRenderer.count,
        extRendererPhysMB: +tree.extRenderer.physMB.toFixed(2),
        gpuPhysMB: +tree.gpu.physMB.toFixed(2),
        totalPhysMB: +tree.totalPhysMB.toFixed(2),
        deltaFromBaseMB: +(tree.totalPhysMB - baseBeforeLils.totalPhysMB).toFixed(2),
        deltaExtMB: +(tree.extRenderer.physMB - baseBeforeLils.extRenderer.physMB).toFixed(2),
        deltaGpuMB: +(tree.gpu.physMB - baseBeforeLils.gpu.physMB).toFixed(2),
        idb: idbInfo,
      };
      console.error(
        `[${label}] ${targetCount} napping lils: total=${tree.totalPhysMB.toFixed(1)}MB (+${napSnapshots[targetCount].deltaFromBaseMB}MB) ` +
        `extRend=${tree.extRenderer.physMB.toFixed(1)}MB(+${napSnapshots[targetCount].deltaExtMB}) gpu=${tree.gpu.physMB.toFixed(1)}MB(+${napSnapshots[targetCount].deltaGpuMB}) ` +
        `idb=${idbInfo.count} blobs avg=${idbInfo.avgKB}KB`
      );
    }
    results.nappingLils = { baseMB: +baseBeforeLils.totalPhysMB.toFixed(2), snapshots: napSnapshots };

    // Close all napping lils before drag & idle tests
    for (const wid of openLilIds) {
      await chrome.ev(`chrome.windows.remove(${wid})`).catch(() => {});
    }
    await sleep(1500);

    // =========================================================================
    // 3. WINDOW DRAG WRITE STORM (30 bounds updates on normal window & lil window)
    // =========================================================================
    const [normWin] = await chrome.ev(`chrome.windows.getAll()`);
    await chrome.ev(`self.__resetIpc()`);
    for (let k = 0; k < 30; k++) {
      await chrome.ev(`chrome.windows.update(${normWin.id}, { left: ${120 + k * 4}, top: ${200 + k * 2} })`);
      await sleep(18);
    }
    await sleep(350);
    const normalDragIpc = await chrome.ev(`({ ...self.__ipc })`);

    const dragLil = await chrome.ev(`(async () => {
      const url = "http://127.0.0.1:${srv.port}/page/drag";
      const w = await chrome.windows.create({ url, type: "popup", left: 300, top: 200, width: 900, height: 650 });
      await registerWindow(w.id, { url, bounds: { left: w.left, top: w.top, width: w.width, height: w.height }, expiry: "never", lastInteraction: Date.now() });
      return w;
    })()`);
    await sleep(400);
    await chrome.ev(`self.__resetIpc()`);
    const ruDragBefore = await probe.rusage([chrome.pid]);
    for (let k = 0; k < 30; k++) {
      await chrome.ev(`chrome.windows.update(${dragLil.id}, { left: ${300 + k * 4}, top: ${200 + k * 2}, width: ${900 + (k % 2) * 2} })`);
      await sleep(18);
    }
    await sleep(450);
    const ruDragAfter = await probe.rusage([chrome.pid]);
    const lilDragIpc = await chrome.ev(`({ ...self.__ipc })`);
    await chrome.ev(`chrome.windows.remove(${dragLil.id})`).catch(() => {});
    await sleep(500);

    results.dragStorm = {
      normalWindow30Events: normalDragIpc,
      lilWindow30Events: lilDragIpc,
      chromeDiskWriteKB: +((ruDragAfter.stats[0].diskWrite - ruDragBefore.stats[0].diskWrite) / 1024).toFixed(1),
    };
    console.error(
      `[${label}] Drag 30 events: normal=(get=${normalDragIpc.storageLocalGet}, set=${normalDragIpc.storageLocalSet}) ` +
      `lil=(get=${lilDragIpc.storageLocalGet}, set=${lilDragIpc.storageLocalSet}) chromeDiskWrite=${results.dragStorm.chromeDiskWriteKB}KB`
    );

    // =========================================================================
    // 4. IDLE CPU, WAKEUPS, DISK WRITES (65s window to catch 1-min sweep alarm!)
    // =========================================================================
    if (!process.argv.includes("--skip-idle")) {
    await sleep(1000);
    await chrome.ev(`self.__resetIpc()`);
    const watchPids = [appProc.pid, hostPid, chrome.pid];
    const ruIdle0 = (await probe.rusage(watchPids)).stats;
    const tIdle0 = Date.now();
    // Run 65s idle so the 1-minute lil-sweep alarm fires at least once
    await sleep(65000);
    const elapsedSec = (Date.now() - tIdle0) / 1000;
    const ruIdle1 = (await probe.rusage(watchPids)).stats;
    const idleIpc = await chrome.ev(`({ ...self.__ipc })`);

    const diffRu = (name, a, b) => ({
      name,
      cpuMs: +(((b.userNs - a.userNs) + (b.sysNs - a.sysNs)) / 1e6).toFixed(2),
      cpuPct: +((((b.userNs - a.userNs) + (b.sysNs - a.sysNs)) / 1e9 / elapsedSec) * 100).toFixed(3),
      idleWkupsPerMin: +(((b.idleWkups - a.idleWkups) / elapsedSec) * 60).toFixed(1),
      intrWkupsPerMin: +(((b.intrWkups - a.intrWkups) / elapsedSec) * 60).toFixed(1),
      diskWriteKB: +((b.diskWrite - a.diskWrite) / 1024).toFixed(1),
    });

    results.idle65s = {
      elapsedSec: +elapsedSec.toFixed(1),
      app: diffRu("LilChromiumApp", ruIdle0[0], ruIdle1[0]),
      host: diffRu("lilchromium-host", ruIdle0[1], ruIdle1[1]),
      chromeBrowser: diffRu("ChromeBrowser", ruIdle0[2], ruIdle1[2]),
      swIpc: idleIpc,
    };
    console.error(`[${label}] Idle ${elapsedSec.toFixed(0)}s:`, JSON.stringify(results.idle65s));
    }
  }

  const outPath = path.join(RIG_DIR, "results", `tabs-lils-idle-${label}${noExt ? "-noext" : ""}.json`);
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  if (chrome) await chrome.close();
  try { appProc?.kill(); } catch {}
  probe.kill();
  await srv.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
