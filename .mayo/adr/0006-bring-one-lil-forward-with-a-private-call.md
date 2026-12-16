# Bring one lil forward with a private macOS call

Opening a lil from another app also raised the browser window the user last used, and closing one raised a sibling over the app they went back to. Every public way to bring a window forward works on the whole app, and AppKit then chooses which window gets key by the display the app's top window is on. So the native host brings the lil forward by itself, with SkyLight's private `_SLPSSetFrontProcessWithOptions`, and it gives focus back before a closing lil's window goes, because AppKit raises a replacement only in an app that is still active.

When the browser's top window is on another display than the new lil, this takes two turns: the first makes the lil the browser's top window, then the app that was in front comes back for a moment, and the second gives the lil key. A single turn fails there, and two turns fail when they share a display, so the host checks which case it is.

That order needs the extension to be the one that closes the lil. ⌘W would be the browser's, so a small script in each lil's pages takes the key and asks the extension to close the window.

## Considered options

- **`NSRunningApplication.activate` and `open -a`**: what v0.4 did. macOS refuses the first from a faceless host, and both raise every window.
- **The synthetic key events AltTab and yabai post**: one turn instead of two, but the user would have to grant Lil Chromium the Accessibility permission.
- **The Accessibility API**: the same permission, and it reaches a window only after the browser is already in front.
- **Lils as their own app, or a patched Helium**: macOS would do all of this for free, but a lil would no longer be a window of the user's real browser.

## Consequences

The calls are looked up at run time. If a macOS release drops them, lils still open and close, with the old sibling windows coming along. The Mac App Store is out, as it already was for an app that writes native-messaging manifests.

The red button is the browser's own. Nothing tells the extension before that close starts, so one sibling window can still come up over the app the user returns to.
