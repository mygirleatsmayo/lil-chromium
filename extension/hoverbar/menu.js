// What hangs from the hoverbar: the caret menu, the Back menu and the bookmark
// panel. `createPopover` owns what they share (place, dismissal, focus, the
// button's state); `createMenu` adds rows, keys and press-drag-release.

// `panel` hangs from the button that opens it. Only one is open at a time:
// `layer` is the shared record of which.
function createPopover({ root, layer, panel, signal, onClose, closeOnBlur = true }) {
  let anchor = null;
  let before = null; // the page element that had focus

  const isOpen = () => anchor !== null;

  function place(align) {
    const edge = 8;
    const at = anchor.getBoundingClientRect();
    const top = Math.round(at.bottom + 6);
    panel.style.maxHeight = Math.max(96, window.innerHeight - top - edge) + "px";
    panel.style.top = top + "px";
    const width = panel.offsetWidth;
    const wanted = align === "end" ? at.right - width : at.left;
    panel.style.left = Math.round(Math.max(edge, Math.min(wanted, window.innerWidth - width - edge))) + "px";
  }

  function open(button, { align = "start" } = {}) {
    if (layer.open) layer.open.close();
    before = document.activeElement;
    anchor = button;
    layer.open = self;
    button.setAttribute("aria-expanded", "true");
    panel.classList.add("open");
    place(align);
    layer.changed();
  }

  // `focus`: "button" returns it there, "page" to where it was.
  function close({ focus } = {}) {
    if (!anchor) return;
    const button = anchor;
    const hadFocus = panel.contains(root.activeElement);
    anchor = null;
    layer.open = null;
    button.setAttribute("aria-expanded", "false");
    if (focus === "button") button.focus();
    else if (hadFocus) {
      root.activeElement.blur();
      if (focus === "page" && before && before !== document.body && before.isConnected) {
        before.focus({ preventScroll: true });
      }
    }
    panel.classList.remove("open");
    if (onClose) onClose();
    layer.changed();
  }

  // A press anywhere else dismisses. A closed shadow root hides its insides
  // from the page's listeners, so the root answers for presses on the bar.
  root.addEventListener("mousedown", (e) => {
    if (!anchor) return;
    const path = e.composedPath();
    if (!path.includes(panel) && !path.includes(anchor)) close();
  });
  document.addEventListener(
    "mousedown",
    (e) => {
      if (anchor && !e.composedPath().includes(root.host)) close();
    },
    { capture: true, signal }
  );
  // A press in a frame reaches neither listener, but takes the focus.
  if (closeOnBlur) window.addEventListener("blur", () => close(), { signal });
  window.addEventListener("resize", () => close(), { signal });

  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    close({ focus: "button" });
  });

  const self = { open, close, isOpen, panel };
  return self;
}

