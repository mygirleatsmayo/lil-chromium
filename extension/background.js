// lil-chromium background service worker (v0.3).
//
// Responsibilities:
//   - Hold a native-messaging port to the relay host open forever (keep-alive).
//   - Open ephemeral "lils" on `open` messages and answer history queries.
//   - Track every lil in a persistent registry so parked lils survive
//     browser restarts/crashes/updates (restored on onStartup).
//   - Handshake with the host for browser identity + full user config.
//   - New-window link handling (v3): preserve native popups (OAuth fix),
//     re-parent normal-window spawns per linkBehavior.
//   - Focus discipline: per-lil prior context + explicit refocus.
//   - Ephemerality (v3): per-lil expiry + 1-min sweep alarm.
//   - Sleep (v3): captureVisibleTab → IndexedDB → sleep.html; auto + manual.
//   - Incognito lils (v3): gated on isAllowedIncognitoAccess.
//   - File access: with "Allow access to file URLs" off, a file:// open shows
//     file-access.html instead of failing silently.
//   - Omnibox history suggestions (v3) for the hover bar.
//   - Promote a lil into normal browsing or hand it to another browser.

// LILFOCUS diagnostic seam (issue #30). Inert until armed over the relay; see
// focus-trace.js. Loaded first so its helpers exist for the call sites below.
importScripts("focus-trace.js");
// Ranks the hoverbar's address suggestions.
importScripts("ranking.js");
// Keeps each lil's back history for the hoverbar's Back menu.
importScripts("back-ledger.js");

// A channel build (scripts/channel.sh) runs beside the stable one, with its own host.
const CHANNEL = /^Lil Chromium (\w+)$/.exec(chrome.runtime.getManifest().name);
const NATIVE_HOST = "com.lilchromium.relay" + (CHANNEL ? "." + CHANNEL[1].toLowerCase() : "");

// Registry entry shape (v3):
//   { url, bounds:{left,top,width,height},
//     expiry: "never"|"quit"|<hoursNumber>, lastInteraction: ts,
//     priorContext?: {kind,...},
//     slept?: bool, sleepCaptureKey?: string, originalUrl?: string, originalTitle?: string }
const REGISTRY_KEY = "ephemeralWindows";
const INCOGNITO_LILS_KEY = "incognitoLils"; // in storage.session, never storage.local
const LAST_SIZE_KEY = "lastSize"; // {width, height} — last user-resized lil size
const CONTEXT_KEY = "hostContext"; // cached `context` reply (stale-but-usable)
const CONTEXT_TS_KEY = "hostContextTs"; // when the cache was last refreshed
const DEFAULT_SIZE = { width: 1100, height: 800 };
const DAY_MS = 24 * 3600 * 1000;
const CASCADE_OFFSET = 32;

// Context handshake: how long a clickHint is considered a match for a nav target.
const CLICK_HINT_TTL_MS = 1500;
const CLICK_HINT_MAX = 10; // ring buffer size

const SWEEP_ALARM = "lil-sweep";
const SWEEP_PERIOD_MIN = 1; // 1-minute periodic sweep
const CONTEXT_STALE_MS = 5 * 60 * 1000; // refresh context before sweep if older

// Settle-retry tuning for new-window link handling.
const SETTLE_RETRIES = 5;
const SETTLE_DELAY_MS = 40;

// captureVisibleTab hard limit is 2/sec globally; we serialize with a min gap.
const CAPTURE_MIN_GAP_MS = 550;

// OAuth / sign-in guard list. New-window targets whose URL matches any of these
// are treated as native auth popups and LEFT UNTOUCHED (preserves window.opener
// / postMessage). See research-v0.3.md §Auth-popup fix.
const OAUTH_GUARDS = [
  "accounts.google.com/o/oauth2",
  "accounts.google.com/signin/oauth",
  "appleid.apple.com/auth",
  "login.microsoftonline.com",
  "login.live.com",
  "github.com/login/oauth",
  "facebook.com/dialog/oauth",
  "/oauth/authorize",
  "/oauth2/authorize",
];
// Host-suffix guards (match on hostname ending).
const OAUTH_HOST_SUFFIXES = ["auth0.com", "okta.com"];

// Built-in fallback context — used before the first handshake completes, or if
// the host never answers. Mirrors the defaults in mac/Sources/LilShared/Config.swift.
const DEFAULT_SLEEP = {
  enabled: false,
  afterMinutes: 30,
  audioGuard: true,
  formGuard: true,
  localGuard: true,
  tint: "purple",
  whitelist: [],
};
const DEFAULT_SEARCH = { name: "Startpage", template: "https://www.startpage.com/sp/search?query=%s" };
const DEFAULT_HOVERBAR = { style: "glass", tint: null, revealHeight: 15 };
const DEFAULT_HISTORY = { windowDays: 90 };
const DEFAULT_CONTEXT = {
  browser: "chrome",
  browserName: "Chrome",
  primaryBrowser: "helium",
  primaryBrowserName: "Helium",
  linkBehavior: "new-lil",
  ephemeralDefault: "never",
  sleep: DEFAULT_SLEEP,
  searchEngine: DEFAULT_SEARCH,
  hoverBar: DEFAULT_HOVERBAR,
  history: DEFAULT_HISTORY,
  knownBrowsers: [],
};

// ---------------------------------------------------------------------------
// Small defensive helpers.
// ---------------------------------------------------------------------------

function log(...args) {
  console.log("[lil-chromium]", ...args);
}

async function safe(promise, label) {
  try {
    return await promise;
  } catch (err) {
    log("caught", label || "", err && err.message ? err.message : err);
    return null;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// CONTEXT — browser identity + full user config from the host.
// ---------------------------------------------------------------------------

let contextCache = null; // last known `context` object (in-memory)
let contextTs = 0; // when contextCache was last refreshed (ms epoch)
let contextRequestId = 0;

// Normalize whatever the host sent (or a stale cache) into a full context with
// every v3 field present, so callers never have to null-check config subtrees.
function normalizeContext(msg) {
  const src = msg && typeof msg === "object" ? msg : {};
  const sleep = src.sleep && typeof src.sleep === "object" ? src.sleep : {};
  const searchEngine = src.searchEngine && typeof src.searchEngine === "object" ? src.searchEngine : {};
  const hoverBar = src.hoverBar && typeof src.hoverBar === "object" ? src.hoverBar : {};
  const history = src.history && typeof src.history === "object" ? src.history : {};
  return {
    browser: src.browser || DEFAULT_CONTEXT.browser,
    browserName: src.browserName || DEFAULT_CONTEXT.browserName,
    // A persisted v0.3 context may still use the legacy keys. Normalize it to
    // the v0.4 contract so no caller needs two browser-identity vocabularies.
    primaryBrowser: src.primaryBrowser || src.defaultBrowser || DEFAULT_CONTEXT.primaryBrowser,
    primaryBrowserName:
      src.primaryBrowserName || src.defaultBrowserName || DEFAULT_CONTEXT.primaryBrowserName,
    linkBehavior: src.linkBehavior === "same-lil" ? "same-lil" : "new-lil",
    ephemeralDefault: normalizeExpiry(src.ephemeralDefault, "never"),
    sleep: {
      enabled: !!sleep.enabled,
      afterMinutes: typeof sleep.afterMinutes === "number" ? sleep.afterMinutes : DEFAULT_SLEEP.afterMinutes,
      audioGuard: sleep.audioGuard !== false,
      formGuard: sleep.formGuard !== false,
      localGuard: sleep.localGuard !== false,
      tint: typeof sleep.tint === "string" ? sleep.tint : DEFAULT_SLEEP.tint,
      whitelist: Array.isArray(sleep.whitelist) ? sleep.whitelist.slice() : [],
    },
    searchEngine: {
      name: typeof searchEngine.name === "string" ? searchEngine.name : DEFAULT_SEARCH.name,
      template: typeof searchEngine.template === "string" ? searchEngine.template : DEFAULT_SEARCH.template,
    },
    hoverBar: {
      style: hoverBar.style === "solid" ? "solid" : "glass",
      tint: typeof hoverBar.tint === "string" ? hoverBar.tint : null,
      // Writers clamp to 0..48 before the value leaves the config model;
      // a non-number here degrades to the default.
      revealHeight:
        typeof hoverBar.revealHeight === "number" && Number.isFinite(hoverBar.revealHeight)
          ? hoverBar.revealHeight
          : DEFAULT_HOVERBAR.revealHeight,
    },
    // `palette` is the app's alone; the worker keeps only the history window.
    history: {
      // Whole days; 0 = everything the browser retains.
      windowDays:
        Number.isInteger(history.windowDays) && history.windowDays >= 0
          ? history.windowDays
          : DEFAULT_HISTORY.windowDays,
    },
    knownBrowsers: Array.isArray(src.knownBrowsers) ? src.knownBrowsers : [],
  };
}

// Returns the best context we have: live cache, else persisted cache, else the
// built-in defaults.
async function getContext() {
  if (contextCache) return contextCache;
  const obj = await safe(chrome.storage.local.get([CONTEXT_KEY, CONTEXT_TS_KEY]), "get context");
  const cached = obj && obj[CONTEXT_KEY];
  if (cached && typeof cached === "object") {
    contextCache = normalizeContext(cached);
    contextTs = (obj && obj[CONTEXT_TS_KEY]) || 0;
    return contextCache;
  }
  return normalizeContext(DEFAULT_CONTEXT);
}

async function storeContext(ctx) {
  contextCache = normalizeContext(ctx);
  if (paletteSnapshot && paletteSnapshot.windowDays !== contextCache.history.windowDays) invalidateHistory();
  contextTs = Date.now();
  await safe(
    chrome.storage.local.set({ [CONTEXT_KEY]: contextCache, [CONTEXT_TS_KEY]: contextTs }),
    "set context"
  );
}

// Ask the host for fresh context. Fire-and-forget: the reply arrives as a
// `context` port message.
function requestContext() {
  contextRequestId += 1;
  postToHost({ type: "get-context", id: "ctx-" + contextRequestId });
}

// Best-effort blocking refresh: post get-context and wait briefly for the reply
// to land (used by the sweep when the cache is stale). Falls through to whatever
// cache exists if the host is slow/absent.
async function refreshContextIfStale() {
  // Make sure the in-memory contextTs reflects the persisted cache (0 right
  // after an SW wake) before deciding staleness.
  await getContext();
  if (Date.now() - contextTs < CONTEXT_STALE_MS) return;
  if (!port) return; // nothing to ask
  requestContext();
  // Wait up to ~600ms for handlePortMessage to update the cache.
  const before = contextTs;
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop -- polls
    await delay(100);
    if (contextTs !== before) return;
  }
}

// ---------------------------------------------------------------------------
// CLICK HINTS — modifier-key relay for link behavior (unchanged from v2).
// ---------------------------------------------------------------------------

const clickHints = []; // ring buffer of {url, meta, ts}

function recordClickHint(url, meta, ts) {
  if (typeof url !== "string" || !url) return;
  clickHints.push({ url, meta: !!meta, ts: typeof ts === "number" ? ts : Date.now() });
  while (clickHints.length > CLICK_HINT_MAX) clickHints.shift();
}

function urlNoHash(u) {
  try {
    const parsed = new URL(u);
    parsed.hash = "";
    return parsed.href;
  } catch (_) {
    const i = u.indexOf("#");
    return i >= 0 ? u.slice(0, i) : u;
  }
}

function consumeClickHint(url) {
  if (typeof url !== "string" || !url) return null;
  const now = Date.now();
  const noHash = urlNoHash(url);
  for (let i = clickHints.length - 1; i >= 0; i--) {
    const h = clickHints[i];
    if (now - h.ts > CLICK_HINT_TTL_MS) continue;
    if (h.url === url) {
      clickHints.splice(i, 1);
      return h;
    }
  }
  for (let i = clickHints.length - 1; i >= 0; i--) {
    const h = clickHints[i];
    if (now - h.ts > CLICK_HINT_TTL_MS) continue;
    if (urlNoHash(h.url) === noHash) {
      clickHints.splice(i, 1);
      return h;
    }
  }
  return null;
}

// ===========================================================================
// FOCUS DISCIPLINE — live browser focus plus explicit refocus.
//
// WINDOW_ID_NONE is retained as real external-app focus state. Focused lil
// creates are followed by an explicit focusWindow() because
// create({focused:true}) is unreliable on macOS (research §Focus), or, from a
// browser in the background, by bringLilForward(); unfocused creates
// (restoreWindows) skip it.
// ===========================================================================

let focusedWindowId = chrome.windows.WINDOW_ID_NONE;
let lastFocusedWindowId = chrome.windows.WINDOW_ID_NONE; // of any type, kept while the browser is in the background
let lastNormalWindowId = chrome.windows.WINDOW_ID_NONE;
// A worker that wakes while the browser already holds focus must not read
// that focus as "outside the browser": seed these from Chromium unless a focus
// event has already said otherwise.
let focusEventSeen = false;
safe(chrome.windows.getLastFocused({}), "getLastFocused seed").then((win) => {
  if (focusEventSeen || !win) return;
  lastFocusedWindowId = win.id;
  if (!win.focused) return;
  focusedWindowId = win.id;
});
// ⌘T in a lil opens its tab in the last normal window, which is then not the
// focused one.
safe(chrome.windows.getLastFocused({ windowTypes: ["normal"] }), "getLastFocused normal seed").then((win) => {
  if (win && lastNormalWindowId === chrome.windows.WINDOW_ID_NONE) lastNormalWindowId = win.id;
});

// Teardown reading (issue #31). A closing window hands key status to a sibling
// before windows.onRemoved, so `focusedWindowId` at removal already names that
// sibling. The reading is taken at tabs.onRemoved and consumed exactly once by
// windows.onRemoved.
// The handoff can also come just before tabs.onRemoved. A window that lost
// focus that recently lost it by closing.
// verified: Helium, issue #30 live trace 2026-08-26 — the handoff fell between
// tab-removed and window-removed in 26/26 focused closes. Chrome 159,
// 2026-12-15 — it came 3–6 ms before tab-removed on ⌘W and windows.remove.
const KEY_HANDOFF_MS = 50;
let lastFocusLoss = null; // { windowId, at } for the window focus last left
function heldFocusAtClose(windowId) {
  if (focusedWindowId === windowId) return true;
  return lastFocusLoss?.windowId === windowId && Date.now() - lastFocusLoss.at < KEY_HANDOFF_MS;
}
// A removal that keeps the window open (a Lil Nap wake swap) also writes a
// reading, but the window's last tab is removed before the window is, so the
// reading in force at windows.onRemoved is always the teardown's own.
const teardownFocus = new Map(); // windowId -> held focus when teardown began
// windowId -> Promise<boolean>: whether the teardown restored the lil's prior
// context itself. Taken once per window, so a multi-tab close restores once
// and windows.onRemoved waits for it rather than racing it.
const teardownRestores = new Map();
// Windows Chromium is closing: flagged on their tabs' removal, gone at windows.onRemoved.
const closingWindows = new Set();

// Live tab ids per window, kept from Chromium's tab events so a removal can
// tell synchronously — no query, no storage — that it took the window's last
// tab. Seeded from Chromium for windows that predate this worker; a tab both
// seeded and already seen counts once, and a window this ledger never learned
// reads as never emptied, which only defers its restoration to onRemoved.
// The seed is a snapshot in flight: once a tab has been forgotten it is
// dropped, as it could resurrect that tab as a phantom id.
const windowTabs = new Map(); // windowId -> Set<tabId>
const tabWindows = new Map(); // tabId -> windowId for webNavigation events
let tabForgotten = false;

function trackTab(windowId, tabId) {
  if (!windowTabs.has(windowId)) windowTabs.set(windowId, new Set());
  windowTabs.get(windowId).add(tabId);
  tabWindows.set(tabId, windowId);
}

// Forget a tab; true when it was the last one the window held.
function untrackTab(windowId, tabId) {
  tabForgotten = true;
  tabWindows.delete(tabId);
  const ids = windowTabs.get(windowId);
  if (!ids) return false;
  ids.delete(tabId);
  if (ids.size) return false;
  windowTabs.delete(windowId);
  return true;
}

chrome.tabs.onCreated.addListener((tab) => trackTab(tab.windowId, tab.id));
chrome.tabs.onAttached.addListener((tabId, info) => trackTab(info.newWindowId, tabId));
chrome.tabs.onDetached.addListener((tabId, info) => untrackTab(info.oldWindowId, tabId));

// Restoring here, while the closing lil is still the key window, keeps the
// key handoff from raising a sibling: once the prior context is in front
// the lil no longer holds key and its removal moves nothing else. A window
// enters teardown on two gestures: Chromium flags the removal
// `isWindowClosing` on the closing paths it knows (red button,
// windows.remove), and ⌘W removes the only tab unflagged, after which the
// emptied window closes on its own — so the last-tab removal is the same
// reading.
// verified: Helium, issue #30 live traces 2026-09-17 and 2026-09-18 —
// isWindowClosing was true in every red-button and windows.remove close and
// false in every ⌘W close; on both gestures the handoff to the primary
// window fired 19–32 ms after tab-removed and, when the restoration waited
// for window-removed, left that window one step below the restored app.
chrome.tabs.onRemoved.addListener((tabId, info) => {
  const heldFocus = heldFocusAtClose(info.windowId);
  const lastTab = untrackTab(info.windowId, tabId);
  // LILFOCUS: the reading itself, plus both signs of a closing window.
  focusTrace("tab-removed", { tabId, windowId: info.windowId, isWindowClosing: !!info.isWindowClosing, lastTab, heldFocus });
  teardownFocus.set(info.windowId, heldFocus);
  if (!info.isWindowClosing && !lastTab) return;
  closingWindows.add(info.windowId);
  if (unwindsFocus(info.windowId, heldFocus) && !teardownRestores.has(info.windowId)) {
    teardownRestores.set(info.windowId, restoreAtTeardown(info.windowId));
  }
});

// Whether a closing window that held focus gives it back. A successful
// host/group promotion is a transfer, not an unwind.
function unwindsFocus(windowId, heldFocus) {
  return heldFocus && !promotingWindowIds.has(windowId);
}

// Resolves to whether `windowId` was a lil whose prior context was consulted.
// The context is read from memory first so an external-app restoration is
// posted before this function first yields: Chromium orders the closing
// window out and hands key to a sibling while a storage round trip is still
// in flight, and the sibling then shows above the restored app.
// verified: Chromium main components/remote_cocoa/app_shim/
// native_widget_ns_window_bridge.mm CloseWindow() `[window orderOut:nil]`;
// issue-31 trace-2026-09-17T23-20-49-256Z.jsonl, restore-attempt to
// Chromium reporting no focused window in 18–26 ms; 2026-09-18.
async function restoreAtTeardown(windowId) {
  // A key handoff to the lil's source has already rewritten the history.
  let prior = lastTransfer?.from === windowId ? lastTransfer.fromPrior : knownPriorContext(windowId);
  if (prior === undefined) prior = await storedPriorContext(windowId);
  if (prior === undefined) return false;
  await restorePriorContext(prior, "tab-removed");
  return true;
}

// A lil's prior context as this worker holds it in memory: an incognito
// lil's, or the mirror of a registered lil's; undefined for anything else.
function knownPriorContext(windowId) {
  if (incognitoLils.has(windowId)) return incognitoLils.get(windowId);
  return priorContexts.get(windowId);
}

// A close can wake the worker before either set of lils has loaded.
async function storedPriorContext(windowId) {
  await Promise.all([incognitoLilsLoaded, priorContextsLoaded]);
  return knownPriorContext(windowId);
}

// LILFOCUS: let the diagnostic seam tell lils from ordinary windows without
// exporting the registry to it.
focusTraceInit({ isLil: (windowId) => isEphemeralWindow(windowId) });

// Focus history (ADR-0004, issue #31). A lil follows ordinary macOS focus
// history as if it were its own app: each time the user brings a registered
// lil forward, its prior context becomes the context they came from — the
// previously focused lil, the previously focused normal window, or the
// external app when Chromium had no focused window. Two kinds of focus change
// are not the user coming from somewhere and leave the history alone:
//   - explicit focus the worker asked for (creation focus, restoration, the
//     same-lil refocus), tracked per window in `explicitFocus`;
//   - Chromium's key handoff to a sibling when a focused window closes, which
//     on macOS arrives before that window's onRemoved. The handoff is only
//     recognisable once onRemoved follows, so the latest transfer remembers
//     what it overwrote and onRemoved puts it back (revertHandoffFrom).
const explicitFocus = new Set(); // window ids whose next focus event is the worker's doing
const everFocused = new Set(); // window ids that have had a focus event (creation focus included)
// The latest focus event: { from, fromPrior: the prior context `from` had,
// displaced: Promise<Map of the prior contexts the record replaced> }.
let lastTransfer = null;
let historyRecorded = Promise.resolve(); // one record at a time, in the order of the focus events

// Explicit focus. Used after windows.create when a lil is asked to take focus.
// A window Chromium already reports focused raises no event for the update,
// so it is not marked: the mark would outlive the update and swallow the
// user's next genuine focus of that window.
async function focusWindow(windowId) {
  if (typeof windowId !== "number") return;
  if (focusedWindowId !== windowId) explicitFocus.add(windowId);
  const win = await safe(chrome.windows.update(windowId, { focused: true }), "windows.update focus");
  if (!win) explicitFocus.delete(windowId);
}

// Waits for a focus change Chromium has yet to report. Resolves when
// `isReached(focusedWindowId)` holds, or after `ms`, whichever is first.
const focusWaiters = new Set();
function focusReported(isReached, ms) {
  if (isReached(focusedWindowId)) return Promise.resolve();
  return new Promise((resolve) => {
    const settle = () => {
      focusWaiters.delete(waiter);
      clearTimeout(timer);
      resolve();
    };
    const waiter = () => isReached(focusedWindowId) && settle();
    const timer = setTimeout(settle, ms);
    focusWaiters.add(waiter);
  });
}

// Bring a new lil forward when the browser is in the background. Focusing it
// where it is would raise the browser window the user last used instead, if the
// browser's top window is on another display. The host knows which case this is
// (ADR-0006); without an answer the lil is still focused.
const FRONT_REPLY_MS = 400;
const frontReplies = new Map(); // front-lil id -> resolve
let lilsComingForward = 0; // focus changes during one are not the user's

// Ask the host to ready macOS for focusing this lil. Resolves to its answer,
// or to null without one.
function askToFront(win, extra) {
  const id = "lil-" + win.id;
  const bounds = { left: win.left, top: win.top, width: win.width, height: win.height };
  let timer;
  return new Promise((resolve) => {
    frontReplies.set(id, resolve);
    if (!postToHost({ type: "front-lil", id, bounds, ...extra })) resolve(null);
    else timer = setTimeout(resolve, FRONT_REPLY_MS, null);
  }).finally(() => {
    clearTimeout(timer);
    frontReplies.delete(id);
  });
}

async function bringLilForward(win) {
  lilsComingForward += 1;
  try {
    const reply = await askToFront(win);
    if (reply?.via && win.state === "normal") await focusByWayOf(reply.via, win);
    else await focusWindow(win.id);
  } finally {
    lilsComingForward -= 1;
  }
  setTimeout(confirmKey, KEY_CHECK_MS, win.id);
}

// Focus a lil on the display of the browser's top window, where macOS gives it
// key, and put it back. It keeps key across the move, but only once its window
// is active: Chromium reports the focus change before macOS has acted on it.
// verified: Chrome 159 on macOS 27, 2026-12-16 — the report came 13 ms before
// the browser was in front, and the window was active 45 ms after that.
const VIA_ACTIVE_MS = 300;
async function focusByWayOf({ left, top }, win) {
  const home = { left: win.left, top: win.top, width: win.width, height: win.height };
  await safe(chrome.windows.update(win.id, { left, top }), "windows.update via");
  await focusWindow(win.id);
  const deadline = Date.now() + VIA_ACTIVE_MS;
  // eslint-disable-next-line no-await-in-loop -- poll until Chromium reports focus
  while (Date.now() < deadline && !(await safe(chrome.windows.get(win.id), "windows.get via"))?.focused) {
    // eslint-disable-next-line no-await-in-loop -- space out focus checks
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
  await safe(chrome.windows.update(win.id, home), "windows.update home");
}

// Chromium can report a lil focused, and nothing since, while its window is not
// active: on a busy Mac, and always while another window asks about unsaved
// changes, which blocks every focus request. The host can still raise the lil,
// and Chromium then shows the question.
// verified: Chrome 159 on macOS 27, 2026-12-16 — windows.get told the two apart
// in 12/12 busy opens, and in 4/4 with a question open.
const KEY_CHECK_MS = 100;
async function confirmKey(windowId) {
  const win = await safe(chrome.windows.get(windowId), "windows.get key");
  if (!win || win.focused || focusedWindowId !== windowId) return;
  lilsComingForward += 1;
  try {
    await askToFront(win, { raise: true });
    await focusWindow(windowId);
  } finally {
    lilsComingForward -= 1;
  }
}

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  focusEventSeen = true;
  const previous = focusedWindowId;
  focusedWindowId = windowId;
  if (previous !== windowId) lastFocusLoss = { windowId: previous, at: Date.now() };
  for (const waiter of [...focusWaiters]) waiter();
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    endTransferUnlessHandoff();
    focusTrace("focus-changed", { windowId, kind: "none" });
    return;
  }
  // Decided synchronously: a handoff's onRemoved may run before any await here resumes.
  everFocused.add(windowId);
  lastFocusedWindowId = windowId;
  const skipHistory = explicitFocus.delete(windowId) || previous === windowId || lilsComingForward > 0;
  if (skipHistory) endTransferUnlessHandoff();
  else {
    const record = () => recordFocusHistory(windowId, previous);
    historyRecorded = historyRecorded.then(record, record);
    lastTransfer = { from: previous, fromPrior: knownPriorContext(previous), displaced: historyRecorded };
  }
  const win = await safe(chrome.windows.get(windowId), "windows.get last-normal");
  focusTrace("focus-changed", async () => ({
    windowId,
    kind: win ? win.type : "gone",
    isLil: await isEphemeralWindow(windowId),
  }));
  if (win && win.type === "normal" && focusedWindowId === windowId) {
    lastNormalWindowId = windowId;
  }
});

