#!/usr/bin/env node
// bench-hoverbar.mjs [label=baseline] [historyCount=40000] [reps=6]
// Measures live hoverbar reveal (pointer hover & ⌘L) and omnibox first suggestion
// + subsequent keystroke-to-suggestion latency on real Chrome with synthetic history.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Chrome, Probe, ScreenGuard, cua, launchPerfApp,
  RIG_DIR, sleep, stats,
} from "./harness.mjs";
import { createProfileWithHistory } from "./gen-history.mjs";
import { startServer } from "./server.mjs";

const label = process.argv[2] ?? "baseline";
const historyCount = +(process.argv[3] ?? 40000);
const reps = +(process.argv[4] ?? 6);

const probe = new Probe();
const guard = new ScreenGuard(probe);
const srv = await startServer();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lil-perf-hb-"));

let appProc, chrome;

try {
  await guard.assertOwnerAway();
  const seeded = await createProfileWithHistory(profile, historyCount);
  console.error(`[${label}] Seeded ${seeded.count} URLs for hoverbar test.`);

  appProc = launchPerfApp();
  await sleep(900);
  chrome = await Chrome.start({ profile });
  await sleep(1400);

  for (let i = 0; i < 40; i++) {
    const ok = await chrome.ev(`Boolean(port && typeof browserPid === "number")`).catch(() => false);
    if (ok) break;
    await sleep(150);
  }

  // Hook SW omnibox + loadHoverbar IPCs
  await chrome.ev(`(() => {
    self.__hbLog = [];
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && (msg.action === "loadHoverbar" || msg.action === "omnibox" || msg.action === "warmOmnibox")) {
        self.__hbLog.push({ ts: Date.now(), action: msg.action, query: msg.query });
      }
    });
    return true;
  })()`);

  const hoverRevealMs = [];
  const cmdLRevealMs = [];
  const firstSuggestionMs = [];
  const nextKeySuggestionMs = [];
  const loadHoverbarCountsBeforeReveal = [];

  for (let i = 0; i < reps; i++) {
    await guard.assertOwnerAway();
    await chrome.ev(`self.__hbLog.splice(0)`);
    // Reset suggestionBurst cache between reps so first suggestion reflects a real fresh typing burst
    await chrome.ev(`typeof suggestionBurst !== "undefined" && (suggestionBurst = null)`);

    // Create a fresh registered lil on Screen 0 via the worker's openLil
    const url = `http://127.0.0.1:${srv.port}/rich?tag=hb-${i}`;
    const lil = await chrome.ev(`(async () => {
      await openLil({ url: ${JSON.stringify(url)}, left: 400, top: 250 });
      await new Promise(r => setTimeout(r, 700));
      const wins = await chrome.windows.getAll({ populate: true });
      return wins.find(w => w.type === "popup" && w.tabs?.[0]?.url?.includes("hb-${i}"));
    })()`);
    if (!lil) throw new Error("Failed to open lil for hoverbar test");

    // Check how many loadHoverbar calls fired BEFORE any hover/⌘L
    const preLog = await chrome.ev(`self.__hbLog.filter(x => x.action === "loadHoverbar").length`);
    loadHoverbarCountsBeforeReveal.push(preLog);

    // Attach CDP to the lil tab's target so we can inspect shadow DOM inside the page!
    // NOTE: overlay.js uses closed shadow DOM (`attachShadow({ mode: "closed" })`).
    // Using CDP Runtime.evaluate in the extension's isolated world OR hooking Element.prototype.attachShadow
    // via a tiny preload? Even better: CDP Page.addScriptToEvaluateOnNewDocument doesn't touch isolated world,
    // wait: we CAN find the isolated world ExecutionContext via CDP Runtime.enable!
    // Let's attach to the lil tab target and inspect the hoverbar host element / DOM!
    const targets = (await chrome.send("Target.getTargets", { filter: [{}] })).targetInfos;
    const pageTarget = targets.find((t) => t.type === "page" && t.url.includes(`hb-${i}`));
    if (!pageTarget) throw new Error("No page target for lil");
    const pageSid = (await chrome.send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true })).sessionId;

    // Collect execution contexts (including the extension's isolated world!)
    const contexts = [];
    const onMsg = (m) => {
      if (m.sessionId === pageSid && m.method === "Runtime.executionContextCreated") {
        contexts.push(m.params.context);
      }
    };
    chrome.on.push(onMsg);
    await chrome.send("Runtime.enable", {}, pageSid);
    await sleep(200);
    const extCtx = contexts.find((c) => c.auxData?.isDefault === false && c.origin.includes(chrome.extId));

    // Focus the lil window on screen
    await chrome.ev(`chrome.windows.update(${lil.id}, { focused: true })`);
    await sleep(250);
    // Verify our Chrome window is frontmost
    const snapBefore = await probe.snap();
    if (snapBefore.front !== chrome.pid) {
      await cua("bring_to_front", { pid: chrome.pid });
      await sleep(200);
    }

    // Move pointer to middle of lil first (away from top edge)
    const midX = lil.left + Math.floor(lil.width / 2);
    const midY = lil.top + Math.floor(lil.height / 2);
    guard.markOwnInput();
    await probe.call({ c: "mouse-move", x: midX, y: midY });
    await sleep(150);

    // Helper: evaluate inside extension isolated world of lil tab
    const evalExt = async (expr) => {
      const r = await chrome.send(
        "Runtime.evaluate",
        { expression: expr, contextId: extCtx.id, returnByValue: true, awaitPromise: true },
        pageSid
      );
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };

    // Wait for isolated world if lazy-injected (Idea 1)
    if (!extCtx) {
      for (let w = 0; w < 20; w++) {
        await sleep(50);
        const found = contexts.find((c) => c.auxData?.isDefault === false && c.origin.includes(chrome.extId));
        if (found) break;
      }
    }
    const isoCtx = contexts.find((c) => c.auxData?.isDefault === false && c.origin.includes(chrome.extId));
    if (!isoCtx) throw new Error("No extension isolated world in lil tab");

    const evalIso = async (expr) => {
      const r = await chrome.send(
        "Runtime.evaluate",
        { expression: expr, contextId: isoCtx.id, returnByValue: true, awaitPromise: true },
        pageSid
      );
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };

    // Capture shadow root reference by wrapping attachShadow in isolated world BEFORE first reveal!
    // (overlay builds bar on first reveal, so wrapping Element.prototype.attachShadow captures the closed root cleanly!)
    await evalIso(`(() => {
      if (window.__perfShadowHooked) return true;
      window.__perfShadowHooked = true;
      const orig = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(init) {
        const sr = orig.call(this, init);
        window.__perfShadowRoot = sr;
        return sr;
      };
      return true;
    })()`);

    // 1. Measure POINTER HOVER reveal: compute exact viewport top using window.outerHeight - window.innerHeight
    const chromeBarH = await evalIso(`window.outerHeight - window.innerHeight`).catch(() => 56);
    const topY = lil.top + chromeBarH + 5;
    guard.markOwnInput();
    const mvRes = await probe.call({ c: "mouse-move", x: midX, y: topY });
    const tHover0 = mvRes.epoch;

    // Poll until bar gets class "show"
    let tBarVisible = NaN;
    const hoverDeadline = Date.now() + 1200;
    while (Date.now() < hoverDeadline) {
      const vis = await evalIso(`Boolean(window.__perfShadowRoot?.querySelector(".bar.show"))`).catch(() => false);
      if (vis) { tBarVisible = Date.now() - tHover0; break; }
      await sleep(6);
    }
    if (Number.isFinite(tBarVisible)) hoverRevealMs.push(tBarVisible);

    // Move away and press Esc to hide bar before testing ⌘L + omnibox
    guard.markOwnInput();
    await probe.call({ c: "mouse-move", x: midX, y: midY });
    await sleep(100);
    await probe.call({ c: "key", code: 53, flags: 0, pid: 0 }); // Esc
    await sleep(450);

    // 2. Measure ⌘L -> bar visible + address input focused -> first suggestion + subsequent keystrokes!
    const snapCmdL = await probe.snap();
    if (snapCmdL.front === chrome.pid) {
      guard.markOwnInput();
      const cmdLRes = await probe.call({ c: "key", code: 37, flags: 0x100000, pid: 0 }); // ⌘L (keyCode 37)
      const tCmdL0 = cmdLRes.epoch;

      let tCmdLFocused = NaN;
      const cmdLDeadline = Date.now() + 1000;
      while (Date.now() < cmdLDeadline) {
        const ready = await evalIso(`(() => {
          const sr = window.__perfShadowRoot;
          if (!sr) return false;
          const inp = sr.querySelector("input.addr");
          return Boolean(sr.querySelector(".bar.show") && sr.activeElement === inp);
        })()`).catch(() => false);
        if (ready) { tCmdLFocused = Date.now() - tCmdL0; break; }
        await sleep(8);
      }
      if (Number.isFinite(tCmdLFocused)) cmdLRevealMs.push(tCmdLFocused);

      // Realistic human pause between ⌘L and typing first character (200ms)
      await sleep(200);

      // Type 'g' (keyCode 5) and measure exact ms until suggestions dropdown opens with >=1 row!
      const tFirstKey = Date.now();
      guard.markOwnInput();
      await probe.call({ c: "key", code: 5, flags: 0, pid: 0 }); // 'g'
      let tFirstSug = NaN;
      const sugDeadline = Date.now() + 2500;
      while (Date.now() < sugDeadline) {
        const state = await evalIso(`(() => {
          const sr = window.__perfShadowRoot;
          const list = sr?.querySelector(".omni");
          if (!list) return { open: false, count: 0 };
          const items = list.querySelectorAll(".orow");
          const open = list.classList.contains("open") && items.length > 0;
          return { open, count: items.length, text: Array.from(items).map(e => e.textContent).join("|") };
        })()`).catch(() => ({ open: false, count: 0 }));
        if (state.open && state.count >= 2) { tFirstSug = Date.now() - tFirstKey; break; }
        await sleep(8);
      }
      if (Number.isFinite(tFirstSug)) firstSuggestionMs.push(tFirstSug);

      // Now type 'i' (keyCode 34) and measure subsequent keystroke-to-update latency!
      await sleep(150);
      const prevText = await evalIso(`(() => {
        const sr = window.__perfShadowRoot;
        const list = sr?.querySelector(".omni");
        return list ? list.textContent : "";
      })()`).catch(() => "");

      const tNextKey = Date.now();
      guard.markOwnInput();
      await probe.call({ c: "key", code: 34, flags: 0, pid: 0 }); // 'i' -> "gi"
      let tNextSug = NaN;
      const nextDeadline = Date.now() + 1200;
      while (Date.now() < nextDeadline) {
        const txt = await evalIso(`(() => {
          const sr = window.__perfShadowRoot;
          const list = sr?.querySelector(".omni");
          return list ? list.textContent : "";
        })()`).catch(() => "");
        if (txt && txt !== prevText) { tNextSug = Date.now() - tNextKey; break; }
        await sleep(8);
      }
      if (Number.isFinite(tNextSug)) nextKeySuggestionMs.push(tNextSug);

      console.error(
        `[${label}] hb#${i} preLoadHB=${preLog} hoverReveal=${tBarVisible}ms cmdL=${tCmdLFocused}ms ` +
        `firstSug(+200ms human)=${tFirstSug}ms nextKeySug=${tNextSug}ms`
      );
    }

    // Close lil cleanly
    await chrome.ev(`chrome.windows.remove(${lil.id})`).catch(() => {});
    await sleep(300);
  }

  const summary = {
    label,
    historyCount: seeded.count,
    reps,
    loadHoverbarBeforeReveal: loadHoverbarCountsBeforeReveal,
    hoverRevealMs: stats(hoverRevealMs),
    cmdLRevealMs: stats(cmdLRevealMs),
    firstSuggestionAfter200msPauseMs: stats(firstSuggestionMs),
    subsequentKeySuggestionMs: stats(nextKeySuggestionMs),
  };

  const outPath = path.join(RIG_DIR, "results", `hoverbar-${label}.json`);
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  if (chrome) await chrome.close();
  try { appProc?.kill(); } catch {}
  probe.kill();
  await srv.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
