// The worker's side of the hoverbar's bookmark star (issue #48).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.js";

const PAGE = "https://page.example/post";

async function lilOn(url = PAGE) {
  const env = await boot();
  await env.deliver({ type: "open", url, left: 10, top: 10 });
  const win = env.windows()[0];
  const tab = { id: win.tabs[0].id, windowId: win.id, url, title: "A post" };
  const ask = (action, rest = {}) => env.message({ action, ...rest }, { tab });
  return { env, tab, ask, bookmarks: env.chrome.bookmarks };
}

test("the star saves into Other Bookmarks first, then into the folder changed last", async () => {
  const { ask, bookmarks } = await lilOn();
  const first = await ask("addBookmark");
  assert.equal(first.bookmark.parentId, "2");
  assert.equal(first.bookmark.title, "A post");
  await ask("removeBookmark", { id: first.bookmark.id });
  assert.equal((await ask("getBookmark")).bookmark, null, "Remove removes it");

  const reading = await bookmarks.create({ parentId: "1", title: "Reading" });
  await bookmarks.create({ parentId: reading.id, title: "Elsewhere", url: "https://elsewhere.example/" });
  assert.equal((await ask("addBookmark")).bookmark.parentId, reading.id);
});

test("editing renames and moves the page's bookmark", async () => {
  const { ask } = await lilOn();
  const { bookmark } = await ask("addBookmark");
  assert.deepEqual((await ask("bookmarkFolders")).folders.map((f) => f.title), ["Bookmarks Bar", "Other Bookmarks"]);
  assert.equal((await ask("editBookmark", { id: bookmark.id, title: "Renamed", parentId: "1" })).ok, true);
  const now = (await ask("getBookmark")).bookmark;
  assert.deepEqual([now.title, now.parentId], ["Renamed", "1"]);
});

test("a page cannot change the bookmark of another site, or a folder", async () => {
  const { ask, bookmarks } = await lilOn();
  const other = await bookmarks.create({ title: "Bank", url: "https://bank.example/" });
  for (const id of [other.id, "1"]) {
    assert.equal((await ask("removeBookmark", { id })).ok, false);
    assert.equal((await ask("editBookmark", { id, title: "x", parentId: "1" })).ok, false);
  }
  assert.equal((await bookmarks.get(other.id))[0].title, "Bank");
});

test("open hoverbars hear of changes made elsewhere, once per burst", async () => {
  const { env, tab, bookmarks } = await lilOn();
  const heard = [];
  env.connectPage(tab.id, (msg) => heard.push(msg.action));
  for (let i = 0; i < 20; i++) await bookmarks.create({ title: "t", url: PAGE });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(heard.filter((action) => action === "bookmarksChanged"), ["bookmarksChanged"]);
});