// A focus event that records no history ends the latest transfer, except a
// key handoff from a window mid-teardown, which onRemoved has yet to revert:
// the prior context restored at tab-removed can bring another window or app
// forward before Chromium reports the closing window gone.
function endTransferUnlessHandoff() {
  if (lastTransfer && !closingWindows.has(lastTransfer.from)) lastTransfer = null;
}

// The context a lil came from when the user brought it forward. Non-lil popups
// (OAuth windows, DevTools) are transient and leave the history untouched.
async function priorContextOf(previousWindowId) {
  if (previousWindowId === chrome.windows.WINDOW_ID_NONE) return { kind: "external-app" };
  if (await isEphemeralWindow(previousWindowId)) return { kind: "lil", windowId: previousWindowId };
  const win = await safe(chrome.windows.get(previousWindowId), "windows.get prior context");
  return win && win.type === "normal" ? { kind: "normal-window", windowId: previousWindowId } : undefined;
}

// Move a lil the user brought forward to the front of the focus history: a lil
// that came from it now comes from wherever it did, so its own way back is not
// lost and no two lils lead to each other. Resolves to what this replaced.
// Memory answers for any other window, so switching to one reads no storage.
async function recordFocusHistory(windowId, previousWindowId) {
  if (!(await isEphemeralWindow(windowId))) return undefined;
  const prior = await priorContextOf(previousWindowId);
  if (prior === undefined) return undefined;
  return updatePriorContexts((priors) =>
    priors.has(windowId) ? passOn(priors, windowId, priors.get(windowId)).set(windowId, prior) : new Map()
  );
}

// The changes that give each lil that came from `windowId` the prior context
// `windowId` had. A registry from an older version can hold two lils that lead
// to each other; neither may then lead to itself.
function passOn(priors, windowId, itsPrior) {
  const cameFrom = (prior, id) => prior?.kind === "lil" && prior.windowId === id;
  const changes = new Map();
  for (const [id, prior] of priors) {
    if (cameFrom(prior, windowId)) changes.set(id, cameFrom(itsPrior, id) ? null : itsPrior);
  }
  return changes;
}

// Put back the prior contexts a key handoff from `closingWindowId` overwrote.
async function revertHandoffFrom(closingWindowId) {
  const transfer = lastTransfer;
  if (!transfer || transfer.from !== closingWindowId) return;
  lastTransfer = null;
  const displaced = await transfer.displaced;
  if (displaced) await updatePriorContexts(() => displaced);
}

// Write lils' prior contexts in one step. `change` gets every lil's as a Map
// and returns a Map of the ones to write; resolves to the values they replaced.
async function updatePriorContexts(change) {
  await incognitoLilsLoaded;
  return updateRegistry((reg) => {
    const priors = new Map(incognitoLils);
    for (const [key, entry] of Object.entries(reg)) priors.set(Number(key), normalizePriorContext(entry.priorContext));
    const replaced = new Map();
    for (const [windowId, prior] of change(priors)) {
      if (!priors.has(windowId)) continue;
      replaced.set(windowId, priors.get(windowId));
      if (incognitoLils.has(windowId)) {
        incognitoLils.set(windowId, prior);
        void saveIncognitoLils();
      } else {
        reg[String(windowId)].priorContext = prior;
        priorContexts.set(windowId, prior);
      }
    }
    return replaced;
  });
}

// ===========================================================================
// NATIVE PORT — load-bearing keep-alive (unchanged from v2 except handshake).
// ===========================================================================

let port = null;
let browserPid; // this browser's process, as the connected host sees it
const RECONNECT_MIN = 250;
const RECONNECT_MAX = 5000;
let reconnectDelay = RECONNECT_MIN;
let reconnectTimer = null;

function connectNative() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(NATIVE_HOST);
  } catch (err) {
    log("connectNative threw", err && err.message ? err.message : err);
    port = null;
    scheduleReconnect();
    return;
  }

  port.onMessage.addListener(handlePortMessage);
  port.onDisconnect.addListener(() => {
    const le = chrome.runtime.lastError;
    log("native port disconnected", le && le.message ? le.message : "");
    port = null;
    scheduleReconnect();
  });

  // connectNative returns a port even when no host is installed; that port
  // just disconnects. Only a reply proves a host (handlePortMessage).
  log("native port connected");
  requestContext();
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const d = reconnectDelay;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNative();
  }, d);
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX);
}

function postToHost(msg) {
  if (!port) {
    log("postToHost dropped (no port)", msg && msg.type);
    return false;
  }
  try {
    port.postMessage(msg);
    return true;
  } catch (err) {
    log("postToHost threw", err && err.message ? err.message : err);
    return false;
  }
}

// docs/MESSAGES.md says who sends each message, what answers it, and its time limits.
async function handlePortMessage(msg) {
  reconnectDelay = RECONNECT_MIN; // the host is alive
  if (!msg || typeof msg !== "object") return;
  try {
    if (msg.type === "open-incognito" || (msg.type === "open" && msg.incognito)) {
      const status = await openIncognitoLil({
        url: msg.url, left: msg.left, top: msg.top, appSuppliedPriorContext: msg.priorContext,
      });
      if (msg.type === "open-incognito") postToHost({ type: "incognito-result", id: msg.id, status });
    } else if (msg.type === "open") {
      focusTrace("open-request", {
        url: msg.url,
        left: msg.left,
        top: msg.top,
        incognito: false,
        appSuppliedPriorContext: normalizePriorContext(msg.priorContext),
      });
      await openLil({ url: msg.url, left: msg.left, top: msg.top, appSuppliedPriorContext: msg.priorContext });
    } else if (msg.type === "open-extension-details") {
      await openExtensionDetails();
    } else if (msg.type === "history-query") {
      await answerHistoryQuery(msg);
    } else if (msg.type === "history-delete") {
      await answerHistoryDelete(msg);
    } else if (msg.type === "focus-lil") {
      const reply = frontReplies.get(msg.id);
      if (reply) reply(msg);
    } else if (msg.type === "close-button") {
      await closeButtonChanged(msg);
    } else if (msg.type === "context") {
      browserPid = msg.browserPid;
      await storeContext(msg);
      // Reconnect catch-up (issue #12): a fresh host-sourced context also
      // converges the lils that missed a config-update while disconnected.
      await broadcastContextToLils();
      log(
        "context updated",
        "browser=" + msg.browser,
        "primary=" + msg.primaryBrowser,
        "link=" + msg.linkBehavior
      );
    } else if (msg.type === "config-update") {
      await applyConfigUpdate(msg);
    } else if (focusTraceControl(msg)) {
      // LILFOCUS: arm/disarm/snapshot for the issue #30 focus loop.
    } else {
      log("unknown port message", msg.type);
    }
  } catch (err) {
    log("handlePortMessage error", err && err.message ? err.message : err);
  }
}

// Hot-apply (issue #12): the app published the normalized full config to every
// relay. Replace the config half of the cached context — the host identity
// (browser/browserName) is this worker's own, not the app's — then push the
// result to every live lil so overlays apply it without a reload.
async function applyConfigUpdate(msg) {
  const current = await getContext();
  await storeContext({ ...msg, browser: current.browser, browserName: current.browserName });
  await broadcastContextToLils();
  log("config hot-applied", "primary=" + msg.primaryBrowser, "link=" + msg.linkBehavior);
}

// Push the current context to every live lil's overlay (registered lils plus
// incognito ones). Fire-and-forget per lil: a tab mid-navigation
// misses the push but reads fresh context when its overlay mounts.
async function broadcastContextToLils() {
  await broadcastToLils({ action: "contextUpdate", context: await getContext() });
}

async function broadcastToLils(message) {
  const reg = await getRegistry();
  const windowIds = new Set(
    Object.keys(reg)
      .map((key) => parseInt(key, 10))
      .filter((id) => Number.isInteger(id))
  );
  await incognitoLilsLoaded;
  for (const id of incognitoLils.keys()) windowIds.add(id);
  await Promise.all(Array.from(windowIds, (windowId) => broadcastToWindow(windowId, message)));
}

// The oldest visit `history.search` may return under the configured window.
// 0 ("All") must pass startTime 0 explicitly: an omitted startTime means
// "the last 24 hours" to chrome.history.search.
function historyStartTime(windowDays) {
  return windowDays === 0 ? 0 : Date.now() - windowDays * DAY_MS;
}

// Only the last palette reply can be continued. Losing a reply or restarting
// the worker therefore costs one full read. No history is persisted here.
let paletteSnapshot = null;
let historyRevision = 0;

function invalidateHistory() {
  historyRevision++;
  paletteSnapshot = null;
  suggestionBurst = null;
}

chrome.history.onVisitRemoved.addListener(invalidateHistory);
chrome.history.onVisited.addListener(({ lastVisitTime }) => {
  // Sync can add visits from days ago. The next time-bounded search would
  // miss those, so let Chrome give us the authoritative window again.
  if (paletteSnapshot && (!Number.isFinite(lastVisitTime) || lastVisitTime < paletteSnapshot.since)) {
    invalidateHistory();
  }
});

chrome.tabs.onUpdated.addListener((_, change, tab) => {
  // A title may settle after a later page was visited. Most are in the next
  // search anyway. Check the rest before trusting a partial result.
  if (paletteSnapshot && "title" in change && tab && !tab.incognito && /^https?:/.test(tab.url)) {
    paletteSnapshot.titles.add(tab.url);
    if (paletteSnapshot.titles.size > 256) paletteSnapshot = null;
  }
});

