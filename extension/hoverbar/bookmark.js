// The bookmark star and its panel (issue #48), as in Chromium: the first click
// saves at once, a click on a filled star edits.

function createBookmarks({ root, layer, panel, star, toasts, send, signal }) {
  let bookmark = null; // the page's, as last heard
  let asked = 0;

  const form = element("form", "", "", { autocomplete: "off" });
  const name = element("input", "", "", { type: "text", id: "bm-name", spellcheck: "false" });
  const folder = element("select", "", "", { id: "bm-folder" });
  const picker = element("span", "picker");
  picker.append(folder, icon("expand_more"));
  const remove = element("button", "btn quiet", "Remove", { type: "button" });
  const done = element("button", "btn primary", "Done", { type: "submit" });
  const buttons = element("div", "buttons");
  buttons.append(remove, done);
  form.append(
    element("h2", "", "Edit Bookmark", { id: "bm-title" }),
    element("label", "", "Name", { for: "bm-name" }),
    name,
    element("label", "", "Folder", { for: "bm-folder" }),
    picker,
    buttons
  );
  panel.appendChild(form);

  function render() {
    const filled = !!bookmark;
    setIcon(star, filled ? "star_fill1" : "star");
    star.classList.toggle("on", filled);
    star.setAttribute("aria-pressed", String(filled));
    star.setAttribute("aria-label", filled ? "Edit bookmark" : "Bookmark this page");
    star.dataset.tip = filled ? "Edit bookmark" : "Bookmark this page";
  }

  // Ask the worker what the browser holds for this page now.
  async function refresh() {
    const ask = ++asked;
    const resp = await send({ action: "getBookmark" });
    if (ask !== asked || !resp) return;
    bookmark = resp.bookmark || null;
    render();
  }

  async function save() {
    asked++; // an answer still on its way is older than this click
    const resp = await send({ action: "addBookmark" });
    if (!resp || !resp.ok) {
      toasts.show("Couldn’t bookmark this page.");
      return;
    }
    bookmark = resp.bookmark;
    render();
    const { id } = bookmark;
    toasts.show(`Bookmarked in ${resp.folder || "Bookmarks"}`, {
      action: { label: "Undo", run: () => drop(id) },
    });
  }

  async function drop(id) {
    const resp = await send({ action: "removeBookmark", id });
    if (!resp || !resp.ok) toasts.show("Couldn’t remove the bookmark.");
    await refresh();
  }

  async function edit(anchor) {
    const editing = bookmark;
    const resp = await send({ action: "bookmarkFolders" });
    if (bookmark !== editing) return;
    name.value = editing.title;
    folder.replaceChildren(
      ...((resp && resp.folders) || []).map(({ id, title, depth }) => {
        const option = element("option", "", " ".repeat(depth) + (title || "Untitled folder"), { value: id });
        if (id === editing.parentId) option.setAttribute("selected", "");
        return option;
      })
    );
    folder.value = editing.parentId;
    toasts.hide();
    popover.open(anchor, { align: "end" });
    name.focus();
    name.select();
    name.scrollLeft = 0; // a long name shows its start
  }

  // Done, Return and a press elsewhere keep the edits. Escape and Remove don't.
  async function keep() {
    const { id, title, parentId } = bookmark || {};
    if (!id) return;
    const next = { title: name.value.trim() || title, parentId: folder.value || parentId };
    if (next.title === title && next.parentId === parentId) return;
    const resp = await send({ action: "editBookmark", id, ...next });
    if (!resp || !resp.ok) toasts.show("Couldn’t save the bookmark.");
    await refresh();
  }

  let discard = false;
  const popover = createPopover({
    root,
    layer,
    panel,
    signal,
    closeOnBlur: false, // the folder list may take the window's focus
    onClose() {
      if (!discard) void keep();
      discard = false;
    },
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    popover.close({ focus: "page" });
  });
  remove.addEventListener("click", () => {
    discard = true;
    const { id } = bookmark || {};
    popover.close({ focus: "page" });
    if (id) void drop(id);
  });
  panel.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") discard = true;
      if (e.key !== "Tab") return;
      // Tab stays in the panel until it is dismissed.
      const stops = [name, folder, remove, done];
      const at = stops.indexOf(e.target);
      e.preventDefault();
      stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
    },
    { capture: true }
  );

  // `anchor`: the star, or the caret button where the bar has no room for it.
  function act(anchor) {
    if (popover.isOpen()) popover.close({ focus: "page" });
    else if (bookmark) void edit(anchor);
    else void save();
  }
  render();
  return { act, refresh, saved: () => !!bookmark };
}
