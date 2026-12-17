/**
 * Load the production content scripts against a page document.
 * Linkedom builds the tree; this harness supplies Chromium-like composed
 * keyboard dispatch, focus, and a callback-style chrome.runtime so tests
 * observe the overlay/page event boundary without product hooks.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parseHTML, Event as DOMEvent } from "linkedom";

export const OVERLAY_PATH = path.resolve(fileURLToPath(new URL("../overlay.js", import.meta.url)));
const MANIFEST = JSON.parse(
  fs.readFileSync(path.resolve(fileURLToPath(new URL("../manifest.json", import.meta.url))), "utf8")
);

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

function unrefTimeout(fn, ms) {
  const id = setTimeout(fn, ms);
  if (typeof id === "object" && id.unref) id.unref();
  return id;
}

function unrefInterval(fn, ms) {
  const id = setInterval(fn, ms);
  if (typeof id === "object" && id.unref) id.unref();
  return id;
}

export async function flush(turns = 8) {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Opt-in overlay clock. Tests that need a deadline (copy-reset) step it;
 * everyone else keeps unref'd real timers so reveal/omnibox waits still work.
 */
function createClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms = 0) {
      const id = ++seq;
      timers.set(id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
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
}

function captureFlag(options) {
  return options === true || !!(options && options.capture);
}

class KeyboardEvent extends DOMEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.key = init.key || "";
    this.code = init.code || "";
    this.metaKey = !!init.metaKey;
    this.shiftKey = !!init.shiftKey;
    this.altKey = !!init.altKey;
    this.ctrlKey = !!init.ctrlKey;
    this.repeat = !!init.repeat;
    this.isComposing = !!init.isComposing;
  }
}

class MouseEvent extends DOMEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.clientX = init.clientX || 0;
    this.clientY = init.clientY || 0;
    this.metaKey = !!init.metaKey;
    this.ctrlKey = !!init.ctrlKey;
    this.button = init.button || 0;
    this.detail = init.detail || 0;
  }
}

function installComposedDispatch(window) {
  const records = new WeakMap();

  function listenersOf(node) {
    if (!records.has(node)) records.set(node, []);
    return records.get(node);
  }

  function composedPathFrom(start) {
    const path = [];
    const seen = new Set();
    let node = start;
    while (node && !seen.has(node)) {
      seen.add(node);
      path.push(node);
      if (node.parentNode) node = node.parentNode;
      else if (node.host) node = node.host;
      else if (node.nodeType === 9) node = window;
      else break;
    }
    return path;
  }

  function wrap(target) {
    target.addEventListener = function (type, fn, options) {
      const signal = options && options.signal;
      if (signal && signal.aborted) return;
      listenersOf(this).push({ type, fn, capture: captureFlag(options), once: !!options?.once });
      if (signal) signal.addEventListener("abort", () => this.removeEventListener(type, fn, options));
    };
    target.removeEventListener = function (type, fn, options) {
      const capture = captureFlag(options);
      const list = listenersOf(this);
      const i = list.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
      if (i >= 0) list.splice(i, 1);
    };
    target.dispatchEvent = function (event) {
      const path = composedPathFrom(this);
      event._path = path.map((currentTarget) => ({ currentTarget, target: this }));
      event.target = this;
      event.defaultPrevented = !!event.defaultPrevented;
      event.cancelBubble = false;
      event._stopImmediatePropagationFlag = false;

      const invoke = (node, capture) => {
        if (event._stopImmediatePropagationFlag) return;
        if (!capture && event.cancelBubble) return;
        const list = listenersOf(node).filter((l) => l.type === event.type && l.capture === capture);
        event.currentTarget = node;
        event.eventPhase =
          node === this
            ? event.AT_TARGET || 2
            : capture
              ? event.CAPTURING_PHASE || 1
              : event.BUBBLING_PHASE || 3;
        for (const { fn, once, capture: captured } of list) {
          if (once) node.removeEventListener(event.type, fn, captured);
          fn.call(node, event);
          if (event._stopImmediatePropagationFlag) break;
        }
      };

      for (let i = path.length - 1; i >= 0; i--) invoke(path[i], true);
      if (!event.cancelBubble) {
        for (let i = 0; i < (event.bubbles ? path.length : 1); i++) invoke(path[i], false);
      }
      event.eventPhase = event.NONE || 0;
      return !event.defaultPrevented;
    };
  }

  wrap(window.EventTarget.prototype);
  // Linkedom lazily creates window's EventTarget on first listener access.
  void window.addEventListener;
  wrap(window);
  return (node) => listenersOf(node).length;
}

