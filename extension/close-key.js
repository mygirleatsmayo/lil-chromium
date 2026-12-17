// lil-chromium close key. The worker puts this in every frame of a lil, and
// only there: an ordinary window never offers ⌘W to its page.
//
// A browser that closes its own key window raises another of its windows over
// the app the user came from. So ⌘W in a lil goes through the worker, which
// gives focus back first (ADR-0006). The page still has the first say, as it
// does over the browser's own ⌘W.
// verified: Chrome 159 on macOS 27, 2026-12-15 — an extension popup's page gets
// ⌘W before the browser does, and preventDefault() keeps the window open.

(() => {
  // An attached or restored frame can already have the key. Keep one copy,
  // and give the key back when its tab leaves the lil.
  if (globalThis.__lilChromiumCloseKey) return;
  globalThis.__lilChromiumCloseKey = true;
  function leave(msg) {
    if (msg.action !== "recheckEphemeral") return;
    removeEventListener("keydown", close);
    chrome.runtime.onMessage.removeListener(leave);
    delete globalThis.__lilChromiumCloseKey;
  }
  function close(event) {
    if (event.key.toLowerCase() !== "w" || !event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.defaultPrevented || !event.isTrusted) return;
    if (!chrome.runtime?.id) return; // an updated extension left this copy behind; the browser closes the lil
    event.preventDefault();
    chrome.runtime.sendMessage({ action: "closeWindow" });
  }
  chrome.runtime.onMessage.addListener(leave);
  addEventListener("keydown", close);
})();