// A text search scans Chromium's whole URL table, even with a result cap.
// Look up the URL's last visit, then read its millisecond for the title and
// counts. Other pages can share that millisecond. null confirms there is no
// visit in the window. undefined means we couldn't confirm the row.
// verified: Helium 0.23.1.1, 2026-12-17 — this range found an older tab's
// updated history title even with a fractional visit time.
async function retitledPage(url, windowStart) {
  const visits = await safe(chrome.history.getVisits({ url }), "history.getVisits");
  if (!visits) return undefined;
  let latest = -Infinity;
  for (const visit of visits) {
    if (!Number.isFinite(visit.visitTime)) return undefined;
    latest = Math.max(latest, visit.visitTime);
  }
  if (latest < windowStart) return null;
  const startTime = Math.floor(latest);
  const rows = await safe(chrome.history.search({
    text: "", startTime, endTime: startTime + 1, maxResults: 0,
  }), "history.search");
  return rows?.find((row) => row.url === url);
}

async function answerHistoryQuery(msg) {
  const text = typeof msg.text === "string" ? msg.text : "";
  // maxResults 0 = no cap: every item in the window (the palette's
  // snapshot, issue #41). verified: Helium (Chromium) 2026-11-19 —
  // maxResults 0 and 100000 both returned the same 12,403 items reaching
  // back 90 days; 3000 reached 19 days.
  const maxResults = typeof msg.maxResults === "number" ? msg.maxResults : 100;
  const palette = text === "" && maxResults === 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each retry needs the current history window
    const { windowDays } = (await getContext()).history;
    const windowStart = historyStartTime(windowDays);
    const prior = paletteSnapshot;
    const delta =
      palette && msg.allowDelta === true && prior !== null && msg.cursor === prior.cursor &&
      windowDays === prior.windowDays && windowStart >= prior.windowStart;
    const startTime = delta ? Math.max(windowStart, prior.since) : windowStart;
    const revision = historyRevision;
    // Listen for changes even while search is pending. Keep the cursor local
    // too, so a stale reply can never claim a later search's cursor.
    const next = { cursor: crypto.randomUUID(), windowDays, windowStart, since: Date.now(), titles: new Set() };
    if (palette) paletteSnapshot = next;
    // eslint-disable-next-line no-await-in-loop -- retry only if history changed during the search
    const results = await safe(chrome.history.search({ text, maxResults, startTime }), "history.search");
    if (!results) {
      postToHost({ type: "history-result", id: msg.id, items: [], error: "history-search-failed" });
      return;
    }
    // Even a full read can race a removal, a window change or a sync.
    if (revision !== historyRevision) continue;
    const items = results.map(historyItem);
    // Include ties and the newest page's late title. Chromium timestamps
    // have fractional milliseconds. Never advance past the start of this read.
    let latest = startTime;
    for (const item of items) latest = Math.max(latest, item.lastVisitTime);
    if (items.length) next.since = Math.min(next.since, Math.floor(latest));
    if (delta && prior.titles.size) {
      for (const item of items) prior.titles.delete(item.url);
      // eslint-disable-next-line no-await-in-loop -- check the whole batch before deciding to retry
      const rows = await Promise.all(Array.from(prior.titles, (url) => retitledPage(url, windowStart)));
      // The cursor no longer matches, so retrying reads the full window.
      if (revision !== historyRevision || rows.includes(undefined)) continue;
      for (const row of rows) if (row) items.push(historyItem(row));
    }
    postToHost({ type: "history-result", id: msg.id, items, ...(palette && { cursor: next.cursor, delta, windowStart }) });
    return;
  }
}

// The palette's Remove from History (issue #57): delete every visit to each
// URL. One refused URL does not keep the others, but it fails the reply.
async function answerHistoryDelete(msg) {
  const urls = Array.isArray(msg.urls) ? msg.urls : [];
  // `deleteUrl` throws on a malformed argument; inside an async callback that
  // is a rejection like any other.
  const outcomes = await Promise.allSettled(urls.map(async (url) => chrome.history.deleteUrl({ url })));
  invalidateHistory();
  const failed = outcomes.some((outcome) => outcome.status === "rejected");
  if (failed) log("history-delete failed");
  postToHost({ type: "history-deleted", id: msg.id, ...(failed && { error: "history-delete-failed" }) });
}

// ===========================================================================
// REGISTRY — persistent record of little windows (v3 fields).
// ===========================================================================

async function getRegistry() {
  const obj = await safe(chrome.storage.local.get(REGISTRY_KEY), "get registry");
  return (obj && obj[REGISTRY_KEY]) || {};
}

// Seed the existing focus map once per worker. Only the worker adds or
// removes lils, so its keys also tell ordinary windows to skip storage.
// Registry edits still read fresh data (the nap page can change an entry).
const priorContexts = new Map();
const priorContextsLoaded = seedWindows();

async function seedWindows() {
  const initialWindows = safe(chrome.windows.getAll({ populate: true }), "getAll tab ledger seed");
  initialWindows.then((wins) => {
    if (tabForgotten) return;
    for (const win of wins || []) for (const tab of win.tabs || []) trackTab(win.id, tab.id);
  });
  const reg = await getRegistry();
  for (const [id, entry] of Object.entries(reg)) priorContexts.set(Number(id), entry?.priorContext);

  // A worker restart can interrupt a drag before its trailing write. Compare
  // the live frames with storage, ignoring a snapshot overtaken by a move.
  initialWindows.then((wins) => {
    for (const win of wins || []) {
      const saved = reg[win.id]?.bounds;
      if (!saved || movedSinceWake.has(win.id)) continue;
      if (["top", "left", "width", "height"].some((key) => win[key] !== saved[key])) void recordBounds(win);
    }
    movedSinceWake = null;
  });
}

// Every registry change goes through here: one serialized read → change →
// write, so no write carries a stale read over another's change. `change(reg)`
// is synchronous: it edits `reg` in place, decides only from what it reads
// there, and returns a result for the caller. Other I/O (captures, tab
// queries) stays outside, so one lil's stall never holds another's update.
// An unchanged registry is not rewritten.
let registryQueue = priorContextsLoaded;
function updateRegistry(change, lastSize) {
  const run = async () => {
    const reg = await getRegistry();
    const before = JSON.stringify(reg);
    const result = change(reg);
    const patch = lastSize ? { [LAST_SIZE_KEY]: lastSize } : {};
    if (JSON.stringify(reg) !== before) patch[REGISTRY_KEY] = reg;
    if (Object.keys(patch).length) await safe(chrome.storage.local.set(patch), "set registry");
    return result;
  };
  const next = registryQueue.then(run, run);
  registryQueue = next.catch(() => undefined);
  return next;
}

// windowId -> captureKey of a nap that sleepLil has written to the registry but
// not yet released or rolled back. Until then the lil is not napping: its
// navigations are the user's and record as an awake lil's do.
const stagedNaps = new Map();

// Normalize expiry into "never" | "quit" | <hoursNumber>.
function normalizeExpiry(v, fallback) {
  if (v === "never" || v === "quit") return v;
  if (typeof v === "number" && v > 0) return v;
  if (typeof v === "string") {
    const m = /^(\d+)h?$/.exec(v.trim());
    if (m) return parseInt(m[1], 10);
    if (v === "never" || v === "quit") return v;
  }
  return fallback === undefined ? "never" : fallback;
}

async function registerWindow(windowId, url, bounds, extra) {
  await updateRegistry((reg) => {
    const prev = reg[String(windowId)] || {};
    reg[String(windowId)] = Object.assign(
      {
        url,
        bounds,
        expiry: prev.expiry !== undefined ? prev.expiry : "never",
        lastInteraction: Date.now(),
      },
      prev,
      { url, bounds },
      extra || {}
    );
    priorContexts.set(windowId, reg[String(windowId)].priorContext);
  });
}

async function deregisterWindow(windowId) {
  if (pendingBounds.has(windowId)) void flushBounds();
  await updateRegistry((reg) => {
    priorContexts.delete(windowId);
    delete reg[String(windowId)];
  });
}

// A window is a "lil" if it's in the persistent registry or is a live
// incognito lil (those never reach the registry).
async function isEphemeralWindow(windowId) {
  if (windowId === undefined || windowId === null) return false;
  await incognitoLilsLoaded;
  if (incognitoLils.has(windowId)) return true;
  return isRegisteredLil(windowId);
}

async function isRegisteredLil(windowId) {
  if (windowId === undefined || windowId === null) return false;
  await priorContextsLoaded;
  return priorContexts.has(windowId);
}

async function getLastSize() {
  if (pendingSize) return pendingSize;
  const obj = await safe(chrome.storage.local.get(LAST_SIZE_KEY), "get lastSize");
  const s = obj && obj[LAST_SIZE_KEY];
  if (s && typeof s.width === "number" && typeof s.height === "number") return s;
  return { ...DEFAULT_SIZE };
}

// ===========================================================================
// DISPLAY CLAMPING (unchanged from v2).
// ===========================================================================

function pointInArea(x, y, area) {
  return x >= area.left && x < area.left + area.width && y >= area.top && y < area.top + area.height;
}

async function clampBounds(left, top, width, height) {
  const displays = await safe(chrome.system.display.getInfo(), "display.getInfo");
  const list = displays && displays.length ? displays : null;

  let target = null;
  const haveCoords = typeof left === "number" && typeof top === "number";

  if (list) {
    if (haveCoords) {
      target = list.find((d) => pointInArea(left, top, d.workArea)) || null;
    }
    if (!target) target = list.find((d) => d.isPrimary) || list[0];
  }

  if (!target) {
    return {
      left: haveCoords ? Math.round(left) : undefined,
      top: haveCoords ? Math.round(top) : undefined,
      width: Math.round(width),
      height: Math.round(height),
    };
  }

  const wa = target.workArea;
  const w = Math.min(Math.round(width), wa.width);
  const h = Math.min(Math.round(height), wa.height);

  let x, y;
  if (haveCoords) {
    x = Math.round(left);
    y = Math.round(top);
  } else {
    x = wa.left + Math.round((wa.width - w) / 2);
    y = wa.top + Math.round((wa.height - h) / 2);
  }

  x = Math.max(wa.left, Math.min(x, wa.left + wa.width - w));
  y = Math.max(wa.top, Math.min(y, wa.top + wa.height - h));

  return { left: x, top: y, width: w, height: h };
}

// ===========================================================================
// LIL LIFECYCLE — the one boundary every lil is born through.
//
// Creation, placement, focus, and registration are a single policy here, so the
// five entry paths (app-requested open, incognito open, cascaded tab, Send to
// lil, restart restoration) differ only in the spec they hand in. Nothing is
// registered until Chromium confirms a window id, so a failure at any step
// cannot leave a registry entry for a window that does not exist.
// ===========================================================================

// Live incognito lils: window id -> prior context, or null. Kept across a worker
// restart in chrome.storage.session, which lives in memory, so none of it
// reaches the disk. Await `incognitoLilsLoaded` before reading it.
const incognitoLils = new Map();
const incognitoLilsLoaded = safe(chrome.storage.session.get(INCOGNITO_LILS_KEY), "get incognito lils").then((stored) => {
  for (const [key, prior] of Object.entries(stored?.[INCOGNITO_LILS_KEY] || {})) incognitoLils.set(Number(key), prior);
});

function saveIncognitoLils() {
  const lils = Object.fromEntries(incognitoLils);
  return safe(chrome.storage.session.set({ [INCOGNITO_LILS_KEY]: lils }), "set incognito lils");
}
// Host/group promotion empties the source lil and Chrome removes that window.
// That onRemoved is a lifecycle transfer, not a close/unwind.
const promotingWindowIds = new Set();

function normalizePriorContext(value) {
  if (!value || typeof value !== "object") return null;
  if ((value.kind === "lil" || value.kind === "normal-window") && Number.isInteger(value.windowId)) {
    return { kind: value.kind, windowId: value.windowId };
  }
  if (value.kind === "external-app") {
    // Without a pid the external app is whichever one the user came from;
    // only the host's activation history knows it (ADR-0004).
    const context = { kind: "external-app" };
    if (Number.isInteger(value.pid) && value.pid > 0) {
      context.pid = value.pid;
      if (typeof value.bundleId === "string" && value.bundleId) context.bundleId = value.bundleId;
    }
    return context;
  }
  return null;
}

// Capture the live Chromium focus before windows.create can change it. When no
// browser window is focused, only the app-supplied prior-context candidate is
// eligible.
async function capturePriorContext(appSuppliedPriorContext) {
  const all = await safe(chrome.windows.getAll({}), "getAll prior context");
  // LILFOCUS: this reading is the live Chromium focus state the choice below
  // turns on, taken from the array the capture already holds so tracing adds
  // no query and no await to the create path.
  focusTrace("prior-context-capture", {
    appSuppliedPriorContext: normalizePriorContext(appSuppliedPriorContext),
    windows: (all || []).map((win) => ({
      id: win.id,
      type: win.type,
      focused: !!win.focused,
      incognito: !!win.incognito,
      bounds: { left: win.left, top: win.top, width: win.width, height: win.height },
    })),
  });
  const supplied = normalizePriorContext(appSuppliedPriorContext);
  if (userIsInAnotherApp(supplied)) return supplied;
  // The palette takes key from the window it opens over, so that window reads
  // unfocused while the app names this browser as where the user was.
  const overThisBrowser = supplied && supplied.pid !== undefined && supplied.pid === browserPid;
  const focused =
    (all || []).find((win) => win.focused && win.id !== undefined) ||
    (overThisBrowser && (all || []).find((win) => win.id === lastFocusedWindowId));
  if (focused) {
    if (await isEphemeralWindow(focused.id)) return { kind: "lil", windowId: focused.id };
    return focused.type === "normal" ? { kind: "normal-window", windowId: focused.id } : null;
  }
  return supplied && supplied.kind === "external-app" && !overThisBrowser ? supplied : null;
}

// Whether the app that asked for a lil saw the user in another app than this
// browser. Chromium cannot be asked: a browser started in the background calls
// its window focused until the user first leaves it.
// verified: Chrome 159 on macOS 27, 2026-12-16 — windows.getAll and
// windows.getLastFocused both, with another app in front and key.
function userIsInAnotherApp(appSuppliedPriorContext) {
  const pid = appSuppliedPriorContext?.pid;
  return Number.isInteger(pid) && browserPid !== undefined && pid !== browserPid;
}

// Resolves to whether something was asked to take focus. `at` names the event
// the restoration runs from (LILFOCUS only).
async function restorePriorContext(priorContext, at) {
  const prior = normalizePriorContext(priorContext);
  if (!prior) {
    focusTrace("restore-attempt", { at, priorContext: null, outcome: "no-predecessor" });
    return false;
  }

  if (prior.kind === "external-app") {
    const delivered = postToHost({ type: "restore-focus", priorContext: prior });
    focusTrace("restore-attempt", { at, priorContext: prior, outcome: delivered ? "sent-to-host" : "host-unavailable" });
    return delivered;
  }

  const win = await safe(chrome.windows.get(prior.windowId), "windows.get prior context");
  if (!win) {
    focusTrace("restore-attempt", { at, priorContext: prior, outcome: "stale-window" });
    return false;
  }
  if (prior.kind === "lil" && !(await isEphemeralWindow(prior.windowId))) {
    focusTrace("restore-attempt", { at, priorContext: prior, outcome: "no-longer-a-lil" });
    return false;
  }
  if (prior.kind === "normal-window" && win.type !== "normal") {
    focusTrace("restore-attempt", { at, priorContext: prior, outcome: "no-longer-normal" });
    return false;
  }
  focusTrace("restore-attempt", { at, priorContext: prior, outcome: "focus-window" });
  await focusWindow(prior.windowId);
  return true;
}

// Lils still being created, each `{windowId}`; `windowId` is filled in once
// windows.create returns. A lil's page can load and ask `isEphemeral`
// before its window is registered (a local file loads that fast), so that
// answer waits while the sender's window could still be a lil being created.
const lilCreations = new Set();

// Resolves on the next change to creation state: a window id learned, a lil
// registered, or a creation ended. Waiters re-check on each change.
let creationChange = Promise.withResolvers();

function signalCreationChange() {
  const settled = creationChange;
  creationChange = Promise.withResolvers();
  settled.resolve();
}

// Answers once `windowId` is a known lil, or no pending creation can still be
// its own: its own creation, or one whose window is not yet known. Re-checked
// on every creation change, not fixed when the wait starts.
async function isLilAfterCreation(windowId) {
  for (;;) {
    // Take the signal before checking, so a change during the check still wakes us.
    const changed = creationChange.promise;
    // eslint-disable-next-line no-await-in-loop -- recheck registration after each creation change
    if (await isEphemeralWindow(windowId)) return true;
    const couldBeSender = (c) => c.windowId === undefined || c.windowId === windowId;
    if (![...lilCreations].some(couldBeSender)) return false;
    // eslint-disable-next-line no-await-in-loop -- wait for the next creation change before rechecking
    await changed;
  }
}

/**
 * Open one lil and bring it into the lifecycle. Returns the created window, or
 * null if creation failed.
 *
 * spec:
 *   url          URL for a fresh lil. Omit when adopting an existing tab.
 *   tabId        Existing tab to adopt into the new lil.
 *   left, top    Desired top-left before clamping; undefined centers the lil.
 *   size         {width, height}; defaults to the remembered last user size.
 *   focus        Ask for focus after create (default true).
 *   incognito    In-memory-only lil: never registered, never restored.
 *   priorContext Explicit related lil/normal-window the focus history starts from.
 *   appSuppliedPriorContext App-supplied prior-context candidate, eligible
 *                only when Chromium has no focused window.
 *   recordUrl    URL to store in the registry. Defaults to `url`, then the
 *                adopted tab's URL — restoration uses it so a slept lil records
 *                its real URL rather than its sleep-page URL.
 *   registration Registry fields layered over the defaults (expiry seeded from
 *                the host's ephemeralDefault, lastInteraction stamped now).
 */