function installFocus(window) {
  let active = null;
  const proto = window.HTMLElement.prototype;
  proto.focus = function focus() {
    if (active !== this) active?.blur();
    active = this;
  };
  proto.blur = function blur() {
    if (active !== this) return;
    active = null;
    this.dispatchEvent(new DOMEvent("blur"));
  };
  proto.select = function select() {};
  Object.defineProperty(window.ShadowRoot.prototype, "activeElement", {
    configurable: true,
    get() {
      return active && this.contains(active) ? active : null;
    },
  });
  Object.defineProperty(window.document, "activeElement", {
    configurable: true,
    get() {
      return active;
    },
  });
}

function defaultContext() {
  return {
    browser: "chrome",
    browserName: "Chrome",
    primaryBrowser: "helium",
    primaryBrowserName: "Helium",
    linkBehavior: "new-lil",
    ephemeralDefault: "never",
    sleep: { whitelist: [] },
    searchEngine: {
      name: "Startpage",
      template: "https://www.startpage.com/sp/search?query=%s",
    },
    hoverBar: { style: "glass", tint: null, revealHeight: 15 },
    knownBrowsers: [],
  };
}

/**
 * Chromium's async clipboard, reduced to what the copy control uses. Tests read
 * `writes` to see what the overlay actually put on the clipboard; `fail: true`
 * exercises the execCommand fallback path.
 */
function createClipboard(options = {}) {
  const writes = [];
  return {
    writes,
    async writeText(text) {
      if (options.clipboardFails) throw new Error("denied");
      writes.push(text);
    },
  };
}

function createChrome(options = {}) {
  const context = { ...defaultContext(), ...(options.context || {}) };
  if (options.hoverBar) context.hoverBar = { ...context.hoverBar, ...options.hoverBar };
  const messages = [];
  const runtimeListeners = [];
  const suggestions = options.omnibox || [
    { url: "https://github.com/issues", title: "Issues", host: "github.com" },
  ];
  // `holdOmnibox: true` keeps omnibox replies pending until `releaseOmnibox()`.
  const heldOmnibox = [];

  const chrome = {
    messages,
    releaseOmnibox() {
      for (const reply of heldOmnibox.splice(0)) reply();
    },
    runtime: {
      id: "lil",
      lastError: undefined,
      getManifest() {
        return MANIFEST;
      },
      sendMessage(msg, cb) {
        messages.push(msg);
        if (msg.action === "loadHoverbar") options.loadHoverbar(); // the worker's injection
        if (sendToWorker) {
          sendToWorker(msg).then((reply) => cb && cb(reply));
          return;
        }
        queueMicrotask(() => {
          if (!cb) return;
          if (msg.action === "isEphemeral") cb({ ephemeral: options.ephemeral !== false });
          else if (msg.action === "getContext") cb({ context });
          else if (msg.action === "omnibox") {
            const reply = () => cb({ suggestions, searchEngine: context.searchEngine });
            if (options.holdOmnibox) heldOmnibox.push(reply);
            else reply();
          }
          else if (options.replies && msg.action in options.replies) {
            const reply = options.replies[msg.action];
            cb(structuredClone(typeof reply === "function" ? reply(msg) : reply));
          } else cb({});
        });
      },
      onMessage: {
        addListener(fn) {
          runtimeListeners.push(fn);
        },
        removeListener(fn) {
          runtimeListeners.splice(runtimeListeners.indexOf(fn), 1);
        },
      },
    },
    runtimeListeners,
    pushContext(next) {
      Object.assign(context, next);
      const msg = { action: "contextUpdate", context };
      for (const fn of runtimeListeners) fn(msg);
    },
  };
  // `worker: {env, tabId}` answers from a booted worker (harness.js) as that
  // tab, in place of the canned replies above.
  const sendToWorker =
    options.worker &&
    options.worker.env.connectPage(options.worker.tabId, (msg) => {
      for (const fn of [...runtimeListeners]) fn(msg);
    });
  return chrome;
}

