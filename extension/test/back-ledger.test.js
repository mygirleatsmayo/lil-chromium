// The Back menu's ledger (back-ledger.js), driven as the browser drives it:
// commits from webNavigation, then the page's own report. `Tab` keeps the true
// session history beside it, so every check compares the menu with the truth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.js";

const LIL = "https://start.example/";

async function openTab({ incognito = false } = {}) {
  const env = await boot();
  await env.deliver({ type: "open", url: LIL, left: 10, top: 10, incognito });
  const win = env.windows()[0];
  const tabId = win.tabs[0].id;
  const entries = []; // [{key, url, title}]
  let index = -1;
  let nextKey = 0;
  let documentId = 0;
  let back = null;

  async function commit(url, init = {}) {
    documentId++;
    await env.setTabState(tabId, { url });
    await env.committed({ tabId, url, documentId: String(documentId), transitionType: "link", ...init });
  }
  async function report() {
    const { origin } = new URL(entries[index].url);
    const same = (i) => entries[i] && new URL(entries[i].url).origin === origin;
    let from = index;
    let to = index;
    while (same(from - 1)) from--;
    while (same(to + 1)) to++;
    const run = entries.slice(from, to + 1).map(({ key, url }) => ({ key, url }));
    const { title } = entries[index];
    ({ back } = await env.message(
      { action: "historyReport", title, entries: run, index: index - from, length: entries.length },
      { tab: { id: tabId, windowId: win.id }, documentId: String(documentId) }
    ));
  }
  const add = (url) => {
    entries.splice(++index, Infinity, { key: "k" + nextKey++, url, title: "Title of " + url });
    if (entries.length > 50) entries.shift(), index--;
  };
  const tab = {
    env,
    tabId,
    win,
    get back() {
      return back;
    },
    async visit(url) {
      add(url);
      await commit(url);
      await report();
    },
    async replace(url) {
      entries[index] = { key: "k" + nextKey++, url, title: "Title of " + url };
      await commit(url, { transitionQualifiers: ["client_redirect"] });
      await report();
    },
    // A scripted location change looks like location.replace() but adds an entry.
    async scriptedVisit(url) {
      add(url);
      await commit(url, { transitionQualifiers: ["client_redirect"] });
      await report();
    },
    async pushState(url) {
      add(url);
      await report();
    },
    async replaceState(url) {
      entries[index].url = url;
      await report();
    },
    async go(delta) {
      index += delta;
      await commit(entries[index].url, { transitionQualifiers: ["forward_back"] });
      await report();
    },
    async reload() {
      await commit(entries[index].url, { transitionType: "reload" });
      await report();
    },
    // Never commits and the error page cannot report.
    failedLoad: (url) => add(url),
    check() {
      const truth = entries.slice(0, index).reverse().slice(0, 12);
      assert.deepEqual(
        back.rows.map(({ url, title, steps }) => ({ url, title, steps })),
        truth.map(({ url, title }, i) => ({ url, title, steps: i + 1 }))
      );
      assert.equal(back.more, false);
    },
  };
  await tab.visit(LIL);
  return tab;
}

test("the Back menu lists earlier pages nearest first, with titles and jumps", async () => {
  const tab = await openTab();
  assert.deepEqual(tab.back, { rows: [], more: false });
  await tab.visit("https://one.example/a");
  await tab.visit("https://two.example/b");
  tab.check();
  assert.equal(tab.back.rows[0].title, "Title of https://one.example/a");
});

test("redirects, replaceState and reload leave no extra row; pushState and scripted visits do", async () => {
  const tab = await openTab();
  await tab.visit("https://app.example/1");
  for (const step of [
    () => tab.replace("https://app.example/login"),
    () => tab.replace("https://other.example/"),
    () => tab.pushState("https://other.example/2"),
    () => tab.replaceState("https://other.example/2?tab=x"),
    () => tab.reload(),
    () => tab.scriptedVisit("https://third.example/"),
    () => tab.visit("https://third.example/"), // the same address twice is two entries
  ]) {
    await step();
    tab.check();
  }
});

