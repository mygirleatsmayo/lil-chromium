/**
 * Opening and closing lils without moving any other window (ADR-0006).
 * The fake host plays its side: see hostReceives in chrome.js.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { boot } from "./harness.js";
import { fixture } from "./fixture.js";

const BROWSER_PID = 700;

async function bootInBackground(options) {
  const env = await boot(options);
  await env.deliver({ ...fixture("message-context"), browserPid: BROWSER_PID });
  await env.blurBrowser();
  return env;
}

const lilAt = (env, url) => env.windows().find((win) => win.type === "popup" && win.tabs[0].url === url);
const sender = (win) => ({ tab: { id: win.tabs[0].id, windowId: win.id, url: win.tabs[0].url } });
const requests = (env, type) => env.outgoing().filter((msg) => msg.type === type);
const focusCalls = (env, windowId) =>
  env.journal().filter((e) => e.op === "windows.update" && e.windowId === windowId && e.update.focused === true).length;
const priorContext = (env, win) => JSON.parse(JSON.stringify(env.registry()[String(win.id)].priorContext));

// Which window, if any, held focus at the moment each window was removed.
function watchRemovals(env) {
  const focusedAtRemoval = new Map();
  const remove = env.chrome.windows.remove;
  env.chrome.windows.remove = (id) => {
    focusedAtRemoval.set(id, env.windows().find((win) => win.focused)?.id ?? null);
    return remove(id);
  };
  return focusedAtRemoval;
}

test("a lil opened from another app stays unfocused until the host has prepared macOS", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));

  const lil = lilAt(env, "https://example.com/from-mail");
  const created = env.journal().find((e) => e.op === "windows.create" && e.windowId === lil.id);
  assert.equal(created.create.focused, false);
  assert.deepEqual(requests(env, "front-lil"), [{ ...fixture("message-front-lil"), id: `lil-${lil.id}` }]);
  assert.equal(focusCalls(env, lil.id), 1);
  assert.equal(lil.focused, true);
});

test("a lil on another display than the browser's top window takes focus there and comes back", async () => {
  const { via } = fixture("message-focus-lil");
  const env = await bootInBackground({ via });
  await env.deliver(fixture("message-open-prior-context"));

  const lil = lilAt(env, "https://example.com/from-mail");
  const home = fixture("message-front-lil").bounds;
  const updates = env.journal().filter((e) => e.op === "windows.update" && e.windowId === lil.id);
  assert.deepEqual(updates.map((e) => e.update), [via, { focused: true }, home]);
  assert.equal(lil.focused, true);
  assert.deepEqual(env.registry()[String(lil.id)].bounds, home);
  assert.deepEqual(priorContext(env, lil), fixture("message-open-prior-context").priorContext);
});

test("a lil stays on the other display until its window is active, not just reported focused", async () => {
  const { via } = fixture("message-focus-lil");
  const env = await bootInBackground({ via, clock: true });
  let active = false;
  const { get } = env.chrome.windows;
  env.chrome.windows.get = async (id) => ({ ...(await get(id)), focused: active });
  const at = () => {
    const { left, top } = lilAt(env, "https://example.com/from-mail");
    return { left, top };
  };

  const opening = env.deliver(fixture("message-open-prior-context"));
  await env.flush();
  await env.clock.advance(40);
  assert.deepEqual(at(), via);

  active = true;
  await env.clock.advance(4);
  await opening;
  const { left, top } = fixture("message-front-lil").bounds;
  assert.deepEqual(at(), { left, top });
});

test("a lil that never becomes active on the other display still comes back", async () => {
  const env = await bootInBackground({ via: fixture("message-focus-lil").via, clock: true });
  const { get } = env.chrome.windows;
  env.chrome.windows.get = async (id) => ({ ...(await get(id)), focused: false });
  const opening = env.deliver(fixture("message-open-prior-context"));
  await env.flush();
  for (let waited = 0; waited <= 300; waited += 4) await env.clock.advance(4);
  await opening;

  const lil = lilAt(env, "https://example.com/from-mail");
  const { left, top } = fixture("message-front-lil").bounds;
  assert.deepEqual({ left: lil.left, top: lil.top }, { left, top });
});

test("a host that never answers delays the lil's focus, never drops it", async () => {
  const env = await bootInBackground({ silentHost: true, clock: true });
  const opening = env.deliver(fixture("message-open-prior-context"));
  await env.flush();
  const lil = lilAt(env, "https://example.com/from-mail");
  assert.equal(lil.focused, false);

  await env.clock.advance(400);
  await opening;
  assert.equal(lilAt(env, lil.tabs[0].url).focused, true);
});

test("a lil that is reported focused but is not active is raised by the host", async () => {
  const env = await bootInBackground({ clock: true });
  const { get } = env.chrome.windows;
  env.chrome.windows.get = async (id) => ({ ...(await get(id)), focused: false });
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");
  assert.equal(requests(env, "front-lil").length, 1);

  await env.clock.advance(100);
  assert.equal(requests(env, "front-lil").length, 2);
  assert.deepEqual(requests(env, "front-lil")[1], { ...fixture("message-front-lil"), id: `lil-${lil.id}`, raise: true });
  assert.equal(focusCalls(env, lil.id), 2);
});

test("a lil opened from a focused browser window asks the host for nothing", async () => {
  const env = await boot();
  await env.deliver(fixture("message-context"));
  await env.chrome.windows.create({ url: "https://normal.example/", type: "normal" });
  await env.deliver(fixture("message-open-legacy"));

  assert.equal(lilAt(env, "https://example.com/docs").focused, true);
  assert.equal(requests(env, "front-lil").length, 0);
});

test("Close lil hands focus back before the window goes", async () => {
  const env = await bootInBackground();
  await env.chrome.windows.create({ url: "https://sibling.example/", type: "normal", focused: false });
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");
  const focusedAtRemoval = watchRemovals(env);

  await env.message({ action: "closeWindow" }, sender(lil));

  assert.equal(focusedAtRemoval.get(lil.id), null, "the lil no longer held focus, and no sibling did");
  assert.deepEqual(requests(env, "restore-focus"), [fixture("message-restore-focus")]);
});

test("a lil handed to another browser closes only once that browser is in front", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");
  const focusedAtRemoval = watchRemovals(env);

  await env.message({ action: "promote", dest: "browser", browser: "helium" }, sender(lil));

  assert.equal(requests(env, "open-external").length, 1);
  assert.equal(focusedAtRemoval.get(lil.id), null);
  assert.equal(requests(env, "restore-focus").length, 0);
});

test("a lil opened from the palette over a browser window returns to that window", async () => {
  const env = await boot();
  await env.deliver({ ...fixture("message-context"), browserPid: BROWSER_PID });
  const normal = await env.chrome.windows.create({ url: "https://normal.example/", type: "normal" });
  await env.chrome.windows.create({ url: "https://other.example/", type: "normal", focused: false });
  await env.blurBrowser(); // the palette takes key
  await env.deliver({
    ...fixture("message-open-legacy"),
    priorContext: { kind: "external-app", pid: BROWSER_PID, bundleId: "net.imput.helium" },
  });

  const lil = lilAt(env, "https://example.com/docs");
  assert.deepEqual(priorContext(env, lil), { kind: "normal-window", windowId: normal.id });
});

test("a link from another app returns there from a browser that has not been used yet", async () => {
  const env = await boot();
  await env.deliver({ ...fixture("message-context"), browserPid: BROWSER_PID });
  // Started in the background, Chromium calls its window focused.
  const startup = await env.chrome.windows.create({ url: "chrome://newtab/", type: "normal" });
  await env.deliver(fixture("message-open-prior-context"));

  const lil = lilAt(env, "https://example.com/from-mail");
  assert.deepEqual(priorContext(env, lil), fixture("message-open-prior-context").priorContext);
  assert.equal(requests(env, "front-lil").length, 1);
  await env.message({ action: "closeWindow" }, sender(lil));
  assert.deepEqual(requests(env, "restore-focus"), [fixture("message-restore-focus")]);
  const raised = env.journal().filter((e) => e.op === "windows.update" && e.windowId === startup.id);
  assert.deepEqual(raised, []);
});

for (const incognito of [false, true]) {
  test(`lils close in the order the user left them, then give the app back (nested incognito: ${incognito})`, async () => {
    const env = await bootInBackground();
    const order = [];
    const focused = () => env.windows().find((win) => win.focused)?.tabs[0].url;
    const closeFront = async (win) => {
      await env.message({ action: "closeWindow" }, sender(win));
      await env.flush();
      order.push(requests(env, "restore-focus").length ? "app" : focused());
    };
    await env.deliver(fixture("message-open-prior-context"));
    const first = lilAt(env, "https://example.com/from-mail");
    await env.deliver({ type: "open", url: "https://second.example/", left: 20, top: 20, incognito });
    const second = lilAt(env, "https://second.example/");
    await env.deliver({ type: "open", url: "https://third.example/", left: 40, top: 40 });
    const third = lilAt(env, "https://third.example/");

    for (const win of [first, third, first]) {
      await env.chrome.windows.update(win.id, { focused: true });
      await env.flush();
    }
    for (const win of [first, third, second]) await closeFront(win);

    assert.deepEqual(order, ["https://third.example/", "https://second.example/", "app"]);
    assert.deepEqual(requests(env, "restore-focus"), [fixture("message-restore-focus")]);
  });
}

test("a closing lil whose key macOS hands to an older lil leaves the history as it was", async () => {
  let oldest;
  const env = await bootInBackground({ handoffFirst: true, handoffTo: () => oldest.id });
  await env.deliver(fixture("message-open-prior-context"));
  oldest = lilAt(env, "https://example.com/from-mail");
  const open = async (url) => {
    await env.deliver({ type: "open", url, left: 20, top: 20 });
    return lilAt(env, url);
  };
  const middle = await open("https://middle.example/");
  const newest = await open("https://newest.example/");

  const focusedInTurn = [];
  env.chrome.windows.onFocusChanged.addListener((id) => focusedInTurn.push(id));
  await env.closeTab(newest.tabs[0].id);
  await env.flush();
  assert.deepEqual(focusedInTurn, [oldest.id, middle.id]);
  assert.deepEqual(priorContext(env, middle), { kind: "lil", windowId: oldest.id });
  assert.deepEqual(priorContext(env, oldest), fixture("message-open-prior-context").priorContext);

  // The next one hands key to the very lil it came from: the app stays behind.
  await env.closeTab(middle.tabs[0].id);
  await env.flush();
  assert.deepEqual(requests(env, "restore-focus"), []);
  assert.deepEqual(priorContext(env, oldest), fixture("message-open-prior-context").priorContext);
});

test("two quick switches are recorded in the order the user made them", async () => {
  const env = await bootInBackground();
  const normal = await env.chrome.windows.create({ url: "https://normal.example/", type: "normal" });
  const open = async (url) => {
    await env.deliver({ type: "open", url, left: 10, top: 10 });
    return lilAt(env, url);
  };
  const first = await open("https://first.example/");
  const second = await open("https://second.example/");
  await env.chrome.windows.update(normal.id, { focused: true });
  await env.flush();

  // Chromium's answer about the window the user left outlasts the second switch.
  let answer;
  const answered = new Promise((resolve) => (answer = resolve));
  const { get } = env.chrome.windows;
  env.chrome.windows.get = async (id) => (await answered, get(id));
  void env.chrome.windows.update(first.id, { focused: true });
  void env.chrome.windows.update(second.id, { focused: true });
  await env.flush();
  answer();
  await env.flush();

  assert.deepEqual(priorContext(env, second), { kind: "lil", windowId: first.id });
  assert.deepEqual(priorContext(env, first), { kind: "normal-window", windowId: normal.id });
});

test("switching between ordinary windows reads nothing from storage, whatever lils are open", async () => {
  let reads = 0;
  const env = await bootInBackground({ storageGate: () => void reads++ });
  const one = await env.chrome.windows.create({ url: "https://one.example/", type: "normal" });
  const two = await env.chrome.windows.create({ url: "https://two.example/", type: "normal" });
  await env.deliver({ type: "open", url: "https://lil.example/", left: 10, top: 10 });
  const lil = lilAt(env, "https://lil.example/");
  const switchTo = async (win) => {
    reads = 0;
    await env.chrome.windows.update(win.id, { focused: true });
    await env.flush();
    return reads;
  };

  assert.deepEqual([await switchTo(one), await switchTo(two), await switchTo(one)], [0, 0, 0]);
  await switchTo(lil);
  assert.deepEqual(priorContext(env, lil), { kind: "normal-window", windowId: one.id });
});

test("a lil whose source lil is gone returns where the source lil came from", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));
  const source = lilAt(env, "https://example.com/from-mail");
  await env.deliver({ type: "open", url: "https://nested.example/", left: 20, top: 20 });
  const nested = lilAt(env, "https://nested.example/");
  assert.deepEqual(priorContext(env, nested), { kind: "lil", windowId: source.id });

  await env.chrome.windows.remove(source.id);
  await env.flush();
  await env.message({ action: "closeWindow" }, sender(nested));

  assert.deepEqual(requests(env, "restore-focus"), [fixture("message-restore-focus")]);
});

test("a lil reopened in incognito returns where the first one came from", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");

  await env.message({ action: "reopenIncognito", url: lil.tabs[0].url }, sender(lil));
  await env.flush();
  const incognito = env.windows().find((win) => win.incognito);
  assert.ok(incognito);
  await env.message({ action: "closeWindow" }, sender(incognito));

  assert.deepEqual(requests(env, "restore-focus"), [fixture("message-restore-focus")]);
});

test("a close that reports its focus gone first still gives focus back", async () => {
  const env = await bootInBackground({ handoffFirst: true });
  await env.chrome.windows.create({ url: "https://sibling.example/", type: "normal", focused: false });
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");

  await env.closeTab(lil.tabs[0].id);
  assert.deepEqual(requests(env, "restore-focus"), [
    { type: "restore-focus", priorContext: fixture("message-open-prior-context").priorContext },
  ]);
});

test("a lil that closes after the user left it moves no focus", async () => {
  const env = await bootInBackground({ handoffFirst: true, clock: true });
  const sibling = await env.chrome.windows.create({ url: "https://sibling.example/", type: "normal", focused: false });
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");

  await env.chrome.windows.update(sibling.id, { focused: true });
  await env.clock.advance(1000);
  await env.closeTab(lil.tabs[0].id);
  assert.deepEqual(requests(env, "restore-focus"), []);
});

test("a lil whose page asks about unsaved changes comes back, and still returns focus when it closes", async () => {
  let unsaved = true;
  const env = await bootInBackground({ holdsWindowOpen: () => unsaved });
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");
  const close = () => env.message({ action: "closeWindow" }, sender(lil));

  await close();
  assert.equal(lilAt(env, "https://example.com/from-mail").focused, true);

  unsaved = false;
  await close();
  assert.equal(requests(env, "restore-focus").length, 2);
  assert.equal(lilAt(env, "https://example.com/from-mail"), undefined);
});

const closeButton = (lil, pressed) => {
  const { left, top, width, height } = lil;
  return { ...fixture("message-close-button"), pressed, bounds: { left, top, width, height } };
};

test("the red button gives focus back while it is held, once", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");

  await env.deliver(closeButton(lil, true));
  assert.equal(requests(env, "restore-focus").length, 1);

  await env.closeTab(lil.tabs[0].id);
  await env.deliver(closeButton(lil, false));
  assert.equal(requests(env, "restore-focus").length, 1);
});

test("a red button let go elsewhere leaves the lil open and in front", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");

  await env.deliver(closeButton(lil, true));
  await env.deliver(closeButton(lil, false));
  assert.equal(lilAt(env, "https://example.com/from-mail").focused, true);

  // Its next close is the user's, and gives focus back like any other.
  await env.closeTab(lil.tabs[0].id);
  assert.equal(requests(env, "restore-focus").length, 2);
});

test("the red button of a window that isn't the focused lil moves no focus", async () => {
  const env = await bootInBackground();
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");
  const normal = await env.chrome.windows.create({ url: "https://normal.example/", type: "normal", focused: false });

  await env.deliver(closeButton({ ...lil, left: lil.left + 40 }, true));
  await env.chrome.windows.update(normal.id, { focused: true });
  await env.deliver(closeButton(normal, true));
  assert.deepEqual(requests(env, "restore-focus"), []);
});

test("a close request racing a move out of a lil cannot close the ordinary window", async () => {
  const env = await boot();
  const normal = await env.chrome.windows.create({ url: "https://normal.example/", type: "normal" });
  await env.message({ action: "closeWindow" }, sender(normal));
  assert.ok(env.windows().some((w) => w.id === normal.id));
});

test("only documents in a lil get the close key", async () => {
  const env = await bootInBackground();
  const normal = await env.chrome.windows.create({ url: "https://normal.example/", type: "normal", focused: false });
  await env.deliver(fixture("message-open-prior-context"));
  const lil = lilAt(env, "https://example.com/from-mail");

  await env.committed({ tabId: normal.tabs[0].id, documentId: "ordinary" });
  await env.committed({ tabId: lil.tabs[0].id, url: lil.tabs[0].url, documentId: "page" });
  await env.committed({ tabId: lil.tabs[0].id, frameId: 7, documentId: "frame" });
  await env.flush();
  const overlays = env.journal().filter((e) => e.files?.includes("overlay.js"));
  assert.deepEqual(overlays.map((e) => [e.tabId, ...e.target.documentIds]), [[lil.tabs[0].id, "page"]]);
  const watched = env.journal().filter((e) => e.files?.includes("close-key.js"));
  assert.deepEqual(JSON.parse(JSON.stringify(watched.map((e) => e.target.documentIds))), [["page"], ["frame"]]);
});

test("⌘W closes through the worker unless the page or a dead extension claims it", () => {
  const source = fs.readFileSync(new URL("../close-key.js", import.meta.url), "utf8");
  function press(event, runtimeId = "lil") {
    const sent = [];
    let onKeydown;
    const chrome = { runtime: { id: runtimeId, onMessage: { addListener() {} }, sendMessage: (msg) => sent.push(msg.action) } };
    vm.runInNewContext(source, { chrome, addEventListener: (_, listener) => (onKeydown = listener) });
    const key = { key: "w", metaKey: true, isTrusted: true, defaultPrevented: false, ...event };
    key.preventDefault = () => (key.defaultPrevented = true);
    onKeydown(key);
    return { sent, kept: key.defaultPrevented };
  }
  assert.deepEqual(press({}), { sent: ["closeWindow"], kept: true });
  assert.deepEqual(press({ key: "W", shiftKey: true }), { sent: ["closeWindow"], kept: true });
  assert.deepEqual(press({ defaultPrevented: true }).sent, []);
  assert.deepEqual(press({ metaKey: false }), { sent: [], kept: false });
  assert.deepEqual(press({}, null), { sent: [], kept: false });
});