/**
 * Chromium's match-pattern test for exactly the patterns the manifest uses.
 * Any other pattern throws, so a manifest change cannot slip past the harness.
 */
const MATCH_PATTERNS = new Map([
  ["http://*/*", (url) => url.protocol === "http:"],
  ["https://*/*", (url) => url.protocol === "https:"],
  ["file:///*", (url) => url.protocol === "file:"],
]);

function patternTest(pattern) {
  const test = MATCH_PATTERNS.get(pattern);
  if (!test) throw new Error(`overlay harness cannot read match pattern ${pattern}`);
  return test;
}

const CONTENT_SCRIPT = MANIFEST.content_scripts.find((cs) => cs.js.includes("overlay.js"));

/**
 * Would the browser inject the overlay into this page? Models the
 * per-extension "Allow access to file URLs" toggle too: when it is off, the
 * browser skips file:// pages even if the manifest matches them.
 */
function overlayInjects(url, { fileAccess = true } = {}) {
  // Resolve every pattern before testing any, so an unsupported one throws
  // even when an earlier pattern matches or file access is off.
  const tests = CONTENT_SCRIPT.matches.map(patternTest);
  if (!fileAccess && url.protocol === "file:") return false;
  return tests.some((test) => test(url));
}

/** window.navigation, reduced to what the history report reads. */
function createNavigation(href, EventTarget) {
  const navigation = new EventTarget();
  const list = [{ key: "k0", url: href, index: 0 }];
  navigation.entries = () => list;
  navigation.currentEntry = list[0];
  return navigation;
}

/**
 * Mount the production overlay in a fresh page. Returns the closed shadow
 * via a harness-only attachShadow stash; production still requests closed.
 * The hoverbar is built when first needed: the pointer reaches the top edge
 * once, unless `reveal: false`.
 */