async function openLil(spec) {
  const creation = { windowId: undefined };
  lilCreations.add(creation);
  try {
    return await createLil(spec, creation);
  } finally {
    lilCreations.delete(creation);
    signalCreationChange();
  }
}

async function createLil(spec, creation) {
  const adopting = spec.tabId !== undefined;
  if (!adopting && (typeof spec.url !== "string" || !spec.url)) {
    log("openLil: missing url");
    return null;
  }

  const priorContext =
    spec.priorContext !== undefined
      ? normalizePriorContext(spec.priorContext)
      : await capturePriorContext(spec.appSuppliedPriorContext);
  if (!adopting && !spec.incognito && (await fileAccessDenied(spec.url))) spec = fileAccessSpec(spec);
  const size = spec.size || (await getLastSize());
  const bounds = await clampBounds(spec.left, spec.top, size.width, size.height);
  const focus = spec.focus !== false;
  const fromBackground =
    focus && (focusedWindowId === chrome.windows.WINDOW_ID_NONE || userIsInAnotherApp(spec.appSuppliedPriorContext));

  focusTrace("lil-create-begin", {
    url: spec.url,
    adopting,
    focusRequested: focus,
    appSuppliedPriorContext: normalizePriorContext(spec.appSuppliedPriorContext),
    chosenPriorContext: priorContext,
    chosenBy: spec.priorContext !== undefined ? "caller" : "live-focus-capture",
  });

  const opts = { type: "popup", focused: focus && !fromBackground, width: bounds.width, height: bounds.height };
  if (adopting) opts.tabId = spec.tabId;
  else opts.url = spec.url;
  if (spec.incognito) opts.incognito = true;
  if (bounds.left !== undefined) opts.left = bounds.left;
  if (bounds.top !== undefined) opts.top = bounds.top;

  const win = await safe(chrome.windows.create(opts), "windows.create lil");
  if (!win || win.id === undefined) {
    focusTrace("lil-create-failed", { url: spec.url });
    return null;
  }
  creation.windowId = win.id;
  signalCreationChange();

  // The creation focus event is the worker's doing whichever side of this
  // line it lands on; if it is still to come, mark it so it keeps the
  // creation-time prior context chosen above.
  if (opts.focused && !everFocused.has(win.id)) explicitFocus.add(win.id);

  focusTraceLilCreated(win.id, {
    windowId: win.id,
    focusRequested: focus,
    createdFocused: !!win.focused,
    bounds: { left: win.left, top: win.top, width: win.width, height: win.height },
    priorContext,
  });

  if (fromBackground) await bringLilForward(win);
  else if (focus) await focusWindow(win.id);

  // Incognito lils live in memory only: never persisted, never restored.
  if (spec.incognito) {
    incognitoLils.set(win.id, priorContext);
    void saveIncognitoLils();
    signalCreationChange();
    if (focus) await refreshMenusForWindow(win);
    return win;
  }

  const ctx = await getContext();
  await registerWindow(
    win.id,
    spec.recordUrl || spec.url || (win.tabs && win.tabs[0] && win.tabs[0].url) || "",
    // Chromium opens every window full screen while its front one is.
    win.state === "normal" ? { left: win.left, top: win.top, width: win.width, height: win.height } : bounds,
    Object.assign(
      { expiry: ctx.ephemeralDefault, lastInteraction: Date.now(), priorContext },
      spec.registration
    )
  );
  signalCreationChange();
  if (focus) await refreshMenusForWindow(win);
  return win;
}

// Close a lil the user is done with. Focus goes back first, while the lil is
// still open: macOS then has no key window to replace when it goes, and raises
// nothing (ADR-0006).
const FOCUS_HANDBACK_MS = 200;

async function closeLil(windowId, label) {
  const handedBack = await handFocusBack(windowId);
  if (!(await removeLil(windowId, label)) && handedBack) await returnToLil(windowId);
}

// Resolves to whether a lil gave focus back.
async function handFocusBack(windowId) {
  if (focusedWindowId !== windowId) return false;
  const prior = knownPriorContext(windowId) ?? (await storedPriorContext(windowId));
  if (!(await restorePriorContext(prior, "close-lil"))) return false;
  await focusReported((id) => id !== windowId, FOCUS_HANDBACK_MS);
  return true;
}

// A lil that gave focus back is still open: the user needs it again.
async function returnToLil(windowId) {
  if (focusedWindowId === windowId) return;
  const win = await safe(chrome.windows.get(windowId), "windows.get held open");
  if (!win) return;
  if (focusedWindowId === chrome.windows.WINDOW_ID_NONE) await bringLilForward(win);
  else await focusWindow(windowId);
}

// The red button is the browser's own, so the app reports the press, which
// comes before the close: the lil gives focus back, and the release closes it.
let closePress = null; // Promise<{ windowId, handedBack } | null> while the button is down

function closeButtonChanged({ pressed, bounds }) {
  if (pressed) {
    closePress = pressCloseButton(bounds);
    return closePress;
  }
  const press = closePress;
  closePress = null;
  return releaseCloseButton(press);
}

async function pressCloseButton(bounds) {
  const windowId = focusedWindowId;
  if (!(await isEphemeralWindow(windowId))) return null;
  // A press on a lil behind the focused one closes it without moving focus.
  const win = await safe(chrome.windows.get(windowId), "windows.get pressed");
  if (!win || ["left", "top", "width", "height"].some((side) => win[side] !== bounds[side])) return null;
  const handedBack = handFocusBack(windowId);
  teardownRestores.set(windowId, handedBack);
  return { windowId, handedBack };
}

// The pointer can leave the button before the release, and a page can hold its
// window open: the lil then comes back.
async function releaseCloseButton(press) {
  const lil = await press;
  if (!lil || (await windowClosed(lil.windowId, HELD_OPEN_MS))) return;
  teardownRestores.delete(lil.windowId);
  if (await lil.handedBack) await returnToLil(lil.windowId);
}

// Close a lil once focus is where it belongs, so its teardown moves none.
// Resolves to whether it closed: a page with unsaved changes can hold it open
// to ask about them, and whatever the user answers is a close of its own.
// verified: Chrome 159, 2026-12-16 — windows.remove then resolves with the
// window still open and "Leave site?" showing.
const HELD_OPEN_MS = 300;

async function removeLil(windowId, label) {
  teardownRestores.set(windowId, Promise.resolve(true));
  const closed = windowClosed(windowId, HELD_OPEN_MS);
  await safe(chrome.windows.remove(windowId), label);
  if (await closed) return true;
  teardownRestores.delete(windowId);
  return false;
}

// Resolves to whether `windowId` closes within `ms`.
function windowClosed(windowId, ms) {
  return new Promise((resolve) => {
    const settle = (closed) => {
      chrome.windows.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
      resolve(closed);
    };
    const onRemoved = (id) => id === windowId && settle(true);
    const timer = setTimeout(settle, ms, false);
    chrome.windows.onRemoved.addListener(onRemoved);
  });
}

async function refreshMenusForWindow(win) {
  const tab = win && win.tabs && win.tabs[0];
  if (tab) await updateContextMenusForTab(tab);
}

// Top-left for a lil cascaded off `windowId`. `unpositionedCoord` is used per
// axis when the source window has no position — undefined lets clampBounds
// center instead.
async function cascadeOrigin(windowId, unpositionedCoord) {
  const src = await safe(chrome.windows.get(windowId), "windows.get cascade origin");
  const offset = (v) => (typeof v === "number" ? v + CASCADE_OFFSET : unpositionedCoord);
  return { left: offset(src && src.left), top: offset(src && src.top) };
}

// ===========================================================================
// FILE ACCESS (issue #50).
//
// With "Allow access to file URLs" off, Chromium rejects every file:// URL an
// extension passes to windows.create or tabs.update. The lil then opens on
// file-access.html, which explains the toggle and links to it.
// ===========================================================================

async function fileAccessDenied(url) {
  const parsed = parseUrl(url);
  if (!parsed || parsed.protocol !== "file:") return false;
  // Only an explicit "no" counts: if the check fails, let Chromium decide.
  return (await safe(chrome.extension.isAllowedFileSchemeAccess(), "isAllowedFileSchemeAccess")) === false;
}

function isFileAccessPageUrl(url) {
  return typeof url === "string" && url.startsWith(chrome.runtime.getURL("file-access.html"));
}

// The same lil, opened on the file-access page. The registry keeps the file
// itself, so a restart after the toggle is on opens the file.
function fileAccessSpec(spec) {
  const page = chrome.runtime.getURL("file-access.html");
  return {
    ...spec,
    url: page + "?" + new URLSearchParams({ u: spec.url }),
    recordUrl: spec.recordUrl || spec.url,
  };
}

// Navigate a lil's tab. A denied file opens the file-access page in a lil of
// its own, so the page the user is on stays. Resolves to null on failure.
async function navigateLil(tabId, windowId, url, label) {
  if (!(await fileAccessDenied(url))) return safe(chrome.tabs.update(tabId, { url }), label);
  if (incognitoLils.has(windowId)) {
    sendToTab(tabId, { action: "incognitoHint", reason: "file-access-disabled" });
    return null;
  }
  const { left, top } = await cascadeOrigin(windowId);
  return openLil({
    url,
    left,
    top,
    priorContext: { kind: "lil", windowId },
  });
}

// Open this extension's settings page, where the toggle lives, in a normal
// window, then close the file-access lil that asked. The lil must not outlive
// its button: flipping the toggle reloads the extension, and Chromium replaces
// an extension page that is its window's only tab with the New Tab page.
async function openExtensionDetails(lilWindowId) {
  const url = "chrome://extensions/?id=" + chrome.runtime.id;
  // tabs.create defaults to the current window, which may be the lil.
  const target = await findNormalWindow();
  // Created inactive, so new-tab conversion does not take it for the user's ⌘T.
  const tab =
    target && (await safe(chrome.tabs.create({ windowId: target.id, url, active: false }), "tabs.create details"));
  if (tab) {
    await safe(chrome.tabs.update(tab.id, { active: true }), "tabs.update details");
    await focusWindow(target.id);
  } else if (!(await safe(chrome.windows.create({ url, focused: true }), "windows.create details"))) {
    return false;
  }
  if (lilWindowId !== undefined) await removeLil(lilWindowId, "windows.remove file-access");
  return true;
}

// ===========================================================================
// INCOGNITO LILS (v3).
//
// Never retry in a normal window. The caller owns the surface for failures.
// ===========================================================================

async function openIncognitoLil(spec) {
  const allowed = await safe(chrome.extension.isAllowedIncognitoAccess(), "isAllowedIncognitoAccess");
  if (allowed === false) return "incognito-disabled";
  if (!allowed) return "failed";
  if (await fileAccessDenied(spec.url)) return "file-access-disabled";
  return (await openLil({ ...spec, incognito: true })) ? "opened" : "failed";
}

// Send a message to whatever tab currently occupies a lil window.
async function broadcastToWindow(windowId, message) {
  const tabs = await safe(chrome.tabs.query({ windowId }), "tabs.query broadcast");
  const tab = tabs && tabs[0];
  if (tab && tab.id !== undefined) sendToTab(tab.id, message);
}

function sendToTab(tabId, message) {
  try {
    chrome.tabs.sendMessage(tabId, message, () => void chrome.runtime.lastError);
  } catch (_) {
    /* no receiver */
  }
}

// ===========================================================================
// RESTORE — parked lils survive restart. Skips "quit"-expiry lils; slept lils
// reopen as their nap page.
// ===========================================================================

async function restoreWindows() {
  // Take the parked entries and empty the registry in one update.
  const entries = await updateRegistry((reg) => {
    const parked = Object.entries(reg);
    for (const [key] of parked) delete reg[key];
    priorContexts.clear();
    return parked;
  });
  if (!entries.length) return;

  const ctx = await getContext();

  let restored = 0;
  const restoredWindowIds = new Map();
  for (const [oldWindowId, entry] of entries) {
    if (!entry || typeof entry.url !== "string" || !entry.url) continue;
    if (entry.expiry === "quit") continue; // excluded from restore

    const b = entry.bounds || {};
    // Slept lils reopen straight to their sleep page (screenshot still in IDB).
    const slept = entry.slept && entry.sleepCaptureKey && entry.originalUrl;

    // One at a time, in registry order: openLil awaits other calls before
    // windows.create, so concurrent restores would create, and stack, the lils
    // in a different order on each launch. It also keeps at most one creation
    // pending, so isLilAfterCreation waits less.
    // eslint-disable-next-line no-await-in-loop -- preserve stacking order across restores
    const win = await openLil({
      url: slept ? napUrlOf(entry, ctx) : entry.url,
      recordUrl: entry.url,
      left: b.left,
      top: b.top,
      size: { width: b.width || DEFAULT_SIZE.width, height: b.height || DEFAULT_SIZE.height },
      focus: false, // restoration must never steal focus from the user
      priorContext: null, // never derive a predecessor from incidental startup focus
      registration: {
        expiry: normalizeExpiry(entry.expiry, "never"),
        lastInteraction: Date.now(),
        priorContext: normalizePriorContext(entry.priorContext),
        slept: !!entry.slept,
        sleepCaptureKey: entry.sleepCaptureKey,
        originalUrl: entry.originalUrl,
        originalTitle: entry.originalTitle,
      },
    });
    if (win) {
      restored += 1;
      restoredWindowIds.set(oldWindowId, win.id);
    }
  }

  // Restored Chromium window ids are new. Re-key predecessor-lil references
  // after every window exists so chain order in storage cannot matter.
  await updateRegistry((reg) => {
    for (const [key, entry] of Object.entries(reg)) {
      const prior = normalizePriorContext(entry && entry.priorContext);
      if (!prior || prior.kind !== "lil") continue;
      const newWindowId = restoredWindowIds.get(String(prior.windowId));
      entry.priorContext = newWindowId === undefined ? null : { kind: "lil", windowId: newWindowId };
      priorContexts.set(Number(key), entry.priorContext);
    }
  });
  log("restored", restored, "little window(s)");
}

// ===========================================================================
// REGISTRY UPKEEP — react to tab/window events.
// ===========================================================================

// Per-lil queues for navigation handling: a lil's navigations are handled in
// arrival order, so one that lands while that lil's nap check or cleanup is
// pending is handled after it, and the registry ends at the last URL the lil
// reported. Other lils have their own queues and never wait on this one.
const navigationQueues = new Map();
function inLilOrder(windowId, task) {
  const next = (navigationQueues.get(windowId) || Promise.resolve()).then(task);
  const tail = next.catch(() => undefined);
  navigationQueues.set(windowId, tail);
  tail.then(() => {
    if (navigationQueues.get(windowId) === tail) navigationQueues.delete(windowId);
  });
  return next;
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url) return;
  if (!tab || !(await isRegisteredLil(tab.windowId))) return;
  // The capture deletion runs after the lil's queue lets go: capture I/O never
  // holds that lil's later navigations.
  const staleCapture = await inLilOrder(tab.windowId, () => handleNavigation(changeInfo, tab));
  if (staleCapture) await safe(idbDelete(staleCapture), "idbDelete nap leftover");
});

// Records a lil's navigation; returns the capture key of a nap it found left
// over, for the caller to delete outside the lil's queue.
async function handleNavigation(changeInfo, tab) {
  const windowId = tab.windowId;
  // A nap page is never the lil's url, however late its event is handled:
  // slept entries keep their real page in originalUrl, and a restart cannot
  // return to a nap page whose capture may be gone. A staged nap is not a nap
  // yet (see stagedNaps): any other navigation records like an awake lil's.
  // Returns the capture key of a nap whose active, user-visible document has
  // left the nap URL.
  // The file-access page is not either: its entry already records the file.
  if (isSleepPageUrl(changeInfo.url) || isFileAccessPageUrl(changeInfo.url)) return null;
  const leftover = await updateRegistry((reg) => {
    const entry = reg[String(windowId)];
    if (!entry) return null;
    const staged = stagedNaps.has(windowId);
    if (entry.slept && !staged) {
      return tab.active ? { captureKey: entry.sleepCaptureKey } : null;
    }
    entry.url = changeInfo.url;
    return null;
  });
  // A page fallback whose own cleanup hung: finish the leftover registry and
  // capture work. An inactive same-window wake preload reporting the original
  // URL is not a completed wake and must not clear nap state; neither is the
  // fresh document of a swap that still has a nap document to fall back to.
  if (!leftover || (await napDocumentMayRemain(windowId))) return null;
  return (await clearNapRegistry(windowId, leftover.captureKey)) ? leftover.captureKey : null;
}

// Write a single move at once. During a drag keep only each window's latest
// frame and always flush the last one, even if its lil closes first.
const BOUNDS_INTERVAL_MS = 200;
let movedSinceWake = new Set();
let pendingBounds = new Map();
let pendingSize;
let boundsTimer;

async function flushBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    boundsTimer = null;
    if (pendingBounds.size) void flushBounds();
  }, BOUNDS_INTERVAL_MS);
  const frames = pendingBounds;
  pendingBounds = new Map();
  const size = pendingSize;
  await updateRegistry((reg) => {
    for (const [id, bounds] of frames) {
      if (reg[id]) reg[id].bounds = bounds;
    }
  }, size);
  if (pendingSize === size) pendingSize = null;
}

async function recordBounds(win) {
  // A full-screen or zoomed lil keeps the frame it goes back to.
  if (win?.type !== "popup" || win.state !== "normal") return;
  movedSinceWake?.add(win.id);
  if (!(await isRegisteredLil(win.id))) return;
  const { left, top, width, height } = win;
  pendingBounds.set(win.id, { left, top, width, height });
  if (typeof width === "number" && typeof height === "number") pendingSize = { width, height };
  if (!boundsTimer) await flushBounds();
}
chrome.windows.onBoundsChanged.addListener(recordBounds);

