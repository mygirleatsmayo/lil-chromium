# Bring one lil forward with a private macOS call

Opening a lil from another app also raised the browser window the user last used, and closing one raised a sibling over the app they went back to. Every public way to bring a window forward works on the whole app, and AppKit then chooses which window gets key by the display the app's top window is on. So the native host brings the lil forward by itself, with SkyLight's private `_SLPSSetFrontProcessWithOptions`, and it gives focus back before a closing lil's window goes, because AppKit raises a replacement only in an app that is still active.

When the browser's top window is on another display than the new lil, raising the lil is not enough: the browser's own top window still gets key. There the host uses a second private call, `SLSCycleWindows`, the one behind ⌃F4 ("Move focus to active or next window"). It moves key to the window after a given one, so the host names the window above the lil.

That call works from a list of windows that macOS makes on first use and keeps until the next mouse-button press. A lil opened since the last use without a click is not in it. The extension then moves the lil to the display of the browser's top window, focuses it there, where it gets key like any other lil, and moves it back. The lil shows on the other display for a few frames.

Giving focus back first means knowing of a close before it happens. ⌘W would be the browser's, so a small script in each lil's pages takes the key and asks the extension to close the window. The red button is the browser's too, but it acts on release: the app watches for the press and the extension gives focus back while the button is still down.

## Considered options

- **`NSRunningApplication.activate` and `open -a`**: what v0.4 did. macOS refuses the first from a faceless host, and both raise every window.
- **The synthetic key events AltTab and yabai post**: one way for every case, but the user would have to grant Lil Chromium the Accessibility permission.
- **Two turns: raise the lil, give the front back to the user's app, focus the lil again**: what came before both. It brings up a sibling when the user's last browser window is on the lil's display. And AppKit waits for a click afterwards: until it comes, a lil opened over that lil, ⌘N and ⌘` get no keyboard.
- **The other display every time, without `SLSCycleWindows`**: one private call less, but the lil would show on the wrong display at every such open, not only at the rare ones without a click.
- **The Accessibility API**: the same permission, and it reaches a window only after the browser is already in front.
- **Lils as their own app, or a patched Helium**: macOS would do all of this for free, but a lil would no longer be a window of the user's real browser.

## Consequences

The calls are looked up at run time. If a macOS release drops them, lils still open and close, with the old sibling windows coming along. The Mac App Store is out, as it already was for an app that writes native-messaging manifests.

The app hears of every mouse click while it runs. It looks at the position only when a browser is in front, only to see whether it is on a close button, and keeps nothing.

Lils opened on another display one after the other from the keyboard, with no click anywhere in between, show on the browser's display for a moment first. So does the first one after the browser starts, until a click.

Some closes still come without warning: a red-button click shorter than about 50 ms, a page that closes its own window, ⌘W on a page the browser lets no extension into. One sibling window can then come up just under the app the user returns to.

Two full-screen cases stay macOS's and Chromium's. Leaving a lil that was opened from a full-screen window goes back to that Space, unless the same app also has a window on the desktop in view; only the Accessibility permission could name the full-screen one. And while the browser's own front window is full screen, Chromium makes a new lil full screen too.
