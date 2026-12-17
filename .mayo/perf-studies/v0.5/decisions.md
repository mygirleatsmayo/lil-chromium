# What we build from the study

The lead's decisions, approved by mygirleatsmayo on 2026-12-16. They overrule the per-idea "Verdict" lines in `perf-measured.md`. Four jobs share this page.

The prototypes were written to be measured, not shipped. Use what is good in them; build the version you would defend in review.

## Where we want to land

40,000 history items, release build, measured with the rig:

| | Base | Target |
|---|---|---|
| App after 6 palette opens | 190 MB | about 100 MB |
| Host | 31 MB | about 4 MB |
| Palette refresh after the first | 503 ms | under 5 ms |
| Hoverbar suggestions, next key | 137 ms | about 26 ms |
| Link click to lil, mean | 125.7 ms | no slower |
| Keyboard focus lands in the lil | 72 of 72 | 72 of 72 |

No feature, look, or behavior changes. Maintainability counts as much as the numbers: a large mechanism for a few megabytes is a loss.

## Build

| Job | What | Ideas | Prototypes |
|---|---|---|---|
| 1. App | Smaller history index; bounded favicon memory | 2, 11 | `1500405`, `2d846a4` |
| 2. Host | No decoding or copying of messages it only passes on; open links in-process | 4, part of 10, part of 13 | `ed7b887`, `3b88a3c`, `12a5b45` |
| 3. Extension | Page script only in lils; faster hoverbar suggestions; less work while dragging; hoverbar files loaded on first use | 1, 8, parts of 5 and 12 | `113f32c`, `f942846`, `cef62e9`, `5c183fa` + `3428209` |
| 4. All three, after 1 to 3 | Fetch only new history after the first time | 3, part of 13 | `c871098`, `12a5b45` |

## Leave out

| What | Why |
|---|---|
| Settings teardown (6) | Opens 40 to 80 ms slower to save about 5 MB |
| Focus fast path (7) | No measurable gain, and one variant broke focus 12 times of 12 |
| SIMD search (9) | About 1 ms per key |
| Custom URL parser (in 2) | A second parser to keep correct |
| Custom streaming JSON decoder (in 13) | About 280 lines for 7 MB |
| Baked nap blur (in 12) | Costs 43 MB of GPU memory |

## Already worked out

Settled by the study or by the lead. Take these as given unless the code proves one wrong; then say so in your report.

**Job 1, app**
- Index: pack the word-start flags into bits (7.4 to 0.5 MB on 40,000 items), use 32-bit offsets, size the byte buffer exactly, drop the duplicate title and origin copies, store extra URLs only for pages that have them, and share equal strings. That was 39 to 16 MB in the prototype.
- Keep `URLComponents` for parsing. The prototype's own parser is out, so expect a smaller build-time gain than the study's 34%.
- Favicons: `NSCache` limits of about 250 icons and 8 MB; an ephemeral `URLSession` with no `urlCache`, since we already keep icons on disk; at launch, trim the disk folder to the 500 most recently used, off the main thread.
- The app side of the large-buffer fix (idea 13) belongs to job 4, which rewrites that code.

**Job 2, host**
- Read `type` and `id` from the front of a large message and pass the rest on untouched. The extension writes them first.
- macOS 27 keeps freed `malloc` blocks of 256 KB and up charged to the process. A large frame read into an `mmap` buffer goes back at once. This is what takes the host from 12 to 4 MB.
- In-process opening saves about 136 ms when a lil moves to another browser or opens Settings.
- Out: replacing the thread per connection with a queue (0.03 ms, and blocking reads can exhaust a GCD pool); the app-side parts of idea 10 (under 1 ms per open).

**Job 3, extension**
- Page script: inject it when a tab turns out to be in a lil, on navigation and on attach. Do not await that work inside the listeners that lil creation waits for; the prototype deadlocked there. A page that was in use before it entered a lil may already hold unsent text. Tabs that have left a lil still need `recheckEphemeral`.
- Suggestions: load the history index when the address field opens for editing, and drop the 120 ms debounce. A worker-side load that nobody uses expires after 10 s, as now.
- Dragging: write the first move and the last one, with a throttle of about 200 ms between. Ordinary windows should not touch the registry at all; they cost 30 storage reads per drag today.
- Hoverbar files: load them when the pointer enters the reveal zone, so the existing 80 ms delay hides it, or on the first shortcut or notice.
- Nap page: revoke the screenshot's object URL once it has loaded.
- Small leaks: `linkOwnedTabIds` never forgets closed tabs; `seen` in `hoverbar/icons.js` has no limit; `askToFront` leaves its 400 ms timer running.
- Out: caching the registry, last size, and displays in memory (no gain on link click, and the worker can restart at any time); registering a lil before it comes forward (broke stored bounds).

**Job 4, incremental history**
- Ask for items since the last visit we hold, merge them into the index, and fall back to a full fetch when the browser, window of days, or worker changes. Warm refreshes went from 503 ms to under 1 ms.
- It also removes the repeated full rebuilds that make the app's memory creep up.

## Known hazards

- **Page script only in lils (job 3).** The prototype remembers which tabs have the script in memory only. After a worker restart, a tab dragged out of a lil could keep its hoverbar. `injectOverlay` in `background.js` already puts the script into a page safely.
- **Opening links in-process (job 2).** Lil Chromium is the default browser, so an open that does not name the browser app loops back to it.
- **An in-process open dies with the host (job 2).** The host opens a link itself exactly when the extension is gone, and it exits as soon as the port closes. `/usr/bin/open` survives that exit today; an `NSWorkspace` request may not.
- **Incremental history (job 4).** Visits synced from another device arrive with old timestamps. The prototype misses them for up to 4 hours. Deletions must not come back.

## What changed since the study's base (`5c6383d`)

- `docs/MESSAGES.md` replaced `docs/PROTOCOL.md` (#72).
- The minimum is macOS 26 (#73).
- The worker keeps unsent-text flags and incognito lils in `chrome.storage.session`, and the host opens links its extension cannot take (#74).

## Using the rig

- `perf-study/rig/README.md` explains it. Give `channel-perf.sh` your own checkout as its second argument (`channel-perf.sh install "$PWD"`); without it, it builds the study's worktree.
- Headless benchmarks only. The lead runs the ones that need the screen.
- It installs an isolated `perf` app into `/Applications` and `~/.lilchromium-perf`. That is the one exception to the rule against touching those places.
- Only one job can use it at a time, or the numbers are worthless. Take the lock first, and release it when done:

```bash
L=/Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-4d5a7273-0b37746805021978/.rig-lock
until mkdir "$L" 2>/dev/null; do sleep 15; done
# channel-perf.sh install "$PWD" … benchmark … channel-perf.sh uninstall
rmdir "$L"
```
