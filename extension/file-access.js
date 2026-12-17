// lil-chromium file-access page. The worker opens it in place of a file:// URL
// while "Allow access to file URLs" is off. `?u` is that URL; it is absent for
// a file asked for in incognito. See `fileAccessSpec` in background.js.

(() => {
  // The last path segment, as Finder would show it; "" when there is none.
  function fileName(url) {
    try {
      const segment = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
      try {
        return decodeURIComponent(segment);
      } catch (_) {
        return segment; // a literal "%" that is not an escape
      }
    } catch (_) {
      return "";
    }
  }

  const name = fileName(new URLSearchParams(location.search).get("u"));
  if (name) {
    const file = document.getElementById("file");
    file.textContent = name;
    file.title = name;
    file.hidden = false;
  }

  // The worker opens the settings page in a normal window and closes this lil.
  document.getElementById("allow").addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "openExtensionDetails" });
  });
})();
