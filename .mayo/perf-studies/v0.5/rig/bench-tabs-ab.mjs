#!/usr/bin/env node
// bench-tabs-ab.mjs <label> [trials=5] [tabCount=20]
// Rigorously measures ordinary-tab cost across `trials` fresh Chrome launches:
//   - Opens `tabCount` distinct-origin tabs (`site-1..N.localhost`) identically via chrome.tabs.create
//   - Verifies via CDP Runtime.enable on a sampled ordinary tab how many isolated worlds exist
//   - Measures total renderer phys_footprint delta, per-renderer MB, and SW IPC counts

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Chrome, Probe, launchPerfApp, measureChromeTree, PERF_EXT, RIG_DIR, sleep, stats } from "./harness.mjs";
import { startServer } from "./server.mjs";

const label = process.argv[2] ?? "baseline";
const trials = +(process.argv[3] ?? 5);
const tabCount = +(process.argv[4] ?? 20);

const probe = new Probe();
const srv = await startServer();

const runs = [];
try {
  for (let t = 0; t < trials; t++) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), `lil-perf-tabab-${label}-${t}-`));
    let appProc, chrome;
    try {
      appProc = launchPerfApp();
      await sleep(700);
      chrome = await Chrome.start({ profile, ext: PERF_EXT });
      await sleep(1200);
      for (let i = 0; i < 30; i++) {
        const ok = await chrome.ev(`Boolean(port && typeof browserPid === "number")`).catch(() => false);
        if (ok) break;
        await sleep(100);
      }

      await chrome.ev(`(() => {
        self.__ipc = { storageLocalGet: 0, storageSessionGet: 0, contextMenusUpdate: 0, isEphemeral: 0 };
        const wrap = (obj, k, key) => { const o = obj[k].bind(obj); obj[k] = (...a) => { self.__ipc[key]++; return o(...a); }; };
        wrap(chrome.storage.local, "get", "storageLocalGet");
        wrap(chrome.storage.session, "get", "storageSessionGet");
        wrap(chrome.contextMenus, "update", "contextMenusUpdate");
        chrome.runtime.onMessage.addListener((m) => { if (m?.action === "isEphemeral") self.__ipc.isEphemeral++; });
        return true;
      })()`);

      const before = await measureChromeTree(probe, chrome.pid);
      const tabIds = [];
      for (let i = 1; i <= tabCount; i++) {
        const tab = await chrome.ev(`chrome.tabs.create({ url: "http://site-${i}.localhost:${srv.port}/page/${i}", active: false })`);
        tabIds.push(tab.id);
        await sleep(50);
      }
      // Wait for all tabs to complete
      const end = Date.now() + 10000;
      while (Date.now() < end) {
        const done = await chrome.ev(`(async () => {
          const tabs = await Promise.all(${JSON.stringify(tabIds)}.map(id => chrome.tabs.get(id).catch(() => null)));
          return tabs.every(t => t && t.status === "complete");
        })()`);
        if (done) break;
        await sleep(100);
      }
      await sleep(2500);

      // Inspect isolated worlds on site-1.localhost via CDP Runtime.enable
      const targets = (await chrome.send("Target.getTargets", { filter: [{}] })).targetInfos;
      const sampleTarget = targets.find((x) => x.type === "page" && x.url.includes("site-1.localhost"));
      let extWorldsOnOrdinaryTab = 0;
      if (sampleTarget) {
        const sid = (await chrome.send("Target.attachToTarget", { targetId: sampleTarget.targetId, flatten: true })).sessionId;
        const ctxs = [];
        const onMsg = (m) => { if (m.sessionId === sid && m.method === "Runtime.executionContextCreated") ctxs.push(m.params.context); };
        chrome.on.push(onMsg);
        await chrome.send("Runtime.enable", {}, sid);
        await sleep(150);
        extWorldsOnOrdinaryTab = ctxs.filter((c) => c.auxData?.isDefault === false && c.origin.includes(chrome.extId)).length;
      }

      const after = await measureChromeTree(probe, chrome.pid);
      const ipc = await chrome.ev(`({ ...self.__ipc })`);
      const addedRenderers = after.renderer.count - before.renderer.count;
      const deltaRendererMB = after.renderer.physMB - before.renderer.physMB;
      const mbPerAddedRenderer = addedRenderers > 0 ? deltaRendererMB / addedRenderers : NaN;
      const rec = {
        trial: t,
        addedRenderers,
        deltaRendererMB: +deltaRendererMB.toFixed(2),
        mbPerAddedRenderer: +mbPerAddedRenderer.toFixed(3),
        deltaTotalMB: +(after.totalPhysMB - before.totalPhysMB).toFixed(2),
        extWorldsOnOrdinaryTab,
        ipc,
      };
      runs.push(rec);
      console.error(
        `[${label}] trial#${t} +${addedRenderers} renderers: deltaRend=${rec.deltaRendererMB}MB (${rec.mbPerAddedRenderer}MB/tab) ` +
        `extWorlds=${extWorldsOnOrdinaryTab} isEph=${ipc.isEphemeral} stLocalGet=${ipc.storageLocalGet}`
      );
    } finally {
      if (chrome) await chrome.close();
      try { appProc?.kill(); } catch {}
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }

  const summary = {
    label,
    trials,
    tabCount,
    deltaRendererMB: stats(runs.map((r) => r.deltaRendererMB)),
    mbPerAddedRenderer: stats(runs.map((r) => r.mbPerAddedRenderer).filter(Number.isFinite)),
    deltaTotalMB: stats(runs.map((r) => r.deltaTotalMB)),
    extWorldsOnOrdinaryTab: runs.map((r) => r.extWorldsOnOrdinaryTab),
    isEphemeralPer20Tabs: runs.map((r) => r.ipc.isEphemeral),
    storageLocalGetPer20Tabs: runs.map((r) => r.ipc.storageLocalGet),
  };
  fs.writeFileSync(path.join(RIG_DIR, "results", `tabs-ab-${label}.json`), JSON.stringify({ summary, runs }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  probe.kill();
  await srv.close();
}
