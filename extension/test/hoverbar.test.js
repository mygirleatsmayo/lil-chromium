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

test("the star saves at once, offers Undo for seven seconds, and waits while the pointer is on it", async () => {
  const bookmark = { id: "9", title: "Docs", parentId: "2" };
  let saved = null;
  const page = await mount({
    getBookmark: () => ({ bookmark: saved }),
    addBookmark: () => ((saved = bookmark), { ok: true, bookmark, folder: "Reading" }),
    removeBookmark: () => ((saved = null), { ok: true }),
  });
  const star = page.root.querySelector(".star");
  const toast = page.root.querySelector(".toast");
  const over = (type) => toast.dispatchEvent(new page.window.MouseEvent(type));
  page.click(star);
  await page.flush();
  assert.equal(star.getAttribute("aria-label"), "Edit bookmark");
  assert.match(toast.textContent, /Bookmarked in Reading/);

  await page.clock.advance(6000);
  over("mouseenter");
  await page.clock.advance(60_000);
  assert.equal(toast.classList.contains("show"), true);
  page.click(toast.querySelector("button"));
  await page.flush();
  assert.equal(sent(page, "removeBookmark")[0].id, "9");
  assert.equal(star.getAttribute("aria-label"), "Bookmark this page");
  assert.equal(toast.classList.contains("show"), false);
});

test("a filled star edits: Done saves the name, Escape keeps it as it was, Remove deletes", async () => {
  const page = await mount({
    getBookmark: { bookmark: { id: "9", title: "Docs", parentId: "2" } },
    bookmarkFolders: { folders: [{ id: "1", title: "Bar", depth: 0 }, { id: "2", title: "Other", depth: 0 }] },
    editBookmark: { ok: true },
    removeBookmark: { ok: true },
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

test("only a page in a lil asks for the hoverbar's files, and once", async () => {
  const outside = await mount({}, { ephemeral: false });
  assert.deepEqual(sent(outside, "loadHoverbar"), []);
  const inside = await mount();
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
