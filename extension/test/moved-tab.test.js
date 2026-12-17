// The production worker and the production overlay together: the page's
// hoverbar follows its tab into and out of lils without a reload (issue #53).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.js";
import { mountOverlay } from "./overlay-harness.js";
import { fixture } from "./fixture.js";

const IDLE = { hoverbars: 0, pageListeners: 0, workerListeners: 0, intervals: 0 };
const GROUP = { id: 7, title: "Work", color: "blue" };

// A normal window holding one other tab and `url`, with no page script.
async function pageInNormalWindow({ url = "https://move.example/", ...options } = {}) {
  const group = { ...GROUP };
  const env = await boot({ tabGroups: [group], ...options });
  await env.deliver(fixture("message-context"));
  await env.installed();
  const normal = await env.chrome.windows.create({ url: "https://keep.example/", type: "normal" });
  group.windowId = normal.id;
  const { id: tabId } = await env.chrome.tabs.create({ windowId: normal.id, url, active: true });
  const page = await mountOverlay({ url, clock: true, worker: { env, tabId } });
  await env.committed({ tabId, url, documentId: "page" });
  const tab = () => env.windows().flatMap((w) => w.tabs).find((t) => t.id === tabId);
  return {
    env,
    page,
    tab,
    isInLil: () => tab().windowId in env.registry(),
    async sendToLil(menuItem = "send-to-lil") {
      await env.clickMenu(menuItem, tab());
      await page.flush();
    },
    async promote(dest = "host-tab", extra = {}) {
      await env.message({ action: "promote", dest, ...extra }, { tab: tab() });
      await page.flush();
    },
  };
}

function actionsSince(page, start) {
  return page.chrome.messages.slice(start).map((m) => m.action);
}

function type(page, field, value) {
  field.value = value;
  field.dispatchEvent(new page.window.Event("input", { bubbles: true }));
}

function addTextarea(page) {
  const field = page.document.createElement("textarea");
  field.defaultValue = ""; // linkedom leaves it undefined
  page.document.body.appendChild(field);
  return field;
}

const formReports = (page) => page.chrome.messages.filter((m) => m.action === "formDirty").map((m) => m.dirty);

for (const [url, menuItem] of [
  ["https://move.example/", "send-to-lil"],
  ["http://localhost:5173/", "send-tab-to-lil"],
  ["file:///Users/me/index.html", "send-to-lil"],
]) {
  test(`${url} gets the hoverbar and its reports when ${menuItem} moves it`, async () => {
    const t = await pageInNormalWindow({ url });
    assert.deepEqual(t.page.footprint(), IDLE, "an ordinary page runs no script");

    await t.sendToLil(menuItem);
    assert.equal(t.isInLil(), true);
    await t.page.reveal();
    assert.equal(t.page.footprint().hoverbars, 1);
    assert.ok(actionsSince(t.page, 0).includes("interaction"));

    type(t.page, addTextarea(t.page), "draft");
    await t.page.clock.advance(500);
    assert.deepEqual(formReports(t.page), [true]);
  });
}

for (const [label, dest, extra] of [
  ["a tab", "host-tab"],
  ["a tab group", "group", { groupId: GROUP.id }],
]) {
  test(`promoting a lil to ${label} removes the hoverbar, its shortcuts and its reports`, async () => {
    const t = await pageInNormalWindow();
    await t.sendToLil();
    // Leave with the bar revealed and a suggestions query waiting.
    t.page.key(t.page.window, "l", { metaKey: true });
    await t.page.flush();
    type(t.page, t.page.addr, "git");

    await t.promote(dest, extra);
    assert.equal(t.isInLil(), false);
    assert.deepEqual(t.page.footprint(), IDLE);

    const before = t.page.chrome.messages.length;
    const shortcut = t.page.key(t.page.window, "o", { metaKey: true });
    t.page.document.dispatchEvent(new t.page.window.Event("pointerdown", { bubbles: true }));
    type(t.page, addTextarea(t.page), "draft");
    await t.page.clock.advance(60_000);
    assert.equal(shortcut.defaultPrevented, false, "the page owns Command+O again");
    assert.deepEqual(actionsSince(t.page, before), []);
  });
}

test("dragging a tab out after a worker restart leaves the ordinary page alone", async () => {
  const t = await pageInNormalWindow();
  const { id, windowId } = t.tab();
  await t.sendToLil();
  await t.page.reveal();
  assert.equal(t.page.footprint().hoverbars, 1);
  await t.env.restartWorker();
  await t.env.chrome.tabs.move(id, { windowId, index: -1 });
  await t.page.flush();
  assert.deepEqual(t.page.footprint(), IDLE);
});