test("going back and forward moves the menu's place, and a new page drops what was ahead", async () => {
  const tab = await openTab();
  for (const n of [1, 2, 3, 4]) await tab.visit(`https://s${n}.example/`);
  for (const delta of [-3, 2, -1, 1]) {
    await tab.go(delta);
    tab.check();
  }
  await tab.visit("https://new.example/");
  tab.check();
});

test("a page that was missed drops rows rather than list wrong jumps", async () => {
  const tab = await openTab();
  await tab.visit("https://one.example/");
  tab.failedLoad("https://down.example/");
  await tab.visit("https://two.example/");
  assert.deepEqual(tab.back.rows, []);
  assert.equal(tab.back.more, true, "Back still works and says that pages are missing");
  // What follows is known again.
  await tab.visit("https://three.example/");
  assert.equal(tab.back.rows[0].url, "https://two.example/");
  assert.equal(tab.back.rows[0].steps, 1);
});

test("going back from a failed load keeps the rows, there and after jumping about", async () => {
  const tab = await openTab();
  await tab.visit("https://one.example/");
  await tab.visit("https://two.example/");
  tab.failedLoad("https://down.example/");
  for (const delta of [-1, -2, 2]) {
    await tab.go(delta);
    tab.check();
  }
});

test("a long history lists the nearest 12 and stays right past the browser's 50-entry limit", async () => {
  const tab = await openTab();
  for (let n = 0; n < 54; n++) await tab.visit(`https://p${n}.example/`);
  tab.check();
  assert.equal(tab.back.rows.length, 12);
});

test("a nap hands the earlier pages to the tab that wakes", async () => {
  const tab = await openTab();
  const { env } = tab;
  await tab.visit("https://one.example/");
  await tab.visit("https://two.example/");
  await env.setTabState(tab.tabId, { title: "Two", status: "complete" });
  await env.message({ action: "sleepThisLil" }, { tab: { id: tab.tabId, windowId: tab.win.id, url: "https://two.example/" } });
  const nap = env.windows()[0].tabs[0];
  assert.match(nap.url, /sleep\.html/);
  void env.messageLater({ action: "wakeLil" }, { tab: { ...nap, windowId: tab.win.id } });
  await env.flush(30);

  const woken = env.windows()[0].tabs.find((t) => t.id !== nap.id);
  assert.ok(woken, "waking opens a fresh tab");
  await env.committed({ tabId: woken.id, url: "https://two.example/", documentId: "w", transitionType: "auto_toplevel" });
  const sender = { tab: { id: woken.id, windowId: tab.win.id }, documentId: "w" };
  const { back } = await env.message(
    { action: "historyReport", title: "Two", entries: [{ key: "w0", url: "https://two.example/" }], index: 0, length: 1 },
    sender
  );
  assert.deepEqual(back.rows.map((row) => [row.url, row.carried]), [["https://one.example/", 0], [LIL, 1]]);

  await env.message({ action: "backToCarried", carried: 0 }, sender);
  assert.equal(env.windows()[0].tabs.find((t) => t.id === woken.id).url, "https://one.example/");
});

test("an incognito lil's back history never reaches the disk", async () => {
  const tab = await openTab({ incognito: true });
  await tab.visit("https://secret.example/");
  tab.check();
  assert.match(JSON.stringify(tab.env.session()), /secret\.example/);
  assert.doesNotMatch(JSON.stringify((await tab.env.chrome.storage.local.get(null)) || {}), /secret\.example/);
});

test("a ledger goes with its tab", async () => {
  const tab = await openTab();
  await tab.env.closeTab(tab.tabId);
  assert.deepEqual(Object.keys(tab.env.session()), []);
});

test("⌘-click on an entry opens a new lil, and stays incognito in an incognito one", async () => {
  for (const incognito of [false, true]) {
    const tab = await openTab({ incognito });
    await tab.env.message(
      { action: "openInNewLil", url: "https://one.example/" },
      { tab: { id: tab.tabId, windowId: tab.win.id, url: LIL, incognito } }
    );
    const opened = tab.env.windows().find((w) => w.id !== tab.win.id);
    assert.equal(opened.tabs[0].url, "https://one.example/");
    assert.equal(opened.incognito, incognito);
  }
});