chrome.windows.onRemoved.addListener(async (windowId) => {
  await incognitoLilsLoaded;
  await revertHandoffFrom(windowId); // before this lil's own prior context is read
  const incognitoPriorContext = incognitoLils.get(windowId);
  const wasIncognito = incognitoLils.delete(windowId);
  if (wasIncognito) void saveIncognitoLils();
  const entry = (await isRegisteredLil(windowId)) ? (await getRegistry())[windowId] : undefined;
  const wasLil = !!entry || wasIncognito;

  const wasFocused = teardownFocus.has(windowId) ? teardownFocus.get(windowId) : focusedWindowId === windowId;
  teardownFocus.delete(windowId);
  const teardownRestore = teardownRestores.get(windowId);
  teardownRestores.delete(windowId);
  closingWindows.delete(windowId);
  for (const tabId of windowTabs.get(windowId) || []) tabWindows.delete(tabId);
  windowTabs.delete(windowId);
  everFocused.delete(windowId);
  explicitFocus.delete(windowId);
  if (focusedWindowId === windowId) focusedWindowId = chrome.windows.WINDOW_ID_NONE;

  const promoting = promotingWindowIds.has(windowId);
  focusTrace("window-removed", {
    windowId,
    wasLil,
    wasFocused,
    promoting,
    priorContext: normalizePriorContext(entry ? entry.priorContext : incognitoPriorContext),
  });

  // A lil that came from this one came, before that, from wherever it did.
  if (wasLil) {
    const prior = normalizePriorContext(entry ? entry.priorContext : incognitoPriorContext);
    await updatePriorContexts((priors) => passOn(priors, windowId, prior));
  }

  // Consult the prior context exactly once, before deleting the lil's state,
  // unless the teardown already did.
  const restoredEarly = (await teardownRestore) === true;
  if (wasLil && unwindsFocus(windowId, wasFocused) && !restoredEarly) {
    await restorePriorContext(entry ? entry.priorContext : incognitoPriorContext, "window-removed");
  }

  // Clean up any stored capture for this lil.
  if (entry && entry.sleepCaptureKey) {
    await safe(idbDelete(entry.sleepCaptureKey), "idb delete onRemoved");
  }
  if (entry) await deregisterWindow(windowId);
});

// ===========================================================================
// NEW-WINDOW LINK HANDLING (v3, classification refined in v4 by issue #16).
//
// On onCreatedNavigationTarget from a lil, WAIT for the tab to settle, then:
//   - window.type === "popup" OR OAuth-guard URL (requested or settled)
//       → do NOTHING (preserve the native popup/auth flow: window.opener /
//         postMessage). A missing openerTabId alone is NOT decisive: a
//         rel="noopener" target=_blank spawn is a genuine requested target.
//   - landed as a tab in a NORMAL window
//       → effective behavior = config linkBehavior flipped by ⌘ clickHint:
//         new-lil  → re-parent into a new cascaded lil (create → focus)
//         same-lil → navigate the source tab + remove the spawned tab + refocus
// ===========================================================================

// Reusable settle helper. Retries tabs.get / windows.get up to SETTLE_RETRIES
// with small delays until both resolve. Returns {tab, win} or null.
async function settleTabAndWindow(tabId) {
  for (let i = 0; i < SETTLE_RETRIES; i++) {
    // eslint-disable-next-line no-await-in-loop -- retry until the tab has a window
    const tab = await safe(chrome.tabs.get(tabId), "settle tabs.get");
    if (tab && tab.windowId !== undefined && tab.windowId >= 0) {
      // eslint-disable-next-line no-await-in-loop -- check the window from this attempt
      const win = await safe(chrome.windows.get(tab.windowId), "settle windows.get");
      if (win && win.id !== undefined) return { tab, win };
    }
    // eslint-disable-next-line no-await-in-loop -- give Chromium time to attach the tab before retrying
    await delay(SETTLE_DELAY_MS);
  }
  // Last attempt without the extra delay.
  const tab = await safe(chrome.tabs.get(tabId), "settle tabs.get final");
  if (tab && tab.windowId !== undefined) {
    const win = await safe(chrome.windows.get(tab.windowId), "settle windows.get final");
    if (win) return { tab, win };
  }
  return null;
}

function matchesOAuthGuard(url) {
  if (typeof url !== "string" || !url) return false;
  const lower = url.toLowerCase();
  for (const frag of OAUTH_GUARDS) {
    if (lower.includes(frag)) return true;
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const suf of OAUTH_HOST_SUFFIXES) {
      if (host === suf || host.endsWith("." + suf)) return true;
    }
  } catch (_) {
    /* unparseable — fall through */
  }
  return false;
}

// Cascade an existing tab into its own offset lil. A source window with
// no position cascades off the origin, so the lil still lands offset.
async function cascadeTabToLil(tabId, srcWindowId, fallbackUrl) {
  const { left, top } = await cascadeOrigin(srcWindowId, CASCADE_OFFSET);
  return openLil({
    tabId,
    recordUrl: fallbackUrl,
    left,
    top,
    priorContext: { kind: "lil", windowId: srcWindowId },
  });
}

// Tabs named by webNavigation.onCreatedNavigationTarget. That event is the
// public signal that a tab was created to host a navigation from another tab,
// so the new-window link flow owns it — the new-tab conversion below must
// never adopt it, regardless of which listener runs first (Chromium dispatches
// tabs.onCreated for the new tab before this event). Command+T / utility opens
// never fire it. Claimed synchronously at listener entry so the claim always
// lands before the new-tab flow's settle-then-decide checks; tab ids are
// session-unique, so a claim can be forgotten when the tab goes away.
const linkOwnedTabIds = new Set();
chrome.tabs.onRemoved.addListener((tabId) => linkOwnedTabIds.delete(tabId));

chrome.webNavigation.onCreatedNavigationTarget.addListener(async (details) => {
  if (details && typeof details.tabId === "number") linkOwnedTabIds.add(details.tabId);
  try {
    const srcTab = await safe(chrome.tabs.get(details.sourceTabId), "tabs.get source");
    if (!srcTab || srcTab.windowId === undefined) return;
    if (!(await isEphemeralWindow(srcTab.windowId))) return;

    // WAIT for the spawned tab to settle before deciding (race is real).
    const settled = await settleTabAndWindow(details.tabId);
    if (!settled) return; // tab vanished — nothing to do
    const { tab, win } = settled;

    // ---- Branch 1: native popup / guarded auth flow → LEAVE UNTOUCHED. ----
    // Preservation is decided by the settled state together: a genuine popup
    // window (a featureful window.open keeps window.opener/postMessage alive)
    // or an OAuth-guard URL, requested or final. A missing opener alone is
    // NOT decisive (issue #16): an opener-less spawn in a normal window is a
    // genuine requested browsing target and follows the configured behavior.
    const isPopupWindow = win.type === "popup";
    const authUrl = matchesOAuthGuard(details.url) || matchesOAuthGuard(tab.url);
    if (isPopupWindow || authUrl) {
      log("new-window: preserving native popup/auth", win.type, "opener=" + tab.openerTabId);
      return; // no re-parent, no navigate, no registry
    }

    // ---- Branch 2: landed in a NORMAL window → apply linkBehavior. ----
    const ctx = await getContext();
    let behavior = ctx.linkBehavior === "same-lil" ? "same-lil" : "new-lil";
    const hint = consumeClickHint(details.url);
    if (hint && hint.meta) behavior = behavior === "same-lil" ? "new-lil" : "same-lil";
    // tabs.update cannot reach a denied file, but the spawned tab already holds it.
    if (behavior === "same-lil" && (await fileAccessDenied(details.url))) behavior = "new-lil";

    if (behavior === "same-lil") {
      const updated = await safe(chrome.tabs.update(srcTab.id, { url: details.url }), "tabs.update same-lil");
      await safe(chrome.tabs.remove(tab.id), "tabs.remove spawned");
      // Focus must NEVER remain on the main window — refocus the source lil.
      await focusWindow(srcTab.windowId);
      if (updated === null) {
        await cascadeTabToLil(tab.id, srcTab.windowId, details.url);
      }
      return;
    }

    // "new-lil": re-parent the spawned tab into its own cascaded lil.
    await cascadeTabToLil(tab.id, srcTab.windowId, details.url);
  } catch (err) {
    log("new-window handling error", err && err.message ? err.message : err);
  }
});

// ===========================================================================
// NEW-TAB CONVERSION (v4, issue #18).
//
// A browser-created tab (Command+T, or a utility open targeted at this
// browser) converts into a lil only when public events tie it to a lil:
// onFocusChanged still names a registered lil at the onCreated event, the
// tab is active and opener-less, and it landed in an already-populated
// normal window. No timestamps. When that tie is missing, leave the tab.
// A tab claimed by the link flow (linkOwnedTabIds) or matching the OAuth
// guard is never converted — the new-window leave-alone rules always win.
// ===========================================================================

chrome.tabs.onCreated.addListener(async (tab) => {
  const sourceWindowId = focusedWindowId;
  const destWindowId = lastNormalWindowId;
  try {
    if (!tab || tab.id === undefined || tab.windowId === undefined) return;
    if (tab.active !== true) return;
    if (tab.openerTabId !== undefined && tab.openerTabId !== null) return;
    if (sourceWindowId === chrome.windows.WINDOW_ID_NONE) return;
    if (tab.windowId === sourceWindowId) return;
    if (tab.windowId !== destWindowId) return;
    if (!(await isEphemeralWindow(sourceWindowId))) return;

    const settled = await settleTabAndWindow(tab.id);
    if (!settled) return;
    const { tab: live, win } = settled;
    if (linkOwnedTabIds.has(tab.id)) return;
    if (live.openerTabId !== undefined && live.openerTabId !== null) return;
    if (matchesOAuthGuard(live.url || live.pendingUrl)) return;
    if (live.active !== true) return;
    if (!win || win.type !== "normal") return;
    if (await isEphemeralWindow(win.id)) return;

    const inWindow = await safe(
      chrome.tabs.query({ windowId: live.windowId }),
      "tabs.query new-tab siblings"
    );
    if (!inWindow || inWindow.filter((t) => t.id !== live.id).length === 0) return;

    await cascadeTabToLil(
      live.id,
      sourceWindowId,
      live.url || live.pendingUrl || tab.url || tab.pendingUrl || ""
    );
  } catch (err) {
    log("new-tab conversion error", err && err.message ? err.message : err);
  }
});

// ===========================================================================
// SLEEP SYSTEM (v3).
//
// Pipeline: captureVisibleTab (throttled ≤2/sec) → dataURL→Blob→IndexedDB →
// mark registry {slept, sleepCaptureKey, originalUrl, originalTitle} →
// replace the tab document with sleep.html. Wake (v4, issue #21): sleep page
// click → wakeLil → the original URL loads in an inactive tab of the same lil
// window behind the nap image; after the 180 ms floor (readiness-gated, 500 ms
// cap) the fresh tab takes over, the nap tab is removed, and the capture and
// nap registry fields are cleared. A preload whose windowId is not the lil
// is dropped; wake then replaces in place so the lil is not emptied.
// ===========================================================================

const IDB_NAME = "lil-sleep";
const IDB_STORE = "captures";

function idbOpen() {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(IDB_NAME, 1);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(key, blob) {
  return idbOpen().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(blob, key);
        tx.oncomplete = () => {
          db.close();
          resolve(true);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      })
  );
}

function idbDelete(key) {
  return idbOpen().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => {
          db.close();
          resolve(true);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      })
  );
}

function idbKeys() {
  return idbOpen().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).getAllKeys();
        req.onsuccess = () => {
          db.close();
          resolve(req.result || []);
        };
        req.onerror = () => {
          db.close();
          reject(req.error);
        };
      })
  );
}

// Build the sleep-page URL from the nap-page inputs. Capture identity,
// original URL/title, and tint travel as one named value so none can shift or
// be silently omitted between entry and restore. Wire params (k/u/t/tint) and
// the sleep.html page name are unchanged.
function sleepPageUrl({ captureKey, originalUrl, originalTitle, tint }) {
  const params = new URLSearchParams();
  params.set("k", captureKey);
  params.set("u", originalUrl || "");
  params.set("t", originalTitle || "");
  if (tint) params.set("tint", tint);
  return chrome.runtime.getURL("sleep.html") + "?" + params.toString();
}

// The nap page of a napping lil's registry entry. Its tint is the configured
// one now; the normalized context already carries the default without one.
function napUrlOf({ sleepCaptureKey, originalUrl, originalTitle }, ctx) {
  return sleepPageUrl({ captureKey: sleepCaptureKey, originalUrl, originalTitle, tint: ctx.sleep.tint });
}

function isSleepPageUrl(url) {
  if (typeof url !== "string" || !url) return false;
  const nap = chrome.runtime.getURL("sleep.html");
  return url === nap || url.startsWith(nap + "?");
}

// Might a nap document still exist anywhere in this lil window? Nap state is
// only leftover once none does: while one remains — a wake swap still in
// flight, a rollback that put it back in front — the registry is telling the
// truth. Asked at the moment of clearing, so a stale event cannot act on a
// window that has since changed. An unanswerable query counts as "may remain":
// clearing on a guess would delete a capture the nap still needs, while
// keeping it costs only a later event or the sweep's orphan pass.
async function napDocumentMayRemain(windowId) {
  const tabs = await safe(chrome.tabs.query({ windowId }), "tabs.query nap leftover");
  return !tabs || tabs.some((t) => isSleepPageUrl(t.url) || isSleepPageUrl(t.pendingUrl));
}

// Release the original document by replacing the current history entry so the
// nap URL does not sit on top of the live page in back/forward. Replacement is
// the only truthful release: when scripting is unavailable or fails, return
// false and leave the live document untouched — never degrade to
// history-pushing navigation.
// `onlyFrom` ({protocol, hostname}) refuses the release when the document has
// since navigated to another page: the check runs inside the document, so no
// navigation can land between it and the replace.
async function replaceTabDocument(tabId, url, onlyFrom = null) {
  const execute = chrome.scripting && chrome.scripting.executeScript;
  if (typeof execute !== "function") return false;
  const injected = await safe(
    execute.call(chrome.scripting, {
      target: { tabId },
      func: (nextUrl, from) => {
        if (from && (location.protocol !== from.protocol || location.hostname !== from.hostname)) return false;
        location.replace(nextUrl);
        return true;
      },
      args: [url, onlyFrom],
    }),
    "scripting.executeScript replace"
  );
  return !!(injected && injected[0] && injected[0].result === true);
}

// Global capture throttle: serialize captures with a min gap so we never exceed
// 2 calls/sec anywhere in the SW.
let captureChain = Promise.resolve();
let lastCaptureTs = 0;

