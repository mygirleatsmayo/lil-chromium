// A normal file notice may name the file. An incognito notice carries only
// the failure reason, never the requested address.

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

  const params = new URLSearchParams(location.search);
  const reason = params.get("incognito");
  if (reason === "incognito-disabled" || reason === "failed") {
    const denied = reason === "incognito-disabled";
    document.title = document.querySelector("h1").textContent = denied
      ? "Incognito access is off" : "Couldn’t open an incognito lil";
    document.querySelector(".hint").textContent = denied
      ? "Turn on “Allow in Incognito” in the extension’s settings. Then open the link again."
      : "The link didn’t open. Try again.";
    document.getElementById("allow").hidden = !denied;
    document.getElementById("file-icon").toggleAttribute("hidden", true);
    document.getElementById("incognito-icon").toggleAttribute("hidden", false);
  }
  const name = !reason && fileName(params.get("u"));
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
