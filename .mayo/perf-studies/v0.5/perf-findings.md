# Lil Chromium Performance & Memory Optimization Report

**Branch inspected:** `next` (`d2d69e9`) at `/Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-428be854-6cb3738ec42e9089`  
**Live processes inspected (read-only):** `LilChromiumApp` (`pid 1862`, `/Applications/Lil Chromium Next.app`, uptime ~9.7h) and `lilchromium-host` (`pid 35370`, parent `Helium`).  
**Scratchpad benchmarks:** Release Swift (`swift test -c release`) and Node v26 (V8) run on an isolated copy with `CFFIXED_USER_HOME`.

---

## Executive Summary: Can We Cut Latency and Memory by 50% Without Compromise?

### Memory — **YES (50%+ is reachable across every component Lil Chromium owns)**

| Component | Current | Projected After Fixes | Reduction | Irreducible Floor (macOS / Chromium) |
|---|---|---|---|---|
| `LilChromiumApp` steady-state | **136 MB** (`footprint`, measured) | **~45–60 MB** (estimated from measured deltas) | **~56–67%** | **~20–30 MB**: AppKit `LSUIElement`, Liquid Glass `NSPanel`, Metal/CoreAnimation/CoreUI, dyld `__DATA`/`__DATA_DIRTY` (7.4 MB), ObjC method caches (2.5 MB), Swift metadata (~2–3 MB) |
| `LilChromiumApp` peak | **308 MB** (`footprint`, measured) | **~70–95 MB** (estimated) | **~69–77%** | Initial cold-load decode + index build spike |
| `lilchromium-host` (per browser) | **6.6 MB** steady / **21.5 MB** peak (`footprint`, measured) | **~2.8–3.5 MB** steady / **~4–6 MB** peak (estimated) | **~47–58%** steady / **~75%** peak | **~2.5–3.0 MB**: AppKit/Foundation/`NSWorkspace` needed for `ActivationHistory` (`ADR-0004`) |
| Ordinary browser tabs (normal browsing) | **14.5 KB** JS + **1 Blink/V8 isolated world (~0.8–2.5 MB/renderer)** + 1 SW IPC per load (size measured; world RAM estimated) | **0 bytes / 0 isolated worlds / 0 IPCs** | **100%** | 0 bytes (Chromium needs no extension world on normal pages) |
| Napping lil (per window) | **~14–42 MB** GPU/bitmap RAM (2× Retina decoded JPEG + `filter` + `backdrop-filter` surfaces) + 150–400 KB IDB Blob (estimated) | **~3.5–4 MB** GPU/bitmap RAM + 40–100 KB IDB Blob (estimated; see Finding 12 caveat) | **~75–85%** | Chromium tab renderer baseline (~15–30 MB, owned by Chromium) |

### Latency — **NO for link-to-lil and palette-appear end-to-end; YES (>60–95%) for history refresh, palette ranking, hoverbar omnibox, and our own link-open overhead**