function throttledCapture(windowId) {
  const run = async () => {
    const since = Date.now() - lastCaptureTs;
    if (since < CAPTURE_MIN_GAP_MS) await delay(CAPTURE_MIN_GAP_MS - since);
    lastCaptureTs = Date.now();
    return safe(
      chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 60 }),
      "captureVisibleTab"
    );
  };
  // Chain so concurrent sleeps serialize; swallow rejections to keep the chain.
  const next = captureChain.then(run, run);
  captureChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function dataUrlToBlob(dataUrl) {
  try {
    const comma = dataUrl.indexOf(",");
    const header = dataUrl.slice(0, comma);
    const b64 = dataUrl.slice(comma + 1);
    const mimeMatch = /data:([^;]+)/.exec(header);
    const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch (e) {
    log("dataUrlToBlob failed", e && e.message ? e.message : e);
    return null;
  }
}

// Put a lil to sleep. Caller has already checked guards. Returns true on success.
// `keepAwake(url)` carries the automatic sweep's page guards. sleepLil applies
// it to the page it actually naps and pins the release to that page, so a
// navigation after the check cannot slip past it. Manual nap passes none.
async function sleepLil(windowId, { keepAwake = null } = {}) {
  if (incognitoLils.has(windowId)) return false; // never sleep incognito lils
  const reg = await getRegistry();
  const entry = reg[String(windowId)];
  if (!entry || entry.slept) return false;

  const tabs = await safe(chrome.tabs.query({ windowId, active: true }), "tabs.query sleep");
  const tab = tabs && tabs[0];
  if (!tab || tab.id === undefined) return false;
  const originalUrl = tab.url || entry.url || "";
  const originalTitle = typeof tab.title === "string" ? tab.title : "";
  if (!originalUrl || /^chrome-extension:\/\//i.test(originalUrl)) return false; // already a lil page
  const guarded = keepAwake ? parseUrl(originalUrl) : null;
  if (keepAwake && (!guarded || keepAwake(guarded))) return false;

  const dataUrl = await throttledCapture(windowId);
  if (!dataUrl) {
    log("sleepLil: capture failed for", windowId);
    return false;
  }
  const blob = dataUrlToBlob(dataUrl);
  if (!blob) return false;

  const captureKey = windowId + "-" + Date.now();
  const stored = await safe(idbPut(captureKey, blob), "idbPut capture");
  if (!stored) return false;

  const ctx = await getContext();
  const tint = ctx.sleep && ctx.sleep.tint ? ctx.sleep.tint : "purple";

  // Stage the nap in the registry BEFORE releasing, so the release's nap URL
  // is never recorded over the lil's real url.
  stagedNaps.set(windowId, captureKey);
  let released;
  try {
    await updateRegistry((reg) => {
      const staging = reg[String(windowId)];
      if (!staging) return;
      staging.slept = true;
      staging.sleepCaptureKey = captureKey;
      staging.originalUrl = originalUrl;
      staging.originalTitle = originalTitle;
    });

    released = await replaceTabDocument(
      tab.id,
      sleepPageUrl({ captureKey, originalUrl, originalTitle, tint }),
      guarded && { protocol: guarded.protocol, hostname: guarded.hostname }
    );
    if (!released) {
      // The live document was never released, so the nap never happened: roll
      // back this entry's nap-only registry fields and the freshly stored
      // capture rather than claim a nap the user cannot see. Navigation fields
      // are the recorder's alone: a navigation mid-staging recorded normally.
      await updateRegistry((reg) => {
        const pending = reg[String(windowId)];
        if (!pending || pending.sleepCaptureKey !== captureKey) return;
        delete pending.slept;
        delete pending.sleepCaptureKey;
        delete pending.originalUrl;
        delete pending.originalTitle;
      });
    }
  } finally {
    if (stagedNaps.get(windowId) === captureKey) stagedNaps.delete(windowId);
  }
  if (!released) {
    await safe(idbDelete(captureKey), "idbDelete nap rollback");
    log("sleepLil: document replacement failed for", windowId);
    return false;
  }
  log("slept lil", windowId);
  return true;
}

// Wake timing bounds (issue #21): the static nap image stays visible for at
// least 180 ms, the swap completes as soon as the fresh page is ready after
// that floor, and waiting for readiness stops no later than 500 ms.
const WAKE_MIN_HOLD_MS = 180;
const WAKE_MAX_WAIT_MS = 500;

// Milliseconds until the wake image floor is met, never negative. The one
// timing rule for both the preload waiter and the replacement-fallback path.
function wakeFloorRemainingMs(startedAt) {
  return Math.max(0, startedAt + WAKE_MIN_HOLD_MS - Date.now());
}

// Wait until the wake swap may happen for the preloaded tab: the fresh page's
// first `status: "complete"` held to the 180 ms image floor, or the 500 ms cap
// if readiness never arrives — the transition proceeds regardless.
function waitForWakeSwap(tabId, startedAt) {
  return new Promise((resolve) => {
    let done = false;
    let floorTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (floorTimer !== null) clearTimeout(floorTimer);
      clearTimeout(capTimer);
      resolve();
    };
    // Readiness observed: swap at once past the floor, else when it is met.
    const ready = () => {
      if (done || floorTimer !== null) return; // readiness already observed
      const wait = wakeFloorRemainingMs(startedAt);
      if (wait === 0) finish();
      else floorTimer = setTimeout(finish, wait);
    };
    const onUpdated = (id, changeInfo) => {
      if (id !== tabId || !changeInfo || changeInfo.status !== "complete") return;
      ready();
    };
    const capTimer = setTimeout(finish, Math.max(0, startedAt + WAKE_MAX_WAIT_MS - Date.now()));
    chrome.tabs.onUpdated.addListener(onUpdated);
    // Subscribed first, so readiness cannot fall between the listener and this
    // inspection: a load that already completed still swaps at the floor.
    void safe(chrome.tabs.get(tabId), "tabs.get wake readiness").then((tab) => {
      if (tab && tab.status === "complete") ready();
    });
  });
}

// Clear every nap-only registry field of the nap `captureKey` names while
// keeping the lil registered, and delete that capture. Used after a successful
// wake replacement, and as the event-driven backstop when the nap document is
// already gone. The entry is cleared only while it is still that nap.
async function clearNapState(windowId, captureKey) {
  await clearNapRegistry(windowId, captureKey);
  if (captureKey) await safe(idbDelete(captureKey), "idbDelete wake");
}

// The registry half of clearNapState; true when it cleared the entry.
function clearNapRegistry(windowId, captureKey) {
  return updateRegistry((reg) => {
    const entry = reg[String(windowId)];
    if (!entry || !entry.slept || entry.sleepCaptureKey !== captureKey) return false;
    entry.url = entry.originalUrl || entry.url;
    delete entry.slept;
    delete entry.sleepCaptureKey;
    delete entry.originalUrl;
    delete entry.originalTitle;
    entry.lastInteraction = Date.now();
    return true;
  });
}

// A wake preload is usable only when it actually sits in the napping lil.
// A missing id, or a tab whose windowId is not the lil, is not a same-lil
// preload — activating it and removing the nap tab would relocate the URL
// and close the lil (issue #33 / #21 F4).
// verified: Helium 0.15.7.1, 2026-08-25: waking the napping lil closed
// window 110440991 and left the original URL as a new tab in Primary
// 110440584 (windows 2→1, original-URL tabs 1→2). tabs.create request/
// return ids and registry were not captured in the worker.
function wakePreloadIsInLil(tab, windowId) {
  return !!(tab && tab.id !== undefined && tab.windowId === windowId);
}

// Wake a slept lil through a bounded, clean transition. The original URL
// begins loading at once in an inactive tab of the same lil window while the
// nap image stays painted; once the fresh page is ready (never before the
// 180 ms floor, never waiting past 500 ms) the fresh tab takes over and the
// nap tab — and with it the internal nap history entry — is removed. Success
// is reported only after that replacement has actually happened; failures
// leave nap state truthful so the nap page's own fallback can fire.
async function wakeLil(windowId) {
  const reg = await getRegistry();
  const entry = reg[String(windowId)];
  if (!entry) return false;
  const originalUrl = entry.originalUrl || entry.url;
  const captureKey = entry.sleepCaptureKey;
  if (!originalUrl) return false;

  const tabs = await safe(chrome.tabs.query({ windowId, active: true }), "tabs.query wake");
  const napTab = tabs && tabs[0];
  if (!napTab || napTab.id === undefined) return false;

  const startedAt = Date.now();
  const freshTab = await safe(
    chrome.tabs.create({ windowId, url: originalUrl, active: false }),
    "tabs.create wake"
  );

  if (!wakePreloadIsInLil(freshTab, windowId)) {
    // Preload missing or relocated: drop a misplaced tab so the original URL
    // does not survive outside the lil, then hold the image floor and release
    // the nap document through entry's replacement-only path. Never remove the
    // nap tab on this path — that would empty and close the lil. If the drop
    // fails, the original URL still sits outside the lil: do not replace in
    // place, clear nap state, or report success.
    if (freshTab && freshTab.id !== undefined) {
      try {
        await chrome.tabs.remove(freshTab.id);
      } catch (err) {
        log("wakeLil: misplaced preload cleanup failed for", windowId, err && err.message ? err.message : err);
        return false;
      }
    }
    const wait = wakeFloorRemainingMs(startedAt);
    if (wait > 0) await delay(wait);
    const released = await replaceTabDocument(napTab.id, originalUrl);
    if (!released) {
      log("wakeLil: no fresh navigation possible for", windowId);
      return false;
    }
    await clearNapState(windowId, captureKey);
    log("woke lil", windowId, "(replacement fallback)");
    return true;
  }

  void carryBackHistory(napTab.id, freshTab.id);
  await waitForWakeSwap(freshTab.id, startedAt);

  // Wake completes only when a fresh active document has actually replaced
  // the nap document. Until then nap state stays truthful and the reply
  // reports failure, so the nap page's own fallback can fire.
  const activated = await safe(chrome.tabs.update(freshTab.id, { active: true }), "tabs.update wake activate");
  if (!activated) {
    await safe(chrome.tabs.remove(freshTab.id), "tabs.remove wake preload");
    log("wakeLil: fresh tab activation failed for", windowId);
    return false;
  }
  try {
    await chrome.tabs.remove(napTab.id);
  } catch (err) {
    // The nap document survived: put it back in front and drop the preload so
    // the visible lil and the registry tell the same nap truth.
    log("wakeLil: nap tab removal failed for", windowId, err && err.message ? err.message : err);
    await safe(chrome.tabs.update(napTab.id, { active: true }), "tabs.update wake rollback");
    await safe(chrome.tabs.remove(freshTab.id), "tabs.remove wake preload");
    return false;
  }
  await clearNapState(windowId, captureKey);
  log("woke lil", windowId);
  return true;
}

// Host of a URL (lowercased hostname), or "".
function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function parseUrl(url) {
  try {
    return new URL(url);
  } catch (_) {
    return null;
  }
}

// The automatic sweep's page guards (local pages, whitelisted domains) over one
// parsed URL. The whitelist lowercases as hostOf does: the URL parser leaves
// the case of non-special schemes' hosts alone.
function pageKeepsAwake(sleep, parsed) {
  if (sleep.localGuard && isLocalPage(parsed)) return true; // file or localhost
  return hostWhitelisted(parsed.hostname.toLowerCase(), sleep.whitelist); // whitelisted
}

// Is this a page on this Mac — a file, or a loopback/localhost host? The URL
// parser already lowercases hosts and canonicalizes IPv4 (`127.1`) and IPv6
// (`[0::1]`) spellings; a trailing root dot (`localhost.`) is still the same host.
function isLocalPage(parsed) {
  if (parsed.protocol === "file:") return true;
  const host = parsed.hostname.replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  );
}

// Does a host match any whitelist domain (exact or subdomain)?
function hostWhitelisted(host, whitelist) {
  if (!host || !Array.isArray(whitelist)) return false;
  for (const d of whitelist) {
    if (typeof d !== "string" || !d) continue;
    const dom = d.toLowerCase();
    if (host === dom || host.endsWith("." + dom)) return true;
  }
  return false;
}

// ===========================================================================
// SWEEP — one 1-minute alarm drives ephemerality auto-close, auto-sleep, and
// IndexedDB orphan cleanup. Registered at top level; re-created on startup.
// ===========================================================================

async function ensureSweepAlarm() {
  const existing = await safe(chrome.alarms.get(SWEEP_ALARM), "alarms.get");
  if (!existing) {
    await safe(
      chrome.alarms.create(SWEEP_ALARM, { periodInMinutes: SWEEP_PERIOD_MIN }),
      "alarms.create"
    );
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name !== SWEEP_ALARM) return;
  runSweep();
});

let sweeping = false;
async function runSweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    await refreshContextIfStale();
    const ctx = await getContext();
    const now = Date.now();
    const reg = await getRegistry();
    // Determine the currently focused window from live browser state.
    const lastFocused = await safe(chrome.windows.getLastFocused({}), "sweep getLastFocused");
    const focusedTop =
      lastFocused && lastFocused.focused && lastFocused.id !== undefined ? lastFocused.id : null;

    // One lil at a time. Order does not matter here, but concurrency would
    // gain nothing: nothing waits on the sweep, and naps queue on the capture
    // throttle anyway.
    for (const [key, entry] of Object.entries(reg)) {
      const windowId = parseInt(key, 10);
      if (!entry) continue;

      // --- Ephemerality: auto-close hour-expiry lils idle past their limit. ---
      if (typeof entry.expiry === "number" && entry.expiry > 0) {
        const idleMs = now - (entry.lastInteraction || 0);
        if (idleMs > entry.expiry * 3600 * 1000) {
          log("ephemeral close", windowId, "idle(min)=" + Math.round(idleMs / 60000));
          // eslint-disable-next-line no-await-in-loop -- close one expired lil at a time to limit pending removals
          await closeLil(windowId, "windows.remove ephemeral");
          continue; // gone — skip sleep checks
        }
      }

      // --- Auto-sleep: only if enabled and all guards pass. ---
      if (!ctx.sleep || !ctx.sleep.enabled) continue;
      if (entry.slept) continue; // already asleep
      if (incognitoLils.has(windowId)) continue; // never sleep incognito

      const idleMs = now - (entry.lastInteraction || 0);
      if (idleMs <= ctx.sleep.afterMinutes * 60 * 1000) continue; // not idle enough
      if (windowId === focusedTop) continue; // focused window

      // eslint-disable-next-line no-await-in-loop -- check the active tab when its nap comes up
      const tabs = await safe(chrome.tabs.query({ windowId, active: true }), "tabs.query sweep");
      const tab = tabs && tabs[0];
      if (!tab) continue;
      if (ctx.sleep.audioGuard && tab.audible) continue; // playing audio
      // eslint-disable-next-line no-await-in-loop -- check the form just before napping this lil
      if (ctx.sleep.formGuard && (await hasUnsentInput(tab.id))) continue; // unsubmitted form
      // Page guards (local, whitelist) run inside sleepLil, on the page it naps.
      // eslint-disable-next-line no-await-in-loop -- naps share the capture throttle
      await sleepLil(windowId, { keepAwake: (parsed) => pageKeepsAwake(ctx.sleep, parsed) });
    }

    await cleanupOrphanCaptures();
  } catch (err) {
    log("sweep error", err && err.message ? err.message : err);
  } finally {
    sweeping = false;
  }
}

// Delete IndexedDB captures whose window no longer exists or whose registry
// entry no longer references them.
async function cleanupOrphanCaptures() {
  const keys = await safe(idbKeys(), "idbKeys");
  if (!keys || !keys.length) return;
  const reg = await getRegistry();
  const referenced = new Set();
  for (const entry of Object.values(reg)) {
    if (entry && entry.sleepCaptureKey) referenced.add(entry.sleepCaptureKey);
  }
  await Promise.all(keys.filter((k) => !referenced.has(k)).map((k) => safe(idbDelete(k), "idbDelete orphan")));
}

// ===========================================================================
// FORM-DIRTY + INTERACTION STATE (fed by the content script).
// ===========================================================================

// A tab with unsent form input has a key in chrome.storage.session: the overlay
// reports only changes, and the worker can sleep and wake between them.
const formDirtyKey = (tabId) => "formDirty:" + tabId;

// Only this worker writes the flags and ledgers. Remember which keys exist
// so ordinary tabs don't read or retract state they never had. If the key
// list is unavailable, fall back to checking storage.
const sessionKeys = safe(chrome.storage.session.getKeys?.(), "session keys").then((keys) => keys && new Set(keys));

async function setFormDirty(tabId, dirty) {
  const key = formDirtyKey(tabId);
  const keys = await sessionKeys;
  if (dirty) keys?.add(key);
  else if (keys && !keys.delete(key)) return;
  const change = dirty ? chrome.storage.session.set({ [key]: true }) : chrome.storage.session.remove(key);
  return safe(change, "set form dirty");
}

async function hasUnsentInput(tabId) {
  const key = formDirtyKey(tabId);
  return !!((await safe(chrome.storage.session.get(key), "get form dirty")) || {})[key];
}

chrome.tabs.onRemoved.addListener((tabId) => void setFormDirty(tabId, false));
// The flag is about one document, and a submit can navigate away before the page
// reports itself clean. A document back from the cache reports again.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  if (frameId === 0) void setFormDirty(tabId, false);
});

async function refreshLastInteraction(windowId) {
  if (windowId === undefined) return;
  await updateRegistry((reg) => {
    const entry = reg[String(windowId)];
    if (entry) entry.lastInteraction = Date.now();
  });
}

// ===========================================================================
// PROMOTE — get a lil's tab out of ephemeral mode (unchanged from v2).
// ===========================================================================

async function findNormalWindow() {
  const lf = await safe(chrome.windows.getLastFocused({ windowTypes: ["normal"] }), "getLastFocused normal");
  if (lf && lf.type === "normal" && lf.id !== undefined) return lf;

  const all = await safe(chrome.windows.getAll({ windowTypes: ["normal"] }), "getAll normal");
  if (all && all.length) {
    const focused = all.find((w) => w.focused);
    return focused || all[all.length - 1];
  }
  return null;
}

async function moveTabIntoHostBrowser(tabId, groupId) {
  const tab = await safe(chrome.tabs.get(tabId), "tabs.get promote");
  if (!tab) return false;
  const sourceWindowId = tab.windowId;
  if (sourceWindowId !== undefined) promotingWindowIds.add(sourceWindowId);

  let ok = false;
  try {
    if (typeof groupId === "number") {
      const res = await safe(chrome.tabs.group({ tabIds: [tabId], groupId }), "tabs.group");
      if (res !== null) {
        const g = await safe(chrome.tabGroups.get(groupId), "tabGroups.get");
        if (g && g.windowId !== undefined) {
          await safe(chrome.tabs.update(tabId, { active: true }), "tabs.update active group");
          await focusWindow(g.windowId);
        }
        ok = true;
      }
    } else {
      const target = await findNormalWindow();
      if (target && target.id !== undefined) {
        const moved = await safe(chrome.tabs.move(tabId, { windowId: target.id, index: -1 }), "tabs.move promote");
        if (moved !== null) {
          await safe(chrome.tabs.update(tabId, { active: true }), "tabs.update active");
          await focusWindow(target.id);
          ok = true;
        }
      }
      if (!ok) {
        const win = await safe(chrome.windows.create({ tabId, focused: true }), "windows.create promote-fallback");
        ok = !!win;
      }
      if (!ok && tab.url) {
        const target = await findNormalWindow();
        const createOpts = { url: tab.url, active: true };
        if (target && target.id !== undefined) createOpts.windowId = target.id;
        const t = await safe(chrome.tabs.create(createOpts), "tabs.create last-resort");
        if (t) {
          await safe(chrome.tabs.remove(tabId), "tabs.remove old");
          ok = true;
        }
      }
    }

    if (ok) {
      await deregisterWindow(sourceWindowId);
    }
    return ok;
  } finally {
    if (sourceWindowId !== undefined) promotingWindowIds.delete(sourceWindowId);
  }
}

const HANDOFF_MS = 1000;

async function handOffToBrowser(tabId, browserSlug) {
  const tab = await safe(chrome.tabs.get(tabId), "tabs.get handoff");
  if (!tab || !tab.url) return false;
  const posted = postToHost({ type: "open-external", browser: browserSlug, url: tab.url });
  // Close only once the hand-off is posted; when posting fails (no host
  // port), the lil stays open. A launch failure after posting is not seen.
  if (!posted) return false;
  const wid = tab.windowId;
  if (wid !== undefined) {
    // Once the other browser is in front, closing the lil raises nothing here.
    await focusReported((id) => id !== wid, HANDOFF_MS);
    await removeLil(wid, "windows.remove handoff");
  }
  return posted;
}

async function promoteTab(tabId, dest, groupId, browser) {
  const ctx = await getContext();

  if (dest === "group" && typeof groupId === "number") return moveTabIntoHostBrowser(tabId, groupId);
  if (dest === "host-tab") return moveTabIntoHostBrowser(tabId, undefined);
  if (dest === "browser" && typeof browser === "string" && browser) return handOffToBrowser(tabId, browser);
  if (ctx.primaryBrowser && ctx.primaryBrowser === ctx.browser) return moveTabIntoHostBrowser(tabId, undefined);
  return handOffToBrowser(tabId, ctx.primaryBrowser || DEFAULT_CONTEXT.primaryBrowser);
}

