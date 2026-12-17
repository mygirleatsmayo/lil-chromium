// The hoverbar's menus, toasts and bookmark star, through the production
// content scripts. How they look is checked by eye, not here.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { boot } from "./harness.js";
import { mountOverlay } from "./overlay-harness.js";

const BACK = {
  rows: [
    { url: "https://two.example/", title: "Two", steps: 1 },
    { url: "https://one.example/a", steps: 2 },
    { url: "https://zero.example/", title: "Zero", carried: 0 },
  ],
  more: false,
};
const mount = (replies = {}, options = {}) =>
  mountOverlay({ clock: true, replies: { historyReport: { back: BACK }, ...replies }, ...options });
const labels = (page) => page.rows().map((row) => row.querySelector(".name").textContent);
const sent = (page, action) => page.chrome.messages.filter((m) => m.action === action).map((m) => ({ ...m }));
const focused = (page) => page.root.activeElement?.querySelector(".name")?.textContent;

test("a click on Back goes back one; holding, dragging down or right-clicking lists the entries", async () => {
  const page = await mount();
  const back = page.root.querySelector(".back");
  page.click(back);
  assert.deepEqual(page.traversals, [-1]);
  assert.deepEqual(page.rows(), []);

  const openers = {
    async hold() {
      page.press(back);
      await page.clock.advance(499);
      assert.deepEqual(page.rows(), [], "not before half a second");
      await page.clock.advance(1);
    },
    drag() {
      page.press(back, { clientY: 20 });
      page.document.dispatchEvent(new page.window.MouseEvent("mousemove", { bubbles: true, clientY: 30 }));
    },
    rightClick: () => back.dispatchEvent(new page.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  };
  for (const [name, open] of Object.entries(openers)) {
    await open();
    assert.deepEqual(labels(page), ["Two", "one.example/a", "Zero"], name);
    assert.equal(back.getAttribute("aria-expanded"), "true");
    page.release(back); // let go where it began: the menu stays
    assert.equal(page.rows().length, 3);
    page.press(page.document.body); // a press outside dismisses it
    assert.deepEqual(page.rows(), []);
  }
  assert.deepEqual(page.traversals, [-1], "opening the list goes nowhere");
});

test("letting go over an entry jumps to it, and ⌘ opens it in a new lil", async () => {
  const page = await mount();
  const back = page.root.querySelector(".back");
  const choose = async (index, init) => {
    page.press(back);
    await page.clock.advance(500);
    page.release(page.rows()[index], init);
    assert.deepEqual(page.rows(), []);
  };
  await choose(1);
  assert.deepEqual(page.traversals, [-2]);
  await choose(2);
  assert.equal(sent(page, "backToCarried")[0].carried, 0, "a page from before a nap");
  await choose(0, { metaKey: true });
  assert.equal(sent(page, "openInNewLil")[0].url, "https://two.example/");
  assert.deepEqual(page.traversals, [-2], "the lil itself stays");
});

test("with nowhere to go Back is disabled and opens no menu", async () => {
  const page = await mount({ historyReport: { back: { rows: [], more: false } } });
  const back = page.root.querySelector(".back");
  assert.equal(back.getAttribute("aria-disabled"), "true");
  page.click(back);
  page.press(back);
  await page.clock.advance(500);
  assert.deepEqual(page.traversals, []);
  assert.deepEqual(page.rows(), []);
});

test("the keyboard opens a menu on its first item, moves through it, and Escape returns to the button", async () => {
  const page = await mount();
  const caret = page.root.querySelector(".caret");
  caret.focus();
  page.key(caret, "ArrowDown");
  await page.flush();
  const all = labels(page);
  assert.equal(focused(page), all[0]);
  const press = (key) => page.key(page.root.activeElement, key);
  press("ArrowUp");
  assert.equal(focused(page), "Close Lil", "up from the first wraps to the last");
  press("ArrowDown");
  assert.equal(focused(page), all[0]);
  press("End");
  assert.equal(focused(page), "Close Lil");
  press("Home");
  assert.equal(focused(page), all[0]);
  press("c");
  assert.equal(focused(page), "Copy URL");
  press("l");
  assert.equal(focused(page), "Close Lil", "typed letters join up");
  press("Escape");
  assert.deepEqual(page.rows(), []);
  assert.equal(page.root.activeElement === caret, true);
  assert.equal(caret.getAttribute("aria-expanded"), "false");
});

test("Copy URL in the menu copies the address and says so", async () => {
  const page = await mount();
  page.click(page.root.querySelector(".caret"));
  await page.flush();
  page.click(page.rows().find((row) => /Copy URL/.test(row.textContent)));
  await page.flush();
  assert.deepEqual(page.clipboard.writes, ["https://example.com/docs"]);
  assert.equal(page.root.querySelector(".toast.show [role=status]").textContent, "URL copied");
});

test("a toast with an action stays for seven seconds, and waits while the pointer is on it", async () => {
  const page = await mount();
  for (const receive of page.chrome.runtimeListeners) receive({ action: "incognitoHint", reason: "incognito-disabled" });
  await page.flush();
  const toast = page.root.querySelector(".toast");
  assert.match(toast.textContent, /Allow in Incognito/);
  assert.equal(toast.querySelector("button").textContent, "Allow Access");
  const over = (type) => toast.dispatchEvent(new page.window.MouseEvent(type));
  await page.clock.advance(6000);
  over("mouseenter");
  await page.clock.advance(60_000);
  assert.equal(toast.classList.contains("show"), true);
  over("mouseleave");
  await page.clock.advance(7000);
  assert.equal(toast.classList.contains("show"), false);
});

// A browser that keeps at most one bookmark, for this page.
function bookmarkable(saved = null) {
  return {
    getBookmark: () => ({ bookmark: saved && { ...saved } }),
    addBookmark: () => ((saved = { id: "9", title: "Docs", parentId: "2" }), { ok: true, bookmark: { ...saved } }),
    removeBookmark: () => ((saved = null), { ok: true }),
    bookmarkFolders: { folders: [{ id: "1", title: "Bar", depth: 0 }, { id: "2", title: "Other", depth: 0 }] },
    editBookmark: { ok: true },
  };
}

test("the star saves at once and asks for the name and folder (#65)", async () => {
  const page = await mount(bookmarkable());
  const star = page.root.querySelector(".star");
  const panel = page.root.querySelector(".bookmark");
  page.click(star);
  page.click(star); // a double click saves once
  await page.flush();
  assert.equal(sent(page, "addBookmark").length, 1);
  assert.equal(star.getAttribute("aria-label"), "Edit bookmark");
  assert.equal(panel.classList.contains("open"), true);
  assert.equal(panel.querySelector("h2").textContent, "Bookmark Added");

  const folder = panel.querySelector("select");
  assert.equal(folder.value, "2");
  const [bar, other] = folder.querySelectorAll("option");
  other.removeAttribute("selected");
  bar.setAttribute("selected", "");
  panel.querySelector("form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
  await page.flush();
  assert.deepEqual(sent(page, "editBookmark"), [{ action: "editBookmark", id: "9", title: "Docs", parentId: "1" }]);
});

test("⌘D saves a page once, then edits it, and leaves a page that uses ⌘D alone (#65)", async () => {
  const page = await mount(bookmarkable(), { reveal: false });
  const heading = () => page.root.querySelector(".bookmark.open h2")?.textContent;
  const press = async () => {
    const event = page.key(page.window, "d", { metaKey: true });
    await page.flush();
    return event;
  };
  assert.equal((await press()).defaultPrevented, true);
  assert.equal(heading(), "Bookmark Added");
  await press();
  assert.equal(heading(), undefined, "pressed again, it closes the panel");
  await press();
  assert.equal(heading(), "Edit Bookmark");
  await press();
  assert.equal(sent(page, "addBookmark").length, 1);

  page.document.addEventListener("keydown", (e) => e.preventDefault());
  page.key(page.document.body, "d", { metaKey: true });
  await page.flush();
  assert.equal(heading(), undefined);
});

test("a filled star edits: Done saves the name, Escape keeps it as it was, Remove deletes", async () => {
  const page = await mount({
    ...bookmarkable({ id: "9", title: "Docs", parentId: "2" }),
    removeBookmark: { ok: true }, // and the page stays saved, for the next step
  });
  const panel = page.root.querySelector(".bookmark");
  const open = async () => {
    page.click(page.root.querySelector(".star"));
    await page.flush();
    assert.equal(panel.classList.contains("open"), true);
    const name = panel.querySelector("input");
    assert.equal(name.value, "Docs");
    name.value = "Renamed";
    return name;
  };
  page.key(await open(), "Escape");
  await page.flush();
  assert.deepEqual(sent(page, "editBookmark"), []);

  await open();
  panel.querySelector("form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
  await page.flush();
  assert.deepEqual(sent(page, "editBookmark"), [{ action: "editBookmark", id: "9", title: "Renamed", parentId: "2" }]);

  await open();
  page.click(panel.querySelector(".quiet"));
  await page.flush();
  assert.equal(sent(page, "removeBookmark").length, 1);
  assert.equal(sent(page, "editBookmark").length, 1, "Remove saves nothing first");
});

for (const action of ["editBookmark", "removeBookmark"]) {
  test(`${action} targets the bookmark the panel opened with after a refresh`, async () => {
    let bookmark = { id: "9", title: "Docs", parentId: "2" };
    const page = await mount({ ...bookmarkable(), getBookmark: () => ({ bookmark }) });
    page.click(page.root.querySelector(".star"));
    await page.flush();
    const panel = page.root.querySelector(".bookmark.open");
    panel.querySelector("input").value = "Renamed";

    bookmark = { id: "10", title: "Another copy", parentId: "1" };
    for (const receive of page.chrome.runtimeListeners) receive({ action: "bookmarksChanged" });
    await page.flush();
    if (action === "editBookmark") {
      panel.querySelector("form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    } else {
      page.click(panel.querySelector(".quiet"));
    }
    await page.flush();
    assert.deepEqual(sent(page, action).map((message) => message.id), ["9"]);
  });
}

test("only a page in a lil asks for the hoverbar's files, and once", async () => {
  const outside = await mount({}, { ephemeral: false });
  assert.deepEqual(sent(outside, "loadHoverbar"), []);
  const inside = await mount({}, { reveal: false });
  assert.deepEqual(sent(inside, "loadHoverbar"), []);
  await inside.reveal();
  await inside.reveal();
  assert.equal(sent(inside, "loadHoverbar").length, 1);
});

test("the worker puts every hoverbar file in the page that asks, and only there", async () => {
  const env = await boot();
  const { tabs: [tab] } = await env.chrome.windows.create({ url: "https://example.com/", type: "popup" });
  await env.message({ action: "loadHoverbar" }, { tab, documentId: "asker" });
  const { files, target } = env.journal().findLast((e) => e.files);
  assert.deepEqual([...files].sort(), fs.readdirSync(new URL("../hoverbar/", import.meta.url)).map((name) => "hoverbar/" + name));
  assert.deepEqual([...target.documentIds], ["asker"]);
});

test("⌘O promotes without building the bar", async () => {
  const page = await mount({}, { reveal: false });
  assert.equal(page.key(page.window, "o", { metaKey: true }).defaultPrevented, true);
  assert.equal(sent(page, "promote")[0].dest, "primary");
  assert.equal(page.host, null);
});

test("every glyph is the bundled Material Symbol", () => {
  const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
  const folder = new URL("../assets/material-symbols/", import.meta.url);
  const iconPath = vm.runInNewContext(read("../hoverbar/icons.js") + "; iconPath");
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".svg"))) {
    const [, path] = /\bd="([^"]+)"/.exec(read("../assets/material-symbols/" + file));
    assert.equal(iconPath(file.replace(".svg", "")), path, file);
  }
});