export async function mountOverlay(options = {}) {
  delete globalThis.__lilChromiumOverlayLoaded;
  const clock = options.clock === true ? createClock() : null;
  const window = parseHTML("<!DOCTYPE html><html><head></head><body></body></html>");
  const document = window.document;
  const href = options.url || "https://example.com/docs";
  const u = new URL(href);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { href, protocol: u.protocol, host: u.host, pathname: u.pathname, search: u.search, hash: u.hash },
  });
  window.matchMedia = () => ({ matches: false, addEventListener() {}, media: "" });
  window.KeyboardEvent = KeyboardEvent;
  window.MouseEvent = MouseEvent;
  const traversals = [];
  window.history = { back: () => traversals.push(-1), go: (n) => traversals.push(n), length: 1 };
  Object.assign(window, { innerWidth: 900, innerHeight: 600 });

  const shadows = new WeakMap();
  const nativeAttach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function attachShadow(init) {
    const root = nativeAttach.call(this, init);
    shadows.set(this, root);
    return root;
  };

  const listenerCount = installComposedDispatch(window);
  installFocus(window);
  window.navigation = createNavigation(href, window.EventTarget);
  // No layout here: a test says what the pointer is over.
  let underPointer = null;
  window.ShadowRoot.prototype.elementFromPoint = () => underPointer;
  window.Element.prototype.scrollIntoView = () => {};
  const intervals = new Set();

  let chrome = createChrome({ ...options, loadHoverbar: () => loadHoverbar() });
  const clipboard = createClipboard(options);
  const navigator = Object.create(window.navigator, {
    clipboard: { value: clipboard, configurable: true },
  });
  const sandbox = {
    window,
    document,
    chrome,
    location: window.location,
    history: window.history,
    navigator,
    console: quietConsole,
    setTimeout: clock ? clock.setTimeout : unrefTimeout,
    clearTimeout: clock ? clock.clearTimeout : clearTimeout,
    setInterval(fn, ms) {
      const id = unrefInterval(fn, ms);
      intervals.add(id);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
      clearInterval(id);
    },
    queueMicrotask,
    AbortController,
    Event: DOMEvent,
    KeyboardEvent,
    MouseEvent,
    Date,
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
    Error,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    Infinity,
    NaN,
  };
  sandbox.globalThis = sandbox;
  let world = vm.createContext(sandbox);
  const runFile = (name) => {
    const file = path.resolve(path.dirname(OVERLAY_PATH), name);
    vm.runInContext(fs.readFileSync(file, "utf8"), world, { filename: file });
  };
  const loadHoverbar = () => fs.readdirSync(new URL("../hoverbar/", import.meta.url)).forEach((name) => runFile("hoverbar/" + name));
  // The browser decides injection from the manifest; a page it skips gets no overlay at all.
  if (overlayInjects(u, options)) {
    CONTENT_SCRIPT.js.forEach(runFile);
  }
  await flush();
  // Past the 80 ms the pointer must stay in the reveal zone.
  async function reveal() {
    for (const clientY of [300, 4]) {
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientY }));
    }
    if (clock) await clock.advance(80);
    else await new Promise((resolve) => setTimeout(resolve, 90));
    await flush();
  }
  if (options.reveal !== false) await reveal();

  // Every mounted hoverbar: moving the tab can mount or remove one later.
  const hosts = () => [...document.documentElement.children].filter((el) => shadows.has(el));
  const root = () => shadows.get(hosts()[0]) || null;
  const find = (selector) => root()?.querySelector(selector) ?? null;
  return {
    window,
    document,
    get chrome() {
      return chrome;
    },
    clipboard,
    traversals,
    // The extension is updated or reloaded: the scripts in the page run on, cut
    // off from it.
    cutOff() {
      delete chrome.runtime.id;
      delete chrome.runtime.onMessage;
      chrome.runtime.sendMessage = () => {
        throw new Error("Extension context invalidated.");
      };
    },
    // The worker's injectOverlay: a new copy, in a world of its own.
    async injectOverlay() {
      delete window.__lilChromiumOverlayLoaded;
      window.__lilChromiumPageInUse = true;
      chrome = createChrome({ ...options, loadHoverbar: () => loadHoverbar() });
      const fresh = { ...sandbox, chrome };
      fresh.globalThis = fresh;
      world = vm.createContext(fresh);
      runFile("overlay.js");
      await flush();
    },
    get host() {
      return hosts()[0] || null;
    },
    get root() {
      return root();
    },
    overlayPath: OVERLAY_PATH,
    clock,
    reveal,
    /** What the overlay costs the page right now. */
    footprint: () => ({
      hoverbars: hosts().length,
      pageListeners: listenerCount(window) + listenerCount(document) + listenerCount(window.navigation),
      workerListeners: chrome.runtimeListeners.length,
      intervals: intervals.size,
    }),
    get addr() {
      return find(".addr");
    },
    get omni() {
      return find(".omni");
    },
    get bar() {
      return find(".bar");
    },
    get urlDisplay() {
      return find(".url");
    },
    /** The rows of the open menu, by label. */
    rows: () => [...root().querySelectorAll(".menu.open .item")],
    press(target, init = {}) {
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1, ...init });
      target.dispatchEvent(down);
      return down;
    },
    /** Let go over `target`. */
    release(target, init = {}) {
      underPointer = target;
      target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, detail: 1, ...init }));
      underPointer = null;
    },
    /** Press and release on one element, which the browser turns into a click. */
    click(target, init = {}) {
      const down = this.press(target, init);
      this.release(target, init);
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...init }));
      return down;
    },
    key(target, key, init = {}) {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      target.dispatchEvent(event);
      return event;
    },
    flush,
  };
}