// Open a URL into a lil already living in `windowId`. Used by "Open Link in This Lil".
async function openLinkInThisLil(windowId, url) {
  if (typeof url !== "string" || !url) return;
  const tabs = await safe(chrome.tabs.query({ windowId, active: true }), "tabs.query lil");
  const tab = tabs && tabs[0];
  if (tab && tab.id !== undefined) {
    await navigateLil(tab.id, windowId, url, "tabs.update ctxmenu this-lil");
  }
}

// Fresh lil for a link. Names the invoking window as prior context so a normal
// tab's "new lil" action does not pretend the source was already a lil.
async function openLinkInNewLil(tab, url) {
  if (typeof url !== "string" || !url || !tab || tab.windowId === undefined) return null;
  const { left, top } = await cascadeOrigin(tab.windowId);
  const registered = await isRegisteredLil(tab.windowId);
  return openLil({
    url,
    left,
    top,
    priorContext: registered
      ? { kind: "lil", windowId: tab.windowId }
      : { kind: "normal-window", windowId: tab.windowId },
  });
}

// Only a lil has a hoverbar. A normal tab gets a temporary notice with
// just the failure reason in its address, never the link or file name.
async function openLinkInIncognitoLil(tab, url) {
  if (typeof url !== "string" || !url || tab?.windowId === undefined) return false;
  const { left, top } = await cascadeOrigin(tab.windowId);
  const fromLil = await isEphemeralWindow(tab.windowId);
  const priorContext = { kind: fromLil ? "lil" : "normal-window", windowId: tab.windowId };
  const reason = await openIncognitoLil({ url, left, top, priorContext });
  if (reason === "opened") return true;
  if (fromLil) {
    sendToTab(tab.id, { action: "incognitoHint", reason });
  } else {
    await openLil({
      url: chrome.runtime.getURL("file-access.html?incognito=" + reason),
      left, top, priorContext, registration: { expiry: "quit" },
    });
  }
  return false;
}

// ===========================================================================
// BACK HISTORY (issue #28) — one ledger per lil tab; see back-ledger.js.
//
// chrome.storage.session keeps the ledgers across a worker restart. It lives in
// memory, so no incognito entry reaches the disk. Tabs outside a lil have none:
// one that moves into a lil starts from what its page reports.
// ===========================================================================

const ledgerKey = (tabId) => "backLedger:" + tabId;

// Change one tab's ledger. `change(ledger)` returns the next ledger, null to
// drop it, or undefined to leave it. Changes to one tab run in event order.
function updateLedger(tabId, change) {
  return inLilOrder(ledgerKey(tabId), async () => {
    const key = ledgerKey(tabId);
    const keys = await sessionKeys;
    const stored = keys && !keys.has(key) ? null : await safe(chrome.storage.session.get(key), "get ledger");
    const ledger = stored?.[key] ?? null;
    const next = await change(ledger);
    if (next === undefined) return ledger;
    if (next) {
      keys?.add(key);
      await safe(chrome.storage.session.set({ [key]: next }), "set ledger");
    } else if (ledger) {
      keys?.delete(key);
      await safe(chrome.storage.session.remove(key), "drop ledger");
    }
    return next;
  });
}

async function tabIsInLil(tabId) {
  // A commit can wake the worker before its window snapshot arrives.
  const windowId = tabWindows.get(tabId) ?? (await safe(chrome.tabs.get(tabId), "tabs.get commit"))?.windowId;
  if (windowId === undefined) return false;
  const inLil = await isLilAfterCreation(windowId);
  // A second move can overtake the first while creation is pending.
  if (tabWindows.has(tabId) && tabWindows.get(tabId) !== windowId) return tabIsInLil(tabId);
  return inLil;
}

// The nap page takes the place of the page it covers, and waking puts that
// page back, so the extension's own pages leave the ledger as it is.
const isOwnPage = (url) => typeof url === "string" && url.startsWith(chrome.runtime.getURL(""));

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0 || isOwnPage(details.url)) return;
  void updateLedger(details.tabId, async (ledger) =>
    (await tabIsInLil(details.tabId)) ? ledgerCommit(ledger, details) : null
  );
});

chrome.tabs.onUpdated.addListener((tabId, { title }, tab) => {
  if (!title || !tab || isOwnPage(tab.url)) return;
  void updateLedger(tabId, (ledger) =>
    ledger?.entries[ledger.index]?.url === tab.url ? ledgerTitle(ledger, title) : undefined
  );
});

chrome.tabs.onRemoved.addListener((tabId) => void updateLedger(tabId, () => null));

// A page's own account of its history; the reply is its Back menu.
async function backHistoryFor(sender, report) {
  const ledger = await updateLedger(sender.tab.id, (known) => {
    // A report that a newer document overtook says nothing about this one.
    if (known?.documentId && sender.documentId && known.documentId !== sender.documentId) return undefined;
    return ledgerReport(known, report);
  });
  return ledgerBack(ledger);
}

// Waking opens the page in a new tab, whose own history starts empty. Hand it
// the pages the napping tab could go back to.
async function carryBackHistory(fromTabId, toTabId) {
  const carried = ledgerBack(await updateLedger(fromTabId, () => undefined)).rows.map(({ url, title }) => ({ url, title }));
  if (carried.length) await updateLedger(toTabId, (ledger) => ({ ...(ledger || EMPTY_LEDGER), carried }));
}

// Go back to a page from before a nap. It replaces the current entry, so Back
// then leads to the page before it, as it would have without the nap.
async function backToCarried(tabId, n) {
  let url;
  await updateLedger(tabId, (ledger) => {
    url = ledger?.carried?.[n]?.url;
    return url ? { ...ledger, carried: ledger.carried.slice(n + 1) } : undefined;
  });
  return !!url && replaceTabDocument(tabId, url);
}

// ===========================================================================
// SITE ICONS for the Back menu and the address suggestions.
//
// They come from the browser's own icon cache, so no site or service learns
// what is listed. The page gets them as data: the _favicon address must stay
// closed to pages, which could read from it what the user has visited.
// ===========================================================================

async function siteIcon(pageUrl) {
  const query = new URLSearchParams({ pageUrl, size: "32" });
  const res = await safe(fetch(chrome.runtime.getURL("_favicon/") + "?" + query), "fetch site icon");
  if (!res || !res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  return "data:image/png;base64," + btoa(String.fromCharCode(...bytes));
}

// ===========================================================================
// BOOKMARKS (issue #48) — the hoverbar's star, for the page the lil shows.
// ===========================================================================

// The page's bookmark, or null. Of several, Chromium edits the newest.
async function bookmarkOf(url) {
  const found = (await safe(chrome.bookmarks.search({ url }), "bookmarks.search")) || [];
  const own = found.filter((b) => !b.unmodifiable).sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
  return own[0] || null;
}

// Every folder a bookmark can go in, in tree order, with its depth.
async function bookmarkFolders() {
  const [root] = (await safe(chrome.bookmarks.getTree(), "bookmarks.getTree")) || [];
  const folders = [];
  const visit = (node, depth) => {
    if (node.url !== undefined || node.unmodifiable) return;
    if (depth >= 0) folders.push({ id: node.id, title: node.title, depth, changed: node.dateGroupModified || 0 });
    for (const child of node.children || []) visit(child, depth + 1);
  };
  if (root) visit(root, -1); // the root itself holds only the top folders
  return folders;
}

// Save where Chromium's own star would: the folder changed last, else Other
// Bookmarks, which is where `create` puts a bookmark that names no parent.
async function bookmarkTab(tab) {
  const recent = (await bookmarkFolders()).reduce((best, f) => (f.changed > (best?.changed || 0) ? f : best), null);
  const bookmark = await safe(
    chrome.bookmarks.create({ ...(recent && { parentId: recent.id }), title: tab.title || tab.url, url: tab.url }),
    "bookmarks.create"
  );
  return bookmark ? { ok: true, bookmark } : { ok: false };
}

// The bookmark a page may change: one of its own site. The id came from a page
// process, which must not reach the rest of the user's bookmarks.
async function bookmarkForSender(id, tab) {
  const [bookmark] = (await safe(chrome.bookmarks.get(String(id)), "bookmarks.get")) || [];
  const site = (url) => {
    const parsed = parseUrl(url);
    return parsed && parsed.protocol + parsed.host;
  };
  return bookmark && bookmark.url && site(bookmark.url) === site(tab.url) ? bookmark : null;
}

async function editBookmark(tab, { id, title, parentId }) {
  const bookmark = await bookmarkForSender(id, tab);
  if (!bookmark) return false;
  const renamed =
    title === bookmark.title || (await safe(chrome.bookmarks.update(bookmark.id, { title }), "bookmarks.update"));
  const moved =
    parentId === bookmark.parentId || (await safe(chrome.bookmarks.move(bookmark.id, { parentId }), "bookmarks.move"));
  return !!(renamed && moved);
}

async function removeBookmark(tab, id) {
  const bookmark = await bookmarkForSender(id, tab);
  if (!bookmark) return false;
  return (await safe(chrome.bookmarks.remove(bookmark.id), "bookmarks.remove")) !== null;
}

// Have open hoverbars look again when a bookmark changes anywhere. A sync or
// an import raises thousands of events, so a burst sends one message.
let bookmarkNews = null;
function bookmarksChanged() {
  if (bookmarkNews !== null) return;
  bookmarkNews = setTimeout(() => {
    bookmarkNews = null;
    void broadcastToLils({ action: "bookmarksChanged" });
  }, 100);
}
for (const event of ["onCreated", "onRemoved", "onChanged", "onMoved"]) {
  chrome.bookmarks[event].addListener(bookmarksChanged);
}

// ===========================================================================
// OMNIBOX HISTORY SUGGESTIONS (v3).
//
// The hover bar's address field asks for ranked history matches: every page in
// the history window, ranked by ranking.js as the palette ranks (issue #61).
// ===========================================================================

// Reading and indexing the whole window costs far more than ranking it, so the
// keystrokes of one burst share an index. The next burst reads history afresh.
const SUGGESTION_BURST_MS = 10 * 1000; // longest pause within a burst
let suggestionBurst = null; // { windowDays, expires, index: Promise<index | null> }
let suggestionExpiry;

async function loadHistoryIndex(windowDays) {
  const items = await safe(
    chrome.history.search({ text: "", maxResults: 0, startTime: historyStartTime(windowDays) }),
    "omnibox history.search"
  );
  return items && buildHistoryIndex(items, Date.now());
}

// Editing and typing share even an unfinished read. Release it after a pause,
// even if the user only opened the field to copy the address.
async function suggestionIndex() {
  const { windowDays } = (await getContext()).history;
  const now = Date.now();
  if (suggestionBurst?.windowDays !== windowDays || now >= suggestionBurst.expires) {
    suggestionBurst = { windowDays, index: loadHistoryIndex(windowDays) };
  }
  suggestionBurst.expires = now + SUGGESTION_BURST_MS;
  clearTimeout(suggestionExpiry);
  suggestionExpiry = setTimeout(() => (suggestionBurst = null), SUGGESTION_BURST_MS);
  const burst = suggestionBurst;
  const index = await burst.index;
  if (!index && suggestionBurst === burst) suggestionBurst = null; // retry a failed search next time
  return index;
}

async function omniboxSuggest(query) {
  if (typeof query !== "string" || !query) return [];
  const index = await suggestionIndex();
  if (!index) return [];
  return rankHistory(index, query, { rows: 7, perHost: 3 }).map(({ url, title, host }) => ({ url, title, host }));
}

// ===========================================================================
// ADDRESS NAVIGATION — resolve URL vs. search (search template from context).
// ===========================================================================

// The URL-intent rules, shared with the palette (`URLIntent.intent(of:)`) and
// locked by `fixtures/url-intent.json`: the first rule that matches wins. Returns null for
// empty input, { url } to open, or { query } to search. A `~` path searches:
// an extension cannot know the home directory.
function urlIntent(input) {
  const text = typeof input === "string" ? trimWhitespace(input) : "";
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^about:/i.test(text)) return { url: percentEncoded(text) };
  if (text.startsWith("/")) return { url: fileURL(text) };
  if (text === "~" || text.startsWith("~/") || WHITE_SPACE.test(text)) return { query: text };
  if (namesLocalHost(text)) return { url: percentEncoded("http://" + text) };
  if (text.slice(1, -1).includes(".")) return { url: percentEncoded("https://" + text) };
  return { query: text };
}

// Whitespace as Chrome counts it (`base/strings/whitespace_constants.h`):
// Unicode's White_Space property. JavaScript's `trim()` and `\s` differ: they
// count U+FEFF and miss U+0085.
const WHITE_SPACE = /\p{White_Space}/u;

// Mirrors `String.trimmingWhitespace()` in the app. Scans in from each end, so
// time stays linear: a `\p{White_Space}+$` regex retries at every position of
// a whitespace run and is quadratic. Every whitespace character is in the BMP,
// so a code-unit scan is exact.
function trimWhitespace(text) {
  let start = 0;
  let end = text.length;
  while (start < end && WHITE_SPACE.test(text[start])) start++;
  while (end > start && WHITE_SPACE.test(text[end - 1])) end--;
  return text.slice(start, end);
}

