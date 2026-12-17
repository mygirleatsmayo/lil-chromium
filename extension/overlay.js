// lil-chromium overlay content script.
//
// The worker injects this into lil pages. A move or a return from the
// back/forward cache can bring the same document back without a reload.
(() => {
  if (!["http:", "https:", "file:"].includes(location.protocol)) return;
  if (window.__lilChromiumOverlayLoaded) return void window.__lilChromiumOverlayLoaded();
  window.__lilChromiumOverlayLoaded = followTab;

  const REVEAL_DELAY_MS = 80;
  // Fallback only until the worker's context arrives; the live value is
  // config hoverBar.revealHeight, clamped 0..48 by the writer.
  const DEFAULT_REVEAL_PX = 15;
  const HISTORY_DEBOUNCE_MS = 100;
  const INTERACTION_DEBOUNCE_MS = 30000; // report interaction at most every 30s
  const FORM_DIRTY_DEBOUNCE_MS = 500;
  const TAKEOVER = "lil-chromium:takeover"; // see startFormDirtyTracking

  // An update, reload or removal of the extension leaves this copy running but
  // cut off from it for good. The page then gets its keys and its top edge back.
  function reachesWorker() {
    if (chrome.runtime?.id) return true;
    leaveLil();
    return false;
  }

  function send(message) {
    return new Promise((resolve) => {
      if (!reachesWorker()) return resolve(null);
      chrome.runtime.sendMessage(message, (resp) => resolve(chrome.runtime.lastError ? null : resp));
    });
  }

  function fire(message) {
    if (reachesWorker()) chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError);
  }

  // Handle the worker's `action` messages until this page leaves the lil.
  function onWorkerMessage(action, handler) {
    const listener = (msg) => {
      if (msg && msg.action === action) handler(msg);
    };
    if (!reachesWorker()) return;
    chrome.runtime.onMessage.addListener(listener);
    signal.addEventListener("abort", () => chrome.runtime?.onMessage?.removeListener(listener));
  }

  // Everything this page runs only in a lil hangs off this controller's signal;
  // aborting it takes all of that down, including the recheck listener.
  const lil = new AbortController();
  const { signal } = lil;
  let mounted = false;
  let lastCheck = 0;

  function leaveLil() {
    if (signal.aborted) return;
    delete window.__lilChromiumOverlayLoaded;
    lil.abort();
  }

  // Match the page to the window its tab is in now. Moving a tab does not
  // reload its page, so the answer can change in both directions.
  async function followTab() {
    const check = ++lastCheck;
    const resp = await send({ action: "isEphemeral" });
    // Only the newest check counts, and one that failed changes nothing.
    if (check !== lastCheck || !resp || typeof resp.ephemeral !== "boolean") return;
    if (signal.aborted) return;
    if (!resp.ephemeral) return leaveLil();
    if (mounted) return;
    mounted = true;
    startFormDirtyTracking(signal, check > 1 || !!globalThis.__lilChromiumPageInUse);
    startInteractionReporting(signal);
    mountUI(signal);
  }

  // =========================================================================
  // INTERACTION REPORTING — refresh the lil's lastInteraction (ephemerality).
  // Debounced to at most one message per INTERACTION_DEBOUNCE_MS.
  // =========================================================================
  function startInteractionReporting(signal) {
    let last = 0;
    const report = () => {
      const now = Date.now();
      if (now - last < INTERACTION_DEBOUNCE_MS) return;
      last = now;
      fire({ action: "interaction" });
    };
    document.addEventListener("pointerdown", report, { capture: true, signal });
    document.addEventListener("keydown", report, { capture: true, signal });
    document.addEventListener("scroll", report, { capture: true, signal });
    // Report once up front so a freshly opened lil counts as interacted-with.
    fire({ action: "interaction" });
  }

  // =========================================================================
  // FORM-DIRTY TRACKING — feeds the sleep sweep's formGuard (research §7).
  //
  // On first beforeinput, snapshot defaults; track a Set of modified elements on
  // input (value vs defaultValue, checked vs defaultChecked, a select vs its
  // form reset, contenteditable textContent); drop an element when it
  // returns to default; clear on submit. Report dirty boolean to the SW,
  // debounced, ONLY on transitions. `pageInUse`: the page was open before its
  // tab entered this lil or before this copy of the overlay came into it, so it
  // may already hold unsaved input. A copy cut off by an extension update knows
  // best: told of the takeover, it answers whether it saw any, and stands down.
  // =========================================================================
  function startFormDirtyTracking(signal, pageInUse) {
    const dirty = new Set();
    let snapshotted = false;
    let reportedDirty = false;
    let reportTimer = null;
    const ceDefaults = new WeakMap(); // contenteditable → default textContent

    function isDefault(el) {
      const tag = el.tagName;
      if (tag === "INPUT") {
        const type = (el.type || "").toLowerCase();
        if (type === "checkbox" || type === "radio") return el.checked === el.defaultChecked;
        return el.value === el.defaultValue;
      }
      if (tag === "TEXTAREA") return el.value === el.defaultValue;
      if (tag === "SELECT") {
        const options = [...el.options];
        if (el.multiple) return options.every((opt) => opt.selected === opt.defaultSelected);
        // What a form reset selects: the last option the markup selects, else,
        // in a dropdown, the first that is not disabled.
        let initial = options.findLast((opt) => opt.defaultSelected);
        if (!initial && el.size <= 1) initial = options.find((opt) => !opt.matches(":disabled"));
        return options.find((opt) => opt.selected) === initial;
      }
      if (el.isContentEditable) {
        const def = ceDefaults.has(el) ? ceDefaults.get(el) : "";
        return el.textContent === def;
      }
      return true;
    }

    function snapshotContentEditable() {
      // Snapshot current contenteditable text as the "default" baseline once.
      const nodes = document.querySelectorAll("[contenteditable]");
      nodes.forEach((n) => {
        if (!ceDefaults.has(n)) ceDefaults.set(n, n.textContent);
      });
    }

    function scheduleReport() {
      const nowDirty = dirty.size > 0;
      if (nowDirty === reportedDirty) return; // only on transitions
      clearTimeout(reportTimer);
      reportTimer = setTimeout(() => {
        reportedDirty = dirty.size > 0;
        fire({ action: "formDirty", dirty: reportedDirty });
      }, FORM_DIRTY_DEBOUNCE_MS);
    }

    document.addEventListener(
      "beforeinput",
      () => {
        if (!snapshotted) {
          snapshotted = true;
          snapshotContentEditable();
        }
      },
      { capture: true, signal }
    );

    document.addEventListener(
      "input",
      (e) => {
        const el = e.target;
        if (!el || !el.tagName) return;
        const tracked =
          el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable;
        if (!tracked) return;
        if (isDefault(el)) dirty.delete(el);
        else dirty.add(el);
        scheduleReport();
      },
      { capture: true, signal }
    );

    // selects fire "change" not always "input" for keyboard selection.
    document.addEventListener(
      "change",
      (e) => {
        const el = e.target;
        if (!el || el.tagName !== "SELECT") return;
        if (isDefault(el)) dirty.delete(el);
        else dirty.add(el);
        scheduleReport();
      },
      { capture: true, signal }
    );

    document.addEventListener(
      "submit",
      () => {
        dirty.clear();
        scheduleReport();
      },
      { capture: true, signal }
    );

    // Back from the cache: the worker dropped this page's flag when it left.
    window.addEventListener(
      "pageshow",
      (e) => {
        if (!e.persisted) return;
        reportedDirty = false;
        scheduleReport();
      },
      { signal }
    );

    if (pageInUse && !document.dispatchEvent(new Event(TAKEOVER, { cancelable: true }))) {
      dirty.add(document); // of no one field, so it lasts until a submit
    }
    document.addEventListener(
      TAKEOVER,
      (e) => {
        if (!reachesWorker() && dirty.size > 0) e.preventDefault();
      },
      { signal }
    );

    // A rich editor has no markup default to compare with. When adopting a
    // tab, err on the side of a draft.
    if (pageInUse) {
      if (document.querySelector('[contenteditable]:not([contenteditable="false" i])')) dirty.add(document);
      for (const el of document.querySelectorAll("textarea, select, input:not([type=range], [type=color])")) {
        if (!isDefault(el)) dirty.add(el);
      }
      scheduleReport();
    }

    // The flag is the tab's, so retract it: the tab may come back clean.
    signal.addEventListener("abort", () => {
      clearTimeout(reportTimer);
      if (reportedDirty) fire({ action: "formDirty", dirty: false });
    });
  }

  // =========================================================================
  // THE HOVERBAR'S PAGE SIDE — what must run before anyone asks for the bar:
  // the reveal zone, the shortcuts, the history report and the click hint. The
  // bar itself (hoverbar/bar.js) is built the first time it is needed, so a
  // page that loads in a lil does not pay for it.
  // =========================================================================
  function mountUI(signal) {
    let context = {
      browser: "chrome",
      browserName: "Chrome",
      primaryBrowser: "chrome",
      primaryBrowserName: "Chrome",
      linkBehavior: "new-lil",
      ephemeralDefault: "never",
      sleep: { whitelist: [] },
      searchEngine: { name: "Startpage", template: "https://www.startpage.com/sp/search?query=%s" },
      hoverBar: { style: "glass", tint: null, revealHeight: DEFAULT_REVEAL_PX },
      knownBrowsers: [],
    };
    let back = { rows: [], more: false }; // the Back menu, as last heard
    let bar = null;
    const loadFiles = () => (globalThis.__lilChromiumHoverbarFiles ||= send({ action: "loadHoverbar" }));
    async function withBar(use) {
      if (typeof createHoverbar !== "function") await loadFiles();
      if (signal.aborted || !reachesWorker()) return;
      if (typeof createHoverbar !== "function") {
        globalThis.__lilChromiumHoverbarFiles = null; // retry a failed injection on the next request
        return;
      }
      bar ||= createHoverbar({ signal, send, context, back });
      use(bar);
    }

    // ---- Context. The worker pushes a replaced one to every live lil
    // (issue #12): style, tint, names and the reveal zone apply at once. ----
    function setContext(next) {
      if (!next) return;
      context = next;
      if (bar) bar.setContext(next);
    }
    const fetchContext = () => send({ action: "getContext" }).then((resp) => setContext(resp && resp.context));
    onWorkerMessage("contextUpdate", (msg) => setContext(msg.context));
    void fetchContext();

    // ---- Reveal zone. Zero turns pointer reveal off (never near the top, so a
    // bar already shown still hides on the way out); ⌘L ignores the zone. ----
    let nearTop = false;
    let revealTimer = null;
    document.addEventListener(
      "mousemove",
      (e) => {
        const { revealHeight } = context.hoverBar || {};
        const zone = typeof revealHeight === "number" ? revealHeight : DEFAULT_REVEAL_PX;
        const near = zone > 0 && e.clientY <= zone;
        if (near === nearTop) return;
        nearTop = near;
        clearTimeout(revealTimer);
        if (near) {
          void loadFiles(); // overlap injection with the pointer's dwell time
          revealTimer = setTimeout(() => withBar((bar) => bar.setPointerNear(nearTop)), REVEAL_DELAY_MS);
        } else if (bar) bar.setPointerNear(false);
      },
      { capture: true, signal }
    );

    // ---- Shortcuts: ⌘L edits the address, ⌘O promotes. ----
    window.addEventListener(
      "keydown",
      (e) => {
        if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) return;
        const key = e.key.toLowerCase();
        if ((key !== "l" && key !== "o") || !reachesWorker()) return;
        e.preventDefault();
        e.stopPropagation();
        if (key === "l") void withBar((bar) => bar.editAddress());
        else void send({ action: "promote", dest: "primary" });
      },
      { capture: true, signal }
    );
    // ⌘D bookmarks, unless the page has its own use for it, as in the browser.
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key.toLowerCase() !== "d" || !e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || e.defaultPrevented) return;
        if (!reachesWorker()) return;
        e.preventDefault();
        void withBar((bar) => bar.bookmarkPage());
      },
      { signal }
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && bar && !bar.hasFocus()) bar.hide();
      },
      { capture: true, signal }
    );

    // ---- History. Only the page can tell the worker's ledger whether a
    // navigation added an entry (back-ledger.js); the answer is the Back menu,
    // kept ready so that it opens at once. ----
    let reportTimer = null;
    function reportHistory() {
      clearTimeout(reportTimer);
      reportTimer = null;
      const { navigation } = window;
      if (!navigation || !navigation.currentEntry) return;
      const report = {
        action: "historyReport",
        title: document.title,
        entries: navigation.entries().map(({ key, url }) => ({ key, url })),
        index: navigation.currentEntry.index,
        length: history.length,
      };
      void send(report).then((resp) => {
        if (!resp || !resp.back) return;
        back = resp.back;
        if (bar) bar.setBack(back);
      });
    }
    // A prerendered page has no place in the history until it is shown.
    if (document.prerendering) document.addEventListener("prerenderingchange", reportHistory, { once: true, signal });
    else reportHistory();
    if (window.navigation) {
      window.navigation.addEventListener(
        "currententrychange",
        () => {
          if (bar) bar.refresh();
          // Some pages rewrite their entry on every scroll.
          reportTimer ??= setTimeout(reportHistory, HISTORY_DEBOUNCE_MS);
        },
        { signal }
      );
    }
    window.addEventListener("pagehide", () => reportTimer && reportHistory(), { signal });
    window.addEventListener(
      "pageshow",
      (e) => {
        if (!e.persisted) return;
        // Back from the cache: no message reached the page while it was there.
        reportHistory();
        void fetchContext();
        if (bar) bar.refresh();
      },
      { signal }
    );

    onWorkerMessage("bookmarksChanged", () => bar && bar.refresh());

    onWorkerMessage("incognitoHint", ({ reason }) => {
      if (reason === "failed") return withBar((bar) => bar.toast("Couldn’t open an incognito lil. Try again."));
      const setting = reason === "file-access-disabled" ? "Allow access to file URLs" : "Allow in Incognito";
      withBar((bar) => bar.toast(`Turn on “${setting}” for Lil Chromium, then try again.`, {
        action: { label: "Allow Access", run: () => send({ action: "openExtensionDetails", keepLil: true }) },
      }));
    });

    // ---- Click hint: which link a click followed, and whether with ⌘. ----
    document.addEventListener(
      "click",
      (e) => {
        const anchor = e.composedPath().find((node) => node.tagName === "A" && node.href);
        if (anchor) fire({ action: "clickHint", url: anchor.href, meta: e.metaKey, ts: Date.now() });
      },
      { capture: true, signal }
    );

    signal.addEventListener("abort", () => {
      clearTimeout(revealTimer);
      clearTimeout(reportTimer);
    });
  }

  onWorkerMessage("recheckEphemeral", followTab);
  followTab();
})();
