import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { boot } from "./harness.js";
import { fixture } from "./fixture.js";

const FILE = "file:///Users/me/My%20Notes/index.html";
const PAGE = "chrome-extension://oofeehjoocddelicpmnpbafmbalaakge/file-access.html";
const DETAILS = "chrome://extensions/?id=oofeehjoocddelicpmnpbafmbalaakge";

const lils = (env) => env.windows().filter((w) => w.type === "popup");
const urlOf = (win) => win.tabs[0].url;
const fileOn = (win) => new URL(urlOf(win)).searchParams.get("u");
const sender = (win) => ({ tab: { id: win.tabs[0].id, windowId: win.id, url: urlOf(win) } });

async function bootDenied() {
  const env = await boot({ fileAccess: false });
  await env.deliver(fixture("message-context"));
  await env.installed();
  return env;
}

test("with file access off, a file opens the file-access page; once on, the file itself", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: FILE, left: 10, top: 10 });
  const [page] = lils(env);
  assert.ok(urlOf(page).startsWith(PAGE + "?"));
  assert.equal(fileOn(page), FILE);

  env.setFileAccess(true);
  await env.deliver({ type: "open", url: FILE, left: 10, top: 10 });
  assert.equal(urlOf(lils(env)[1]), FILE);
});

test("with file access off, web links still open directly", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: "https://example.com/", left: 10, top: 10 });
  assert.equal(urlOf(lils(env)[0]), "https://example.com/");
});

test("the registry keeps the file, so a restart with access on opens it", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: FILE, left: 10, top: 10 });
  const [page] = lils(env);
  // Chromium reports the page's own URL once it commits.
  await env.chrome.tabs.update(page.tabs[0].id, { url: urlOf(page) });
  await env.flush();
  assert.equal(env.registry()[page.id].url, FILE);

  env.setFileAccess(true);
  await env.startup();
  assert.equal(urlOf(lils(env).at(-1)), FILE);
});

test("a denied incognito file opens neither the file nor a normal notice lil", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: FILE, left: 10, top: 10, incognito: true });
  assert.deepEqual(lils(env), []);
  assert.deepEqual(env.registry(), {});
});

test("typing a denied file in an incognito lil keeps the page and explains in its hoverbar", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: "https://secret.example/", incognito: true });
  const [source] = lils(env);
  const reply = await env.message({ action: "navigate", url: FILE }, sender(source));
  assert.deepEqual(lils(env).map(urlOf), ["https://secret.example/"]);
  assert.equal(reply.ok, false);
  assert.ok(env.journal().some((e) => e.op === "tabs.sendMessage" && e.message.reason === "file-access-disabled"));
});

test("a denied file opened from a lil leaves that lil's page alone", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: "https://example.com/", left: 10, top: 10 });
  const [source] = lils(env);

  const reply = await env.message({ action: "navigate", input: "/Users/me/My Notes/index.html" }, sender(source));
  assert.equal(reply.ok, true);
  await env.clickMenu("open-link-this-lil", sender(source).tab, { linkUrl: FILE });

  const [sourceNow, typed, clicked] = lils(env);
  assert.equal(urlOf(sourceNow), "https://example.com/");
  assert.equal(fileOn(typed), FILE);
  assert.equal(fileOn(clicked), FILE);
  assert.deepEqual(env.registry()[typed.id].priorContext, { kind: "lil", windowId: source.id });
});

test("a same-lil link to a denied file keeps its spawned tab as a new lil", async () => {
  const env = await boot();
  await env.deliver({ ...fixture("message-context"), linkBehavior: "same-lil" });
  const normal = await env.chrome.windows.create({ url: "https://host.example/", type: "normal" });
  await env.deliver({ type: "open", url: "file:///Users/me/a.html", left: 10, top: 10 });
  const [source] = lils(env);
  const spawned = await env.chrome.tabs.create({ windowId: normal.id, url: FILE, openerTabId: source.tabs[0].id });
  env.setFileAccess(false);

  await env.createdNavigationTarget({ tabId: spawned.id, sourceTabId: source.tabs[0].id, url: FILE });
  assert.deepEqual(lils(env).map(urlOf), ["file:///Users/me/a.html", FILE]);
});

test("Allow Access opens the settings page in the normal window and closes its lil", async () => {
  const env = await bootDenied();
  const normal = await env.chrome.windows.create({ url: "https://host.example/", type: "normal" });
  await env.deliver({ type: "open", url: FILE, left: 10, top: 10 });

  const reply = await env.message({ action: "openExtensionDetails" }, sender(lils(env)[0]));
  assert.equal(reply.ok, true);
  const [only, ...rest] = env.windows();
  assert.deepEqual(rest, [], "the lil closed, and the settings tab did not become a lil");
  assert.equal(only.id, normal.id);
  assert.equal(only.focused, true);
  assert.equal(only.tabs.find((t) => t.active).url, DETAILS);
});

test("the palette's Allow Access opens extension details without closing a lil", async () => {
  const env = await bootDenied();
  await env.deliver(fixture("message-open-legacy"));
  await env.deliver(fixture("message-open-extension-details"));
  assert.deepEqual(env.windows().map(urlOf), [fixture("message-open-legacy").url, DETAILS]);
});

test("Allow Access opens a normal window when there is none", async () => {
  const env = await bootDenied();
  await env.deliver({ type: "open", url: FILE, left: 10, top: 10 });
  await env.message({ action: "openExtensionDetails" }, sender(lils(env)[0]));
  assert.deepEqual(env.windows().map((w) => [w.type, urlOf(w)]), [["normal", DETAILS]]);
});

function mountPage(query) {
  const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  const { document } = parseHTML(read("file-access.html"));
  const sent = [];
  const chrome = { runtime: { sendMessage: (msg) => sent.push(structuredClone(msg)) } };
  vm.runInNewContext(read("file-access.js"), { document, chrome, URL, URLSearchParams, location: { search: query } });
  return { document, file: document.getElementById("file"), allow: document.getElementById("allow"), sent };
}

test("a private link notice directs the user to the right setting only when access is off", () => {
  const page = mountPage("?incognito=incognito-disabled");
  assert.match(page.document.querySelector(".hint").textContent, /Allow in Incognito/);
  assert.equal(page.file.hidden, true);
  page.allow.click();
  assert.deepEqual(page.sent, [{ action: "openExtensionDetails" }]);
  const failed = mountPage("?incognito=failed");
  assert.equal(failed.allow.hidden, true);
  assert.match(failed.document.querySelector(".hint").textContent, /try again/i);

  const icons = ({ document }) => [...document.querySelectorAll(".tile svg:not([hidden])")].map((svg) => svg.id);
  assert.deepEqual([page, failed, mountPage("")].map(icons), [["incognito-icon"], ["incognito-icon"], ["file-icon"]]);
});

test("the page names the file, and its button asks the worker for the settings page", () => {
  const page = mountPage("?" + new URLSearchParams({ u: FILE }));
  assert.equal(page.file.textContent, "index.html");
  assert.equal(page.file.hidden, false);
  page.allow.click();
  assert.deepEqual(page.sent, [{ action: "openExtensionDetails" }]);
});

test("the page shows no file name when it has none, and survives a stray percent", () => {
  assert.equal(mountPage("").file.hidden, true);
  assert.equal(mountPage("?" + new URLSearchParams({ u: "file:///tmp/100%.txt" })).file.textContent, "100%.txt");
});