| User-Perceived Path | Current | Projected After Fixes | 50% Reachable? | Floor Owned by Chromium / macOS |
|---|---|---|---|---|
| **Link click → lil visible & typeable** | **129–298 ms** (earlier live tests) | **~100–220 ms** (cuts **~15–80 ms**, or ~60–80% of Lil Chromium's own overhead) | **No (~12–30% end-to-end)** | **~90–180 ms**: LaunchServices `kAEGetURL` (~5–15 ms), Chromium `windows.create` + compositor commit (~60–110 ms), macOS/AppKit focus activation & cross-display `via` hop (~25–60 ms) |
| **Palette shortcut → visible & typeable** | **~1–5 ms** to first frame + keyboard focus; **140 ms** fade/scale animation (`PROTOCOL.md`) | **~1–3 ms** (removes disk `LilConfig.load()` and main-thread `stat()` stalls) | **No** (already near-zero; 140 ms animation is contract UX) | Carbon hotkey dispatch + WindowServer frame (~1–5 ms); 140 ms animation is spec |
| **Palette open → fresh history loaded** | **~530–660 ms** on 40k items (~400 ms Chromium `history.search` + **250 ms** our code, measured) | **~5–15 ms** warm (incremental delta); **~480–500 ms** cold first open | **Yes warm (~97%); No cold (~25%)** | **~400 ms** cold floor in Chromium's SQLite `chrome.history.search` |
| **Palette keystroke → rows** | **1.20 ms** mean / 1.41 ms worst on 20k; **2.33 ms** on 40k (measured; 0.48 ms earlier median) | **~0.15–0.30 ms** (measured **8.1×** speedup with SIMD16) | **Yes (~80–88%)** | ~0.1–0.2 ms memory bandwidth scan + AppKit view updates |
| **Hoverbar pointer reveal / ⌘L** | **80 ms** intent delay + **160 ms** slide (contract); **~550–580 ms** first omnibox suggestion | Reveal unchanged (contract); omnibox first suggestion **~10–100 ms** | **No** reveal; **Yes** omnibox (**>80%**) | 80 ms hover intent & 160 ms slide are spec; `chrome.history.search` (~400 ms) hidden behind `edit()` pre-warm |
| **Close lil → prior window takes keys** | ~25–60 ms (⌘W/red button); red button has tight ~50 ms race (`ADR-0006`) | Cuts **~2–10 ms** from red-button/close path (higher hit rate on fast clicks) | **No (~10–25%)** | macOS WindowServer/AppKit activation + Chromium `windows.onFocusChanged` (~15–40 ms) |
| **Idle CPU / wakeups / disk writes** | 120 LevelDB writes/sec on lil drag; 14+ SW IPCs per normal nav; 1 IDB open/min at idle | **~0** on normal browsing and idle; 1 write per drag | **Yes (>90%)** | Native messaging keep-alive port (1 blocked `read()` thread in host) |

---

## Live Process Baseline Measurements

Measured read-only on the running `Lil Chromium Next` processes (`2026-12-16`):

- **`LilChromiumApp` (`pid 1862`, uptime 9h43m, 27.78s CPU time):**
  - `footprint`: **136 MB** physical footprint (**308 MB** peak); 104.7 MB dirty + 31.4 MB swapped.
  - `vmmap -summary`: `DefaultMallocZone` 78.6 MB allocated + **16.7 MB fragmentation** (18%) across 367,339 allocations; **`Malloc Large (empty)` 11.1 MB dirty**; `AttributeGraph` 2.6 MB dirty + 2.1 MB swapped; `CoreAnimation` 4.0 MB; `CoreUI Image Data` 2.9 MB; `IOAccelerator` + graphics unmapped 2.4 MB; `CG Image` 1.1 MB.
  - `heap -s -H -q --guessNonObjects`:
    - `non-object`: 20.4 MB (106,771 nodes)
    - `Swift.StringStorage`: **9.61 MB** (43,890 strings)
    - `Swift._ContiguousArrayStorage<Swift.UInt8>` (`SearchText.bytes`): **5.76 MB**
    - `Swift._ContiguousArrayStorage<Swift.Bool>` (`SearchText.startsWord`): **5.76 MB**
    - `SwiftUICore.PropertyList.Element` (+ Storage): **4.37 MB** (27,967 nodes)
    - `Swift Metadata`: **3.29 MB**
    - `Class.methodCache._buckets`: **2.52 MB**
    - `Swift._ContiguousArrayStorage<Ranking.Entry>`: **1.70 MB** (4 arrays)
    - `SwiftUI.AnyTrackedValue` dict: **1.03 MB**
    - `Swift._ContiguousArrayStorage<Swift.String>` (`urlsByPage`/`pagesByOrigin`): **915 KB** (12,583 arrays) + `_DictionaryStorage<String, [String]>` **400 KB**
  - `sample` (1 s idle): 100% parked in `mach_msg2_trap` / `__workq_kernreturn` (no busy-spin loops at rest).
- **`lilchromium-host` (`pid 35370`, parent `Helium`, uptime 4h02m, 0.27s CPU time):**
  - `footprint`: **6,593 KB (6.6 MB)** physical footprint (**21.5 MB** peak).
  - `vmmap -summary`: `DefaultMallocZone` 3,120 KB dirty + 752 KB swapped = 3.87 MB, of which only **723 KB** is allocated and **3,149 KB (82%!) is stranded fragmentation** left over from the 21.5 MB peak.
  - `sample` (1 s idle): 3 threads parked in `mach_msg2_trap`, `__accept`, and `read(fd 0)`.

---

## Ranked Findings (Ordered by User-Visible Gain for Effort)

---

### 1. Remove Static `content_scripts`; Inject `overlay.js` Dynamically Only Into Lil Tabs

- **What is slow or heavy, and why:**
  - `extension/manifest.json:33-40` declares `overlay.js` (14,534 bytes, measured) on `["http://*/*", "https://*/*", "file:///*"]` for **every tab in the browser**.
  - On every ordinary web page load, Chromium allocates a dedicated Blink/V8 **isolated world** (V8 context + DOM wrapper cache + extension bindings) in that tab's renderer process, parses/compiles 14.5 KB of JS, registers a permanent `chrome.runtime.onMessage` listener (`extension/overlay.js:383`), and sends `{ action: "isEphemeral" }` to the service worker (`extension/overlay.js:384` → `extension/background.js:2902`), which performs a `chrome.storage.local.get("ephemeralWindows")` IPC read just to answer `false`.
  - Meanwhile, `background.js:3120-3130` *already* dynamically injects `close-key.js` only into lil tabs using `chrome.scripting.executeScript` and `"host_permissions": ["<all_urls>"]`.
- **Cost now:**
  - **Measured:** 14,534 bytes parsed per ordinary page + 1 `runtime.sendMessage` + 1 `storage.local.get` per ordinary page load.
  - **Estimated:** ~0.8–2.5 MB of renderer RAM per distinct-origin tab for the Blink/V8 isolated world (~25–100 MB across 30–50 ordinary tabs under Site Isolation).
- **The change & expected gain:**
  - Delete the `"content_scripts"` block from `extension/manifest.json:33-40`.
  - In `extension/background.js`, inject `overlay.js` into `frameId === 0` via `chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, files: ["overlay.js"] })` inside the existing `webNavigation.onCommitted` / `tabs.onAttached` path (`background.js:3110-3130`) **only when `isEphemeralWindow(windowId)` is true** (after `lilCreationSettled(windowId)`).
  - Track a `Set<tabId>` (`overlayTabs`) of tabs that have received `overlay.js` (cleaned up on `tabs.onRemoved`). Send `{ action: "recheckEphemeral" }` on `tabs.onAttached` / `forward_back` only when `overlayTabs.has(tabId)` (so a tab promoted out of a lil tears down cleanly via `lil.abort()`, while normal tabs never receive messages). On `onInstalled`/SW wake, inject `overlay.js` into any already-open registered lil tabs.
  - **Expected gain:** **100% elimination** of isolated worlds, JS parse/compile, closures, and `isEphemeral` IPC wakeups on every ordinary web page (**~25–100 MB** Chromium RAM saved for typical multi-tab sessions).
- **How to prove gain & no regressions:**
  - Gain: Inspect `chrome://task-manager` / renderer memory with 20 ordinary tabs open before/after, and verify zero `isEphemeral` messages fire in the SW on normal-tab navigations.
  - No regression: Run `pnpm test` (update `extension/test/overlay-harness.js` and `moved-tab.test.js` to drive injection through the worker's `executeScript` hook). Verify live: fresh lil, Send Tab to Lil, Promote to normal tab, back/forward BFCache revival across promote/send, `file://` with file access on/off, incognito lil.
- **Risk:** Timing of `document_idle` vs `onCommitted`: `executeScript` on `onCommitted` runs earlier than `document_idle` (when `document.documentElement` may exist, or `DOMContentLoaded` hasn't finished). Guard `mountUI` / `pageInUse` form scan to run after `document.readyState !== "loading"` (or `DOMContentLoaded`) if needed, matching `document_idle` semantics. `overlay.js` already has `window.__lilChromiumOverlayLoaded` double-injection guard.
- **Confidence:** **High**.

---

### 2. Compact `Ranking.HistoryIndex` + Eliminate `buildIndex` Allocation Churn (Memory + Build Speed)

- **What is slow or heavy, and why:**
  - `mac/Sources/LilChromiumApp/Ranking.swift:72-107, 150-211, 273-294, 413-428` retains a very heavy `HistoryIndex` in `PaletteModel.index` for the entire lifetime of `LilChromiumApp` and rebuilds it with high transient churn:
    1. `SearchText.startsWord: [Bool]` (`Ranking.swift:279`) uses 1 byte per character for 1 bit of data (**5.76 MB** measured in live `pid 1862`; **3.70 MB** at 40k synthetic items).
    2. `SearchText.bytes` and `startsWord` grow via `append` with no `reserveCapacity` (`Ranking.swift:286-293`), causing repeated multi-MB reallocations and up to 2× wasted tail capacity.
    3. `urlsByPage: [String: [String]]` (`Ranking.swift:84`) allocates a separate heap `[String]` array for every single page (**12,583 arrays = 915 KB + 400 KB dict** measured in `pid 1862`), even though ~99% of pages have only one URL (`entry.url`). `pagesByOrigin: [Origin: [String]]` (`Ranking.swift:85`) duplicates every `pageKey` string again, yet both are *only* read on rare ⌃X Remove from History.
    4. `URLParts.init` (`Ranking.swift:414`) calls Foundation's ObjC-bridged `URLComponents(string:)` on every item (**39.72 ms** for 40k URLs, measured), creates un-interned `Origin(host:text:)` strings per item (not shared across pages of the same host), and allocates a fresh `pageKey` string even when identical to `url`.
    5. `originsByLastVisit` and `originsByVisits` (`Ranking.swift:80-81`) duplicate full `Entry` structs (6 words + ARC refs each) instead of `[Int]` indices into `origins`.
- **Cost now (measured):**
  - Live `pid 1862`: **~25 MB** live `HistoryIndex` allocations + **~28 MB** stranded empty/fragmented malloc pages from the **308 MB** refresh peak.
  - Scratchpad release benchmark (40k items): `Ranking.buildIndex` takes **157.94 ms** and adds **51.13 MB** `phys_footprint` (20k items: **79.10 ms**, **+23.1 MB**).
- **The change & expected gain:**
  1. **Bit-pack `startsWord`** into `[UInt64]` (1 bit per byte): `startsWord[(i >> 6)] & (1 << (i & 63)) != 0`. Measured: **3.70 MB → 0.46 MB** (8× smaller; **-5.04 MB** on live `pid 1862`).
  2. **Pre-size `SearchText`** (`bytes.reserveCapacity`, `starts.reserveCapacity(entries.count + 1)`) and shrink to exact capacity after building (`ContiguousArray` or exact copy if slack > 15%), and fold ASCII directly via `utf8.withContiguousStorageIfAvailable` without allocating `String(field.unicodeScalars.prefix(255))` or calling `removingPercentEncoding` when no `%` byte exists.
  3. **Drop `pagesByOrigin` and make `urlsByPage` sparse (`extraUrlsByPage: [String: [String]]`)**: only store entries when a `pageKey` maps to >1 distinct URL; `urls(of:)` returns `extraUrlsByPage[key] ?? [entry.url]`. Compute `pages(of: origin)` by scanning `entries` on ⌃X Remove from History (<0.5 ms, rare action).
  4. **Intern `Origin` during `buildIndex`** (reuse canonical `Origin` instance from `origins` dict so all pages on a host share one CoW string buffer), share `pageKey = url` when already canonical (no `http://`, no `www.`, no default port, non-empty path, no `#`, lowercase host), and store `originsByLastVisit`/`originsByVisits` as `[Int]` indices into `origins`.
  5. **Fast ASCII URL parser** in `URLParts.init` with fallback to `URLComponents(string:)` for IPv6/userinfo/non-ASCII. Measured on 40k URLs: **39.72 ms → 5.62 ms (7.1× faster)**.
  - **Expected gain:** Cuts `HistoryIndex` steady-state RAM by **~55–65%** (51 MB → **~16–22 MB** at 40k items; **-15 to -20 MB** direct live heap on `pid 1862` plus major fragmentation reduction) and cuts `buildIndex` time from **158 ms → ~45–60 ms (~65% faster)**.
- **How to prove gain & no regressions:**
  - Gain: Run `node scripts/ranking-timing.mjs` and measure `phys_footprint` delta + `heap -s` before/after on 20k and 40k items.
  - No regression: Run `swift test` — `HistoryRankingTests`, `PaletteRowsTests`, `PaletteRemovalTests`, `PaletteSamePageTests`, `PaletteOriginTests`, and `fixtures/history-ranking.json` parity suite cover every edge case (IPv6, punycode, diacritics, `%`-escapes, multi-URL page removal).
- **Risk:** Subtle divergence between the fast ASCII URL parser and `URLComponents` on edge-case URLs (uppercase scheme, trailing dots, malformed ports, empty host, percent-encoded host). Mitigate by falling back to `URLComponents` whenever any character outside `[A-Za-z0-9._~:/?#&=+-]` or `@`/`[`/`%` appears in authority.
- **Confidence:** **High**.

---

### 3. Incremental History Refresh (`since` Delta) + Zero-Copy `LineBuffer` (Memory Peak & Palette Refresh Latency)

- **What is slow or heavy, and why:**
  - Every single `PaletteController.show()` (`mac/Sources/LilChromiumApp/PaletteController.swift:116`) triggers `history.refresh()` → `history-query` with `text: "", maxResults: 0`, transferring the **entire 90-day history window** (3.5–10 MB JSON, 20k–45k items) from Chromium → SW → host → Unix socket → `LilChromiumApp`, decoding all items with `JSONDecoder`, and rebuilding a whole second `HistoryIndex` while the old one is still live.
  - `mac/Sources/LilChromiumApp/RelayClient.swift:128-145` + `mac/Sources/LilShared/Codec.swift:56-68` (`LineBuffer.append`) copies every 64 KB chunk into a temporary `Data`, reallocates the growing buffer, and copies the whole 7 MB line again via `buffer.subdata` (**18.84 ms** measured for 7 MB).
  - Rebuilding the full snapshot repeatedly while the previous `HistoryIndex` is live is the root cause of `LilChromiumApp`'s **308 MB peak** and **~28 MB of stranded empty/fragmented malloc pages** (`11.1 MB Malloc Large (empty)` + `16.7 MB DefaultMallocZone frag`, measured).
- **Cost now (measured):**
  - 40k items: `chrome.history.search` (~400 ms in Chromium) + `JSON.stringify` (10.4 ms) + host decode (12.7 ms) + `LineBuffer` (18.8 ms) + app `JSONDecoder` (59.8 ms) + `buildIndex` (157.9 ms) = **~660 ms** total and **~308 MB peak** on every single palette open.
- **The change & expected gain:**
  - **Part A (No protocol change — `RelayClient.readLine`):** Replace `LineBuffer` usage in `RelayClient.readLine` with direct `read()` into a single `Data` / `[UInt8]` buffer (scanning only `oldCount..<newCount` with `memchr` for `0x0A` and returning the buffer directly without `subdata` copy). Cuts `readLine` from **18.8 ms → <1 ms** and halves peak receive memory.
  - **Part B (Backwards-compatible contract extension in `docs/PROTOCOL.md`, `mac/`, `extension/`):**
    - Track in `background.js`: a `historyEpoch` (random per SW lifetime, incremented on `chrome.history.onVisitRemoved` or `history.windowDays` change) and `lastVisitTime` watermark.
    - Add optional `since?: number` and `epoch?: string` to `history-query`, and `epoch: string`, `delta?: boolean` to `history-result`.
    - When `PaletteHistory` already holds a snapshot from the same `browser` + `epoch` and the same `windowDays`, it sends `{ type: "history-query", id, text: "", maxResults: 0, since: lastMaxVisitTime - 1000, epoch }`.
    - When `epoch` matches, the worker runs `chrome.history.search({ text: "", maxResults: 0, startTime: since })` — returning only the **0–20 pages visited since the last open** (~1–3 KB JSON, **~1–3 ms** in Chromium!). If `epoch` mismatches (SW restarted, history deleted, `windowDays` changed), the worker falls back to a full-window response (`delta: false`).
    - On a `delta: true` reply with 0 changed items, `PaletteHistory` does **nothing** (0 allocations!). With N changed items, `Ranking.HistoryIndex` merges them (or refreshes full only once every few hours to age out 90-day expirations and update frecency decay).
  - **Expected gain:**
    - Warm palette open refresh: **~660 ms → ~5–15 ms (~97% reduction)**; IPC traffic **7 MB → <2 KB (~99.9% reduction)**.
    - `LilChromiumApp` peak memory on repeat opens: **308 MB → ~70–95 MB (~70% reduction)**, eliminating the 28 MB of stranded empty/fragmented malloc pages.
- **How to prove gain & no regressions:**
  - Gain: Instrument `PaletteHistory.refresh()` wall-clock time and `footprint` peak across 5 consecutive palette opens; verify `RelayHistoryTests` with delta + epoch mismatch cases.
  - No regression: Verify `chrome.history.onVisitRemoved` (both single-URL and `allHistory`) bumps `epoch` so browser-side history clears trigger a full refresh; verify `windowDays` change bumps `epoch`; verify older host/extension omitting `epoch` seamlessly gets full refresh.
- **Risk:** Subtle clock skew or frecency aging drift over long uptimes if full sync never runs. Mitigate with `since = lastSyncMs - 5000` (5 s overlap deduped by URL) and forcing a full sync if `now - lastFullSync > 6 hours`.
- **Confidence:** **High**.

---

### 4. Skip Multi-MB JSON Parsing & Buffer Copy in `lilchromium-host` (`main.swift`)

- **What is slow or heavy, and why:**
  - `mac/Sources/lilchromium-host/main.swift:221-240` runs `LilCodec.decode(LilMessage.self, from: data)` on **every** message from the extension — including 3.5–15 MB `history-result` payloads. `JSONDecoder` parses the entire multi-MB JSON payload into temporary Foundation/Swift structures just to read the two top-level strings `type` and `id`, then discards it.
  - Line 237-238 then executes `var line = data; line.append(0x0A)`, forcing a copy/reallocation of the entire multi-MB `Data` just to append one newline byte.
  - Also `mac/Sources/lilchromium-host/SocketServer.swift:203` spawns a new OS thread (`Thread.detachNewThread`, 512 KB stack) for every short-lived socket connection (`open`, `ping`, `close-button`, `history-query`), and `pendingHistory` (`main.swift:56`) never cleans up entries if a client disconnects before the reply arrives.
- **Cost now (measured):**
  - `PerfProtoTests` on 40k items (7 MB JSON): `LilCodec.decode(LilMessage.self)` takes **12.70 ms** per reply.
  - Live `lilchromium-host` (`pid 35370`): **21.5 MB peak** footprint and **6.6 MB steady footprint** with **3,149 KB (82%) stranded fragmentation** in `DefaultMallocZone` (`vmmap -summary`).
- **The change & expected gain:**
  - Add a ~40-line top-level UTF-8 JSON envelope scanner in `LilShared/Codec.swift` (`LilCodec.peekEnvelope(from: Data) -> LilMessage?`) that reads top-level `"type"` and `"id"` and returns as soon as both are found — falling back to `JSONDecoder` only for small messages or non-trivial escapes. Because `background.js:796` emits `{ type: "history-result", id: msg.id, items }`, `"type"` and `"id"` are in the first ~60 bytes, so the scanner never touches the multi-MB `items` array.
  - Add `SocketConnection.writeLine(payload: Data, appendNewline: Bool)` using `writev(fd, iov, 2)` (payload + static `[0x0A]`) to avoid copying `data`.
  - Replace `Thread.detachNewThread` in `SocketServer.swift:203` with a concurrent GCD queue or `DispatchSource.makeReadSource` (also removing any `pendingHistory` entry owned by `conn` on disconnect).
  - Move `FocusTrace.logOpen(line)` (`main.swift:142`, which double-decodes `OpenMessage`) to *after* `forwardToExtension(line, kind: "open")`.
  - **Expected gain:**
    - Host envelope routing on 7 MB `history-result`: **12.70 ms → 0.015 ms (850× faster, measured)**.
    - `lilchromium-host` footprint: **6.6 MB → ~2.8–3.5 MB (~50% reduction)**; peak **21.5 MB → ~4–6 MB** (or ~10 MB on cold full-window transfer).
    - Removes pthread-creation jitter (~0.3–1 ms) from `open` and time-critical `close-button` messages.
- **How to prove gain & no regressions:**
  - Gain: Benchmark `peekEnvelope` vs `decode` on 7 MB payload; measure `footprint -p` and `vmmap -summary` on a running scratchpad `lilchromium-host` after serving a 7 MB `history-result`.
  - No regression: Add unit tests in `MessageTests.swift` covering key ordering (`type`/`id` first, last, escaped strings, nested `"type"` inside `"items"`), `RelayHistoryTests`, and `swift test`.
- **Risk:** A naive string search could match `"type"` inside a nested object. Mitigate by tracking JSON brace/bracket depth and only reading keys at depth 1 (skipping strings with `\"` escapes properly), with `JSONDecoder` fallback if `type`/`id` aren't in the first 512 bytes.
- **Confidence:** **High**.

---

### 5. Cache Registry, `lastSize`, and Displays in `background.js`; Eliminate Pre-Create Serial IPC Waterfall & Drag Write Storm

- **What is slow or heavy, and why:**
  - `extension/background.js` has **zero in-memory caching** for `ephemeralWindows` (`getRegistry()`, line 816), `lastSize` (`getLastSize()`, line 901), and `chrome.system.display.getInfo()` (`clampBounds()`, line 921).
  - **On every lil open (`createLil`, lines 1138–1172):** executes **3–4 serial cross-process IPCs BEFORE calling `chrome.windows.create`**:
    1. `capturePriorContext()` (`background.js:1005`) unconditionally calls `await chrome.windows.getAll({})` even when `userIsInAnotherApp(supplied)` is `true` (line 1020) — throwing away `all` completely whenever `focusTraceActive()` is false (100% of real user opens from other apps!).
    2. `await getLastSize()` → `chrome.storage.local.get("lastSize")`.
    3. `await clampBounds(...)` → `chrome.system.display.getInfo()`.
    4. After `windows.create`: `registerWindow` runs only *after* `await bringLilForward(win)` (`lines 1193–1216`), blocking `isEphemeral` / `loadHoverbar` / `watchCloseKey` for the entire 50–150 ms fronting exchange.
  - **On ordinary browsing & window dragging (measured via instrumented production SW):**
    - 1 normal-tab navigation with 3 iframes triggers **4 `storage.local.get` + 2 `storage.session.get` + 1 `tabs.get` + 7 `contextMenus.update`** IPCs (even though 0 lils are involved and 0 menu items changed!).
    - Dragging a **normal** browser window (30 `onBoundsChanged` events): **30 `storage.local.get` + 60 `JSON.stringify(reg)`**.
    - Dragging a **lil** window (30 `onBoundsChanged` events): **30 `storage.local.get` + 59 `storage.local.set`** (~120 LevelDB writes/sec!).
    - Every 1-minute `lil-sweep` alarm with 0 lils open (`background.js:2332-2400`): runs `storage.local.get`, `windows.getLastFocused`, and **`indexedDB.open("lil-sleep")`** every minute forever.
    - `updateContextMenusForTab` (`background.js:3265-3290`) sends 7 unconditional `chrome.contextMenus.update` IPCs on every tab switch/navigation/focus change (and **14** on a lil open — twice in a row!).
    - `watchCloseKey` (`background.js:3120-3130`) linearly scans `[...windowTabs.keys()]` on every iframe commit across all normal tabs.
- **Cost now (measured IPC counts + estimated latency):**
  - Measured: 1 external lil open runs 1 `windows.getAll`, 4 `storage.local.get`, 1 `display.getInfo`, 14 `contextMenus.update`, 1 `storage.local.set`.
  - Estimated latency cost on link click → lil open: **~10–30 ms** serial IPC before `windows.create`, plus **50–150 ms** delayed overlay/close-key readiness while waiting for `bringLilForward`.
- **The change & expected gain:**
  1. **In-memory `registryCache`** (loaded once via a single `registryReady` promise, mutated inside `updateRegistry`, persisted only when dirty; invalidated by `chrome.storage.onChanged` for `REGISTRY_KEY` so `sleep.js`'s fallback stays consistent). Makes `isEphemeralWindow` / `isRegisteredLil` **synchronous O(1)** once warm.
  2. **In-memory `lastSizeCache`** + **in-memory `displaysCache`** (invalidated on `chrome.system.display.onDisplayChanged`).
  3. **Skip `chrome.windows.getAll({})` in `capturePriorContext`** when `userIsInAnotherApp(supplied) && !focusTraceActive()`. **(Needs live focus-loop re-verification.)**
  4. **Register lil in memory immediately after `windows.create`** (persist asynchronously alongside `bringLilForward`) so `isEphemeral` / `close-key.js` unblock immediately. **(Needs live focus-loop re-verification.)**
  5. **Debounce `windows.onBoundsChanged` persistence** (~200 ms) while updating `registryCache` and `lastSizeCache` immediately in memory; skip non-lil windows via synchronous `registryCache` check (0 IPCs on normal window drag!).
  6. **Diff `updateContextMenusForTab`** against `lastMenuState` (only call `chrome.contextMenus.update` for items whose `visible` or `title` changed: 14 → 0–5 on switch to lil, 7 → 0 on normal browsing).
  7. **Gate `back-ledger` (`background.js:2599-2613`) and `watchCloseKey` (`background.js:3120-3130`)** with an O(1) `tabToWindow` `Map` + synchronous `isEphemeralWindow` + `ledgerTabs` `Set`, eliminating all `storage.session.get` and `storage.local.get` calls on normal tabs.
  8. **Gate `runSweep` (`background.js:2332-2400`)**: when `registryCache` is empty and `hasStoredCaptures === false` (seeded once on SW wake), skip `windows.getLastFocused` and `idbOpen` completely. Replace `refreshContextIfStale`'s 100 ms polling loop (`background.js:229-232`) with a promise waiter, and skip `storeContext`/`broadcastContextToLils` if normalized context is unchanged.
  - **Expected gain:** Cuts pre-create serial IPCs on external lil open from **3–4 → 0** (**~10–30 ms** faster lil open), cuts normal-browsing SW IPCs by **~95–100%**, cuts lil-drag disk writes by **~98%** (59 → 1), and eliminates idle 1-minute IndexedDB opens.
- **How to prove gain & no regressions:**
  - Gain: Re-run the instrumented IPC counter script (verify 0 pre-create IPCs, 0 normal-tab storage IPCs, 0 normal-drag IPCs, 0 idle IDB opens) and time `openLil` end-to-end with `scripts/focus-loop.mjs`.
  - No regression: Run full `pnpm test` (330 tests, especially `worker.test.js`, `focus.test.js`, `back-ledger.test.js`, `sleep-page.test.js`) + live two-display `scripts/focus-loop.mjs`.
- **Risk:** Stale cache if `sleep.js` fallback modifies `ephemeralWindows` in `chrome.storage.local` directly; mitigated cleanly by subscribing to `chrome.storage.onChanged`. Focus-path changes (items 3 & 4) touch `createLil` and **must be live re-verified on two displays**.
- **Confidence:** **High**.

---

### 6. Tear Down SwiftUI Settings & Welcome View Hierarchies When Closed (`SettingsWindow.swift`, `WelcomeWindow.swift`)

- **What is slow or heavy, and why:**
  - `mac/Sources/LilChromiumApp/SettingsWindow.swift:49, 131-141` retains `SettingsWindowController.shared` forever once opened, and `SettingsPanesController.init` eagerly constructs **all 5** SwiftUI `NSHostingController` panes (`GeneralSettings`, `PaletteSettings`, `LilSettings`, `LilNapSettings`, `AboutSettings`) up front and keeps all 5 live in memory for the life of the process.
  - `mac/Sources/LilChromiumApp/WelcomeWindow.swift:10, 36` similarly retains `WelcomeWindowController.shared` and its SwiftUI `NSHostingController` forever after first run.
- **Cost now (measured in live `pid 1862` via `heap -s` and `vmmap -summary`):**
  - `SwiftUICore.PropertyList.Element` (+ Storage): **4.37 MB**
  - `AttributeGraph` malloc zones: **2.58 MB dirty + 2.14 MB swapped (4.72 MB)**
  - `SwiftUI.AnyTrackedValue` dict + `DisplayList` + `PlatformItemList` + `_NSGraphicsView` + `LeafViewResponder` + AutoLayout constraints + CoreUI/CoreAnimation backing stores: **~7–12 MB**
  - **Total estimated reclaimable while Settings/Welcome are closed:** **~15–20 MB** (of `pid 1862`'s 136 MB footprint).
- **The change & expected gain:**
  - In `WelcomeWindowController.windowWillClose` (`WelcomeWindow.swift:65`), nil out `WelcomeWindowController.shared` (window is almost never reopened after onboarding).
  - In `SettingsWindowController` (`SettingsWindow.swift:49, 111-114`): either release `SettingsWindowController.shared` in `windowWillClose` (AppKit already autosaves frame under `"LilChromiumSettings"` and `SettingsPanesController` already persists `"SettingsPane"` in `UserDefaults`, so reopening restores exact position and active pane), OR keep the `NSWindow` shell and lazily create only the selected pane's `NSHostingController` (swapping content on tab switch and clearing `contentViewController`'s SwiftUI views in `windowWillClose`).
  - **Expected gain:** Reclaims **~15–20 MB** of steady-state RAM whenever Settings/Welcome aren't open (~99.9% of app uptime), with zero visible change (reopening Settings takes ~15–30 ms to mount 1 SwiftUI pane instead of 5).
- **How to prove gain & no regressions:**
  - Gain: Measure `footprint -p` and `vmmap -summary` on a test build after opening Settings, closing Settings, and waiting 2s (before vs after).
  - No regression: Verify singleton behavior (⌘,, menu item, palette Settings row, `lilchromium://settings` all focus existing window when open and restore last pane + saved frame when reopened), ⌘1–⌘5 shortcuts, and `swift test`.
- **Risk:** `PROTOCOL.md:243` says "one controller and one window for the life of the process; every entry point reaches it, at the pane the user last had open." Releasing only the SwiftUI `NSHostingController` children on close (keeping the `NSWindowController`/`NSWindow` singleton) satisfies both the literal phrasing and the memory goal; or updating that sentence if releasing the controller is preferred. Note: SwiftUI framework dylibs (`__DATA`/`Swift Metadata`) stay loaded once opened (~5–6 MB floor until app restart), so lazily mounting 1 pane also saves RAM even on first open.
- **Confidence:** **High**.

---

### 7. Fast-Path `LilFronter.swift` & Cut Duplicate `CGWindowListCopyWindowInfo` IPCs *(Needs Live Two-Display Re-Verification)*

- **What is slow or heavy, and why:**
  - `mac/Sources/lilchromium-host/LilFronter.swift:41-76` polls WindowServer every 2 ms (up to 150 ms) waiting for the new lil window to appear on screen, calling **both** `CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements])` **and** `CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements])` on **every single iteration** (`lines 55-56`).
  - Measured on this Mac (`PerfBenchTests`): `optionOnScreenOnly` takes **1.98 ms** and `optionAll` takes **4.63 ms** → **6.61 ms of pure WindowServer IPC per poll iteration** (3.3× longer than the 2 ms sleep!).
  - Worse, `LilFronter` enters this polling loop even in three cases where the answer is already known at `t = 0` without waiting for the new lil to appear on screen:
    1. **Single-display Mac (`displays.count <= 1`)**: `.anotherDisplay` is mathematically impossible; `placement` can only ever return `.sameDisplay` (no `via`).
    2. **Multi-display Mac where the browser has no on-screen windows on any display other than `request.bounds`'s display**: `.anotherDisplay` is impossible; result is guaranteed `.sameDisplay`.
    3. **Multi-display Mac where the browser's top window IS on another display, AND `!windowFocus.canReachNewWindows`** (keyboard-only / first open after launch): `windowFocus.give(to:)` will immediately return `false`, so `lil.id` is never needed — `via` depends only on `request.bounds` and `topDisplay`!
  - Also `LilFronter.swift:83` allocates `UserDefaults(suiteName: "com.apple.spaces")` on every open (the setting only changes across login sessions).
- **Cost now (measured + estimated):**
  - **Measured:** **6.61 ms** per poll iteration (`1.98 ms` + `4.63 ms`).
  - **Estimated:** **15–60 ms** added latency on single-display opens, same-display opens, and keyboard-only cross-display opens while waiting for Chromium to commit the new window to WindowServer; **~2 ms per poll** wasted on the remaining cross-display `SLSCycleWindows` case.
- **The change & expected gain:**
  1. Cache `displaysShareOneSpace` at host startup (only changes on logout).
  2. Before entering `poll`, check `let displays = Self.displays()`. If `displays.count <= 1`, return `FocusLilMessage(id: request.id)` immediately (**0 ms**).
  3. Compute `lilDisplay = Self.display(forBounds: bounds, in: displays)` and read `onScreen` once. If no on-screen browser window exists on a different display than `lilDisplay`, return `FocusLilMessage(id: request.id)` immediately (**0 ms**).
  4. If the top on-screen browser window is on `topDisplay != lilDisplay` and `!windowFocus.canReachNewWindows`, return `FocusLilMessage(id: request.id, via: Self.origin(centering: request.bounds, on: topDisplay))` immediately without polling for `lil.id`!
  5. When polling *is* required (cross-display + `canReachNewWindows == true`), make **one** `CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements])` call per iteration and partition `onScreen` using `info[kCGWindowIsOnscreen as String] as? Bool == true` (cuts IPC from **6.61 ms → 4.63 ms** per poll, -30%).
  6. Replace `waitUntilFront`'s 2 ms polling (`LilFronter.swift:63-65`) with an async waiter on `NSWorkspace.didActivateApplicationNotification` (with the same 150 ms timeout and immediate pre-check).
  - **Expected gain:** **~15–60 ms** faster link-to-lil on 1-display, same-display, and keyboard-only cross-display opens; **~30% less WindowServer CPU/jitter** during cross-display `SLSCycleWindows` opens.
- **How to prove gain & no regressions:**
  - Gain: Measure `front-lil` → `focus-lil` round-trip in `LILFOCUS` trace timestamps before/after.
  - No regression: Run `swift test` (`LilFronterTests`, `WindowFocusTests`) AND **mandatory live re-verification on two real displays** via `node scripts/focus-loop.mjs` across the full open/close matrix (single-display, same-display, cross-display with click, cross-display keyboard-only, existing lil at identical bounds).
- **Risk:** **Focus-sensitive code (`ADR-0006`)**. Case 4 (`!canReachNewWindows` returning `via` immediately) could send `windows.update({left, top})` to Chromium before Chromium finishes initial window mapping — if Chromium ignores a move before first paint or resets bounds, `focusByWayOf` might fail. Case 3 must ensure a window already at `bounds` (the new lil itself) doesn't mask an underlying browser window on another display (check `onScreen.first(where: { $0.bounds != bounds })` or whether ANY browser window on another display sits above `lil`'s display). **Must be live-tested on two displays.**
- **Confidence:** **Medium-High** (high for items 1, 2, 5, 6; medium for items 3–4 pending two-display live test).

---

### 8. Pre-Warm Hoverbar History Index on Address Edit & Cut Artificial 120 ms Omnibox Debounce

- **What is slow or heavy, and why:**
  - In `extension/hoverbar/address.js:5, 150-155`, every keystroke waits `DEBOUNCE_MS = 120` ms before sending `{ action: "omnibox" }` to `background.js`.
  - On the first keystroke of a typing burst, `background.js:2749-2770` calls `chrome.history.search({ text: "", maxResults: 0, startTime })` (~400 ms in Chromium) + `buildHistoryIndex(items)` (**29.3 ms** on 20k / **59.6 ms** on 40k, measured in Node).
  - Total first-suggestion latency is **~550–580 ms**, even though ranking itself takes only **0.34–0.44 ms** (measured)!
- **Cost now:**
  - **Measured + estimated:** **120 ms** fixed debounce + **~400 ms** `chrome.history.search` + **30–60 ms** `buildHistoryIndex` + **0.4 ms** `rankHistory` = **~550–580 ms** for first suggestion, and **120+ ms** on every subsequent keystroke.
- **The change & expected gain:**
  - When `address.edit()` is called (`extension/hoverbar/address.js:23` — ⌘L or click), fire a fire-and-forget `{ action: "warmOmnibox" }` message to `background.js` that kicks off `loadHistoryIndex()` into `suggestionBurst` (which already auto-expires after 10 s idle so idle memory stays **0 bytes**!).
  - Replace `DEBOUNCE_MS = 120` in `address.js:5` with **0 ms** (or 16 ms single-frame coalesce) using single-flight / `ask !== asked` superseding (which `address.js:112-114` already implements!).
  - Also in `extension/ranking.js:113-122` (`startsWordIn`), remove `text.slice(start, starts[page + 1])` string allocation per matched page and use `text.indexOf(term, pos)` bounded by `end = starts[page + 1]`.
  - **Expected gain:** First hoverbar suggestion drops from **~550–580 ms → ~10–150 ms** (hiding the ~400 ms history load behind human ⌘L-to-first-keystroke latency); subsequent keystrokes drop from **~121 ms → ~1–16 ms (~90% faster)**. Zero added idle memory.
- **How to prove gain & no regressions:**
  - Gain: Measure timestamp from `input` event to `list.classList.add("open")` in a lil hoverbar (and in `extension/test/hoverbar.test.js`).
  - No regression: Run `pnpm test` (`hoverbar.test.js`, `ranking.test.js`).
- **Risk:** Low. If the user presses ⌘L solely to copy the URL and presses Esc, `warmOmnibox` triggers one history load that frees after 10 s (or immediately on `stop()` blur!). Sending a `dropOmnibox` or letting the 10 s TTL expire keeps idle memory at 0.
- **Confidence:** **High**.

---

### 9. SIMD16 Substring Search + Binary Search in `Ranking.swift` (8× Faster Keystroke Ranking)

- **What is slow or heavy, and why:**
  - `mac/Sources/LilChromiumApp/Ranking.swift:378-385` calls Darwin libc `memmem` over the contiguous `SearchText.bytes` buffer (3.6–5.8 MB). On macOS ARM64, `memmem` runs at ~1.5 GB/s (**2.42 ms** per worst-case query on 3.6 MB, measured — **34× slower** than V8's SIMD `indexOf` on non-matching queries like `"zyzzyva"`!).
  - `Ranking.swift:360` linearly walks `repeat { entry += 1 } while offset >= starts[entry + 1]` instead of binary-searching `starts`.
  - `PaletteModel.swift:506, 531` scans `index.origins` twice per keystroke (`origin(named:)` and `firstOrigin { hasPrefix }`).
- **Cost now (measured):**
  - 20k items (`ranking-timing.mjs`): **1.20 ms** mean / **1.41 ms** slowest (vs Node 0.34–0.44 ms).
  - 40k items (`PerfBenchTests` / `PerfProtoTests`): **2.33–2.42 ms** mean per keystroke.
- **The change & expected gain:**
  - Replace `memmem` in `SearchText.firstOffset` with a ~35-line Swift stdlib `SIMD16<UInt8>` first+last byte vectorized search (zero unsafe dependencies, pure Swift stdlib NEON).
  - Binary search `starts` when `offset >= starts[entry + 1]` (or check `entry + 1` first, then binary search).
  - Merge `origin(named:)` and `firstOrigin { hasPrefix }` into a single pass over `index.origins`.
  - **Expected gain (measured in `PerfProtoTests`):** 3.6 MB worst-case scan drops from **2.424 ms → 0.300 ms (8.1× faster, -88%)**.
- **How to prove gain & no regressions:**
  - Gain: Run `node scripts/ranking-timing.mjs` before/after (verify Swift matches or beats Node's 0.34–0.44 ms).
  - No regression: `swift test` (`HistoryRankingTests`, `PaletteAnyOrderTests`, `PaletteOriginTests`, `PaletteCompletionTests`).
- **Risk:** Very low (pure algorithmic replacement, bounded loop tail handles <16 remaining bytes).
- **Confidence:** **High** (already prototyped and measured at 8.1× speedup).

---

### 10. Eliminate Unnecessary Disk/Directory Scans on Hot `open` Path & `BrowserCatalog.scan()` on Main Thread

- **What is slow or heavy, and why:**
  - `mac/Sources/LilChromiumApp/RelayClient.swift:43-50` (`routedSockets()`) calls `LilConfig.load()` (reads + JSON-decodes `config.json`) AND `LilPaths.allSocketURLs()` (enumerates `~/.lilchromium/` and `stat()`s every entry) on **every** `open`, `ping`, and `history-query` — even when step 1 (`relay-<primaryBrowser>.sock`) succeeds immediately!
  - `mac/Sources/LilChromiumApp/PaletteController.swift:97` calls `LilConfig.load()` synchronously on the main thread on every palette open.
  - `mac/Sources/LilChromiumApp/BrowserCatalog.swift:18-32` calls `NSWorkspace.shared.urlForApplication(withBundleIdentifier:)` **22 times** + opens `Bundle(url:)` `Info.plist` for every installed browser **synchronously on the main thread** during app launch (`SettingsStore.init`), every Settings open (`reload()`), and every Settings/Welcome `windowDidBecomeKey` (**9.32 ms** measured in `PerfBenchTests`).
  - `mac/Sources/lilchromium-host/main.swift:336-359` spawns `/usr/bin/open` via `Process()` (fork + exec) for `open-external` and `open-settings`, even though `lilchromium-host` already links `AppKit` (`NSWorkspace.shared.open`).
  - `mac/Sources/LilChromiumApp/CloseButtonWatcher.swift:38-46` calls `NSWorkspace.shared.frontmostApplication` + linear 22-item `BrowserTable.slug` scan on every left-mouse-down across the entire macOS desktop.
- **Cost now:**
  - **Measured:** `BrowserCatalog.scan()` = **9.32 ms** main-thread stall on launch & every Settings open/focus.
  - **Estimated:** `routedSockets()` = **~0.5–2 ms** per `open` (higher on cold FS cache); `/usr/bin/open` spawn = **~15–40 ms** on cross-browser promote / Settings-from-lil; `CloseButtonWatcher` contributes to `LilChromiumApp`'s **27.78 s** cumulative CPU over 9.7 h.
- **The change & expected gain:**
  - In `RelayClient.sendOpen` / `ping` / `blockingHistoryWindow`: try `relay-<primaryBrowser>.sock` **first** using cached `primaryBrowser` (from `SettingsStore` / stat-mtime-cached `LilConfig`), and only call `LilPaths.allSocketURLs()` if primary connect fails!
  - Run `BrowserCatalog.scan()` off the main thread in `SettingsStore.refresh()` and `AppDelegate` startup, publishing the updated `knownBrowsers` only if changed (eliminates 9.32 ms main-thread hitch on launch and Settings open/focus).
  - In `lilchromium-host/main.swift:336-359`: use `NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: .init())` instead of `Process("/usr/bin/open")` (saves **~15–40 ms** on cross-browser promote and Settings-from-lil).
  - In `CloseButtonWatcher`: observe `NSWorkspace.didActivateApplicationNotification` (or share `OpenRouter`'s observer) to cache `frontBrowser: (slug: String, pid: pid_t)?` (O(1) dictionary lookup on bundleId) — when a non-browser app is frontmost, every click returns in ~10 ns with zero `NSWorkspace` IPC!
- **How to prove gain & no regressions:**
  - Gain: Benchmark `sendOpen` socket latency, Settings open time, and `open-external` dispatch time.
  - No regression: `swift test` (`RoutingOrderTests`, `BrowserCatalogTests`, `CloseButtonWatcherTests`, `SettingsActionTests`).
- **Risk:** Very low. `SettingsStore` already owns `config.json` writes in-app; stat-mtime caching `LilConfig` ensures host `whitelist-op` edits are still picked up immediately.
- **Confidence:** **High**.

---

### 11. Bound `FaviconCache` Memory + Eliminate Duplicate `URLCache` & Unbounded Collections

- **What is slow or heavy, and why:**
  - `mac/Sources/LilChromiumApp/FaviconCache.swift:47` uses `NSCache<NSString, NSImage>()` with **no `countLimit` and no `totalCostLimit`** — decoded 64×64 bitmaps accumulate without bound until OS memory pressure.
  - `FaviconCache.swift:34` uses `URLSessionConfiguration.default`, which creates a persistent `URLCache` (in-memory + SQLite — `vmmap` shows 512 KB SQLite Page Cache + 161 KB `SecCertificate`) *on top of* `FaviconCache`'s own `~/.lilchromium/favicons/` PNG disk cache (double-caching every favicon!), and `~/.lilchromium/favicons/` has no size/age eviction and grows monotonically forever.
  - `FaviconCache.swift:84` calls `FileManager.default.fileExists(atPath:)` synchronously on the main thread for every visible row on cold open.
  - Unbounded sets/maps in the extension:
    - `extension/background.js:1728`: `linkOwnedTabIds` `Set` never deletes closed tabs.
    - `extension/background.js:2406`: `dirtyTabs` `Set` never deletes closed tabs.
    - `extension/hoverbar/icons.js:78`: `seen` `Map` caches base64 favicon data URLs per lil indefinitely without cap.
    - `extension/background.js:494`: `askToFront` never clears its 400 ms `setTimeout` when `focus-lil` arrives early.
- **Cost now:**
  - **Measured:** 512 KB SQLite page cache + 161 KB `SecCertificate` + `CGImage` / `ImageIO` buffers (~2 MB in `pid 1862`); unbounded growth over months.
- **The change & expected gain:**
  - Set `memory.countLimit = 250` (and `totalCostLimit = 8 * 1024 * 1024`) in `FaviconCache`.
  - Switch `FaviconCache.shared` to `URLSessionConfiguration.ephemeral` with `config.urlCache = nil` (our own disk cache in `~/.lilchromium/favicons/` already persists icons).
  - Add a simple background eviction pass on app launch (e.g., if `~/.lilchromium/favicons/` exceeds 500 files, delete least-recently-used beyond 500) so disk storage is bounded.
  - Delete `tabId` from `linkOwnedTabIds` and `dirtyTabs` inside `chrome.tabs.onRemoved`; cap `seen` in `hoverbar/icons.js` at 64 entries (FIFO eviction); `clearTimeout` in `askToFront`.
  - **Expected gain:** **~1–4 MB** immediate reduction in `LilChromiumApp` + eliminates every unbounded memory and disk leak across the codebase.
- **How to prove gain & no regressions:**
  - Gain: Inspect `vmmap` for absence of `SQLite Page Cache` and verify `FaviconCacheTests` + eviction test.
  - No regression: `swift test` (`FaviconCacheTests`) + `pnpm test`.
- **Risk:** Very low.
- **Confidence:** **High**.

---

### 12. Lazy-Load `hoverbar/*.js` on First Reveal & Optimize Lil Nap Screenshot Memory

- **What is slow or heavy, and why:**
  - **Hoverbar scripts (`extension/overlay.js:84`):** Every lil page eagerly sends `{ action: "loadHoverbar" }` on load, injecting and parsing **59.5 KB** across 7 files (`hoverbar/{icons,style,menu,feedback,bookmark,address,bar}.js`, measured) even if the user reads the lil and closes it without ever touching the hoverbar.
  - **Lil Nap (`extension/background.js:1987, 2000-2016`, `extension/sleep.html:17-32`, `extension/sleep.js:135-145`):**
    1. `sleep.js:135` keeps the `blob:` object URL alive until `beforeunload` instead of revoking it on `shot.onload` (retaining both the compressed Blob and decoded bitmap).
    2. `captureVisibleTab` captures at full 2× Retina resolution (e.g. 2200×1600 px → **14.1 MB** uncompressed RGBA bitmap), and `sleep.html` applies live CSS `filter: saturate(0.9)` + `#tint { backdrop-filter: blur(2px) }` (another ~14–28 MB of compositor offscreen textures) — **~28–42 MB GPU/bitmap RAM per napping lil** (estimated), ironically in a feature meant to save memory!
    3. `dataUrlToBlob` (`background.js:2000-2016`) uses a JS `atob` + char-by-char copy loop creating two huge intermediate JS strings.
- **Cost now:**
  - **Measured:** 59.5 KB JS parsed per lil page load even when hoverbar is never shown.
  - **Estimated:** ~28–42 MB decoded bitmap + compositor textures + 150–400 KB IDB Blob per napping lil.
- **The change & expected gain:**
  - **Lazy `loadHoverbar`**: In `overlay.js`, defer `send({ action: "loadHoverbar" })` until the pointer first enters the reveal zone (`t = 0 ms`, so the ~5–15 ms script injection completes well inside the existing **80 ms** `REVEAL_DELAY_MS` with **0 ms** added hover-reveal latency!), or on first ⌘L / incognito toast.
  - **Nap Blob revocation & fast decode**: In `sleep.js:136`, revoke `objectUrl` in `shot.addEventListener("load", ..., { once: true })`. Replace `dataUrlToBlob` loop with `await (await fetch(dataUrl)).blob()`.
  - **Nap 1× downscale + baked blur (optional, see caveat below)**: In `sleepLil`, downscale the 2× Retina capture to 1× CSS dimensions and bake `saturate(0.9) blur(2px)` into the JPEG via `OffscreenCanvas` (`convertToBlob({ type: "image/jpeg", quality: 0.65 })`) while keeping `#tint` as a live plain `rgba(..., 0.55)` overlay (so `sleep.tint` config changes on restore still work!) and removing `backdrop-filter: blur(2px)` + `filter: saturate(0.9)` from `sleep.html`. Cuts decoded bitmap + compositor memory per napping lil by **~75–85%** (~28–42 MB → **~3.5 MB**) and IDB Blob size by **~4×**.
- **How to prove gain & no regressions:**
  - Gain: Inspect `chrome://task-manager` GPU + renderer memory for a napping lil before/after, and IDB Blob byte size; verify 0 `loadHoverbar` IPCs on lils closed without hovering.
  - No regression: `pnpm test` (`hoverbar.test.js`, `overlay.test.js`, `sleep-page.test.js`) + visual side-by-side check of a napping lil at normal and resized dimensions.
- **Risk:**
  - First ⌘L press on a fresh lil that was never hovered pays ~5–15 ms one-time `loadHoverbar` latency (imperceptible vs typing).
  - *Caveat on 1× nap downscale:* Visually identical at original size because `blur(2px)` already removes sub-1× detail on Retina, but if a user significantly enlarges a napping lil window (`object-fit: cover`), a 1× image is slightly softer than 2×. If strict visual identity on enlarged napping lils is required, keep 2× capture and still apply `URL.revokeObjectURL` on `load` + `fetch(dataUrl).blob()`.
- **Confidence:** **High** (lazy hoverbar & Blob revoke); **Medium-High** (1× nap downscale pending visual sign-off).

---

## Rejected Because It Compromises Something

These ideas were evaluated and **rejected** because they violate the zero-compromise rule:

1. **Drop `HistoryIndex` / `SearchText` from RAM when Palette closes:** Would save ~12–16 MB steady-state RAM in `LilChromiumApp`, but breaks instant (~1 ms) opening rows and forces a ~50–150 ms stall on cold open or first keystroke.
2. **Shorten or remove Palette open/close animations (`0.14 s` / `0.10 s`) or Hoverbar `80 ms` hover intent / `160 ms` slide:** Explicitly specified in `docs/PROTOCOL.md:208, 234`; removing them degrades UX and causes accidental hoverbar triggers on top-edge web UI.
3. **Cap `history-query` `maxResults` (e.g. 3,000 items instead of full 90-day window):** Cuts memory and IPC size, but regresses issue #41 (drops history older than ~19 days).
4. **Replace `sleep.html` Lil Nap with Chromium's native `chrome.tabs.discard()`:** Would eliminate the nap screenshot and `sleep.html` renderer (~15–30 MB/lil), but destroys the Lil Nap visual UX (tinted frosted screenshot, mascot card, bounded wake transition in `PROTOCOL.md`).
5. **Strip `AppKit` from `lilchromium-host` to drop its ~2.5 MB baseline:** `lilchromium-host` depends on `NSWorkspace` activation/termination notifications (`ADR-0004`) to restore external apps autonomously without Accessibility permission.
6. **Remove `confirmKey` (100 ms check) or cross-display `focusByWayOf` (`via`) in `background.js`:** Directly regresses live-verified multi-display focus discipline and unsaved-changes dialog handling (`ADR-0006`).
7. **Truncate `SearchText` below 255 chars or simplify diacritic folding:** Violates `ADR-0005` and `fixtures/history-ranking.json` parity with Firefox Places.

---

## What Could Not Be Measured (and Why)

1. **Live Chromium renderer / V8 isolated-world RAM per ordinary tab & per active/napping lil:** Measuring per-tab Blink/V8 isolated-world overhead and live `sleep.html` GPU compositor textures requires driving the user's real browser session or launching a separate GUI Chromium instance with the unpacked extension, which is disallowed (no opening windows, taking focus, signaling user's browser, or reading profile data). Estimated from Chromium/Blink architecture and exact pixel dimensions (`2200×1600×4`).
2. **Live end-to-end link-click → lil-visible-and-typeable timing & two-display `LilFronter` wait duration:** Requires opening real browser windows and moving keyboard focus across two displays (`scripts/focus-loop.mjs`). Baseline (129–298 ms) is taken from earlier live tests on this branch; sub-components (`CGWindowListCopyWindowInfo`, `BrowserCatalog.scan`, extension IPC counts) were measured directly.
3. **Live `chrome.history.search` SQLite wall-clock time on the user's real profile:** Disallowed to read user browsing history or profile data. Baseline (~400 ms for 12,400 items on Helium) comes from the documented measurement in `RelayClient.swift:331`; all Swift/Node serialization, decoding, and indexing costs were measured on deterministic 20k/40k synthetic datasets matching PID 1862's live `SearchText.bytes` scale.
4. **Live `LilChromiumApp` steady-state footprint *after* closing a torn-down `SettingsWindowController`:** Opening and closing the real GUI Settings window is disallowed (opens windows / takes focus). Reclaimable savings (~15–20 MB) are estimated directly from PID 1862's live `heap -s` and `vmmap -summary` SwiftUI + `AttributeGraph` + graphics allocations.
