---
name: live-check
description: Call before a live check (running Lil Chromium or a browser on screen), or when the Mac reads as locked.
---

# Live check

A live check runs branch code on a real screen, on a machine mygirleatsmayo also uses. Two rules hold throughout: **probe** the machine before you act on it, and **leave no trace** in mygirleatsmayo's own setup.

## 1. Probe the screen

Machines change: an always-unlocked host, perhaps with no display, may take agent work, and mygirleatsmayo's MacBook may stop staying unlocked on power. Read the state on every run.

1. Find the session: `stat -f%Su /dev/console` names the user logged in at the screen. `root`: no one is, so no window can open; you are blocked.
2. Count displays: `system_profiler SPDisplaysDataType | grep -c 'Online: Yes'`. `0`: no display is online, physical or virtual, so nothing can draw or be captured; you are blocked.
3. Read the lock flag: `ioreg -n Root -d1 | grep -o '"CGSSessionScreenIsLocked"=[A-Za-z]*'`. No output, or `=No`: the screen is yours; go to step 5.
4. `=Yes` can mean only that the display slept. Wake it with `caffeinate -u -t 2`, then read the flag again. Still `=Yes`: the session is locked; you are blocked.
5. Hold the display and system awake for the check: `caffeinate -di -t <seconds> &`. It ends by itself.

Blocked: ask mygirleatsmayo with the ask-user-question tool, giving what the probe read. A login, a display, or an unlock is theirs to supply.

## 2. Build into Next

**Next** (`make next`) is the test copy of Lil Chromium: built from your checkout, so it runs your branch's code, installed beside mygirleatsmayo's stable app with its own bundle, extension ID, native host, config folder, and palette shortcut (`scripts/channel.sh` names them). It is not the `next` git branch or a newer release. Live-check branch code in Next; the stable app is mygirleatsmayo's.

1. Run `make next`.
2. Load or reload Next's extension in each browser under test: unpacked, from the folder `make next` prints after `Extension:`. A loaded unpacked extension runs its old code until you reload it on the browser's extensions page.
3. Confirm the build: the hoverbar's caret menu shows its `version_name`.
4. Send links to Next by bundle ID: `open -b <Next bundle ID> <url>`. A bare `open <url>` goes to the default browser, which is mygirleatsmayo's stable app. Next's Settings shows its palette shortcut.

## 3. Leave no trace

mygirleatsmayo's stable app, its config, and their browsers end the check as they began.

- Change settings in Next only. The default browser and the stable install stay as they are.
- Next's extension runs in mygirleatsmayo's real browser profiles, on their real history, bookmarks, and sessions. An action such as Remove from History deletes their data; aim it at pages you opened for the check.
- Close the lils and windows you opened. Quit the browsers you launched; leave running ones running.
- Leave Next and its extension as you found them. If you added either, remove it when done: `make uninstall-next`, and the extension from each browser you loaded it in.
- `scripts/focus-loop.mjs` drives the stable app, not Next.
