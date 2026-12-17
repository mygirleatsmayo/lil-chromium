/**
 * Deterministic fake Chrome MV3 surface for the production service worker.
 * Records windows/tabs mutations on a journal; native-port traffic is inspectable.
 * Event listeners are awaited so tests observe the worker's async handlers.
 */

import fs from "node:fs";
import vm from "node:vm";

const EXTENSION_ID = "oofeehjoocddelicpmnpbafmbalaakge";
const MANIFEST = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const WINDOW_ID_NONE = -1;
const DEFAULT_DISPLAY = {
  id: "primary",
  isPrimary: true,
  workArea: { left: 0, top: 0, width: 1920, height: 1080 },
};
const TINY_JPEG = "data:image/jpeg;base64,QQ==";

const states = new WeakMap();

export function chromeState(chrome) {
  return states.get(chrome);
}

function makeEvent() {
  const listeners = [];
  return {
    addListener(fn) {
      listeners.push(fn);
    },
    removeListener(fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    async fire(...args) {
      await Promise.all(listeners.map((fn) => Promise.resolve().then(() => fn(...args))));
    },
    get _listeners() {
      return listeners;
    },
  };
}

// chrome.bookmarks over Chromium's own top folders. `create` without a parent
// goes to Other Bookmarks, as in Chromium.
function createBookmarks() {
  const nodes = new Map();
  let nextId = 1;
  const events = { onCreated: makeEvent(), onRemoved: makeEvent(), onChanged: makeEvent(), onMoved: makeEvent() };
  const add = (node) => {
    nodes.set(node.id, node);
    return node;
  };
  add({ id: "0", title: "" });
  add({ id: "1", parentId: "0", title: "Bookmarks Bar" });
  add({ id: "2", parentId: "0", title: "Other Bookmarks" });
  const find = (id) => {
    if (!nodes.has(String(id))) throw new Error("Can't find bookmark for id.");
    return nodes.get(String(id));
  };
  const tree = (node) => {
    if (node.url !== undefined) return { ...node };
    return { ...node, children: [...nodes.values()].filter((n) => n.parentId === node.id).map(tree) };
  };
  // Chromium stamps a folder when something in it changes.
  const touch = (id) => (find(id).dateGroupModified = ++nextId);
  return {
    ...events,
    async search({ url }) {
      return [...nodes.values()].filter((n) => n.url === url).map((n) => ({ ...n }));
    },
    async getTree() {
      return [tree(nodes.get("0"))];
    },
    async get(id) {
      return [{ ...find(id) }];
    },
    async create({ parentId = "2", title = "", url }) {
      find(parentId);
      const node = add({ id: String(100 + nextId++), parentId, title, ...(url ? { url, dateAdded: nextId } : {}) });
      touch(parentId);
      await events.onCreated.fire(node.id, { ...node });
      return { ...node };
    },
    async update(id, { title }) {
      const node = Object.assign(find(id), { title });
      await events.onChanged.fire(node.id, { title, url: node.url });
      return { ...node };
    },
    async move(id, { parentId }) {
      find(parentId);
      const node = Object.assign(find(id), { parentId });
      touch(parentId);
      await events.onMoved.fire(node.id, { parentId });
      return { ...node };
    },
    async remove(id) {
      const node = find(id);
      nodes.delete(node.id);
      await events.onRemoved.fire(node.id, { parentId: node.parentId, node: { ...node } });
    },
  };
}

function snapshotTab(tab) {
  const { sessionHistory, ...publicTab } = tab;
  return { ...publicTab };
}

const SCREEN = { left: 0, top: 0, width: 1920, height: 1080 };

function snapshotWindow(win, tabs) {
  return {
    id: win.id,
    type: win.type,
    left: win.left,
    top: win.top,
    width: win.width,
    height: win.height,
    state: win.state,
    focused: win.focused,
    incognito: win.incognito,
    tabs: win.tabIds.map((id) => snapshotTab(tabs.get(id))),
  };
}

export function createChrome(options = {}) {
  const journal = [];
  const storage = { ...(options.storage || {}) };
  const session = {}; // chrome.storage.session: memory only
  const bookmarks = createBookmarks();
  const windows = new Map();
  const tabs = new Map();
  const menus = new Map();
  const pages = new Map(); // tabId -> content-script receiver for tabs.sendMessage
  const alarms = new Map();
  const history = [...(options.history || [])];
  const tabGroups = [...(options.tabGroups || [])];
  const displays = options.displays ? [...options.displays] : [DEFAULT_DISPLAY];
  let incognitoAllowed = options.incognitoAllowed !== false;
  // "Allow access to file URLs". While off, windows.create, tabs.create, and
  // tabs.update reject file:// URLs, as Chromium's PrepareURLForNavigation does.
  let fileAccess = options.fileAccess !== false;
  const rejectsFile = (url) => !fileAccess && /^file:/i.test(url || "");
  const fileRejection = () => Promise.reject(new Error("Cannot navigate to a file URL without local file access."));
  // Fault injection: predicate over windows.create options; true ⇒ the call rejects.
  const rejectWindowCreate = options.rejectWindowCreate || (() => false);
  // Fault injection: `rejectHistorySearch: true` ⇒ history.search rejects.
  const rejectHistorySearch = options.rejectHistorySearch === true;
  // Fault injection: predicate over a URL; true ⇒ history.deleteUrl rejects.
  const rejectHistoryDelete = options.rejectHistoryDelete || (() => false);
  // Fault injection: `scripting: false` omits chrome.scripting (permission absent);
  // rejectScripting predicate over tabId; true ⇒ executeScript rejects.
  const scriptingAvailable = options.scripting !== false;
  const rejectScripting = options.rejectScripting || (() => false);
  // Fault injection: predicate over tabs.create options; true ⇒ the call rejects.
  const rejectTabCreate = options.rejectTabCreate || (() => false);
  // Fault injection: mapper from tabs.create options to a different destination
  // windowId. When it returns a live id, the created tab is placed there while
  // the call still succeeds — a harness model of a successful create whose tab
  // is not in the requested lil (issue #33 / #21 F4).
  // verified: Helium 0.15.7.1 red trace: napping lil 110440991 gone after
  // wake; original URL appeared as a new tab in Primary 110440584. tabs.create
  // request/return window ids were not observed inside the worker.
  const relocateTabCreate = options.relocateTabCreate || (() => undefined);
  // Fault injection: predicates over tabs.update(id, opts) / tabs.remove(id);
  // true ⇒ the call rejects.
  const rejectTabUpdate = options.rejectTabUpdate || (() => false);
  const rejectTabRemove = options.rejectTabRemove || (() => false);
  // A page that asks about unsaved changes: true ⇒ windows.remove(id) resolves
  // and the window stays.
  const holdsWindowOpen = options.holdsWindowOpen || (() => false);
  // Fault injection: predicate over the tabs.query filter; true ⇒ the call rejects.
  const rejectTabQuery = options.rejectTabQuery || (() => false);
  // Stall injection: when it returns a promise, storage.local.get snapshots,
  // then waits for it before answering — a round trip that has not come back.
  const storageGate = options.storageGate || (() => null);
  // Stall injection: when it returns a promise, windows.getAll takes its
  // snapshot first and waits for it before answering — an answer in flight
  // that the browser can outrun with tab events.
  const windowsGate = options.windowsGate || (() => null);
  let lastError = undefined;
  let nextWindowId = 1;
  let nextTabId = 1;
  // Settle-race injection: `options.settleMisses` maps a creation URL to the
  // number of initial tabs.get calls that reject for the resulting tab,
  // simulating Chromium's transient post-spawn state before the tab settles.
  const tabGetMisses = new Map();
  // Document identity: every navigation assigns a fresh id, so tests can tell a
  // newly loaded document apart from a resumed one.
  let nextDocumentId = 1;

  // Plain storage-area get: key selection over a live store.
  function readStorage(store, keys) {
    if (keys == null) return { ...store };
    if (typeof keys === "string") {
      return keys in store ? { [keys]: store[keys] } : {};
    }
    if (Array.isArray(keys)) {
      const out = {};
      for (const k of keys) if (k in store) out[k] = store[k];
      return out;
    }
    const out = { ...keys };
    for (const k of Object.keys(keys)) if (k in store) out[k] = store[k];
    return out;
  }

  const events = {
    history: { onVisited: makeEvent(), onVisitRemoved: makeEvent() },
    runtime: { onMessage: makeEvent(), onStartup: makeEvent(), onInstalled: makeEvent() },
    windows: { onFocusChanged: makeEvent(), onBoundsChanged: makeEvent(), onRemoved: makeEvent() },
    tabs: {
      onCreated: makeEvent(),
      onUpdated: makeEvent(),
      onActivated: makeEvent(),
      onAttached: makeEvent(),
      onDetached: makeEvent(),
      onRemoved: makeEvent(),
    },
    webNavigation: { onCreatedNavigationTarget: makeEvent(), onCommitted: makeEvent() },
    alarms: { onAlarm: makeEvent() },
    contextMenus: { onClicked: makeEvent() },
    commands: { onCommand: makeEvent() },
  };

  const native = {
    name: null,
    // `hostMissing: true`: the app is not installed, so every port disconnects.
    installed: options.hostMissing !== true,
    outgoing: [],
    incoming: [],
    disconnect: [],
    async deliver(msg) {
      const copy = structuredClone(msg);
      for (const fn of native.incoming) await fn(copy);
    },
    disconnectPort() {
      // A dead port takes its listeners with it: a later reconnectNative gets
      // a fresh port whose listeners are the only ones deliver() reaches.
      const fns = native.disconnect;
      native.disconnect = [];
      native.incoming = [];
      for (const fn of fns) fn();
    },
  };

  // The host's side of a focus request, as the native host and macOS play it:
  // an app it brings forward takes focus from the browser. `options.via` is
  // the host's answer for a lil on another display (ADR-0006).
  async function hostReceives(msg) {
    if (options.silentHost) return;
    if (msg.type === "restore-focus" || msg.type === "open-external") return state.blurBrowser();
    if (msg.type !== "front-lil") return;
    const via = !msg.raise && options.via;
    await native.deliver({ type: "focus-lil", id: msg.id, ...(via && { via }) });
  }

  function record(op, detail) {
    journal.push({ op, at: Date.now(), ...detail });
  }

  function rejectMissing(kind, id) {
    return Promise.reject(new Error(`No ${kind} with id ${id}`));
  }

  // The fake's key handoff: when a focused window closes, focus moves to the
  // remaining window that most recently held it in this order.
  const focusOrder = [];
  function forgetFocus(id) {
    const at = focusOrder.indexOf(id);
    if (at !== -1) focusOrder.splice(at, 1);
  }

  function focusExclusive(id) {
    for (const w of windows.values()) w.focused = w.id === id;
    forgetFocus(id);
    if (id !== WINDOW_ID_NONE) focusOrder.push(id);
  }

  function addTab({ windowId, url, active = true, openerTabId, incognito = false, title = "" }) {
    const id = nextTabId++;
    const tab = {
      id,
      windowId,
      url,
      title,
      active,
      openerTabId,
      audible: false,
      discarded: false,
      frozen: false,
      incognito,
      // Tabs load deterministically: readiness arrives only when a test fires
      // it through setTabState(tabId, {status: "complete"}).
      status: "loading",
      documentId: nextDocumentId++,
      sessionHistory: [url],
    };
    tabs.set(id, tab);
    const misses = options.settleMisses && options.settleMisses[url];
    if (misses) tabGetMisses.set(id, misses);
    applyNapDocument(tab);
    return tab;
  }

  // Simulate the nap page's document title. Real Chromium runs sleep.js;
  // the worker encodes the original title as `t` on the nap URL.
  function applyNapDocument(tab) {
    try {
      const parsed = new URL(tab.url);
      if (!parsed.pathname.endsWith("/sleep.html")) return;
      const originalTitle = parsed.searchParams.get("t");
      if (originalTitle !== null) tab.title = "💤 " + originalTitle;
    } catch (_) {
      /* ignore */
    }
  }

  function navigateTab(tab, url, { replace = false } = {}) {
    tab.url = url;
    tab.documentId = nextDocumentId++;
    if (replace) {
      tab.sessionHistory[tab.sessionHistory.length - 1] = url;
    } else {
      tab.sessionHistory = tab.sessionHistory.concat(url);
    }
    applyNapDocument(tab);
  }

  function closeWindowIfEmpty(windowId) {
    const win = windows.get(windowId);
    if (!win || win.tabIds.length) return Promise.resolve();
    return closeWindow(win);
  }

  // Window teardown in the order Chromium produces it (issue #31): the closing
  // window's tabs are already gone; if it held focus, the key handoff to a
  // sibling fires `onFocusChanged` *before* `onRemoved`, and only then does the
  // window disappear.
  // verified: Helium, issue #30 live trace 2026-08-26 — `focus-changed` to the
  // sibling preceded `window-removed` in 26/26 focused closes.
  async function closeWindow(win) {
    await handOffKey(win);
    windows.delete(win.id);
    forgetFocus(win.id);
    record("windows.remove", { windowId: win.id });
    await events.windows.onRemoved.fire(win.id);
  }

  async function handOffKey(win) {
    if (!win.focused) return;
    // `handoffTo`: names another sibling, as Chromium need not pick the latest.
    const next =
      options.handoffTo?.() ?? [...focusOrder].reverse().find((id) => id !== win.id && windows.has(id)) ?? WINDOW_ID_NONE;
    focusExclusive(next);
    await events.windows.onFocusChanged.fire(next);
  }

  // `handoffFirst`: the closing window hands key over before it reports its tab
  // gone.
  // verified: Chrome 159, 2026-12-15 — 3–6 ms before, on ⌘W and windows.remove.
  async function removeTab(tab, isWindowClosing) {
    const win = windows.get(tab.windowId);
    if (win && options.handoffFirst && win.tabIds.length === 1) await handOffKey(win);
    if (win) win.tabIds = win.tabIds.filter((tid) => tid !== tab.id);
    tabs.delete(tab.id);
    record("tabs.remove", { tabId: tab.id });
    await events.tabs.onRemoved.fire(tab.id, { windowId: tab.windowId, isWindowClosing });
  }

  // A tab closed on its own (⌘W, or tabs.remove): Chromium reports the removal
  // without the window-closing flag, and only when the window is left empty
  // does it close — key handoff first, then onRemoved, as closeWindow orders it.
  // verified: Helium, issue #30 live trace 2026-09-18 — every ⌘W close reported
  // `isWindowClosing:false`, then the handoff `focus-changed` 19–28 ms later,
  // then `window-removed`.
  async function closeTab(tab) {
    const windowId = tab.windowId;
    await removeTab(tab, false);
    await closeWindowIfEmpty(windowId);
  }

  // Chromium's event pair for a tab that changes windows.
  async function moveTabToWindow(tab, dst) {
    const src = windows.get(tab.windowId);
    const oldWindowId = tab.windowId;
    if (src) src.tabIds = src.tabIds.filter((tid) => tid !== tab.id);
    tab.windowId = dst.id;
    tab.incognito = dst.incognito;
    dst.tabIds.push(tab.id);
    await events.tabs.onDetached.fire(tab.id, { oldWindowId, oldPosition: 0 });
    await events.tabs.onAttached.fire(tab.id, { newWindowId: dst.id, newPosition: dst.tabIds.length - 1 });
    await closeWindowIfEmpty(oldWindowId);
  }

  async function createWindow(opts = {}) {
    if (rejectsFile(opts.url)) return fileRejection();
    if (rejectWindowCreate(opts)) return Promise.reject(new Error("windows.create failed"));
    if (typeof opts.tabId === "number" && !tabs.has(opts.tabId)) {
      return rejectMissing("tab", opts.tabId);
    }
    const id = nextWindowId++;
    const focused = opts.focused !== false;
    // verified: Chrome 159 on macOS 27, 2026-12-16 — while the focused window is
    // full screen, a new one is too, whatever bounds or state it asks for.
    const fullScreen = [...windows.values()].some((w) => w.focused && w.state === "fullscreen");
    const win = {
      id,
      type: opts.type || "normal",
      left: opts.left ?? 0,
      top: opts.top ?? 0,
      width: opts.width ?? 1100,
      height: opts.height ?? 800,
      ...(fullScreen && SCREEN),
      state: fullScreen ? "fullscreen" : "normal",
      focused,
      incognito: !!opts.incognito,
      tabIds: [],
    };
    windows.set(id, win);
    if (focused) focusExclusive(id);

    // A tab adopted via tabId moved, not created: no tabs.onCreated.
    let createdTab = null;
    if (typeof opts.tabId === "number") {
      await moveTabToWindow(tabs.get(opts.tabId), win);
    } else if (typeof opts.url === "string") {
      createdTab = addTab({
        windowId: id,
        url: opts.url,
        active: true,
        incognito: win.incognito,
        openerTabId: opts.openerTabId, // window.open gives the popup its opener
      });
      win.tabIds.push(createdTab.id);
    }

    record("windows.create", { windowId: id, create: { ...opts } });
    if (createdTab) await events.tabs.onCreated.fire(snapshotTab(createdTab));
    if (win.focused) await events.windows.onFocusChanged.fire(id);
    return snapshotWindow(win, tabs);
  }

  // Windows that exist before the worker boots (a worker respawn), created
  // silently: Chromium raised their events before this worker lived.
  for (const spec of options.windows || []) {
    const id = nextWindowId++;
    const win = { id, type: spec.type || "normal", left: 0, top: 0, width: 1100, height: 800, focused: false, incognito: false, tabIds: [] };
    windows.set(id, win);
    win.tabIds.push(addTab({ windowId: id, url: spec.url, active: true }).id);
    if (spec.focused) focusExclusive(id);
  }

  const state = {
    journal,
    storage,
    session,
    windows,
    tabs,
    menus,
    pages,
    alarms,
    history,
    tabGroups,
    native,
    events,
    setFileAccess(allowed) {
      fileAccess = allowed;
    },
    // A stopped worker takes its listeners and its native port with it.
    dropWorker() {
      for (const group of [...Object.values(events), bookmarks]) {
        for (const event of Object.values(group)) if (event?._listeners) event._listeners.length = 0;
      }
      native.incoming = [];
      native.disconnect = [];
    },
    listWindows() {
      return [...windows.values()].map((w) => snapshotWindow(w, tabs));
    },
    async blurBrowser() {
      focusExclusive(WINDOW_ID_NONE);
      await events.windows.onFocusChanged.fire(WINDOW_ID_NONE);
    },
    // The user closes one tab (⌘W); an emptied window closes after it.
    async closeTab(tabId) {
      const tab = tabs.get(tabId);
      if (!tab) return rejectMissing("tab", tabId);
      await closeTab(tab);
    },
    sessionHistory(tabId) {
      const tab = tabs.get(tabId);
      return tab ? [...tab.sessionHistory] : [];
    },
    async setTabState(id, patch = {}) {
      const tab = tabs.get(id);
      if (!tab) return rejectMissing("tab", id);
      const changeInfo = {};
      for (const key of ["title", "discarded", "frozen", "audible", "status"]) {
        if (patch[key] !== undefined) {
          tab[key] = patch[key];
          changeInfo[key] = patch[key];
        }
      }
      record("tabs.state", { tabId: id, patch: { ...patch } });
      if (Object.keys(changeInfo).length) await events.tabs.onUpdated.fire(id, changeInfo, snapshotTab(tab));
      return snapshotTab(tab);
    },
    async deliver(msg) {
      await native.deliver(msg);
    },
    async sendRuntimeMessage(msg, sender = {}) {
      const fns = events.runtime.onMessage._listeners;
      if (!fns.length) return undefined;
      const copy = structuredClone(msg);
      const replies = await Promise.all(
        fns.map(
          (fn) =>
            new Promise((resolve) => {
              let done = false;
              const sendResponse = (value) => {
                if (done) return;
                done = true;
                resolve(value);
              };
              const keep = fn(copy, sender, sendResponse);
              if (keep !== true && !done) resolve(undefined);
            })
        )
      );
      return replies[0];
    },
  };

  const chrome = {
    windows: {
      WINDOW_ID_NONE,
      create: (opts) => createWindow(opts),
      async update(id, opts = {}) {
        const win = windows.get(id);
        if (!win) return rejectMissing("window", id);
        const boundsKeys = ["left", "top", "width", "height"];
        const boundsChanged = opts.state === "fullscreen" || boundsKeys.some((k) => opts[k] !== undefined);
        if (opts.state) win.state = opts.state;
        if (opts.state === "fullscreen") Object.assign(win, SCREEN);
        if (opts.focused === true) focusExclusive(id);
        if (opts.focused === false) win.focused = false;
        for (const k of boundsKeys) {
          if (opts[k] !== undefined) win[k] = opts[k];
        }
        record("windows.update", { windowId: id, update: { ...opts } });
        if (opts.focused === true) await events.windows.onFocusChanged.fire(id);
        if (boundsChanged) await events.windows.onBoundsChanged.fire(snapshotWindow(win, tabs));
        return snapshotWindow(win, tabs);
      },
      async get(id) {
        const win = windows.get(id);
        if (!win) return rejectMissing("window", id);
        return snapshotWindow(win, tabs);
      },
      async getAll(query = {}) {
        let list = [...windows.values()];
        if (query.windowTypes) list = list.filter((w) => query.windowTypes.includes(w.type));
        const snapshot = list.map((w) => snapshotWindow(w, tabs));
        const gate = windowsGate();
        if (gate) await gate;
        return snapshot;
      },
      async getLastFocused(query = {}) {
        let list = [...windows.values()];
        if (query.windowTypes) list = list.filter((w) => query.windowTypes.includes(w.type));
        const focused = list.find((w) => w.focused);
        const pick = focused || list[list.length - 1];
        if (!pick) return rejectMissing("window", "last-focused");
        return snapshotWindow(pick, tabs);
      },
      async remove(id) {
        if (!windows.has(id)) return rejectMissing("window", id);
        if (holdsWindowOpen(id)) return;
        const win = windows.get(id);
        for (const tabId of [...win.tabIds]) await removeTab(tabs.get(tabId), true);
        await closeWindow(win);
      },
      onFocusChanged: events.windows.onFocusChanged,
      onBoundsChanged: events.windows.onBoundsChanged,
      onRemoved: events.windows.onRemoved,
    },
    tabs: {
      async get(id) {
        const misses = tabGetMisses.get(id) || 0;
        if (misses > 0) {
          tabGetMisses.set(id, misses - 1);
          return rejectMissing("tab", id);
        }
        const tab = tabs.get(id);
        if (!tab) return rejectMissing("tab", id);
        return snapshotTab(tab);
      },
      async query(q = {}) {
        if (rejectTabQuery(q)) return Promise.reject(new Error("tabs.query failed"));
        let list = [...tabs.values()];
        if (q.windowId !== undefined) list = list.filter((t) => t.windowId === q.windowId);
        if (q.active !== undefined) list = list.filter((t) => t.active === q.active);
        if (q.lastFocusedWindow) {
          const focused = [...windows.values()].find((w) => w.focused);
          list = focused ? list.filter((t) => t.windowId === focused.id) : [];
        }
        return list.map(snapshotTab);
      },
      async update(id, opts = {}) {
        const tab = tabs.get(id);
        if (!tab) return rejectMissing("tab", id);
        if (rejectsFile(opts.url)) return fileRejection();
        if (rejectTabUpdate(id, opts)) return Promise.reject(new Error("tabs.update failed"));
        const changeInfo = {};
        if (opts.url !== undefined) {
          navigateTab(tab, opts.url, { replace: false });
          changeInfo.url = opts.url;
          if (tab.title) changeInfo.title = tab.title;
        }
        if (opts.active === true) {
          const win = windows.get(tab.windowId);
          if (win) {
            for (const tid of win.tabIds) {
              const t = tabs.get(tid);
              if (t) t.active = t.id === id;
            }
          }
          changeInfo.active = true;
        }
        record("tabs.update", { tabId: id, update: { ...opts } });
        if (Object.keys(changeInfo).length) await events.tabs.onUpdated.fire(id, changeInfo, snapshotTab(tab));
        return snapshotTab(tab);
      },
      async remove(id) {
        const tab = tabs.get(id);
        if (!tab) return rejectMissing("tab", id);
        if (rejectTabRemove(id)) return Promise.reject(new Error("tabs.remove failed"));
        await closeTab(tab);
      },
      async create(opts = {}) {
        if (rejectsFile(opts.url)) return fileRejection();
        if (rejectTabCreate(opts)) return Promise.reject(new Error("tabs.create failed"));
        const relocated = relocateTabCreate(opts);
        const windowId =
          relocated !== undefined && relocated !== null
            ? relocated
            : (opts.windowId ?? [...windows.keys()].at(-1));
        if (windowId === undefined) {
          const win = await createWindow({ url: opts.url, type: "normal", focused: !!opts.active });
          const tab = tabs.get(win.tabs[0].id);
          record("tabs.create", { tabId: tab.id, create: { ...opts } });
          return snapshotTab(tab);
        }
        const win = windows.get(windowId);
        if (!win) return rejectMissing("window", windowId);
        if (opts.active) {
          for (const tid of win.tabIds) {
            const t = tabs.get(tid);
            if (t) t.active = false;
          }
        }
        const tab = addTab({
          windowId,
          url: opts.url || "about:blank",
          active: opts.active !== false,
          openerTabId: opts.openerTabId,
          incognito: win.incognito,
        });
        win.tabIds.push(tab.id);
        record("tabs.create", { tabId: tab.id, create: { ...opts } });
        await events.tabs.onCreated.fire(snapshotTab(tab));
        return snapshotTab(tab);
      },
      async move(id, opts = {}) {
        const tab = tabs.get(id);
        if (!tab) return rejectMissing("tab", id);
        const from = tab.windowId;
        const to = opts.windowId;
        if (to !== undefined && to !== from) {
          const dst = windows.get(to);
          if (!dst) return rejectMissing("window", to);
          await moveTabToWindow(tab, dst);
        }
        record("tabs.move", { tabId: id, move: { ...opts } });
        return snapshotTab(tab);
      },
      async reload(id) {
        if (!tabs.has(id)) return rejectMissing("tab", id);
        record("tabs.reload", { tabId: id });
      },
      async group({ tabIds, groupId }) {
        for (const id of tabIds || []) {
          const tab = tabs.get(id);
          if (!tab) continue;
          // Chromium moves a tab into the group's window before grouping it.
          const group = tabGroups.find((g) => g.id === groupId);
          const dst = group && windows.get(group.windowId);
          if (dst && dst.id !== tab.windowId) await moveTabToWindow(tab, dst);
          tab.groupId = groupId;
        }
        record("tabs.group", { tabIds, groupId });
        return groupId;
      },
      sendMessage(id, message, callback) {
        record("tabs.sendMessage", { tabId: id, message });
        const page = pages.get(id);
        if (page) queueMicrotask(() => page(structuredClone(message)));
        if (typeof callback === "function") queueMicrotask(callback);
      },
      async captureVisibleTab(windowId, opts = {}) {
        record("tabs.captureVisibleTab", { windowId, opts: { ...opts } });
        return TINY_JPEG;
      },
      onCreated: events.tabs.onCreated,
      onUpdated: events.tabs.onUpdated,
      onActivated: events.tabs.onActivated,
      onAttached: events.tabs.onAttached,
      onDetached: events.tabs.onDetached,
      onRemoved: events.tabs.onRemoved,
    },
    runtime: {
      id: EXTENSION_ID,
      get lastError() {
        const err = lastError;
        lastError = undefined;
        return err;
      },
      connectNative(name) {
        native.name = name;
        record("runtime.connectNative", { name });
        // Chromium returns a port even with no host to launch; it then disconnects.
        if (!native.installed) {
          queueMicrotask(() => {
            lastError = { message: "Specified native messaging host not found." };
            native.disconnectPort();
          });
        }
        return {
          postMessage(msg) {
            native.outgoing.push(structuredClone(msg));
            queueMicrotask(() => hostReceives(msg));
          },
          onMessage: {
            addListener(fn) {
              native.incoming.push(fn);
            },
          },
          onDisconnect: {
            addListener(fn) {
              native.disconnect.push(fn);
            },
          },
        };
      },
      getManifest() {
        return { ...structuredClone(MANIFEST), ...options.manifest };
      },
      getURL(p) {
        const rel = String(p).replace(/^\//, "");
        return `chrome-extension://${EXTENSION_ID}/${rel}`;
      },
      onMessage: events.runtime.onMessage,
      onStartup: events.runtime.onStartup,
      onInstalled: events.runtime.onInstalled,
    },
    storage: {
      local: {
        // Like chrome.storage, values are copies: no reader shares an object
        // with storage or with another reader, so a stale read stays stale.
        // A gated read takes its snapshot first, then waits: an answer in
        // flight that later writes can outrun.
        async get(keys) {
          const snapshot = structuredClone(readStorage(storage, keys));
          const gate = storageGate();
          if (gate) await gate;
          return snapshot;
        },
        async set(obj) {
          Object.assign(storage, structuredClone(obj));
        },
      },
      session: {
        async getKeys() {
          return Object.keys(session);
        },
        async get(keys) {
          return structuredClone(readStorage(session, keys));
        },
        async set(obj) {
          Object.assign(session, structuredClone(obj));
        },
        async remove(keys) {
          for (const key of [keys].flat()) delete session[key];
        },
      },
    },
    bookmarks,
    history: {
      ...events.history,
      async getVisits({ url }) {
        return history.filter((h) => h.url === url).map((h) => ({ visitTime: h.lastVisitTime }));
      },
      async search({ text = "", maxResults, startTime, endTime } = {}) {
        if (rejectHistorySearch) throw new Error("history.search rejected");
        const q = String(text).toLowerCase();
        let items = history.filter((h) => {
          if (typeof startTime === "number" && typeof h.lastVisitTime === "number" && h.lastVisitTime < startTime) {
            return false;
          }
          if (h.lastVisitTime >= endTime) return false;
          if (!q) return true;
          return (h.url || "").toLowerCase().includes(q) || (h.title || "").toLowerCase().includes(q);
        });
        // Chromium treats 0 as "no cap" (QueryOptions::max_count); see answerHistoryQuery.
        if (typeof maxResults === "number" && maxResults > 0) items = items.slice(0, maxResults);
        return items.map((h) => ({ ...h }));
      },
      // Removes every visit to exactly this URL; an unknown URL is not an error.
      async deleteUrl({ url }) {
        if (rejectHistoryDelete(url)) throw new Error("Url is invalid.");
        for (let i = history.length - 1; i >= 0; i--) if (history[i].url === url) history.splice(i, 1);
      },
    },
    system: {
      display: {
        async getInfo() {
          return displays.map((d) => ({ ...d, workArea: { ...d.workArea } }));
        },
      },
    },
    extension: {
      async isAllowedIncognitoAccess() {
        return incognitoAllowed;
      },
      async isAllowedFileSchemeAccess() {
        return fileAccess;
      },
    },
    alarms: {
      async get(name) {
        return alarms.get(name) || undefined;
      },
      async create(name, info = {}) {
        alarms.set(name, { name, ...info });
        record("alarms.create", { name, info: { ...info } });
      },
      onAlarm: events.alarms.onAlarm,
    },
    contextMenus: {
      removeAll(cb) {
        menus.clear();
        record("contextMenus.removeAll", {});
        if (typeof cb === "function") queueMicrotask(cb);
      },
      create(opts, cb) {
        const contexts = opts.contexts || [];
        if (contexts.includes("tab") && options.tabContext === "unsupported") {
          lastError = { message: "Unsupported context type: 'tab'" };
          record("contextMenus.create", { id: opts.id, title: opts.title, contexts, error: lastError.message });
          if (typeof cb === "function") queueMicrotask(cb);
          return;
        }
        if (contexts.includes("tab") && options.tabContext === "throws") {
          throw new Error("Invalid value for argument 1. Property 'contexts': Unsupported context type: 'tab'.");
        }
        menus.set(opts.id, { visible: true, ...opts });
        record("contextMenus.create", { id: opts.id, title: opts.title, contexts });
        if (typeof cb === "function") queueMicrotask(cb);
        return opts.id;
      },
      update(id, props, cb) {
        const item = menus.get(id);
        if (!item) lastError = { message: `Can't find menu item with id ${id}` };
        else Object.assign(item, props);
        if (typeof cb === "function") queueMicrotask(cb);
      },
      onClicked: events.contextMenus.onClicked,
    },
    commands: {
      onCommand: events.commands.onCommand,
    },
    scripting: scriptingAvailable
      ? {
          async executeScript({ target = {}, func, files, args = [] } = {}) {
            const tabId = target.tabId;
            const tab = tabs.get(tabId);
            if (!tab) return rejectMissing("tab", tabId);
            if (rejectScripting(tabId)) {
              return Promise.reject(new Error("scripting.executeScript blocked"));
            }
            record("scripting.executeScript", { tabId, args: [...args], ...(files && { files, target }) });
            if (typeof func !== "function") return [];

            const changeInfo = {};
            const location = {
              get href() {
                return tab.url;
              },
              get protocol() {
                return new URL(tab.url).protocol;
              },
              get hostname() {
                return new URL(tab.url).hostname;
              },
              replace(nextUrl) {
                navigateTab(tab, nextUrl, { replace: true });
                changeInfo.url = nextUrl;
                if (tab.title) changeInfo.title = tab.title;
              },
            };
            const result = vm.runInNewContext(`(${func.toString()})(...__args)`, {
              location,
              document: {
                get title() {
                  return tab.title || "";
                },
                set title(value) {
                  tab.title = value;
                  changeInfo.title = value;
                },
              },
              __args: args,
            });
            if (Object.keys(changeInfo).length) {
              await events.tabs.onUpdated.fire(tabId, changeInfo, snapshotTab(tab));
            }
            return [{ result }];
          },
        }
      : undefined,
    tabGroups: {
      async query() {
        return tabGroups.map((g) => ({ ...g }));
      },
      async get(id) {
        const g = tabGroups.find((x) => x.id === id);
        if (!g) return rejectMissing("tab group", id);
        return { ...g };
      },
    },
    webNavigation: {
      onCreatedNavigationTarget: events.webNavigation.onCreatedNavigationTarget,
      onCommitted: events.webNavigation.onCommitted,
    },
  };

  states.set(chrome, state);
  return chrome;
}
