// The bookmark star and its panel (issues #48, #65). As in Chromium, a page is
// saved at once and the panel then offers its name and folder; on a saved page
// the same press only opens the panel.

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
  const heading = element("h2", "", "", { id: "bm-title" });
  form.append(
    heading,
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
  }

  async function drop(id) {
    const resp = await send({ action: "removeBookmark", id });
    if (!resp || !resp.ok) toasts.show("Couldn’t remove the bookmark.");
    await refresh();
  }

  // A refresh can point the star at a different bookmark for the same URL.
  let editing = null;
  async function edit(anchor, title) {
    const selected = bookmark;
    const resp = await send({ action: "bookmarkFolders" });
    if (bookmark?.id !== selected.id) return;
    editing = selected;
    heading.textContent = title;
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
    const { id, title, parentId } = editing || {};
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
      editing = null;
      discard = false;
    },
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    popover.close({ focus: "page" });
  });
  remove.addEventListener("click", () => {
    discard = true;
    const { id } = editing || {};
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

  // `anchor`: what the panel hangs from.
  let busy = false; // a second press must not save the page twice
  async function act(anchor) {
    if (busy) return;
    if (popover.isOpen()) return popover.close({ focus: "page" });
    busy = true;
    await refresh(); // a bar built for this press has not heard yet
    const added = !bookmark;
    if (added) await save();
    if (bookmark) await edit(anchor, added ? "Bookmark Added" : "Edit Bookmark");
    busy = false;
  }
  render();
  return { act, refresh, saved: () => !!bookmark };
}
