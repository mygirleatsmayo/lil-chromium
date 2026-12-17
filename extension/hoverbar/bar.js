// The hoverbar: the bar that slides in at the top of a lil, and everything that
// hangs from it. overlay.js builds it the first time it is needed.
//
//   send(message)   asks the worker, resolves to its answer or null
//   context         the worker's context at this moment; setContext replaces it
//   signal          aborts when the tab leaves the lil

function createHoverbar({ signal, send, context, back }) {
  const HIDE_DELAY_MS = 300;
  const COPY_TICK_MS = 1200;

  // A closed root keeps page scripts out; `!important` inline styles, which no
  // page rule can outrank, keep page CSS from hiding or moving it.
  const host = document.createElement("div");
  host.style.cssText = Object.entries({
    all: "initial",
    position: "fixed",
    top: "0",
    left: "0",
    width: "100%",
    height: "0",
    "z-index": "2147483647",
    "pointer-events": "none",
  })
    .map(([name, value]) => `${name}: ${value} !important;`)
    .join(" ");
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>${hoverbarStyle()}</style>
    <div class="wrap">
      <div class="bar" role="toolbar" aria-label="Lil Chromium">
        <button class="btn icon back" aria-label="Back" data-tip="Back" data-keys="⌘["></button>
        <div class="addrwrap">
          <div class="url" role="button" tabindex="0" data-tip="Edit address" data-keys="⌘L"></div>
          <input class="addr hidden" type="text" spellcheck="false" autocomplete="off" autocapitalize="off"
                 role="combobox" aria-label="Address" aria-autocomplete="list" aria-expanded="false"
                 aria-controls="suggestions" placeholder="Search or enter address" />
          <div class="inset">
            <button class="btn icon copy" aria-label="Copy URL" data-tip="Copy URL"></button>
            <button class="btn icon star" aria-haspopup="dialog" data-keys="⌘D"></button>
          </div>
        </div>
        <div class="trail">
          <button class="btn icon reload" aria-label="Reload" data-tip="Reload" data-keys="⌘R"></button>
          <button class="btn promote" data-keys="⌘O"><span class="label"></span></button>
          <button class="btn icon caret" aria-label="More options" data-tip="More options"></button>
        </div>
      </div>
      <div class="omni" role="listbox" id="suggestions" aria-label="Suggestions"></div>
      <div class="menu options" role="menu" tabindex="-1"></div>
      <div class="menu history" role="menu" tabindex="-1"></div>
      <div class="bookmark" role="dialog" aria-labelledby="bm-title"></div>
    </div>
  `;
  const $ = (selector) => root.querySelector(selector);
  const wrap = $(".wrap");
  const bar = $(".bar");
  const backBtn = $(".back");
  const copyBtn = $(".copy");
  const promoteBtn = $(".promote");
  const caretBtn = $(".caret");
  setIcon(backBtn, "arrow_back");
  setIcon(copyBtn, "link");
  setIcon($(".reload"), "refresh");
  setIcon(caretBtn, "expand_more");
  promoteBtn.prepend(icon("open_in_new"));

  // ---- What shares the bar ----
  const layer = { open: null, changed: () => (tooltips.hide(), scheduleHide()) };
  const tooltips = createTooltips({ root, layer: wrap, blocked: () => layer.open !== null || !visible });
  const toasts = createToasts(wrap);
  const icons = createSiteIcons(send);
  const bookmarks = createBookmarks({ root, layer, panel: $(".bookmark"), star: $(".star"), toasts, send, signal });
  const address = createAddress({
    signal,
    root,
    field: $(".addrwrap"),
    display: $(".url"),
    input: $(".addr"),
    list: $(".omni"),
    icons,
    send,
    searchEngine: () => (context.searchEngine && context.searchEngine.name) || "Startpage",
    onEdit() {
      reveal();
      tooltips.hide();
      bar.classList.add("editing");
    },
    onDone() {
      bar.classList.remove("editing");
      scheduleHide();
    },
    onCancel: hide,
  });

  // ---- Reveal and hide ----
  let visible = false;
  let hideTimer = null;
  let pointerInside = false; // over the bar or anything that hangs from it
  let pointerNear = false; // in the page's reveal zone

  // Typing, an open menu, keyboard focus and the pointer all hold the bar.
  const held = () =>
    address.editing() || layer.open !== null || pointerInside || (root.activeElement && bar.contains(root.activeElement));

  function reveal() {
    clearTimeout(hideTimer);
    if (visible) return;
    visible = true;
    address.render();
    void bookmarks.refresh();
    void bar.offsetWidth; // a bar built this moment slides in too
    bar.classList.add("show");
  }
  function hide() {
    clearTimeout(hideTimer);
    if (!visible || held()) return;
    visible = false;
    tooltips.hide();
    bar.classList.remove("show");
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    if (visible && !pointerNear) hideTimer = setTimeout(hide, HIDE_DELAY_MS);
  }
  function setPointerNear(near) {
    pointerNear = near;
    if (near) reveal();
    else scheduleHide();
  }
  wrap.addEventListener("mouseover", (e) => {
    if (e.target.closest(".toast")) return;
    pointerInside = true;
    clearTimeout(hideTimer);
  });
  wrap.addEventListener("mouseout", (e) => {
    if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
    pointerInside = false;
    scheduleHide();
  });
  bar.addEventListener("focusout", scheduleHide);

  // A press on the bar leaves the page's focus, or a half-typed address, alone.
  bar.addEventListener("mousedown", (e) => {
    if (e.target.closest(".btn")) e.preventDefault();
  });
  // Keys typed here are ours; the page must not act on them (issue #19). The
  // default stays: editing, paste and input methods belong to the field.
  for (const type of ["keydown", "keyup", "keypress"]) {
    wrap.addEventListener(type, (e) => {
      e.stopPropagation();
      if (type !== "keydown") return;
      // ⌘W, which close-key.js cannot hear from in here, goes through the worker.
      if (e.key.toLowerCase() === "w" && e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        return void send({ action: "closeWindow" });
      }
      if (e.key.toLowerCase() === "d" && e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        return bookmarkPage();
      }
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (root.activeElement) root.activeElement.blur();
      hide();
    });
  }

  // ---- Back ----
  const historyMenu = createMenu({ root, layer, panel: $(".menu.history"), signal });

  const canGoBack = () => back.rows.length > 0 || back.more;

  function goBack(row, e) {
    if (e.metaKey) send({ action: "openInNewLil", url: row.url });
    else if (row.steps) history.go(-row.steps);
    else send({ action: "backToCarried", carried: row.carried });
  }

  attachMenu(backBtn, {
    menu: historyMenu,
    signal,
    onPress(e) {
      const [nearest] = back.rows;
      if (nearest && (e.metaKey || !nearest.steps)) goBack(nearest, e);
      else if (canGoBack()) history.back();
    },
    openMenu({ keyboard }) {
      if (!back.rows.length) return;
      const rows = back.rows.map((row) => {
        const site = siteIconSlot();
        icons.fill(site, row.url);
        return { label: row.title || addressParts(row.url).map(([, text]) => text).join(""), site, run: (e) => goBack(row, e) };
      });
      if (back.more) rows.push({ separator: true }, { note: "Earlier pages aren’t listed." });
      historyMenu.open(backBtn, rows, { keyboard, label: "Back history" });
    },
  });

  function setBack(next) {
    back = next;
    backBtn.setAttribute("aria-disabled", String(!canGoBack()));
  }

  // ---- Copy URL ----
  let tickTimer = null;

  // Copying the address needs no selection: the copy event carries it. This is
  // the path on http pages, where the Clipboard API is not available.
  function copyByEvent(text) {
    let copied = false;
    const carry = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      e.clipboardData.setData("text/plain", text);
      copied = true;
    };
    window.addEventListener("copy", carry, { capture: true, once: true });
    document.execCommand("copy");
    window.removeEventListener("copy", carry, { capture: true });
    return copied;
  }
  async function copyUrl() {
    const url = location.href;
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch (_) {
      if (copyByEvent(url)) return true;
      toasts.show("Couldn’t copy the URL. Select the address and press ⌘C.");
      return false;
    }
  }
  copyBtn.addEventListener("click", async () => {
    if (!(await copyUrl())) return;
    // Feedback is the glyph alone: the name stays "Copy URL", so the control
    // never renames itself under an assistive-technology user.
    setIcon(copyBtn, "check");
    clearTimeout(tickTimer);
    tickTimer = setTimeout(() => setIcon(copyBtn, "link"), COPY_TICK_MS);
  });

  // ---- The other buttons ----
  const promote = (dest, extra) => send({ action: "promote", dest, ...extra });
  // From the star, the caret menu and ⌘D. The caret button stands in for a star
  // that is not on show.
  function bookmarkPage() {
    reveal();
    void bookmarks.act($(".star").offsetWidth ? $(".star") : caretBtn).then(scheduleHide);
  }
  $(".star").addEventListener("click", bookmarkPage);
  $(".reload").addEventListener("click", () => send({ action: "reload" }));
  promoteBtn.addEventListener("click", () => promote("primary"));

  // ---- Options menu ----
  const optionsMenu = createMenu({ root, layer, panel: $(".menu.options"), signal });

  async function openOptions({ keyboard }) {
    const [ctx, lil, groups] = await Promise.all(
      ["getContext", "getLilInfo", "listGroups"].map((action) => send({ action }))
    );
    if (signal.aborted) return;
    if (ctx && ctx.context) setContext(ctx.context);
    optionsMenu.open(caretBtn, optionRows(lil || {}, (groups && groups.groups) || []), {
      align: "end",
      keyboard,
      label: "More options",
    });
  }

  function optionRows({ incognito, expiry = "never" }, groups) {
    const { browser, primaryBrowser, browserName, knownBrowsers } = context;
    const others = (Array.isArray(knownBrowsers) ? knownBrowsers : []).filter(
      (b) => b && b.installed && b.slug && b.slug !== primaryBrowser && b.slug !== browser
    );
    const separator = { separator: true };
    const { version_name, version } = chrome.runtime.getManifest();
    return [
      { label: "Open in " + primaryName(), key: "⌘O", run: () => promote("primary") },
      ...(browser !== primaryBrowser
        ? [{ label: `Open in ${browserName || "This Browser"} Tab`, run: () => promote("host-tab") }]
        : []),
      ...(groups.length ? [separator] : []),
      ...groups.map(({ id, title, color }) => ({
        label: (title || "").trim() || "Unnamed Group",
        dot: groupColor(color),
        run: () => promote("group", { groupId: id }),
      })),
      ...(others.length ? [separator] : []),
      ...others.map(({ slug, name }) => ({
        label: "Open in " + (name || slug),
        run: () => promote("browser", { browser: slug }),
      })),
      separator,
      {
        label: "Copy URL",
        // Helium's own shortcut; the bar does not take it over elsewhere.
        key: browser === "helium" ? "⇧⌘C" : "",
        run: async () => (await copyUrl()) && toasts.show("URL copied"),
      },
      {
        label: bookmarks.saved() ? "Edit Bookmark…" : "Bookmark This Page",
        key: "⌘D",
        run: bookmarkPage,
      },
      separator,
      { heading: "Keep" },
      ...[
        ["Forever", "never"],
        ["6 Hours", 6],
        ["12 Hours", 12],
        ["24 Hours", 24],
        ["Until Quit", "quit"],
      ].map(([label, value]) => ({
        label,
        checked: String(expiry) === String(value),
        run: () => send({ action: "setExpiry", expiry: value }),
      })),
      ...(incognito
        ? []
        : [
            separator,
            { label: "Let This Lil Nap", run: () => send({ action: "sleepThisLil" }) },
            { label: "Reopen in Incognito Lil", run: () => send({ action: "reopenIncognito", url: location.href }) },
          ]),
      separator,
      { label: "Settings…", run: () => send({ action: "openSettings" }) },
      { label: "Close Lil", key: "⌘W", run: () => send({ action: "closeWindow" }) },
      separator,
      { note: version_name || version },
    ];
  }
  attachMenu(caretBtn, { menu: optionsMenu, openMenu: openOptions, signal });

  // ---- Context: names, style, tint ----
  const primaryName = () => context.primaryBrowserName || "Chrome";

  function setContext(next) {
    context = next;
    const { style, tint } = context.hoverBar || {};
    wrap.classList.toggle("solid", style === "solid");
    const valid = tint && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(tint);
    if (valid) wrap.style.setProperty("--wash", `color-mix(in srgb, ${tint} 18%, transparent)`);
    else wrap.style.removeProperty("--wash");
    const label = "Open in " + primaryName();
    $(".promote .label").textContent = label;
    promoteBtn.setAttribute("aria-label", label);
    promoteBtn.dataset.tip = label;
  }

  setContext(context);
  setBack(back);
  (document.documentElement || document.body).appendChild(host);
  // The host takes its own listeners with it; these timers would outlive it.
  signal.addEventListener("abort", () => {
    address.stop();
    host.remove();
    clearTimeout(hideTimer);
    clearTimeout(tickTimer);
    toasts.hide();
    tooltips.hide();
  });

  return {
    setPointerNear,
    setContext,
    setBack,
    hide,
    editAddress: address.edit,
    bookmarkPage,
    toast: toasts.show,
    // Focus is in the bar, so its keys are handled there.
    hasFocus: () => root.activeElement !== null,
    // The page's address or its bookmark may have changed under a visible bar.
    refresh() {
      if (!visible) return;
      address.render();
      void bookmarks.refresh();
    },
  };
}

// Chromium's tab-group colours.
function groupColor(name) {
  const colors = {
    grey: "#5f6368",
    blue: "#1a73e8",
    red: "#d93025",
    yellow: "#f9ab00",
    green: "#188038",
    pink: "#d01884",
    purple: "#a142f4",
    cyan: "#007b83",
    orange: "#fa903e",
  };
  return colors[name] || colors.grey;
}