// Rule 7: the host is `localhost`, a `.localhost` name, a dotted IPv4 address,
// or a single label with a numeric port (`devbox:8080`).
function namesLocalHost(text) {
  const [, host, port] = /^([^/?#:]*)(?::([^/?#]*))?/.exec(text);
  if (port !== undefined && !/^\d+$/.test(port)) return false;
  const name = host.toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  const octets = name.split(".");
  if (octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)) return true;
  return port !== undefined && /^[a-z0-9-]+$/.test(name);
}

// Percent-encodes (as UTF-8) every character outside RFC 3986's unreserved and
// reserved sets, keeping `%` so encoded text stays as typed. Mirrors
// `URLIntent.percentEncoded` in the app.
function percentEncoded(url) {
  return url.toWellFormed().replace(/[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/gu, (c) => encodeURIComponent(c));
}

// Rule 4: the `file://` URL for the file at exactly `path`, as Chrome's
// `FilePathToFileURL` builds it (`net/base/filename_util.cc`): `%`, `;`, `#`
// and `?` are escaped too, so they stay part of the file name. Mirrors
// `URLIntent.fileURL(path:)` in the app.
function fileURL(path) {
  return "file://" + percentEncoded(path.replace(/[%;#?]/g, (c) => encodeURIComponent(c)));
}

// Resolves address-field input, or an explicit search from the Search row, to
// the URL to navigate; null when there is nowhere to go.
async function resolveNavigation({ input, search }) {
  const intent = typeof search === "string" ? { query: trimWhitespace(search) } : urlIntent(input);
  if (!intent || intent.query === "") return null;
  if (intent.url) return intent.url;
  // The query, as one query value, replaces every `%s`; a template without
  // one falls back to the default. Mirrors `SearchEngineConfig.searchURL(for:)`.
  const ctx = await getContext();
  const template = ctx.searchEngine && ctx.searchEngine.template;
  const usable = typeof template === "string" && template.includes("%s") ? template : DEFAULT_SEARCH.template;
  return usable.replaceAll("%s", encodeURIComponent(intent.query.toWellFormed()));
}

// ===========================================================================
// WHITELIST helpers for context menus.
// ===========================================================================

async function toggleWhitelist(host, add) {
  if (!host) return;
  postToHost({ type: "whitelist-op", op: add ? "add" : "remove", domain: host });
  // Optimistically update the cached context so the menu title flips instantly;
  // the next get-context (port reconnect / stale-refresh) reconciles.
  const ctx = await getContext();
  const wl = new Set((ctx.sleep && ctx.sleep.whitelist) || []);
  if (add) wl.add(host);
  else wl.delete(host);
  ctx.sleep = Object.assign({}, ctx.sleep, { whitelist: Array.from(wl) });
  await storeContext(ctx);
}

// ===========================================================================
// PER-LIL EXPIRY OVERRIDE (hover bar "Keep" menu).
// ===========================================================================

async function setLilExpiry(windowId, expiry) {
  return updateRegistry((reg) => {
    const entry = reg[String(windowId)];
    if (!entry) return false;
    entry.expiry = normalizeExpiry(expiry, "never");
    entry.lastInteraction = Date.now();
    return true;
  });
}

// ===========================================================================
// OVERLAY / COMMAND / SLEEP-PAGE MESSAGE HANDLING
// ===========================================================================

const HOVERBAR_FILES = ["icons", "style", "menu", "feedback", "bookmark", "address", "bar"].map((name) => `hoverbar/${name}.js`);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (!msg || typeof msg !== "object") {
        sendResponse({ ok: false });
        return;
      }
      await incognitoLilsLoaded;
      const senderWindowId = sender && sender.tab ? sender.tab.windowId : undefined;
      const senderTabId = sender && sender.tab ? sender.tab.id : undefined;

      switch (msg.action) {
        case "isEphemeral": {
          // A known lil answers at once; any other sender may be a lil still
          // being created. Only this answer waits: isEphemeralWindow also
          // runs inside createLil, where waiting would deadlock.
          sendResponse({
            ephemeral: senderWindowId !== undefined && (await isLilAfterCreation(senderWindowId)),
            incognito: incognitoLils.has(senderWindowId),
          });
          return;
        }
        case "loadHoverbar": {
          // Injected on request, so that a page outside a lil never loads it.
          const target = { tabId: senderTabId, documentIds: [sender.documentId] };
          await safe(chrome.scripting.executeScript({ target, files: HOVERBAR_FILES }), "load hoverbar");
          sendResponse({ ok: true });
          return;
        }
        case "getContext": {
          sendResponse({ context: await getContext() });
          return;
        }
        case "getLilInfo": {
          // Overlay reads the per-lil expiry override for the "Keep" menu.
          const reg = await getRegistry();
          const entry = reg[String(senderWindowId)];
          sendResponse({
            expiry: entry ? entry.expiry : "never",
            incognito: incognitoLils.has(senderWindowId),
          });
          return;
        }
        case "listGroups": {
          const groups = await safe(chrome.tabGroups.query({}), "tabGroups.query");
          const items = (groups || []).map((g) => ({ id: g.id, title: g.title || "", color: g.color || "grey" }));
          sendResponse({ groups: items });
          return;
        }
        case "promote": {
          if (senderTabId === undefined) {
            sendResponse({ ok: false });
            return;
          }
          const ok = await promoteTab(senderTabId, msg.dest || "default", msg.groupId, msg.browser);
          sendResponse({ ok });
          return;
        }
        case "clickHint": {
          recordClickHint(msg.url, msg.meta, msg.ts);
          sendResponse({ ok: true });
          return;
        }
        case "navigate": {
          if (senderTabId === undefined) {
            sendResponse({ ok: false });
            return;
          }
          // Accept a chosen suggestion URL, a Search-row query, or raw user input.
          const url = typeof msg.url === "string" && msg.url ? msg.url : await resolveNavigation(msg);
          if (!url) {
            sendResponse({ ok: false });
            return;
          }
          const res = await navigateLil(senderTabId, senderWindowId, url, "tabs.update navigate");
          await refreshLastInteraction(senderWindowId);
          sendResponse({ ok: res !== null, url });
          return;
        }
        case "warmOmnibox":
          await suggestionIndex();
          sendResponse({ ok: true });
          return;
        case "omnibox": {
          const revision = historyRevision;
          const suggestions = await omniboxSuggest(msg.query);
          const ctx = await getContext();
          sendResponse({ suggestions: revision === historyRevision ? suggestions : [], searchEngine: ctx.searchEngine });
          return;
        }
        case "historyReport": {
          // The page the lil shows; a prerendered one is not in the history yet.
          const known = senderTabId !== undefined && Array.isArray(msg.entries);
          sendResponse(known ? { back: await backHistoryFor(sender, msg) } : { ok: false });
          return;
        }
        case "backToCarried": {
          sendResponse({ ok: senderTabId !== undefined && (await backToCarried(senderTabId, msg.carried)) });
          return;
        }
        case "openInNewLil": {
          // An incognito lil's pages stay incognito.
          const open = incognitoLils.has(senderWindowId) ? openLinkInIncognitoLil : openLinkInNewLil;
          sendResponse({ ok: !!(await open(sender.tab, msg.url)) });
          return;
        }
        case "siteIcons": {
          sendResponse({ icons: await Promise.all((msg.urls || []).slice(0, 12).map(siteIcon)) });
          return;
        }
        case "getBookmark": {
          sendResponse({ bookmark: await bookmarkOf(sender.tab.url) });
          return;
        }
        case "addBookmark": {
          sendResponse(await bookmarkTab(sender.tab));
          return;
        }
        case "bookmarkFolders": {
          sendResponse({ folders: await bookmarkFolders() });
          return;
        }
        case "editBookmark": {
          sendResponse({ ok: await editBookmark(sender.tab, msg) });
          return;
        }
        case "removeBookmark": {
          sendResponse({ ok: await removeBookmark(sender.tab, msg.id) });
          return;
        }
        case "reload": {
          if (senderTabId !== undefined) await safe(chrome.tabs.reload(senderTabId), "tabs.reload");
          sendResponse({ ok: true });
          return;
        }
        case "interaction": {
          await refreshLastInteraction(senderWindowId);
          sendResponse({ ok: true });
          return;
        }
        case "formDirty": {
          if (senderTabId !== undefined) await setFormDirty(senderTabId, !!msg.dirty);
          sendResponse({ ok: true });
          return;
        }
        case "setExpiry": {
          const ok = await setLilExpiry(senderWindowId, msg.expiry);
          sendResponse({ ok });
          return;
        }
        case "sleepThisLil": {
          const slept = senderWindowId !== undefined ? await sleepLil(senderWindowId) : false;
          sendResponse({ ok: slept });
          return;
        }
        case "openSettings": {
          // Contextual request for the native Settings window. Posts the
          // dedicated host command; never creates or focuses a browser window.
          const posted = postToHost({ type: "open-settings" });
          sendResponse({ ok: posted });
          return;
        }
        case "reopenIncognito": {
          const opened = await openLinkInIncognitoLil(sender.tab, msg.url || sender.tab?.url);
          // Only a successful replacement inherits the original's prior context.
          if (opened) await removeLil(senderWindowId, "windows.remove reopen");
          sendResponse({ ok: opened });
          return;
        }
        case "wakeLil": {
          // From the sleep page click. ok:false lets the nap page run its own
          // fallback navigation instead of staying stranded.
          const woke = senderWindowId !== undefined ? await wakeLil(senderWindowId) : false;
          sendResponse({ ok: woke });
          return;
        }
        case "openExtensionDetails": {
          // The file-access page's button, which closes its lil, or the
          // incognito notice in a lil that stays.
          sendResponse({ ok: await openExtensionDetails(msg.keepLil ? undefined : senderWindowId) });
          return;
        }
        case "closeWindow": {
          // A moved tab can still have the old key listener until it hears from us.
          const inLil = await isEphemeralWindow(senderWindowId);
          if (inLil) await closeLil(senderWindowId, "windows.remove close");
          sendResponse({ ok: inLil });
          return;
        }
        default:
          sendResponse({ ok: false });
      }
    } catch (err) {
      log("onMessage error", err && err.message ? err.message : err);
      try {
        sendResponse({ ok: false });
      } catch (_) {
        /* channel already closed */
      }
    }
  })();
  return true;
});

// An adopted tab or a page that survived an update may already hold unsent
// text. A fresh navigation targets the exact document, at document_idle.
async function injectOverlay(target, pageInUse) {
  if (pageInUse) {
    const markInUse = () => void (globalThis.__lilChromiumPageInUse = true);
    await safe(chrome.scripting.executeScript({ target, func: markInUse }), "mark page in use");
  }
  await safe(chrome.scripting.executeScript({ target, files: ["overlay.js"] }), "inject overlay");
}

// verified: Helium 0.23.1.1, 2026-12-17 — HTTP, HTTPS and file tabs kept
// the same document on a move into a lil and back (#53).
// Back/forward can also revive a page that missed the move. Ask surviving
// scripts to stand down even if the worker restarted since injection.
async function fitPage(tabId, commit) {
  const restored = commit?.transitionQualifiers.includes("forward_back");
  if (!(await tabIsInLil(tabId))) {
    if (!commit || (restored && commit.frameId === 0)) sendToTab(tabId, { action: "recheckEphemeral" });
    return;
  }

  // ⌘W must work in every frame, even while the page is still loading.
  const target = commit ? { tabId, documentIds: [commit.documentId] } : { tabId };
  void injectCloseKey(!commit || (restored && commit.frameId === 0) ? { tabId, allFrames: true } : target);
  if (commit && (commit.frameId !== 0 || !/^(https?|file):/.test(commit.url))) return;
  await injectOverlay(target, !commit || restored);
}

// Rejects on the browser's own pages, where ⌘W stays the browser's.
function injectCloseKey(target) {
  return safe(chrome.scripting.executeScript({ target, files: ["close-key.js"], injectImmediately: true }), "close key");
}

// Creating a lil can itself attach a tab. Never hold that event waiting for registration.
chrome.webNavigation.onCommitted.addListener((details) => void fitPage(details.tabId, details));
chrome.tabs.onAttached.addListener((tabId) => void fitPage(tabId));

chrome.commands.onCommand.addListener(async (command) => {
  const tabs = await safe(chrome.tabs.query({ active: true, lastFocusedWindow: true }), "tabs.query command");
  const tab = tabs && tabs[0];
  if (!tab || tab.windowId === undefined) return;
  if (!(await isEphemeralWindow(tab.windowId))) return;
  if (command === "promote-tab") {
    await promoteTab(tab.id, "default");
    return;
  }
  if (command === "let-this-lil-nap") {
    await sleepLil(tab.windowId);
  }
});

// ===========================================================================
// CONTEXT MENUS — recreated cleanly in onInstalled (removeAll first).
//
// Visibility and click authorization share one policy: a label is shown only
// where its action would be true. Tab-strip registration is isolated so an
// unsupported `tab` context cannot prevent the other menus from loading.
// link (lil windows):   Open Link in New Lil / This Lil / Incognito Lil
// page (lil windows):   Let This Lil Nap, Never Nap {host} / Allow Napping {host}
// page (NORMAL windows): Send to Lil
// onClicked handlers verify window context and no-op gracefully.
// ===========================================================================

const CTX_NEW_LIL = "open-link-new-lil";
const CTX_THIS_LIL = "open-link-this-lil";
const CTX_INCOGNITO_LIL = "open-link-incognito-lil";
const CTX_SLEEP = "sleep-this-lil";
const CTX_WHITELIST = "toggle-whitelist";
const CTX_SEND_TO_LIL = "send-to-lil";
const CTX_SEND_TAB_TO_LIL = "send-tab-to-lil";

// One snapshot of the invoking tab. Visibility and click authorization both
// read this so a label cannot appear where its action would no-op, or run
// where its label would be a lie.
async function contextActionSnapshot(tab, registeredLil) {
  await incognitoLilsLoaded;
  const incognitoLil = !!(tab && incognitoLils.has(tab.windowId));
  const incognito = !!(tab && tab.incognito) || incognitoLil;
  return {
    registeredLil: !!registeredLil,
    incognitoLil,
    incognito,
    normalPage: !registeredLil && !incognito,
    host: hostOf(tab && tab.url),
  };
}

function contextActionAllowed(menuItemId, snap) {
  switch (menuItemId) {
    case CTX_THIS_LIL:
      return snap.registeredLil;
    case CTX_NEW_LIL:
      return snap.registeredLil || snap.normalPage;
    case CTX_INCOGNITO_LIL:
      return snap.registeredLil || snap.normalPage || snap.incognito;
    case CTX_SEND_TO_LIL:
    case CTX_SEND_TAB_TO_LIL:
      return snap.normalPage;
    case CTX_SLEEP:
      return snap.registeredLil;
    case CTX_WHITELIST:
      return (snap.registeredLil || snap.incognitoLil) && !!snap.host;
    default:
      return false;
  }
}

const menuState = new Map();
function createContextMenus() {
  chrome.contextMenus.removeAll(() => {
    menuState.clear();
    void chrome.runtime.lastError;
    try {
      // Hidden until the shared policy runs; Chrome otherwise shows every item.
      chrome.contextMenus.create({
        id: CTX_NEW_LIL,
        title: "Open Link in New Lil",
        contexts: ["link"],
        visible: false,
      });
      chrome.contextMenus.create({
        id: CTX_THIS_LIL,
        title: "Open Link in This Lil",
        contexts: ["link"],
        visible: false,
      });
      chrome.contextMenus.create({
        id: CTX_INCOGNITO_LIL,
        title: "Open Link in Incognito Lil",
        contexts: ["link"],
        visible: false,
      });
      chrome.contextMenus.create({
        id: CTX_SLEEP,
        title: "Let This Lil Nap",
        contexts: ["page"],
        visible: false,
      });
      chrome.contextMenus.create({
        id: CTX_WHITELIST,
        title: "Never Nap This Site",
        contexts: ["page"],
        visible: false,
      });
      chrome.contextMenus.create({
        id: CTX_SEND_TO_LIL,
        title: "Send to Lil",
        contexts: ["page"],
        visible: false,
      });
    } catch (err) {
      log("contextMenus.create error", err && err.message ? err.message : err);
    }
    createTabStripSend();
    void applyContextMenusForFocusedTab();
  });
}

function createTabStripSend() {
  try {
    chrome.contextMenus.create(
      { id: CTX_SEND_TAB_TO_LIL, title: "Send Tab to Lil", contexts: ["tab"], visible: false },
      () => {
        const err = chrome.runtime.lastError;
        if (err) log("Send Tab to Lil omitted", err.message);
      }
    );
  } catch (err) {
    log("Send Tab to Lil omitted", err && err.message ? err.message : err);
  }
}

// Keep titles and visibility in lockstep with the click policy for this tab.
async function updateContextMenusForTab(tab) {
  if (!tab || tab.windowId === undefined) return;
  const registeredLil = await isRegisteredLil(tab.windowId);
  const snap = await contextActionSnapshot(tab, registeredLil);
  const host = snap.host;
  const showSite = contextActionAllowed(CTX_WHITELIST, snap);
  const whitelisted = showSite && hostWhitelisted(host, (await getContext()).sleep.whitelist);

  const setItem = (id, props) => {
    const previous = menuState.get(id);
    if (previous?.visible === props.visible && (!props.visible || previous.title === props.title)) return;
    menuState.set(id, props);
    chrome.contextMenus.update(id, props, () => {
      if (chrome.runtime.lastError && menuState.get(id) === props) menuState.delete(id);
    });
  };

  setItem(CTX_THIS_LIL, { visible: contextActionAllowed(CTX_THIS_LIL, snap) });
  setItem(CTX_NEW_LIL, { visible: contextActionAllowed(CTX_NEW_LIL, snap) });
  setItem(CTX_INCOGNITO_LIL, { visible: contextActionAllowed(CTX_INCOGNITO_LIL, snap) });
  setItem(CTX_SLEEP, {
    title: "Let This Lil Nap",
    visible: contextActionAllowed(CTX_SLEEP, snap),
  });
  setItem(CTX_WHITELIST, {
    title: host ? (whitelisted ? "Allow Napping " + host : "Never Nap " + host) : "Never Nap This Site",
    visible: showSite,
  });
  setItem(CTX_SEND_TO_LIL, { visible: contextActionAllowed(CTX_SEND_TO_LIL, snap) });
  setItem(CTX_SEND_TAB_TO_LIL, { visible: contextActionAllowed(CTX_SEND_TAB_TO_LIL, snap) });
}

chrome.tabs.onActivated.addListener(async (info) => {
  const tab = await safe(chrome.tabs.get(info.tabId), "tabs.get activated");
  await updateContextMenusForTab(tab);
});
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url && tab && tab.active) await updateContextMenusForTab(tab);
});
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const tabs = await safe(chrome.tabs.query({ windowId, active: true }), "tabs.query focus menu");
  if (tabs && tabs[0]) await updateContextMenusForTab(tabs[0]);
});

// Re-parent the current NORMAL-window tab into a new lil (Send to Lil).
async function sendTabToLil(tabId, srcWindowId) {
  const { left, top } = await cascadeOrigin(srcWindowId);
  return openLil({
    tabId,
    left,
    top,
    priorContext: { kind: "normal-window", windowId: srcWindowId },
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (!tab || tab.windowId === undefined) return;
    const registeredLil = await isRegisteredLil(tab.windowId);
    const snap = await contextActionSnapshot(tab, registeredLil);
    if (!contextActionAllowed(info.menuItemId, snap)) return;

    switch (info.menuItemId) {
      case CTX_NEW_LIL:
        if (info.linkUrl) await openLinkInNewLil(tab, info.linkUrl);
        return;
      case CTX_THIS_LIL:
        if (info.linkUrl) await openLinkInThisLil(tab.windowId, info.linkUrl);
        return;
      case CTX_INCOGNITO_LIL:
        if (info.linkUrl) await openLinkInIncognitoLil(tab, info.linkUrl);
        return;
      case CTX_SLEEP:
        await sleepLil(tab.windowId);
        return;
      case CTX_WHITELIST: {
        const host = hostOf(tab.url);
        if (!host) return;
        const ctx = await getContext();
        const currentlyWhitelisted = hostWhitelisted(host, ctx.sleep && ctx.sleep.whitelist);
        await toggleWhitelist(host, !currentlyWhitelisted);
        await updateContextMenusForTab(tab);
        return;
      }
      case CTX_SEND_TO_LIL:
      case CTX_SEND_TAB_TO_LIL:
        if (tab.id !== undefined) await sendTabToLil(tab.id, tab.windowId);
        return;
      default:
        return;
    }
  } catch (err) {
    log("contextMenus.onClicked error", err && err.message ? err.message : err);
  }
});

// ===========================================================================
// LIFECYCLE
// ===========================================================================

async function applyContextMenusForFocusedTab() {
  const tabs = await safe(
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    "tabs.query menu policy"
  );
  if (tabs && tabs[0]) await updateContextMenusForTab(tabs[0]);
}

chrome.runtime.onStartup.addListener(async () => {
  connectNative();
  await ensureSweepAlarm();
  await restoreWindows();
  await applyContextMenusForFocusedTab();
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  connectNative();
  createContextMenus();
  await ensureSweepAlarm();
  if (reason === "update") await refitOpenLils();
});

// An update or a reload of the extension cuts the scripts in open pages off
// from it, and Chromium swaps a nap page that is its window's only tab for the
// New Tab page. Give every open lil its page side back.
// verified: Chrome 159 headless on macOS 27, 2026-12-16 — on an unpacked reload
// the swap is done by the time onInstalled fires.
async function refitOpenLils() {
  await incognitoLilsLoaded;
  const registry = await getRegistry();
  const ids = [...Object.keys(registry).map(Number), ...incognitoLils.keys()];
  await Promise.all(
    ids.map(async (windowId) => {
      const tabs = (await safe(chrome.tabs.query({ windowId }), "tabs.query refit")) || [];
      const entry = registry[windowId];
      await Promise.all(
        tabs.map(async (tab) => {
          if (!(entry?.slept && tab.active)) return fitPage(tab.id);
          if (await napDocumentMayRemain(windowId)) return;
          await safe(chrome.tabs.update(tab.id, { url: napUrlOf(entry, await getContext()) }), "tabs.update nap again");
        })
      );
    })
  );
}

// Top-level: runs on every service-worker wake.
connectNative();
ensureSweepAlarm();
