// The address field: the page's address at rest, an input with suggestions
// (an omnibox) while it is edited.

function createAddress({ root, field, display, input, list, icons, send, searchEngine, onEdit, onDone, onCancel }) {
  const DEBOUNCE_MS = 120;
  let suggestions = []; // [{type: "history"|"search", url?, title, detail?, query?}]
  let chosen = -1;
  let debounce = null;
  let asked = 0;
  let shown = ""; // the address the display holds

  const editing = () => !input.classList.contains("hidden");

  function render() {
    const { href } = location;
    if (editing() || href === shown) return;
    shown = href;
    const parts = addressParts(href).filter(([, text]) => text);
    display.replaceChildren(...parts.map(([role, text]) => element("span", role, text)));
    display.setAttribute("aria-label", "Address: " + parts.map(([, text]) => text).join(""));
  }

  function edit() {
    onEdit();
    display.classList.add("hidden");
    input.classList.remove("hidden");
    input.value = location.href;
    input.focus();
    input.select();
    input.scrollLeft = 0; // a long address shows its start
  }

  function stop() {
    if (!editing()) return;
    input.classList.add("hidden"); // before the blur it may cause, which then does nothing
    display.classList.remove("hidden");
    input.blur();
    close();
    shown = "";
    render();
    onDone();
  }

  // --- Suggestions ---------------------------------------------------------

  // Closing, by any path, drops any reply still pending and any query still
  // waiting out the debounce.
  function close() {
    clearTimeout(debounce);
    asked++;
    suggestions = [];
    choose(-1);
    list.classList.remove("open");
    list.textContent = "";
    input.setAttribute("aria-expanded", "false");
  }

  function choose(index) {
    chosen = index;
    [...list.children].forEach((row, i) => {
      row.classList.toggle("sel", i === index);
      row.setAttribute("aria-selected", String(i === index));
    });
    if (index < 0) input.removeAttribute("aria-activedescendant");
    else input.setAttribute("aria-activedescendant", list.children[index].id);
  }

  function suggestionRow(suggestion, i) {
    const row = element("div", "orow", "", { role: "option", id: "option-" + i });
    if (suggestion.type === "search") {
      row.append(icon("search"), element("span", "title", suggestion.title));
    } else {
      const slot = siteIconSlot();
      icons.fill(slot, suggestion.url);
      row.append(slot, element("span", "title", suggestion.title));
      if (suggestion.detail) row.append(element("span", "detail", suggestion.detail));
    }
    row.addEventListener("mousemove", () => {
      if (chosen !== i) choose(i);
    });
    return row;
  }

  function show() {
    list.replaceChildren(...suggestions.map(suggestionRow));
    choose(-1);
    // As wide as the field, or as the lil where the field is short.
    const edge = 8;
    const at = field.getBoundingClientRect();
    const short = at.width < 340;
    list.style.left = (short ? edge : at.left) + "px";
    list.style.width = (short ? window.innerWidth - 2 * edge : at.width) + "px";
    list.classList.add("open");
    input.setAttribute("aria-expanded", "true");
  }

  // Trimmed as the service worker trims typed text (`trimWhitespace`), in
  // linear time: a `\p{White_Space}+$` regex is quadratic on a long run.
  function typedQuery() {
    const text = input.value;
    const space = /\p{White_Space}/u;
    let start = 0;
    let end = text.length;
    while (start < end && space.test(text[start])) start++;
    while (end > start && space.test(text[end - 1])) end--;
    return text.slice(start, end);
  }

  async function query() {
    const q = typedQuery();
    if (!q) return close();
    const ask = ++asked; // supersedes any reply still pending
    const resp = await send({ action: "omnibox", query: q });
    if (ask !== asked || root.activeElement !== input) return;
    const found = ((resp && resp.suggestions) || []).map(({ url, title, host }) => {
      if (title) return { type: "history", url, title, detail: host };
      // Untitled: name the page by its address, so two of one site differ.
      const { strong, muted } = Object.fromEntries(addressParts(url));
      return { type: "history", url, title: strong, detail: muted };
    });
    suggestions = [...found, { type: "search", title: `Search ${searchEngine()} for “${q}”`, query: q }];
    show();
  }

  function go(index) {
    const suggestion = suggestions[index];
    const typed = input.value;
    stop();
    // With no suggestion the worker resolves the text by URL intent.
    if (!suggestion) send({ action: "navigate", input: typed });
    else if (suggestion.type === "search") send({ action: "navigate", search: suggestion.query });
    else send({ action: "navigate", url: suggestion.url, input: suggestion.url });
  }

  // --- Events --------------------------------------------------------------

  display.addEventListener("click", edit);
  display.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    edit();
  });

  list.addEventListener("mousedown", (e) => e.preventDefault()); // the input keeps its focus
  list.addEventListener("click", (e) => {
    const index = [...list.children].findIndex((row) => row.contains(e.target));
    if (index >= 0) go(index);
  });

  input.addEventListener("input", () => {
    clearTimeout(debounce);
    // Only a relay query waits out the debounce. An emptied field closes
    // suggestions now, so no reply still pending can reopen them.
    if (typedQuery()) debounce = setTimeout(query, DEBOUNCE_MS);
    else close();
  });
  input.addEventListener("blur", stop);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // Return and the arrows belong to the input method
    const count = suggestions.length;
    if (e.key === "ArrowDown" && count) choose((chosen + 1) % count);
    else if (e.key === "ArrowUp" && count) choose(chosen <= 0 ? count - 1 : chosen - 1);
    else if (e.key === "Enter") go(chosen);
    else if (e.key === "Escape") {
      // Escape closes the suggestions first, the field next.
      e.stopPropagation();
      if (count) close();
      else {
        stop();
        onCancel();
      }
    } else return;
    e.preventDefault();
    if (chosen >= 0 && list.children[chosen]) list.children[chosen].scrollIntoView({ block: "nearest" });
  });

  return { render, edit, editing, stop };
}

// The compact address as [class, text] parts: "strong" names the page, "muted"
// is the rest.
function addressParts(href) {
  let url;
  try {
    url = new URL(href);
  } catch (_) {
    return [["strong", href]];
  }
  if (url.protocol === "file:") return fileParts(url.pathname);
  const rest = url.pathname + url.search + url.hash;
  return [
    ["strong", url.host || url.protocol],
    ["muted", rest === "/" ? "" : rest],
  ];
}

// A file has no host, so its name is strong and its folder leads, muted. The
// folder comes first so a long one truncates with an ellipsis while the file
// name stays visible. A folder URL shows whole, strong.
function fileParts(pathname) {
  let readable = pathname;
  try {
    readable = decodeURIComponent(pathname);
  } catch (_) {
    /* malformed escape: show it encoded */
  }
  if (readable.endsWith("/")) return [["strong", readable]];
  const cut = readable.lastIndexOf("/") + 1;
  return [
    ["muted", readable.slice(0, cut)],
    ["strong", readable.slice(cut)],
  ];
}