test("a tab promoted into a new window loses the hoverbar", async () => {
  const t = await pageInNormalWindow();
  await t.sendToLil();
  t.env.chrome.tabs.move = async () => {
    throw new Error("tabs.move failed");
  };
  await t.promote();
  assert.equal(t.env.windows().find((w) => w.id === t.tab().windowId).type, "normal");
  assert.deepEqual(t.page.footprint(), IDLE);
});

test("lil to normal window to lil leaves one hoverbar and no duplicate listeners", async () => {
  const t = await pageInNormalWindow();
  await t.sendToLil();
  await t.page.reveal();
  const first = t.page.footprint();
  await t.promote();
  await t.sendToLil();
  await t.page.reveal();
  assert.deepEqual(t.page.footprint(), first);
  assert.equal(first.hoverbars, 1);
});

test("a failed promotion keeps the hoverbar on the lil", async () => {
  const t = await pageInNormalWindow({ rejectWindowCreate: (opts) => opts.type !== "popup" && "tabId" in opts });
  await t.sendToLil();
  const before = t.page.footprint();
  t.env.chrome.tabs.move = t.env.chrome.tabs.create = async () => {
    throw new Error("the browser refused");
  };
  await t.promote();
  assert.equal(t.isInLil(), true);
  assert.deepEqual(t.page.footprint(), before);
});

for (const markup of [
  '<div contenteditable="true">Unsent draft</div>',
  '<select><option selected>First</option><option>Second</option></select>',
]) {
  test(`adopting an already edited field guards against Lil Nap: ${markup}`, async () => {
    const t = await pageInNormalWindow();
    t.page.document.body.innerHTML = markup;
    const select = t.page.document.querySelector("select");
    if (select) {
      // linkedom does not retain defaultSelected when selection changes.
      select.options[0].defaultSelected = true;
      select.options[1].defaultSelected = false;
      select.options[1].selected = true;
    }
    await t.sendToLil();
    await t.page.clock.advance(500);
    assert.deepEqual(formReports(t.page), [true]);
  });
}

test("text typed before the tab enters a lil reaches the form guard, and a clean return clears it", async () => {
  const t = await pageInNormalWindow();
  const field = addTextarea(t.page);
  field.value = "draft";

  await t.sendToLil();
  await t.page.clock.advance(500);
  assert.deepEqual(formReports(t.page), [true]);

  await t.promote();
  field.value = "";
  await t.sendToLil();
  await t.page.clock.advance(500);
  assert.deepEqual(formReports(t.page), [true, false]);
});

test("only the newest answer counts when a tab moves again before the first arrives", async () => {
  const env = await boot();
  const held = [];
  let receive;
  const page = await mountOverlay({
    worker: {
      tabId: 1,
      env: {
        connectPage(_tabId, fn) {
          receive = fn;
          return (msg) =>
            msg.action === "isEphemeral" ? new Promise((answer) => held.push(answer)) : env.message(msg);
        },
      },
    },
  });
  receive({ action: "recheckEphemeral" });
  assert.equal(held.length, 2);
  held[1]({ ephemeral: false });
  held[0]({ ephemeral: true });
  await page.flush();
  assert.deepEqual(page.footprint(), IDLE);
});

test("a cached page revived by back/forward catches up on a move it missed", async () => {
  const t = await pageInNormalWindow();
  // In the back/forward cache, a page receives no messages.
  const execute = t.env.chrome.scripting.executeScript;
  t.env.chrome.scripting.executeScript = async () => [];
  await t.sendToLil();
  t.env.chrome.scripting.executeScript = execute;
  await t.page.reveal();
  assert.equal(t.page.footprint().hoverbars, 0);

  await t.env.committed({ tabId: t.tab().id, url: t.tab().url, documentId: "cached", transitionQualifiers: ["forward_back"] });
  await t.page.reveal();
  assert.equal(t.page.footprint().hoverbars, 1);
});

test("a lil page revived in an ordinary window after missing the move stands down", async () => {
  const t = await pageInNormalWindow();
  await t.sendToLil();
  await t.page.reveal();
  const receive = t.env.chrome.tabs.sendMessage;
  t.env.chrome.tabs.sendMessage = () => {};
  await t.promote();
  t.env.chrome.tabs.sendMessage = receive;
  assert.equal(t.page.footprint().hoverbars, 1);
  await t.env.committed({ tabId: t.tab().id, url: t.tab().url, transitionQualifiers: ["forward_back"] });
  assert.deepEqual(t.page.footprint(), IDLE);
});