// A menu. Rows are { label, run, key?, checked?, dot?, site? }, plus
// { separator: true }, { heading } and { note }.
function createMenu({ root, layer, panel, signal }) {
  const popover = createPopover({ root, layer, panel, signal });
  let rows = []; // [{el, run, label}] the rows that can be chosen
  let typed = "";
  let typedAt = 0;

  function build(items) {
    panel.textContent = "";
    rows = [];
    for (const item of items) {
      if (item.separator) panel.appendChild(element("div", "sep", "", { role: "separator" }));
      else if (item.heading) panel.appendChild(element("div", "heading", item.heading, { role: "presentation" }));
      else if (item.note) panel.appendChild(element("div", "note", item.note));
      else {
        const radio = item.checked !== undefined;
        const el = element("div", "item", "", { role: radio ? "menuitemradio" : "menuitem", tabindex: "-1" });
        if (radio) el.setAttribute("aria-checked", String(item.checked));
        if (item.dot) el.appendChild(element("span", "dot")).style.background = item.dot;
        if (item.site) el.appendChild(item.site);
        el.appendChild(element("span", "name", item.label));
        if (item.key) el.appendChild(element("span", "key", item.key));
        if (item.checked) el.appendChild(icon("check", "check"));
        panel.appendChild(el);
        rows.push({ el, run: item.run, label: item.label.toLocaleLowerCase() });
      }
    }
  }

  // `keyboard`: the first row takes focus. Otherwise the menu does, so that
  // arrow keys work but nothing is highlighted until the pointer reaches it.
  function open(button, items, { align, keyboard, label }) {
    build(items);
    panel.setAttribute("aria-label", label);
    typed = "";
    popover.open(button, { align });
    (keyboard && rows.length ? rows[0].el : panel).focus({ preventScroll: true });
  }

  const rowAt = (target) => rows.find((row) => target && row.el.contains(target));
  const focused = () => rows.findIndex((row) => row.el === root.activeElement);

  function choose(row, e) {
    // The key that chose a row leaves focus on the button; the pointer never
    // took it from the page to begin with.
    popover.close({ focus: e.type === "keydown" ? "button" : "page" });
    row.run(e);
  }

  // Typing goes to the next row that starts with the text; repeating one
  // letter steps through the rows that start with it.
  function typeSelect(char) {
    const now = Date.now();
    typed = now - typedAt > 700 ? char : typed + char;
    typedAt = now;
    const cycling = [...typed].every((c) => c === typed[0]);
    const text = cycling ? typed[0] : typed;
    const from = Math.max(0, focused()) + (cycling && focused() >= 0 ? 1 : 0);
    const order = [...rows.slice(from), ...rows.slice(0, from)];
    const hit = order.find((row) => row.label.startsWith(text));
    if (hit) hit.el.focus();
  }

  panel.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !rows.length) return;
    const at = focused();
    const typing = typed && Date.now() - typedAt <= 700;
    if (e.key === "ArrowDown") rows[(at + 1) % rows.length].el.focus();
    else if (e.key === "ArrowUp") rows[at <= 0 ? rows.length - 1 : at - 1].el.focus();
    else if (e.key === "Home") rows[0].el.focus();
    else if (e.key === "End") rows[rows.length - 1].el.focus();
    else if (e.key === "Tab") popover.close({ focus: "button" });
    else if (e.key === "Enter" || (e.key === " " && !typing)) {
      if (at >= 0) choose(rows[at], e);
    } else if (e.key.length === 1) typeSelect(e.key.toLocaleLowerCase());
    else return;
    e.preventDefault();
  });

  // One highlight for the pointer and the keys: the focused row.
  panel.addEventListener("mousemove", (e) => {
    const row = rowAt(e.target);
    const el = row ? row.el : panel;
    if (el !== root.activeElement) el.focus({ preventScroll: true });
  });
  panel.addEventListener("mouseleave", () => {
    if (popover.isOpen()) panel.focus({ preventScroll: true });
  });
  panel.addEventListener("mousedown", (e) => e.preventDefault());
  panel.addEventListener("contextmenu", (e) => e.preventDefault());
  panel.addEventListener("click", (e) => {
    const row = rowAt(e.target);
    if (row) choose(row, e);
  });

  // The press that opened the menu is still down. Releasing it on a row
  // chooses that row, on the button leaves the menu open, anywhere else closes
  // it, as in a native menu.
  function release(e, button) {
    if (!popover.isOpen()) return;
    const target = root.elementFromPoint(e.clientX, e.clientY);
    const row = rowAt(target);
    if (row) choose(row, e);
    else if (!panel.contains(target) && !button.contains(target)) popover.close({ focus: "page" });
  }

  return { ...popover, open, release };
}

// Make `button` open a menu. `openMenu({keyboard})` fills and opens it.
// Without `onPress` a press opens it at once. With it, a click runs `onPress`,
// and the menu opens on a long press, a downward drag, or a right-click.
function attachMenu(button, { menu, openMenu, onPress, signal }) {
  const HOLD_MS = 500; // Chromium's
  const DRAG_PX = 8;
  let holdTimer = null;
  let pressY = null; // where the press that may yet open the menu began
  let dismissed = false; // this press closed the menu, which is all it does

  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");

  function settle() {
    clearTimeout(holdTimer);
    pressY = null;
  }
  function openFromPress() {
    settle();
    openMenu({ keyboard: false });
  }
  function watchRelease() {
    window.addEventListener(
      "mouseup",
      (e) => {
        settle();
        menu.release(e, button);
      },
      { capture: true, once: true, signal }
    );
  }

  button.addEventListener("mousedown", (e) => {
    if (e.button || e.ctrlKey) return; // a right-click arrives as contextmenu
    dismissed = menu.isOpen();
    if (dismissed) return menu.close({ focus: "page" });
    watchRelease();
    if (!onPress) return openFromPress();
    pressY = e.clientY;
    holdTimer = setTimeout(openFromPress, HOLD_MS);
  });
  window.addEventListener(
    "mousemove",
    (e) => {
      if (pressY !== null && e.clientY - pressY > DRAG_PX) openFromPress();
    },
    { capture: true, signal }
  );
  button.addEventListener("click", (e) => {
    if (menu.isOpen() || (e.detail && dismissed)) return; // the press did its work
    if (onPress) onPress(e);
    else if (!e.detail) openMenu({ keyboard: true }); // Return, Space, or VoiceOver
  });
  button.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    openMenu({ keyboard: true });
  });
  if (onPress) {
    button.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (menu.isOpen()) return;
      watchRelease();
      openFromPress();
    });
  }
}
