import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { chromeState, createChrome } from "./chrome.js";
import { createIndexedDB } from "./indexeddb.js";

export const WORKER_PATH = path.resolve(fileURLToPath(new URL("../background.js", import.meta.url)));

const quietConsole = {
  log() {},
  info() {},
  debug() {},
  warn(...args) {
    console.warn(...args);
  },
  error(...args) {
    console.error(...args);
  },
};

export async function flush(turns = 8) {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Manually advanced clock for the worker sandbox. `Date.now()` reads it and
 * `setTimeout`/`clearTimeout` queue on it, so tests step time forward instead
 * of sleeping against the wall clock. advance() fires due timers in time
 * order, flushing promise continuations after each one.
 *
 * Private and fixed-start until a real caller needs customization.
 */
function createClock() {
  let now = 1_700_000_000_000;
  let seq = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    setTimeout(fn, ms = 0, ...args) {
      const id = ++seq;
      timers.set(id, { at: now + Math.max(0, ms), fn: () => fn(...args) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    clearAll() {
      timers.clear();
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        let nextId = null;
        let nextAt = Infinity;
        for (const [id, t] of timers) {
          if (t.at <= target && t.at < nextAt) {
            nextAt = t.at;
            nextId = id;
          }
        }
        if (nextId === null) break;
        const t = timers.get(nextId);
        timers.delete(nextId);
        now = t.at;
        t.fn();
        await flush();
      }
      now = target;
    },
  };
  return clock;
}

function sandbox({ chrome, indexedDB, clock }) {
  return {
    chrome,
    indexedDB,
    console: quietConsole,
    // Idle cleanup (such as discarding the suggestion index) should not
    // keep Node alive after the last test, just as it cannot keep MV3 awake.
    setTimeout: clock ? clock.setTimeout : (...args) => setTimeout(...args).unref(),
    clearTimeout: clock ? clock.clearTimeout : clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    // The worker only ever reads Date.now(); a clocked boot swaps in the
    // manual clock, everything else keeps the real Date.
    Date: clock ? { now: clock.now } : Date,
    Math,
    JSON,
    Promise,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Symbol,
    Error,
    TypeError,
    RangeError,
    URIError,
    URL,
    URLSearchParams,
    Blob,
    Uint8Array,
    ArrayBuffer,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    decodeURI,
    Infinity,
    NaN,
  };
}

/**
 * Load the production service worker into a fresh VM against a fake Chrome.
 * Top-level connectNative / ensureSweepAlarm run exactly as they do in Chromium.
 */
export async function boot(options = {}) {
  const chrome = createChrome(options);
  const indexedDB = createIndexedDB({ deleteGate: options.idbDeleteGate });
  const clock = options.clock === true ? createClock() : null;
  const posts = [];

  // One run of the worker script, in memory of its own.
  function run() {
    const context = vm.createContext(sandbox({ chrome, indexedDB, clock }));

    // The worker pulls in focus-trace.js with importScripts, exactly as a
    // service worker does; sibling scripts share the worker's global scope.
    context.importScripts = (...names) => {
      for (const name of names) {
        const file = path.resolve(path.dirname(WORKER_PATH), name);
        vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
      }
    };

    // The worker fetches the browser's own icon cache, and posts LILFOCUS
    // diagnostics, which the stub records instead of pretending to be a network.
    context.fetch = async (url, init = {}) => {
      if (url.startsWith(chrome.runtime.getURL("_favicon/"))) {
        return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("icon").buffer };
      }
      posts.push({ url, init });
      if (options.fetchFails) throw new Error("collector unreachable");
      return { ok: true, status: 204 };
    };

    vm.runInContext(fs.readFileSync(WORKER_PATH, "utf8"), context, { filename: WORKER_PATH });
  }

  run();
  await flush();
  const state = chromeState(chrome);
  return {
    chrome,
    indexedDB,
    workerPath: WORKER_PATH,
    clock,
    posts: () => posts,
    traced: () => posts.map((p) => JSON.parse(p.init.body)),
    journal: () => state.journal,
    session: () => state.session,
    registry() {
      return state.storage.ephemeralWindows || {};
    },
    outgoing() {
      return state.native.outgoing;
    },
    nativeName() {
      return state.native.name;
    },
    windows() {
      return state.listWindows();
    },
    setFileAccess(allowed) {
      state.setFileAccess(allowed);
    },
    async blurBrowser() {
      await state.blurBrowser();
      await flush();
    },
    // ⌘W on one tab: the tab goes, and a window it left empty closes after it.
    async closeTab(tabId) {
      await state.closeTab(tabId);
      await flush();
    },
    menus() {
      return [...state.menus.values()];
    },
    sessionHistory(tabId) {
      return state.sessionHistory(tabId);
    },
    async setTabState(tabId, patch) {
      const tab = await state.setTabState(tabId, patch);
      await flush();
      return tab;
    },
    captures() {
      return indexedDB.store("lil-sleep", "captures");
    },
    flush,
    async deliver(msg) {
      await state.deliver(msg);
      await flush();
    },
    async disconnect() {
      state.native.disconnectPort();
      await flush();
    },
    async message(msg, sender = {}) {
      const reply = await state.sendRuntimeMessage(msg, sender);
      await flush();
      return structuredClone(reply); // a reply crosses processes, so it is a copy
    },
    // Send a runtime message without awaiting the reply, so a test can drive
    // the manual clock while the worker's handler is still pending.
    messageLater(msg, sender = {}) {
      return state.sendRuntimeMessage(msg, sender);
    },
    // Chromium stops an idle worker and starts a fresh one for the next event:
    // windows, tabs and storage stay, the worker's memory does not. `meanwhile`
    // runs while there is no worker to hear of it.
    async restartWorker(meanwhile) {
      state.dropWorker();
      clock?.clearAll();
      await meanwhile?.();
      run();
      await flush();
    },
    installHost() {
      state.native.installed = true;
    },
    async installed(reason = "install") {
      await state.events.runtime.onInstalled.fire({ reason });
      await flush();
    },
    async startup() {
      await state.events.runtime.onStartup.fire();
      await flush();
    },
    async alarm(name = "lil-sweep") {
      await state.events.alarms.onAlarm.fire({ name });
      await flush();
    },
    async command(name) {
      await state.events.commands.onCommand.fire(name);
      await flush();
    },
    async clickMenu(menuItemId, tab, info = {}) {
      await state.events.contextMenus.onClicked.fire({ menuItemId, ...info }, tab);
      await flush();
    },
    // Wire a page's content script to one tab: the worker's tabs.sendMessage
    // reaches `receive`, and the returned function sends as that tab, from
    // whichever window holds it at that moment.
    connectPage(tabId, receive) {
      state.pages.set(tabId, receive);
      return (msg) => state.sendRuntimeMessage(msg, { tab: { ...state.tabs.get(tabId) } });
    },
    async committed(details) {
      await state.events.webNavigation.onCommitted.fire({ frameId: 0, transitionQualifiers: [], ...details });
      await flush();
    },
    async createdNavigationTarget(details) {
      await state.events.webNavigation.onCreatedNavigationTarget.fire(details);
      await flush();
    },
  };
}
