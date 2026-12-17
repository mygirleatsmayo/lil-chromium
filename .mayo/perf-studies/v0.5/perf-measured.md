# Lil Chromium Measured Performance & Memory Report

**Worktree:** `/Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-4d5a7273-0b37746805021978`  
**Branch:** `test/measure-perf-ideas` (base: `next` @ `5c6383d`)  
**Machine:** Apple Silicon Mac, macOS 27.0.1 (`26A434`), 4 displays (primary 3840×2160 @ 1×, built-in 1800×1169 @ 2×, top 3840×2160 @ 1×, left 1080×1920 @ 1×), Xcode / Swift 6.4.2, Node v26.15.0, Google Chrome 159.0.8154.60.  
**Isolation:** Temporary `perf` channel (`/Applications/Lil Chromium Perf.app`, `com.lilchromium.perf`, `~/.lilchromium-perf`, throwaway Chrome profiles with `<profile>/NativeMessagingHosts/`, deterministic synthetic 40k SQLite history, local `*.localhost` HTTP server). Owner's `Lil Chromium Next.app`, `LilChromium.app`, Helium, and real profiles untouched.

---

## 1. Real Baselines on This Mac (Base `5c6383d`)

### 1.1 User-Perceived Latency Baselines

| Path | Condition | Runs | Median | Min – Max | p90 | Notes / Hop Breakdown |
|---|---|---:|---:|---:|---:|---|
| **Link click → lil visible & takes typing** | Same display (`near`) | 6 (15 total w/ run 1) | **110.1 ms** | 84.2 – 161.7 ms | 141.4 ms | `NSWorkspace.open` → SW ~16 ms, `swPre` **2.0 ms**, `windows.create` **31.5 ms**, `front-lil` RT **34.5 ms**; 6/6 focus+key pass |
| **Link click → lil visible & takes typing** | Cross-display w/ click (`far-click`, `SLSCycleWindows`) | 6 (15 total) | **111.6 ms** | 107.7 – 123.4 ms | 120.6 ms | `swPre` **1.0 ms**, `windows.create` **33.0 ms**, `front-lil` RT **58.0 ms**, `via=0/6`; 6/6 focus+key pass |
| **Link click → lil visible & takes typing** | Cross-display kbd-only (`far-kbd`, `via` hop) | 6 | **118.9 ms** | 108.9 – 130.2 ms | 129.2 ms | `swPre` **1.0 ms**, `windows.create` **33.0 ms**, `front-lil` RT **38.0 ms**, `via=6/6`; 6/6 focus+key pass |
| **Lil close → prior window takes keys** | ⌘W (`close-key.js`) | 7 | **17.2 ms** | 13.8 – 18.6 ms | 18.4 ms | 7/7 focus+key pass, 0 sibling rise |
| **Lil close → prior window takes keys** | Red button press (85 ms hold) | 4 | **20.7 ms** (from press) | 15.3 – 24.7 ms | 23.7 ms | Focus returns ~65 ms *before* button release; 4/4 pass |
| **Lil close → prior window takes keys** | Hoverbar Close Lil (`closeLil`) | 7 | **10.6 ms** | 7.2 – 16.6 ms | 15.7 ms | 7/7 focus+key pass |
| **Palette shortcut → visible & typeable** | Warm (`⌃⌥⇧⌘P`) | 5 | **60.2 ms** (cold: 125.1 ms) | 30.7 – 67.7 ms | 65.2 ms | Includes fade-in threshold (`alpha > 0`); field accepts key immediately; 140 ms animation is contract |
| **Palette keystroke → rows** | Live AX poll (40k items) | 6 | **47.5 ms** | 43.1 – 72.7 ms | 61.2 ms | Includes AX readback + AppKit redraw; see §1.4 for pure ranking micro-baseline |
| **Palette refresh (40k synthetic Chrome SQLite)** | Cold (1st open) | 1 | **~968 ms** | — | — | `chrome.history.search` **455.1 ms**, `JSON.stringify` **24.2 ms**, 7.08 MB JSON (`7,084,366 B`) |
| **Palette refresh (40k synthetic Chrome SQLite)** | Warm (opens #1–5) | 5 | **495.6 ms** search (`~542 ms` to SW reply) | 415.8 – 517.4 ms | 516.8 ms | Re-fetches all 40,000 items / 7.08 MB on every open |
| **Hoverbar pointer reveal** | Top-edge move → `.bar.show` | 5 | **96.1 ms** | 89.3 – 103.7 ms | 102.9 ms | 80 ms contract intent delay + ~16 ms mount (+ 160 ms CSS slide) |
| **Hoverbar ⌘L reveal & focus** | Keydown → `.bar.show` + input focused | 5 | **~12.3 ms** | 12.1 – 14.0 ms | 13.4 ms | Direct HID ⌘L |
| **Hoverbar first omnibox suggestion** | 40k history, +200 ms human pause after ⌘L | 5 | **1,109 ms** | 980 – 1,212 ms | 1,181 ms | 120 ms debounce + full `history.search` + `buildHistoryIndex` + IPC/DOM |
| **Hoverbar subsequent keystroke suggestion** | Next keystroke in same burst | 5 | **142 ms** | 135 – 144 ms | 143.6 ms | 120 ms debounce + ~22 ms IPC/rank/DOM |
| **Settings window open** | First open / Reopen | 1 / 1 | **181.4 ms** / **84.1 ms** | — | — | Eagerly builds all 5 SwiftUI panes on 1st open |

### 1.2 Memory Baselines (Physical Footprint via `footprint` & `proc_pid_rusage`)

| Component | Scenario | Measured Steady (`phys_footprint`) | Measured Peak | Notes |
|---|---|---:|---:|---|
| **`LilChromiumApp` (`perf`, 40k synthetic)** | Fresh launch (no palette/settings) | **18.0 MB** | 18.0 MB | Clean AppKit `LSUIElement` floor |
| **`LilChromiumApp` (`perf`, 40k synthetic)** | After 1st (cold) palette open | **113.0 MB** | 113.0 MB | +95 MB jump on first 40k history load! |
| **`LilChromiumApp` (`perf`, 40k synthetic)** | After 6 palette opens (ratchet!) | **185.0 MB** | 185.0 MB | **Ratchets +7–33 MB per open**: 113→146→158→170→178→185 MB |
| **`LilChromiumApp` (`perf`, 40k synthetic)** | Settings opened (5 panes) → closed (+2.5s) | **210.0 MB** → **211.0 MB** | 211.0 MB | **+25.0 MB** for Settings; **0 MB** reclaimed on close |
| **`LilChromiumApp` (owner's live `Next`, pid 1862)** | 9.7h uptime (read-only snapshot) | **136.0 MB** | **308.2 MB** | 89 MB Malloc Small + 19 MB Malloc Large; 19.0 MB zone frag |
| **`lilchromium-host` (`perf`, 40k synthetic)** | Fresh → 1st open → 2nd–6th open | **3.94 MB** → **19.0 MB** → **31.0 MB** | **31.0 MB** | **+27 MB stranded** after 7 MB `history-result` decodes! |
| **`lilchromium-host` (owner's live `Next`, pid 35370)** | 4.7h uptime (read-only snapshot) | **7.86 MB** | **21.5 MB** | 4.26 MB Malloc Small (mostly stranded frag) |
| **Ordinary browser tabs (20 distinct `*.localhost`)** | Baseline extension loaded (`active: false`) | **482.9 MB** renderers (24 procs, 20.1 MB/proc); **833.5 MB** total | — | Triggered **142** `storage.local.get`, **40** `storage.session.get`, **14** `contextMenus.update`, **20** `isEphemeral` IPCs! |
| **Open lils (`*.localhost/rich`, 1100×800)** | 1 / 5 / 10 open lils (delta over base 450.6 MB) | **+17.3 MB** / **+116.9 MB** / **+236.9 MB** | — | ~23.7 MB/lil (~17.6 MB renderer + ~4.4 MB GPU); eagerly sent 10 `loadHoverbar` + 210 `contextMenus.update` IPCs |
| **Napping lils (same 1 / 5 / 10 lils napped)** | All 10 lils on `sleep.html` (delta over base) | **+228.4 MB** total for 10 napping lils! | — | **Shock finding:** Renderers drop 294→94 MB (-200 MB), all 10 `sleep.html` share 1 ext-renderer (48.6 MB), **BUT GPU explodes 96.6→316.4 MB (+263.5 MB over base = +26.3 MB/lil!!)** Net savings of Lil Nap on 10 lils: **only 8.5 MB (3.6%)!** IDB blobs: 98.6 KB avg (1× display). |

### 1.3 Idle CPU, Wakeups, Disk Writes & Drag Storm Baselines

| Scenario | Metric | Baseline Measured |
|---|---|---|
| **Idle 65s (0 lils, `perf` channel)** | `LilChromiumApp` | **0.05 ms CPU (0.000%)**, 0 idle wkups/min, 2.8 intr wkups/min, 0 KB disk write |
| **Idle 65s (0 lils, `perf` channel)** | `lilchromium-host` | **0.00 ms CPU (0.000%)**, 0 idle wkups/min, 0 intr wkups/min, 0 KB disk write |
| **Idle 65s (0 lils, `perf` channel)** | Extension SW (`lil-sweep` 1-min alarm) | **1 `storage.local.get` + 1 `indexedDB.open("lil-sleep")`** every minute forever even with 0 lils |
| **Normal window drag (30 `onBoundsChanged`)** | SW storage IPCs | **30 `storage.local.get`**, 0 `set` |
| **Lil window drag (30 `onBoundsChanged`)** | SW storage IPCs | **29 `storage.local.get`**, **58 `storage.local.set`** (~2 LevelDB writes per drag frame!) |

---

## 2. Per-Idea Prototype Measurements (Measured Alone vs Base `5c6383d`)

### Idea 7 — Fast-Path `LilFronter.swift` & Cut Duplicate `CGWindowListCopyWindowInfo` IPCs

- **Tests:** `swift test` 299/299 pass, `pnpm test` 330/330 pass.
- **Critical live bug discovered in original proposal:** `perf-findings.md` proposed merging `.optionOnScreenOnly` + `.optionAll` into a single `.optionAll` call filtered by `kCGWindowIsOnscreen == true`. Live macOS 27.0.1 testing proved `.optionAll` returns windows in **descending window-ID order, NOT front-to-back Z-order** (`sameOrder=false`). That sub-idea broke cross-display focus **12/12 times** (`0/6 far-click`, `0/6 far-kbd`).
- **Corrected prototype** (kept `.optionOnScreenOnly` Z-order, added cached `displaysShareOneSpace`, single-display fast path, same-display fast path, `!canReachNewWindows` immediate `via` fast path, async `NSWorkspace.didActivateApplicationNotification` wait):
  - **Focus correctness (live 2 displays):** 18/18 open pass (`6/6 near`, `6/6 far-click`, `6/6 far-kbd` with `via=6/6`), 18/18 close pass.
  - **`front-lil` → `focus-lil` internal round-trip (6 runs each):**
    - `near`: **34.5 ms → 7.5 ms** (-27.0 ms, -78%; min–max 7–19 ms)
    - `far-kbd` (`via`): **38.0 ms → 7.0 ms** (-31.0 ms, -82%; min–max 6–9 ms)
    - `far-click` (`SLSCycleWindows`): **58.0 ms → 73.0 ms** (+15.0 ms — async notification + extra pre-check was slower than 2 ms poll!)
  - **User-perceived end-to-end (`link click → lil visible & takes typing`, 6 runs each):**
    - `near`: **110.1 ms → 117.9 ms** (min–max 96.4–135.7 ms) — **no measurable gain**
    - `far-click`: **111.6 ms → 125.4 ms** (min–max 104.1–155.8 ms) — **slightly slower**
    - `far-kbd`: **118.9 ms → 112.9 ms** (min–max 84.7–135.2 ms, IQR 19.4 ms) — **within noise (~-6 ms)**
  - **Why:** Chromium's new popup window creation + initial compositor commit (~65–80 ms) runs *in parallel* with `LilFronter`'s 35 ms poll. Answering `focus-lil` 27–31 ms earlier simply queues `windows.update({focused: true})` before Chromium finishes painting the window.
- **Cost & Risk:** +88/-11 lines in ADR-0006's most fragile focus-arbitration code.
- **Verdict:** **Skip** (only the trivial 1-line `displaysShareOneSpace` static `let` cache and `displays.count <= 1` guard are free; the fast-path/async-wait/single-IPC changes yield **no measurable end-to-end gain** and carry focus-regression risk).

### Idea 5 — Cache Registry, `lastSize`, and Displays in `background.js`; Eliminate Drag Write Storm & Normal-Browsing IPC Flood

- **Tests:** `pnpm test` 330/330 pass (added `storage.onChanged` & `display.onDisplayChanged` support to mock `extension/test/chrome.js`).
- **Focus correctness (live 2 displays):** 18/18 open pass (`6/6 near`, `6/6 far-click`, `6/6 far-kbd` with `via=6/6`), 18/18 close pass.
- **Measured Before vs After:**
  - **Pre-create SW IPCs (`swPre` before `windows.create`):** `near` **2.0 → 0.0 ms**, `far-click` **1.0 → 0.0 ms**, `far-kbd` **1.0 → 0.0 ms** (6 runs each).
  - **End-to-end link click → lil visible & typeable (6 runs each):** **no measurable gain** (`near` 110.1 → 132.0 ms, `far-click` 111.6 → 131.4 ms, `far-kbd` 118.9 → 128.9 ms — baseline `swPre` was already 1–2 ms, not the 10–30 ms estimated).
  - **20 ordinary browser tabs SW IPCs:**
    - `storage.local.get`: **142 → 0 (-100%)**
    - `storage.session.get`: **40 → 0 (-100%)**
    - `contextMenus.update`: **14 → 1 (-93%)**
  - **10 open lils SW IPCs:**
    - `storage.local.get`: **140 → 0 (-100%)**
    - `contextMenus.update`: **210 → 24 (-89%)**
  - **Drag storm (30 `onBoundsChanged` events):**
    - Normal browser window: `storage.local.get` **30 → 0 (-100%)**, `set` 0 → 0
    - Lil window: `storage.local.get` **29 → 0 (-100%)**, `storage.local.set` **58 → 4 (-93%)** (leading + trailing 200 ms throttle preserves immediate single-move persistence)
  - **Idle 65s:** `storage.local.get` **1 → 0** (`idbOpen` drops to 0 once `hasStoredCaptures` is known false).
- **Cost & Risk:** +241/-76 lines in `extension/background.js` (plus 14 lines in test mock). Note: registering a lil *before* `bringLilForward` initially caused a `focus.test.js` regression where `focusByWayOf`'s temporary `via` move triggered `onBoundsChanged` and overwrote stored `bounds` — required guarding `lilsComingForward > 0` in `onBoundsChanged`. Skipping the `createLil` reorder avoids that risk altogether with zero loss.
- **Verdict:** **Do** (in-memory caches, leading+trailing drag throttle, context-menu diff, normal-tab `back-ledger`/`watchCloseKey` gating, idle sweep gating). Skip moving registration before `bringLilForward`.

### Idea 1 — Remove Static `content_scripts`; Inject `overlay.js` Dynamically Only Into Lil Tabs

- **Tests:** `pnpm test` 330/330 pass (updated `overlay-harness.js` & `moved-tab.test.js` to drive injection through `chrome.scripting.executeScript` and assert `workerListeners: 0` on ordinary tabs).
- **Measured Before vs After (paired 5-trial A/B × 20 distinct-origin `*.localhost` ordinary tabs, identical `chrome.tabs.create({ active: false })`):**
  - **Extension isolated worlds per ordinary tab (CDP `Runtime.enable`):** **1 → 0 (-100%)** across 5/5 trials.
  - **`isEphemeral` SW IPCs per 20 ordinary tabs:** **20 → 0 (-100%)** across 5/5 trials.
  - **Renderer memory per added ordinary tab renderer:**
    - Baseline: median **18.49 MB/tab** (mean 18.48 MB, min–max 18.09–18.88 MB, IQR 0.60 MB)
    - Idea 1: median **17.85 MB/tab** (mean 18.01 MB, min–max 17.75–18.45 MB, IQR 0.31 MB)
    - **Measured saving:** **~0.48–0.63 MB per ordinary tab renderer** (**-12.4 MB median / -16.2 MB mean** across 20 tabs; **-15 to -30 MB** across 30–50 real tabs). *(Note: `perf-findings.md` estimated 0.8–2.5 MB/tab; real Chrome 159 on Apple Silicon is ~0.5–0.6 MB/tab.)*
  - **Total Chrome process-tree delta for 20 ordinary tabs:** median **392.1 MB → 380.4 MB** (-11.7 MB; mean 391.3 → 377.6 MB, -13.7 MB).
  - **Lil hoverbar reveal verification (3 runs):** 3/3 pass, pointer reveal median **100.5 ms** (vs 96.1 ms baseline), ⌘L median **15.4 ms** — no regression.
- **Cost & Risk:** +94/-31 lines across `manifest.json`, `background.js`, `overlay.js`, and 2 test files. Two subtle pitfalls caught and handled: (1) `onAttached`/`onCommitted` listeners must call `void ensureOverlay(...)`, not `await`, to avoid deadlocking against `lilCreationSettled` when a mock/tab-create fires `onAttached` inline; (2) dynamically injecting `overlay.js` on Send-to-Lil means `check === 1` on an already-used page, so `startFormDirtyTracking` must scan existing modified inputs on initial mount (after `DOMContentLoaded` if still loading).
- **Verdict:** **Do** — eliminates 100% of isolated worlds, 14.5 KB JS parse/compile, and `isEphemeral` IPCs on every ordinary web page, saving ~0.5–0.6 MB per distinct-origin tab with zero functional compromise.

### Idea 12 — Lazy `loadHoverbar` + Baked-Blur 1× Lil Nap Captures

- **Tests:** `pnpm test` 330/330 pass (2 overlay tests needed `await flush()` after cold un-hovered ⌘L because first-time `loadHoverbar` becomes async).
- **Measured Before vs After:**
  - **Eager `loadHoverbar` IPCs before hover/⌘L (10 open lils):** **10 → 0 (-100%)**; also **0/5** before hover in `bench-hoverbar`.
  - **Open lil memory (10 open lils, delta over base):** **+236.9 MB → +231.8 MB** (~0.5 MB/lil saved; 1/5/10 lils: +17.3→+16.1, +116.9→+112.5, +236.9→+231.8 MB).
  - **Hoverbar pointer reveal (n=5, cold per lil):** **96.1 ms → 99.9 ms** (min–max 94.8–102.8 ms, IQR 2.2 ms) — ~3.8 ms delta hidden inside the 80 ms intent delay; warm ⌘L **12.3 → 15.2 ms**.
  - **Lil Nap IDB capture size (10 lils, 1× 1100×800 display):** **98.6 KB → 46.5 KB avg (-53%)**, total **986 KB → 465 KB** (on 2× Retina displays the 1× downscale cuts blob size even further).
  - **Lil Nap GPU & total Chrome memory (10 napping lils, delta over base):**
    - Baseline: total **+228.4 MB** (`gpu +263.5 MB`, `renderers 93.7 MB`, `ext-renderer 48.6 MB`)
    - Idea 12: total **+265.1 MB** (`gpu +306.7 MB`, `renderers 105.1 MB`, `ext-renderer 58.7 MB`)
    - **Shock finding: NO GPU RAM saving** from removing `#tint { backdrop-filter: blur(2px) }` + `#shot { filter: saturate(0.9) }` + revoking `objectUrl` + baking blur via `OffscreenCanvas` (in fact `OffscreenCanvas` + `createImageBitmap` added +43 MB transient GPU memory!). Both baseline and Idea 12 spiked GPU by **+267–285 MB on the very first napped lil** — likely `captureVisibleTab` GPU readback pool + `.card { backdrop-filter: blur(24px) saturate(1.4) }` in `card.css`. *(Will isolate the GPU spike off-screen after screen-dependent tests.)*
- **Cost & Risk:** +84/-17 lines across `background.js`, `overlay.js`, `sleep.html`, `sleep.js`, and 2 test files. Cold un-hovered ⌘L becomes async by ~4–8 ms (`loadHoverbar` IPC).
- **Verdict:** **Only if split** — **Do** lazy `loadHoverbar` (eliminates 100% of unused hoverbar script loads on lils you never hover, ~0.5 MB/lil, trivial) + `URL.revokeObjectURL` on `load` (2 lines). **Skip** `OffscreenCanvas` blur-bake unless follow-up shows a real GPU win (current measurement showed +43 MB GPU regression in exchange for -52 KB IDB).

### Idea 8 — Pre-Warm Hoverbar History Index on Address Edit & Cut 120 ms Debounce

- **Tests:** `pnpm test` 330/330 pass (zero test modifications needed).
- **Measured Before vs After (40,000 synthetic Chrome SQLite history items, live hoverbar, n=5):**
  - **First omnibox suggestion (+200 ms human pause after ⌘L):** **1,109 ms → 836 ms** (min–max 739–897 ms, p90 888.6 ms, IQR 99 ms) — **-273 ms (-25%)**.
    - *Why not 10–150 ms as estimated in `perf-findings.md`?* On 40k synthetic items, Chromium's `chrome.history.search` (~500 ms) + V8 `buildHistoryIndex` (~300–500 ms inside the SW) totals ~1,000 ms. `warmOmnibox` hides the 200 ms human pause between ⌘L and typing (-200 ms) and removing `DEBOUNCE_MS = 120` saves ~120 ms (total ~-273–320 ms). On smaller histories (e.g., 5k–12k items) or longer human pauses (~500 ms), `warmOmnibox` hides proportionally more of the load.
  - **Subsequent keystroke suggestion (in same typing burst, n=5):** **142 ms → 26 ms** (min–max 15–27 ms, mean 22 ms, p90 26.6 ms) — **-116 ms (-82%)**.
  - **Hoverbar pointer reveal / ⌘L reveal:** **96.1 → 97.5 ms** / **12.3 → 15.6 ms** (unchanged).
- **Cost & Risk:** +31/-9 lines across `extension/hoverbar/address.js`, `extension/background.js`, and `extension/ranking.js`. Zero idle RAM added (`suggestionBurst` still clears after 10 s idle). If a user presses ⌘L only to copy a URL, `warmOmnibox` does one background history load that auto-expires in 10 s.
- **Verdict:** **Do** — trivial 31-line diff, zero compromises, cuts subsequent hoverbar keystrokes by **82%** and first suggestion by **~273 ms** (more with slower human typing or smaller history).

### Idea 6 — Tear Down SwiftUI Settings & Welcome View Hierarchies When Closed

- **Tests:** `swift test` 299/299 pass.
- **Measured Before vs After (clean launch, open Settings → visit all 5 panes ⌘1–⌘5 → close ⌘W → wait 3 s):**
  - **Live allocated heap (`heap -s`, after close):** **37.94 MB (216,355 nodes) → 26.13 MB (92,488 nodes)** — **-11.81 MB live heap freed (-57% allocations)**; `AttributeGraph` live allocations dropped **2.69 MB → 0 B**, `SwiftUICore.PropertyList.Element` dropped **2.58 MB → 0 B**.
  - **Physical footprint (`footprint`, after close):**
    - Clean launch (0 palette opens): **52.0 MB → 45.0 MB** (**-7.0 MB** immediate, peak **52 → 48 MB**; `mOpen5` **51 → 45 MB**).
    - After palette load (baseline-v2 vs idea-6): Settings open delta **+25.0 MB → +19.0 MB** (-6.0 MB); closed delta **+26.0 MB → +18.0 MB** (-8.0 MB).
  - **Why only 7–8 MB footprint vs 15–20 MB estimated in `perf-findings.md`?**
    1. **~5.7–7.4 MB** of the 11.8 MB freed stays in `DefaultMallocZone` fragmentation (`5.72 MB` frag vs 0% in baseline) + empty `AttributeGraph`/`QuartzCore` zones (reclaimable under pressure or via Idea 13).
    2. **~20–21 MB** of opening Settings for the first time is **permanent macOS framework initialization** that never unloads once SwiftUI is touched: `__DATA`/`__DATA_DIRTY`/`__AUTH` (+3.5 MB), `Swift Metadata` (+2.16 MB), `Class.methodCache` (+1.2 MB), `CoreUI Image Data` (+1.87 MB), `CoreSVG` (+0.5 MB), and macOS ColorSync 272 KB display-profile LUTs (`42 × 272 KB = 11.4 MB` already at launch!).
  - **Settings open / reopen latency:** First open **174.8 → 185.0 ms**; reopen **118.7 → 147.5 ms** (+28.8 ms to rebuild 1 SwiftUI pane — imperceptible). Singleton `NSWindowController`/`NSWindow` contract (`PROTOCOL.md:243`) preserved intact.
- **Cost & Risk:** +103/-12 lines across `SettingsWindow.swift` and `WelcomeWindow.swift`. Low risk: keeps the singleton `NSWindow` and autosave frame, tears down SwiftUI child VCs and `NSTabViewController` on `windowWillClose`, and restores the last-opened pane from `UserDefaults` on reopen.
- **Verdict:** **Do** — frees **11.8 MB live heap (7–8 MB immediate footprint, more with Idea 13)** and eliminates the persistent SwiftUI/`AttributeGraph` retention after Settings or Welcome closes, for a ~29 ms reopen cost.

### Idea 2 — Compact `Ranking.HistoryIndex` + Fast ASCII `URLParts`

- **Tests:** `swift test` 299/299 pass (including `HistoryRankingTests`, `PaletteRemovalTests`, `PaletteSamePageTests`, `PaletteOriginTests`, and `fixtures/history-ranking.json` parity suite).
- **Measured Before vs After (headless release driver + real `lilchromium-host` + real `background.js`, 40,000 items / 7.08 MB JSON, 6 opens; plus `ranking-timing.mjs` 20k):**
  - **Live `HistoryIndex` heap (`heap -s`, 40k items, minus 2.07 MB fresh baseline):**
    - Baseline: **41.15 MB** total (**39.08 MB** index, 206,217 live nodes)
    - Idea 2: **18.48 MB** total (**16.41 MB** index, 105,688 live nodes) — **-22.67 MB (-58.0% index heap, -100,529 live nodes)**!
    - Breakdown: `startsWord` `[Bool]` → bit-packed `[UInt64]` (**7.39 → 0.46 MB**), `starts` `[Int]` → `[UInt32]` (**0.33 → 0.18 MB**), exact-sized `bytes` (**3.60 MB**), dropped `Entry.ownTitle`, `pagesByOrigin`, duplicate `originsBy*` copies, sparse `extraUrlsByPage`, interned `Origin` + shared canonical `pageKey == url` strings (`StringStorage` 8.56 MB total for 40k items).
  - **Process `phys_footprint` (40k items, 6 consecutive full opens):**
    - Baseline: **91 MB (cold) → 158 MB (after 6 opens)**
    - Idea 2: **87 MB (cold) → 143 MB (after 6 opens)** (**-15 MB** alone; full -22.7 MB is masked when repeat full reloads churn macOS 27 `Malloc Large (empty)` deferred-reclaim pages — see Idea 3 & §4).
  - **`buildIndex` latency:**
    - 20k items (`ranking-timing.mjs`, median of 5): **73 ms → 48 ms (-25 ms, -34%)**.
    - 40k end-to-end Swift refresh (socket + decode + `buildIndex`, no SQLite wait): cold **270.2 → 214.5 ms (-55.8 ms, -21%)**; warm median (n=5) **264.1 → 224.5 ms (-39.6 ms, -15%)**.
  - **40k keystroke ranking latency (12 queries × 21 reps):** one-word mean **1.894 → 2.034 ms** (+0.14 ms, within noise; fixed by Idea 9).
- **Cost & Risk:** +349/-98 lines across `Ranking.swift` and `PaletteModel.swift`. Low risk: fast ASCII `URLParts` falls back to `URLComponents` on any non-ASCII, `%`, `@`, `[`, leading-zero port, or unusual character; all parity and removal tests pass.
- **Verdict:** **Do** — cuts live `HistoryIndex` RAM by **58% (-22.7 MB on 40k items)** and speeds up `buildIndex` by **34%** with zero behavior change.

### Idea 9 — SIMD16 Substring Search + Binary Search `starts` + Single-Pass Origin Scan (`Ranking.swift`, `PaletteModel.swift`)

- **Tests:** `swift test` 299/299 pass.
- **Measured Before vs After (release build, 21 reps/query across all 12 benchmark queries):**
  - **20,000 items (`scripts/ranking-timing.mjs`):**
    - One-word mean: **1.16 ms → 0.32 ms (-72%, 3.6× faster)**; slowest **1.32 → 0.46 ms** (now faster than Node V8's 0.40 ms mean / 0.78 ms slowest!).
    - Multi-word mean: **1.12 ms → 0.29 ms (-74%, 3.9× faster)**; slowest **1.34 → 0.31 ms**.
  - **40,000 items (`bench-headless-history.mjs`):**
    - One-word mean: **1.894 ms → 0.564 ms (-70%, 3.4× faster)**; slowest **2.507 → 0.880 ms**.
    - Multi-word mean: **2.114 ms → 0.499 ms (-76%, 4.2× faster)**; slowest **2.544 → 0.543 ms**.
    - Non-matching full scan (`"zyzzyva"`): **1.795 → 0.483 ms (3.7× faster)**.
  - *(Note: `perf-findings.md` measured 8.1× on an isolated 3.6 MB `firstOffset` micro-loop; full `PaletteModel.results(for:)` also includes `URLIntent`, origin prefix scan, `PaletteRow` construction, and `startsWord`, yielding a real **3.4×–4.2×** end-to-end Swift keystroke speedup.)*
- **Cost & Risk:** +84/-9 lines across `Ranking.swift` and `PaletteModel.swift`. Very low risk: pure Swift stdlib `SIMD16<UInt8>`, exact scalar tail for `<16` remaining bytes, identical results across all ranking & parity tests.
- **Verdict:** **Do** — 3.4–4.2× faster palette keystroke ranking (~0.3 ms on 20k, ~0.5 ms on 40k) for ~75 net lines.

### Idea 3 — Incremental History Refresh (`since` + `epoch` Delta) + Zero-Copy `RelayClient.readLine`

- **Tests:** `pnpm test` 330/330 pass, `swift test` 299/299 pass (including `RelayHistoryTests` 8+ MB slow-read & 16-byte cap tests, `MessageTests`, and `worker.test.js` fixture checks).
- **Measured Before vs After (headless release driver + real `lilchromium-host` + real `background.js`, 40,000 items / 7.08 MB JSON, 6 opens with 5 brand-new URLs added before open #3):**
  - **Cold refresh (`open#0`, zero-copy `readLine` alone, no SQLite wait):** **270.2 ms → 227.8 ms (-42.5 ms, -16%)**.
  - **Warm refresh latency (opens #1–5, n=5):**
    - Baseline: median **264.1 ms** (261.0–276.1 ms) in Swift/host alone (+ **495.6 ms** live Chromium `history.search` = **~760 ms** live total!).
    - Idea 3: median **0.66 ms** (min–max **0.61–1.42 ms**; `open#3` with 5 newly visited URLs merged in **1.42 ms**!) — **-99.75% (-400× faster)** on the app/host/SW hop! *(Plus eliminates Chromium's 495 ms full-window `history.search` on warm opens since `startTime: maxVisitTime - 1000` hits Chrome's `last_visit_time` SQLite index.)*
  - **IPC wire traffic per warm open (n=5):** **7,085,166 B (7.08 MB) → 920 B** median (288–1,088 B) — **-99.99% (7,700× smaller)**.
  - **Delta correctness:** `open#3` detected all 5 new URLs (`originCount` 1500 → 1505), merged them into the lightweight `DeltaOverlay` with zero 4 MB `SearchText` reallocation, and `delta-site-0` ranked immediately.
  - **`LilChromiumApp` (`driver`) steady & peak `phys_footprint` across 6 opens:**
    - Baseline: **91 → 118 → 130 → 140 → 150 → 158 MB** (ratchets +8–27 MB every open via macOS 27 `Malloc Large (empty)` deferred reclaim!)
    - Idea 3: **90 → 90 → 90 → 90 → 90 → 90 MB** (**0.0 MB ratchet; -68 MB / -43.0% after 6 opens**, and eliminates the +100–200 MB lifetime peak seen in live `pid 1862`'s 308 MB peak!).
  - **`lilchromium-host` steady & peak `phys_footprint` across 6 opens:** **31.0 MB → 19.0 MB** (peak **31 → 21 MB**, **-39%**; remaining 19 MB is from cold `open#0`, fixed by Idea 4!).
- **Cost & Risk:** +412/-41 lines across `docs/PROTOCOL.md`, `Messages.swift`, `RelayClient.swift`, `Ranking.swift`, `PaletteHistory.swift`, `extension/background.js`, and `extension/test/chrome.js`. Backwards-compatible contract extension (optional `since`/`epoch`/`delta` fields; older clients/extensions fall back cleanly to full snapshots). Epoch resets on SW restart, `chrome.history.onVisitRemoved`, `history-delete`, `windowDays` change, >200 delta items, or 4h age.
- **Verdict:** **Do** — **the single highest-impact change in the entire project** (-99.75% warm refresh time, -99.99% warm IPC traffic, completely eliminates the per-open memory ratchet).

### Idea 4 — Zero-Decode `lilchromium-host` (`peekEnvelope`) + `writev` Zero-Copy Newline + GCD Queue + Disconnect Cleanup

- **Tests:** `swift test` 299/299 pass.
- **Measured Before vs After (real `lilchromium-host` relaying 6 × 7.08 MB `history-result` frames + 20-rep socket micro-benchmarks):**
  - **`lilchromium-host` steady & peak `phys_footprint` (6 full 7.08 MB opens):**
    - Baseline: **19.0 MB (cold) → 31.0 MB (steady & peak)**
    - Idea 4: **11.0 MB (cold) → 12.0 MB (steady & peak)** — **-19.0 MB (-61.3%!!)** *(Remaining ~8 MB over the 3.9 MB fresh floor is the single `NativeMessaging.readExactly` 7.08 MB buffer entering macOS 27 `Malloc Large (empty)` — see Idea 13!)*
  - **40k full-snapshot relay latency (n=5 warm + 1 cold):**
    - Cold: **270.2 → 241.9 ms (-28.3 ms, -10.5%)**.
    - Warm median (n=5): **264.1 → 244.6 ms (-19.6 ms, -7.4%)** (spread 238.3–246.6 ms).
  - **Short-lived socket RPCs (20 reps each, GCD queue vs `Thread.detachNewThread` + `peekEnvelope`):**
    - `sendOpen`: **0.132 → 0.095 ms (-28%)**
    - `ping`: **0.132 → 0.104 ms (-21%)**
- **Cost & Risk:** +201/-21 lines across `Codec.swift`, `SocketServer.swift`, and `lilchromium-host/main.swift`. Very low risk: `peekEnvelope` falls back to `JSONDecoder` whenever a string contains escapes or keys appear after unusual syntax; `writev` loops cleanly over partial writes and `EINTR`; `onDisconnect` prevents leaked `SocketConnection` references on timed-out history requests.
- **Verdict:** **Do** — cuts `lilchromium-host` memory by **61.3%** (even before Idea 13!) and shaves **~20–28 ms** off every large relay.

### Idea 10 — Eliminate Unnecessary Disk/Directory Scans on Hot `open` Path & Off-Main `BrowserCatalog.scan()`

- **Tests:** `swift test` 299/299 pass.
- **Measured Before vs After (headless release driver + real `lilchromium-host` + Swift micro-benchmarks):**
  - **`RelayClient.sendOpen` (20 reps, warm FS cache):** **0.132 ms → 0.023 ms (-0.11 ms, -83%)** — avoids `config.json` read+decode and `~/.lilchromium` directory scan on every open. *(End-to-end link-to-lil gain: <1 ms on warm FS cache.)*
  - **`RelayClient.ping` (20 reps):** **0.132 ms → 0.053 ms (-60%)**.
  - **Cold `BrowserCatalog.scan()` main-thread stall:** **6.22 ms → 0.00 ms** on main thread (dispatched off-main in `SettingsStore`; warm scan is 0.06 ms).
  - **`handleOpenExternal` / `handleOpenSettings` (`Process("/usr/bin/open")` vs `NSWorkspace.shared.open`):** spawning `/usr/bin/open` measured **136.3 ms median** (n=10, 133.0–143.7 ms, fork+exec+LaunchServices init) vs in-process `NSWorkspace.shared.open` (no child process spawn).
  - **`CloseButtonWatcher` per-click `frontmostApplication`:** **3.34 µs/click → ~0.005 µs/click** on non-browser clicks (negligible CPU; clean hygiene).
- **Cost & Risk:** +178/-83 lines across `Config.swift`, `RelayClient.swift`, `SettingsStore.swift`, `lilchromium-host/main.swift`, and `CloseButtonWatcher.swift`. Low risk: `stat()` mtime+inode+size cache picks up host `whitelist-op` atomic renames immediately; `NSWorkspace.shared.open` calls Launch Services directly without changing target bundle semantics.
- **Verdict:** **Do** — small, clean hygiene wins across the board; biggest user-facing win is eliminating `/usr/bin/open` spawn (~100+ ms) on cross-browser promote & Settings-from-lil, plus 0 ms main-thread Launch Services stall on startup/Settings focus.

### Idea 11 — Bound `FaviconCache` Memory/Disk, Eliminate Duplicate `URLCache`, and Cap Unbounded Extension Sets/Maps

- **Tests:** `pnpm test` 330/330 pass, `swift test` 299/299 pass (`FaviconCacheTests`).
- **Measured Before vs After (800 synthetic 64×64 decoded favicons + 25 local HTTP fetches; plus live `pid 1862` `vmmap` baseline):**
  - **In-memory `NSCache` retention after 800 unique hosts:** **800/800 kept (~13 MB uncompressed bitmaps) → 250/800 kept (capped at ≤4–8 MB)** (`countLimit = 250`, `totalCostLimit = 8 MB`).
  - **Duplicate `URLSession` `URLCache`:** switched `FaviconCache.shared` from `.default` (which created a 512 KB `SQLite Page Cache` + 161 KB `SecCertificate` alongside `~/.lilchromium/favicons/` in live `pid 1862`) to `.ephemeral` with `urlCache = nil`.
  - **On-disk `~/.lilchromium/favicons/`:** bounded to 500 LRU files via background launch pass (previously unbounded).
  - **Extension leaks fixed:** `linkOwnedTabIds` and `dirtyTabs` now delete closed tabs in `tabs.onRemoved`; `hoverbar/icons.js` `seen` map capped at 64 entries (FIFO); `askToFront` clears its 400 ms timeout in `.finally()`.
  - **Immediate steady RAM delta on fresh launch:** **no measurable immediate gain** (~0.7–1 MB once favicons are fetched; primary benefit is capping long-running multi-day/month RAM & disk growth).
- **Cost & Risk:** +60/-11 lines across `FaviconCache.swift`, `extension/background.js`, and `extension/hoverbar/icons.js`. Very low risk.
- **Verdict:** **Do** — trivial hygiene fix that eliminates every unbounded cache/set leak across Swift and JS and removes the redundant SQLite `URLCache`.

### Idea 13 (NEW — Missed by `perf-findings.md`) — `mmap`/`munmap` Transient IPC Buffers (`>= 256 KB`) + Streaming `HistoryResult` Decoder

- **Root cause discovered via `vmmap` on macOS 27.0.1:**
  - `libmalloc`'s **Deferred Reclaim** places freed allocations `>= 256 KB` into `Malloc Large (empty)`, where they remain charged to `phys_footprint` indefinitely (verified empirically: `malloc_zone_pressure_relief(nil, 0)` reclaimed **0.0 MB** — `158 → 158 MB` on baseline, `143 → 143 MB` on Idea 2).
  - Every cold `history-result` (7.08 MB) churns multi-MB `malloc` buffers in `NativeMessaging.readExactly`, `RelayClient.readLine`, and Foundation `JSONDecoder`'s intermediate JSON DOM (~35–45 MB), permanently stranding tens of MB in `Malloc Large (empty)` even on the very first open.
- **Prototype:**
  1. Allocate transient IPC buffers `>= 256 KB` via `mmap(MAP_PRIVATE | MAP_ANON)` with `.custom { munmap(...) }` deallocator in `NativeMessaging.readExactly` and `RelayClient.readLine`, returning pages to the kernel immediately upon release.
  2. Stream-decode `HistoryResultMessage` directly from raw UTF-8 bytes (`LilCodec.decodeHistoryResult`), avoiding Foundation `JSONDecoder`'s intermediate DOM (with full escape/surrogate-pair support and transparent fallback to `JSONDecoder` on errors or unusual structure).
- **Tests:** `swift test` 299/299 pass (including `RelayHistoryTests` 8+ MB slow reply & cap tests, `MessageTests`).
- **Measured Before vs After Alone (headless release driver + real `lilchromium-host` + real `background.js`, 40,000 items / 7.08 MB JSON, 6 full opens):**
  - **Cold 40k refresh latency (`open#0`, no SQLite wait):** **270.2 ms → 198.1 ms (-72.1 ms, -27%)**.
  - **Warm 40k full-refresh latency (n=5):** **264.1 ms → 202.7 ms (-61.4 ms, -23%)**.
  - **`LilChromiumApp` (`driver`) `phys_footprint`:**
    - Cold (`open#0`): **91.0 MB → 73.0 MB (-18.0 MB)**
    - After 6 full opens: **158.0 MB → 112.0 MB (-46.0 MB, -29%)**; `Malloc Large (empty)` dropped from **57 regions (87.9 MB) → 7 regions (35.7 MB)**.
  - **`lilchromium-host` `phys_footprint`:**
    - Cold (`open#0`): **19.0 MB → 12.0 MB (-7.0 MB)**
    - Steady (`open#5`): **31.0 MB → 23.0 MB (-8.0 MB)** — and combines multiplicatively with Idea 4 (`peekEnvelope` + `writev`) to drop host to **~4.0 MB** (see §3)!
- **Cost & Risk:** +452/-19 lines across `Codec.swift`, `NativeMessaging.swift`, and `RelayClient.swift`. Low risk: `mmap` falls back cleanly to standard `Data(count:)` on `MAP_FAILED`; streaming decoder falls back to `JSONDecoder` on any non-standard JSON or error field. *(Note: the `mmap`/`munmap` part alone is ~60 lines and drives the entire `lilchromium-host` win; the streaming decoder adds ~280 lines and drives the cold-open app memory + -72 ms cold decode win.)*
- **Verdict:** **Do** — directly solves the macOS 27 `Malloc Large (empty)` floor that neither Idea 2, 3, nor 4 alone eliminates, and cuts cold 40k decode latency by **27%**.

---

## 3. Combined Measurement (All Worthwhile Ideas Together)

**Combined stack (`test/measure-perf-ideas` @ `12a5b45`):** Ideas **1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12 (split: lazy `loadHoverbar` + `revokeObjectURL` only), and 13**. Idea 7 excluded (reverted at `9ee2c8e`).

- **Test suites:** `pnpm test` **330/330 pass**; `swift test` **299/299 pass** in 46 suites (**629/629 green**, zero compromises).
- **Measured Before (`5c6383d`) vs Combined (`12a5b45`):**

| Metric | Baseline (`5c6383d`) | Combined (`12a5b45`) | Change | How Measured |
|---|---:|---:|---:|---|
| **Live GUI `LilChromiumApp` steady / peak** (40k, 6 palette opens) | **190.0 MB / 190.0 MB** (ratchet 112→190) | **90.0 MB / 91.0 MB** (0 ratchet: 90→90) | **-52.6% steady** / **-52.1% peak** | Live `bench-palette-settings.mjs` A/B (`ab-base` vs `ab-combined`, 1 session × 6 opens) |
| **Live GUI `LilChromiumApp` after Settings open & close** (5 panes) | **215.0 MB** steady / **215.0 MB** peak | **110.0 MB** steady / **113.0 MB** peak | **-48.8% steady** / **-47.4% peak** | Same live GUI session (+Settings ⌘1–⌘5 → ⌘W → +2.5s; owner live `Next` peak was 308 MB) |
| **Live GUI `lilchromium-host` steady / peak** (40k, 6 palette opens) | **31.0 MB / 31.0 MB** | **4.00 MB / 11.0 MB** | **-87.1% steady** / **-64.5% peak** | Same live GUI session (headless n=3: 3.95 MB [3.69–4.03] steady / 11 MB [10–11] peak) |
| **Headless `LilChromiumApp` core steady / peak** (40k, 6 opens, n=3) | **158.0 MB / 158.0 MB** (n=1) | **68.0 MB / 68.0 MB** (spread 68–69) | **-57.0%** (-90.0 MB) | Headless release `headless-driver` + `footprint` (n=3; 0–1 MB ratchet) |
| **Headless `LilChromiumApp` core live heap (`heap -s`, 40k, n=3)** | **41.15 MB** (206k nodes) | **19.32 MB** (19.31–19.32, 106k nodes) | **-53.1%** (-21.8 MB) | `heap -s` on `headless-driver` (`HistoryIndex` alone: **39.08 → 17.24 MB, -55.9%**) |
| **Link click → lil visible & typeable** (alternating A/B, n=36 each) | med **125.1 ms** / mean **125.7 ms** (94.9–160.8, IQR 16.7) | med **122.3 ms** / mean **121.6 ms** (89.0–157.0, IQR 10.6) | **-4.1 ms** (95% CI -11.2 to +3.0: **no real change**) | Live 4-round alternating A/B (`bench-link-ab.mjs`); **36/36** open & **36/36** close focus+key pass on both |
| **Lil close → prior window takes keys** (alternating A/B, n=36 each) | med **14.5 ms** / mean **16.8 ms** (9.4–30.2, IQR 9.5) | med **14.8 ms** / mean **15.9 ms** (8.7–29.0, IQR 6.6) | **-1.0 ms** (95% CI -3.8 to +1.8: **no real change**) | Same live A/B (`cmdw` 16, `red` 8, `hover` 12); **36/36** focus+key pass on both |
| **Live warm 40k palette refresh** (`rowsSettledMs`, n=5) | med **574.7 ms** (447.7–598.4, IQR 54.0); search **502.7 ms**; 7.08 MB/open | med **26.6 ms** (17.0–41.1, IQR 6.7); search **0.80 ms**; **288 B/open** | **-95.4% end-to-end** (**-99.84%** SQLite, **-99.996%** wire) | Live Chrome 40k SQLite A/B (`deltaCount`: 0/5 → 5/5); headless Swift/host/SW (n=15): 264.1 → **0.59 ms** (0.44–1.75) |
| **Live cold 40k palette refresh** (`rowsSettledMs`, n=1) | **946.6 ms** (SQLite 453.5 ms, ser 25.7 ms) | **938.0 ms** (SQLite 523.2 ms, ser 60.8 ms) | **-8.7 ms** (Chromium SQLite jitter dominates) | Live Chrome 40k SQLite A/B; headless Swift+host decode/index (n=3): 270.2 → **140.5 ms** (135.2–153.9, **-48.0%**) |
| **Live palette shortcut → visible / keystroke → rows AX** (n=6) | **46.4 ms** (29.1–92.9) / **47.3 ms** (39.8–57.6) | **47.9 ms** (25.1–79.2) / **47.4 ms** (42.9–58.0) | **Unchanged** (VSync/AX bound) | Live `bench-palette-settings.mjs` A/B |
| **Palette `buildIndex` (20k, Swift release, n=5)** | **73 ms** | **42 ms** | **-42.5%** (-31 ms) | `node scripts/ranking-timing.mjs` |
| **Palette keystroke ranking (20k / 40k, Swift release, 12q × 21 reps)** | 20k: 1.16/1.12 ms; 40k: 1.894/2.114 ms | 20k: **0.31/0.29 ms**; 40k: **0.570/0.473 ms** | **-70% to -78%** (3.7–3.8×) | `ranking-timing.mjs` & `bench-headless-history.mjs` (with active 5-item delta overlay!) |
| **Live hoverbar pointer reveal / ⌘L reveal** (40k, n=6) | **98.5 ms** (95.3–104.8) / **15.9 ms** (12.8–17.0) | **97.9 ms** (92.5–106.9) / **15.1 ms** (14.9–15.7) | **Unchanged** (`loadHoverbar` before reveal: **6/6 → 0/6**) | Live `bench-hoverbar.mjs` A/B (`ab-base` vs `ab-combined`) |
| **Live hoverbar first suggestion (+200 ms pause, 40k, n=6)** | med **1,167 ms** (1,042–1,275, IQR 114.3) | med **859 ms** (725–964, IQR 35.0) | **-26.4%** (-308 ms) | Same live A/B (`ab-base` vs `ab-combined`) |
| **Live hoverbar subsequent keystroke suggestion (40k, n=6)** | med **137 ms** (132–144, IQR 3.5) | med **25.5 ms** (16–27, IQR 7.0) | **-81.4%** (-111.5 ms) | Same live A/B (`ab-base` vs `ab-combined`) |
| **Settings first open / reopen** (n=1 live) | **184.5 ms** / **98.6 ms** | **266.1 ms** / **142.4 ms** | **+81.6 / +43.8 ms** (rebuild on reopen) | Live `bench-palette-settings.mjs` A/B (Idea 6 teardown trade-off) |
| **Ordinary tabs cost (20 distinct `*.localhost` tabs, 5-trial A/B)** | 1 world/tab, 18.49 MB/tab, 142 `local.get`, 40 `session.get`, 20 `isEphemeral` | **0 worlds**, **17.85 MB/tab** (-0.5–0.6 MB/tab), **0** storage/nav IPCs | **-100% worlds & IPCs**; **-12 to -16 MB / 20 tabs** | Live `bench-tabs-ab.mjs` (Idea 1) + `bench-tabs-lils-idle.mjs` (Idea 5) |
| **Open lil eager hoverbar loads (10 open lils)** | 10 `loadHoverbar`, 140 `local.get`, 210 `menus.update` | **0** `loadHoverbar`, **0** `local.get`, **~24** `menus.update` | **-100% / -100% / -89%** | Live Idea 5 + Idea 12 |
| **Lil drag write storm (30 `onBoundsChanged`)** | 29 `get`, **58 `set`** (normal: 30 `get`) | **0 `get`, 4 `set`** (normal: **0 `get`**) | **-93% writes** (-100% reads) | Live Idea 5 |
| **`RelayClient.sendOpen` / `ping` (20 reps)** | 0.132 / 0.132 ms | **0.026 / 0.040 ms** | **-80% / -70%** | Headless real socket |

### 3.1 Headless Ablation of Largest Changes (Idea 3 vs Idea 13, 40k × 6 opens, n=3 runs each)

| Variant | Runs | App Steady (6 opens) | App Peak | Host Steady | Host Peak | Cold Refresh (Swift+host) | Warm Refresh (pooled n=15) | Warm Wire |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Baseline (`5c6383d`)** | 1 | 158 MB *(91→158)* | 158 MB | 31 MB | 31 MB | 270.2 ms | 264.1 ms (261.0–276.1, n=5) | 7.08 MB |
| **Combined all (`12a5b45`)** | 3 | **68 MB** (68–69) | **68 MB** (68–69) | **3.95 MB** (3.69–4.03) | **11 MB** (10–11) | **140.5 ms** (135.2–153.9) | **0.59 ms** (0.44–1.75, IQR 0.33) | 920 B |
| **Combined w/o Idea 13 (`3b88a3c`)** | 3 | **83 MB** (83–84) *(+15)* | **83 MB** (83–84) *(+15)* | **11 MB** (11–11) *(+7)* | **11 MB** (11–11) | **177.9 ms** (173.0–194.7) | **0.81 ms** (0.47–1.76, IQR 0.54) | 920 B |
| **Combined w/ `mmap` only (`JSONDecoder`)** | 3 | **75 MB** (74–75) *(+7)* | **75 MB** (74–75) *(+7)* | **4.03 MB** (3.99–4.05) | **11 MB** (11–11) | **185.8 ms** (180.8–203.7) | **0.68 ms** (0.52–1.87, IQR 0.51) | 920 B |
| **Combined w/o Idea 3 (`12a5b45 - c871098`)** | 3 | **88 MB** (87–88) *(+20; 68→88)* | **95 MB** (95–96) *(+27)* | **3.89 MB** (3.72–3.94) | **11 MB** (10–11) | **169.4 ms** (154.7–180.1) | **164.8 ms** (151.9–188.8, IQR 12.4) | **7.08 MB** |

**Takeaway:** **Idea 3 is non-negotiable** — removing it adds +20 MB steady / +27 MB peak to `LilChromiumApp` via repeated full-rebuild ratchet (68→85→88 MB) and regresses warm refresh from 0.59 ms / 920 B (26.6 ms live) back to 164.8 ms + ~503 ms Chrome SQLite / 7.08 MB. **Idea 13 splits cleanly:** its small (~60-line) `mmap`/`munmap` IPC buffer captures **100%** of the host saving (11 → 4.0 MB) and **half** of the app saving (83 → 75 MB) without a custom JSON parser; the ~280-line streaming `HistoryResult` decoder buys the remaining **7 MB** app saving (75 → 68 MB, which puts live GUI app right at 90 MB / 110 MB post-Settings, ~50% cut) and **-45 ms** cold decode.

---

## 4. Per-Idea Summary Table

| # | Idea | Before (Measured) | After (Measured) | Runs | Diff Size & Test Status | Verdict |
|---:|---|---|---|---|---|---|
| **1** | Dynamic `overlay.js` injection (remove static `content_scripts`) | 1 isolated world/tab; 20 `isEphemeral`; 18.49 MB/tab renderer | **0** worlds; **0** `isEphemeral`; **17.85 MB/tab** (**-0.48–0.63 MB/tab**, -12–16 MB / 20 tabs) | 5 paired A/B trials × 20 tabs + 3 hoverbar | +94/-31 (5 files); `pnpm` 330/330 | **Do** |
| **2** | Compact `Ranking.HistoryIndex` + fast ASCII `URLParts` | 39.08 MB index heap (40k); 73 ms 20k `buildIndex`; 158 MB 6-open RSS | **16.41 MB** index heap (**-58%**); **48 ms** `buildIndex` (-34%); 143 MB RSS | 6 opens (40k) + 5× (20k) | +349/-98 (2 files); `swift` 299/299 | **Do** |
| **3** | Incremental `since`/`epoch` history delta + zero-copy `readLine` | 264.1 ms warm Swift/host (+496 ms Chrome), 7.08 MB/open; 158 MB app / 31 MB host | **0.66 ms** warm (**-99.75%**), **920 B/open** (-99.99%); **90 MB** app (-43%, 0 ratchet) / **19 MB** host | 6 opens (40k, +5 new on #3) | +412/-41 (7 files incl. `PROTOCOL.md`); 330 + 299 pass | **Do** |
| **4** | Host `peekEnvelope` + `writev` + GCD + disconnect cleanup | `host` 31.0 MB steady/peak; 264 ms warm relay; 0.132 ms `ping` | `host` **12.0 MB** (**-61.3%**); 244.6 ms relay (-7.4%); 0.104 ms `ping` | 6 opens (40k) + 20 RPCs | +201/-21 (3 files); `swift` 299/299 | **Do** |
| **5** | Cache SW registry/`lastSize`/displays; drag throttle; menu diff; normal-tab gating | 142 `local.get` + 40 `session.get` (20 tabs); 58 `set` drag storm; 110–119 ms link-to-lil | **0** `local/session.get`; **4 `set`** drag (-93%); **0 ms** end-to-end link-to-lil gain (129–132 ms) | 6×/layout live + 20 tabs + 10 lils + 65s idle | +241/-76 (2 files); `pnpm` 330/330, 18/18 focus pass | **Do** *(skip `createLil` reg reorder)* |
| **6** | Lazy SwiftUI Settings panes + Settings/Welcome teardown on close | 37.94 MB live heap / 52.0 MB RSS closed; reopen 118.7 ms | **26.13 MB** heap (**-11.8 MB**, 0 B `AttributeGraph`) / **45.0 MB** RSS (**-7.0 MB**); reopen 147.5 ms | Clean launch 5-pane cycle + palette run | +103/-12 (2 files); `swift` 299/299 | **Do** |
| **7** | Fast-path `LilFronter` + single `CGWindowList` + async activation wait | `near` 110.1 ms, `far-click` 111.6 ms, `far-kbd` 118.9 ms (`frontRT` 34.5/58/38 ms) | **No end-to-end gain**: `near` 117.9 ms, `far-click` 125.4 ms, `far-kbd` 112.9 ms (`frontRT` 7.5/73/7 ms). Single `.optionAll` broke focus **12/12**! | 6×/layout live (18/18) | +88/-11 (2 files); `swift` 299/299 | **Skip** *(at most 1-line `displaysShareOneSpace` cache)* |
| **8** | Pre-warm hoverbar omnibox on `edit()`, zero debounce, zero-slice `startsWordIn` | First sug 1,109 ms (+200 ms pause, 40k); next key **142 ms** | First sug **836 ms** (**-25%**, -273 ms); next key **26 ms** (**-82%**, -116 ms) | 5 live reps (40k SQLite) | +31/-9 (3 files); `pnpm` 330/330 | **Do** |
| **9** | SIMD16 substring search + binary search `starts` + single-pass origin scan | 20k: 1.16/1.12 ms; 40k: 1.894/2.114 ms | 20k: **0.32/0.29 ms** (**-73%**); 40k: **0.564/0.499 ms** (**-70–76%**) | 12 queries × 21 reps (20k & 40k) | +84/-9 (2 files); `swift` 299/299 | **Do** |
| **10** | mtime-cached config, primary-socket fast path, async browser scan, `NSWorkspace.open`, cached front browser | `sendOpen` 0.132 ms; cold `BrowserCatalog.scan` 6.22 ms main; `/usr/bin/open` spawn **136.3 ms** | `sendOpen` **0.023 ms** (-83%); **0 ms** main-thread scan; in-process `NSWorkspace.open` | 20 RPCs + 10 spawns + 1000 clicks | +178/-83 (5 files); `swift` 299/299 | **Do** |
| **11** | Bound `FaviconCache`, `.ephemeral` session (`urlCache=nil`), clean tab sets & icon map | Unbounded `NSCache` (800/800 kept), SQLite `URLCache` (512 KB), unbounded disk & JS sets | Capped **250/800** (≤8 MB), 0 `URLCache`, ≤500 disk files, bounded JS sets/maps (no immediate fresh RAM change) | 800-icon test + 25 fetches | +60/-11 (3 files); 330 + 299 pass | **Do** |
| **12** | Lazy `loadHoverbar` + `revokeObjectURL` + baked-blur 1× nap capture | 10 eager `loadHoverbar`; +236.9 MB 10 open lils; nap IDB 98.6 KB, GPU +263.5 MB | **0** `loadHoverbar`; +231.8 MB open (-0.5 MB/lil); hover reveal 99.9 ms (+3.8 ms); IDB 46.5 KB **BUT GPU +306.7 MB (+43 MB worse!)** | 10 open + 10 nap lils + 5 hover reps | +84/-17 (6 files); `pnpm` 330/330 | **Only if split** *(Do lazy `loadHoverbar` + `revokeObjectURL`; Skip `OffscreenCanvas` bake)* |
| **13** *(NEW)* | `mmap`/`munmap` transient IPC buffers (`>=256 KB`) + streaming `HistoryResult` decoder | Cold 40k 270.2 ms; 6-open app 158 MB / host 31 MB (`Malloc Large (empty)` 88 MB) | Alone: cold **198.1 ms** (-27%), 6-open app **112 MB** (-29%), host **23 MB**; **Combined w/ #2+#3+#4: app 68 MB (-57%), host 3.95 MB (-87.3%)!** | 6 opens (40k) | +452/-19 (3 files); `swift` 299/299 | **Do** |

---

## 5. Question 5 — Is 50% Reachable Without Compromise? Floors & Ownership

### Memory: **YES for `LilChromiumApp` and `lilchromium-host`; NO for Chromium-hosted lils & ordinary tabs**

1. **`lilchromium-host`: YES — exceeded (>87% steady, >64% peak)**
   - **Measured (live GUI & headless n=3):** Live **31.0 MB → 4.00 MB steady (-87.1%)**, peak **31.0 → 11.0 MB (-64.5%)** (headless n=3: **3.95 MB** [3.69–4.03] steady, **11 MB** [10–11] peak) via Ideas **4 + 13 (`mmap`)** (plus **3** on warm opens).
   - **Hard floor (~3.9 MB):** Owned by **macOS + AppKit/Foundation** (`__DATA_DIRTY` 572 KB, `Malloc Small` 1.4 MB, `page table` 385 KB, `NSWorkspace` activation observer required by ADR-0004). Live heap is only **396 KB**.
2. **`LilChromiumApp`: YES — reached (~49–53% live GUI steady, ~47–63% peak; 57% headless core)**
   - **Measured (live GUI A/B, 40k, 6 opens + Settings):**
     - After 6 palette opens: **190.0 MB → 90.0 MB steady (-52.6%)**, peak **190.0 → 91.0 MB (-52.1%)**, **0 MB ratchet** (base ratcheted 112→147→158→169→182→190 MB).
     - After Settings opened (5 panes) & closed: **215.0 MB → 110.0 MB steady (-48.8%)**, peak **215.0 → 113.0 MB (-47.4%)** (and **-63%** vs owner's live `Next` 308 MB peak).
   - **Measured (headless 40k core, n=3):** **158.0 MB → 68.0 MB (68–69, -57.0%)**; live heap **41.15 MB → 19.32 MB (-53.1%)**; Settings adds **-11.8 MB live heap / -7.0 MB RSS** (Idea 6).
   - **Hard floor (~85–90 MB live GUI with 40k history; ~105–110 MB once Settings has been opened once):**
     - **~18 MB** fresh AppKit launch floor — owned by **macOS AppKit + ColorSync** (`42 × 272 KB = 11.4 MB` display-profile LUTs on this 4-display Mac!).
     - **~17 MB** compact 40k `HistoryIndex` live heap (`StringStorage` 8.6 MB + `Entry` 4.3 MB + `SearchText` 4.2 MB) — owned by **Lil Chromium** (irreducible without dropping titles/URLs or truncating history, which violates zero-compromise).
     - **~20–33 MB** one-time cold `buildIndex` temporary arrays in macOS 27 `Malloc Large (empty)` (reducible further only by arena/mmap-allocating `buildIndex` scratch arrays, ~15–20 MB optional upside).
     - **~20–21 MB** permanent one-time SwiftUI framework initialization (`__DATA`, `Swift Metadata`, `Class.methodCache`, `CoreUI Image Data`) once Settings or Welcome opens once — owned by **Apple SwiftUI** (only avoidable by rewriting Settings in pure AppKit, which is a maintainability/UI compromise).
3. **Ordinary browser tabs & open/napping lils: NO — Chromium owns >95% of the memory**
   - **Ordinary tabs:** Idea 1 cuts **100%** of Lil Chromium's per-tab cost (**~0.5–0.6 MB/tab**, 1 isolated world → 0), but Chromium's own Site-Isolated renderer costs **17.85 MB/tab** (**97% Chromium-owned**).
   - **Open lils (~23.7 MB/lil):** Lazy `loadHoverbar` saves **~0.5 MB/lil (~2%)**; Chromium's popup window + renderer + GPU frame buffer own **~98%**.
   - **Napping lils (+228.4 MB for 10 napped lils vs +236.9 MB open):** Renderers drop by -200 MB, **but Chrome's GPU process spikes +263.5 MB** on `captureVisibleTab` / `sleep.html` (`card.css` `.card { backdrop-filter: blur(24px) }` + Chrome Metal readback pool). Removing `#tint` blur + `OffscreenCanvas` bake saved **0 MB GPU** (+43 MB worse). Cutting napping-lil RAM by 50% would require abandoning the `sleep.html` screenshot/blur UX (e.g. `chrome.tabs.discard()`) or fixing Chrome's GPU retention, which is Chromium-owned / UX-compromising.

### Latency: **YES for Palette refresh, Palette keystroke, Hoverbar subsequent keystrokes, and Cross-browser promote; NO for Link-click → Lil, Hoverbar reveal, and Lil close**

| User-Perceived Path | Baseline | Best Combined | ≥50% Reached? | Floor & Who Owns It |
|---|---:|---:|:---:|---|
| **Warm palette refresh (40k)** | **574.7 ms** live `rowsSettledMs` (502.7 ms Chrome SQLite; 264.1 ms headless) | **26.6 ms** live `rowsSettledMs` (**0.80 ms** Chrome SQLite; **0.59 ms** headless) | **YES (-95.4% live; -99.8% SW/host)** | Socket + indexed `history.search` + AppKit redraw (~17–27 ms live, **Chromium + AppKit**) |
| **Cold palette refresh (40k)** | **946.6 ms** live (453.5 ms Chrome; 270.2 ms headless Swift+host) | **938.0 ms** live (523.2 ms Chrome; **140.5 ms** headless Swift+host, **-48% of our half**) | **NO (~1% live; ~48% of our code)** | **~450–525 ms** Chromium `chrome.history.search` full SQLite scan (**Chromium**) |
| **Palette keystroke → rows (ranking compute)** | 1.16 ms (20k) / 1.89 ms (40k) | **0.31 ms (20k) / 0.57 ms (40k)** | **YES (70–78%)** | ~0.3–0.5 ms memory-bandwidth NEON scan (**Apple Silicon DRAM**); live visual redraw + AX adds ~47 ms (**macOS AppKit**) |
| **Hoverbar subsequent keystroke suggestion** | **137 ms** (n=6 A/B) | **25.5 ms** (16–27, n=6 A/B) | **YES (-81.4%)** | ~16–27 ms `runtime.sendMessage` + DOM paint + VSync (**Chromium**) |
| **Hoverbar first suggestion (40k, +200 ms pause)** | **1,167 ms** (n=6 A/B) | **859 ms** (725–964, n=6 A/B) | **NO (-26.4%)** | ~1,000 ms Chromium `history.search` + V8 `buildHistoryIndex` (**Chromium**; could drop >95% *only if* SW kept a persistent incremental index in RAM — tradeoffs idle SW RAM) |
| **Link click → lil visible & typeable** | med **125.1 ms** / mean **125.7 ms** (n=36 A/B) | med **122.3 ms** / mean **121.6 ms** (n=36 A/B; diff -4.1 ms, 95% CI -11.2 to +3.0) | **NO (no real change)** | **~110–125 ms** floor: `NSWorkspace` → app (~16 ms, **macOS**), `chrome.windows.create` + compositor first paint + focus (~85–95 ms, **Chromium + WindowServer**). Our code is only ~3–5 ms of the critical path (and `LilFronter` runs in parallel with window paint). |
| **Lil close → prior window takes keys** | med **14.5 ms** / mean **16.8 ms** (n=36 A/B) | med **14.8 ms** / mean **15.9 ms** (n=36 A/B; diff -1.0 ms, 95% CI -3.8 to +1.8) | **NO (no real change)** | **10–25 ms** floor: macOS WindowServer activation handoff + Chromium tab teardown (**macOS + Chromium**). Already ~1 frame! |
| **Hoverbar pointer reveal / Palette open fade** | **96.1 ms** / **60.2 ms** | Unchanged | **NO (0% by contract)** | **80 ms** hover intent delay + 160 ms slide & **140 ms** palette fade are explicit UX contracts (`PROTOCOL.md`). |
| **Cross-browser promote / Settings from lil** | `/usr/bin/open` spawn (**136.3 ms** overhead) | In-process `NSWorkspace.open` (~1–5 ms) | **YES (>90% of dispatch overhead)** | Launch Services IPC + target app activation (**macOS**). |

---

## 6. What Could Not Be Measured (and Why)

1. **Isolating the Lil Nap +263 MB Chrome GPU spike (`captureVisibleTab` Metal readback pool vs `card.css` `.card { backdrop-filter: blur(24px) }` vs 10 s GPU cache trim):** Requires dedicated GUI Chrome popup experiments beyond the core A/B combined pass. Both baseline (+263.5 MB GPU) and Idea 12 (+306.7 MB GPU) were measured live, proving that removing `#tint` blur and baking blur with `OffscreenCanvas` does *not* cure the GPU spike.
2. **Owner's real Helium profile / real `chrome.history.search`:** Strictly off-limits per privacy rules; all Chrome SQLite measurements used throwaway Chrome profiles seeded with 40,000 deterministic synthetic URLs (~7.08 MB JSON).
3. **Live `FaviconCache` SQLite `URLCache` removal inside a long-running GUI app:** Verified via `vmmap` on owner's read-only `pid 1862` (512 KB `SQLite Page Cache` present) and via 800-icon `NSCache` cap test (`800 → 250` kept); `swift -e` lacks a bundle ID so `URLSessionConfiguration.default` did not instantiate an on-disk SQLite DB in the CLI micro-test.

---

## 7. Prototype Commits (`test/measure-perf-ideas`, base `5c6383d`)

| Idea | Commit on `test/measure-perf-ideas` | Standalone Branch (from `5c6383d`) |
|---|---|---|
| Idea 7 *(reverted at `9ee2c8e`)* | `33294fb` | `proto/idea-7` (`f8a0367`) |
| Idea 1 | `113f32c` | `proto/idea-1` (`452396b`) |
| Idea 6 | `102c3fc` | `proto/idea-6` (`5a16a1b`) |
| Idea 8 | `f942846` | `proto/idea-8` (`89d8c08`) |
| Idea 11 | `2d846a4` | `proto/idea-11` (`095d061`) |
| Idea 5 | `cef62e9` | `proto/idea-5` (`a7f8de0`) |
| Idea 12 *(OffscreenCanvas trimmed at `3428209`)* | `5c183fa` | `proto/idea-12` (`16e22e4`) |
| Idea 2 | `1500405` | `proto/idea-2` (`5e791b7`) |
| Idea 4 | `ed7b887` | `proto/idea-4` (`d7669b5`) |
| Idea 9 | `e02c6c2` | `proto/idea-9` (`2b81bfe`) |
| Idea 3 | `c871098` | `proto/idea-3` (`f750f2f`) |
| Idea 10 | `3b88a3c` | `proto/idea-10` (`4c7562e`) |
| Idea 13 *(NEW)* | `12a5b45` (`HEAD`, combined build) | `proto/idea-13` (`07b9127`) |


---

## 8. Addendum: Live Combined A/B Run & Headless Ablations (`12a5b45` vs `5c6383d`)

Screen A/B runs (`17:00–17:09`, alternating `base` `5c6383d` and `combined` `12a5b45`, swapping both app and extension together) replaced the projections in §§3 and 5; headless `n=3` ablations (including `all-no3` after resolving the `RelayClient.swift` / `Codec.swift` revert conflict) completed off-screen at `18:35–18:37`.

### 8.1 Alternating Link-Open & Close A/B (4 rounds × 3 reps/layout = 36 opens + 36 closes each)

| Path | Runs | Base (`5c6383d`) | Combined (`12a5b45`) | Diff (combined − base) |
|---|---:|---|---|---|
| **Link click → visible & typeable (all)** | 36 each | med **125.1**, mean **125.7** (94.9–160.8, IQR 16.7, p90 144.2) | med **122.3**, mean **121.6** (89.0–157.0, IQR 10.6, p90 139.5) | **-4.1 ms** (95% CI -11.2 to +3.0: **noise, no regression**) |
| — `near` (same display) | 12 each | med **120.0**, mean **122.9** (94.9–159.6, IQR 30.2) | med **124.2**, mean **120.9** (90.8–157.0, IQR 21.6) | -2.0 ms (95% CI -19.0 to +14.9) |
| — `far-click` (cross-display click) | 12 each | med **125.5**, mean **125.8** (99.0–147.0, IQR 9.4) | med **122.3**, mean **122.6** (89.0–141.4, IQR 8.9) | -3.1 ms (95% CI -13.7 to +7.4) |
| — `far-kbd` (cross-display kbd / `via`) | 12 each | med **125.3**, mean **128.5** (116.9–160.8, IQR 8.5) | med **120.8**, mean **121.3** (106.6–137.8, IQR 8.5) | -7.2 ms (95% CI -15.9 to +1.4) |
| **Open focus + first key landed** | 36 each | **36/36** focus, **36/36** key | **36/36** focus, **36/36** key | Identical |
| **Lil close → prior window takes keys (all)** | 36 each | med **14.5**, mean **16.8** (9.4–30.2, IQR 9.5, p90 25.5) | med **14.8**, mean **15.9** (8.7–29.0, IQR 6.6, p90 24.5) | **-1.0 ms** (95% CI -3.8 to +1.8) |
| — `cmdw` / `red` / `hover` | 16 / 8 / 12 | med **16.4** (12.5–29.9) / **24.3** (19.9–30.2) / **10.6** (9.4–14.7) | med **14.9** (11.9–20.5) / **24.5** (16.3–29.0) / **10.7** (8.7–15.0) | -2.0 / -0.5 / +0.1 ms |
| **Close focus + first key landed** | 36 each | **36/36** focus, **36/36** key | **36/36** focus, **36/36** key | Identical |

*(Note: `preCreateMs` dropped from med 2 ms [1–13] to 0 ms [0–1]; the earlier non-alternating Idea 5 run's 129–132 ms vs 110–119 ms was pure session drift.)*

### 8.2 Live Combined Palette/Settings Footprint & Hoverbar A/B

| Metric | Runs | Base (`5c6383d`) | Combined (`12a5b45`) |
|---|---:|---|---|
| App `phys_footprint`: fresh → cold → 6 opens (peak) | 1 (6 opens) | 18 → 112 → **190 MB** (peak **190**; 112→147→158→169→182→190) | 18 → 90 → **90 MB** (peak **91**; 0 ratchet) |
| App `phys_footprint`: Settings open (5 panes) → closed (peak) | 1 | 215 → **215 MB** (peak **215**) | 111 → **110 MB** (peak **113**) |
| Host `phys_footprint`: fresh → cold → warm (peak) | 1 (6 opens) | 3.94 → 19 → **31 MB** (peak **31**) | 3.94 → 4.02 → **4.00 MB** (peak **11**) |
| Palette warm refresh `rowsSettledMs` / SQLite `searchMs` | 5 | **574.7 ms** (447.7–598.4, IQR 54.0) / **502.7 ms** | **26.6 ms** (17.0–41.1, IQR 6.7) / **0.80 ms** (0.50–2.20) |
| Settings first open / reopen | 1 / 1 | **184.5 ms** / **98.6 ms** | **266.1 ms** / **142.4 ms** |
| Hoverbar pointer reveal / ⌘L reveal | 6 each | **98.5 ms** (95.3–104.8, IQR 4.6) / **15.9 ms** (12.8–17.0, IQR 1.3) | **97.9 ms** (92.5–106.9, IQR 6.0) / **15.1 ms** (14.9–15.7, IQR 0.4) |
| Hoverbar `loadHoverbar` before reveal | 6 each | **6/6** | **0/6** |
| Hoverbar first suggestion (+200 ms pause, 40k) | 6 each | **1,167 ms** (1,042–1,275, IQR 114.3) | **859 ms** (725–964, IQR 35.0, **-26.4%**) |
| Hoverbar subsequent keystroke suggestion (40k) | 6 each | **137 ms** (132–144, IQR 3.5) | **25.5 ms** (16–27, IQR 7.0, **-81.4%**) |

### 8.3 Headless Ablations (40k × 6 opens, n=3 runs per combined variant)

See §3.1 for the full comparison table (`all`, `all-no13`, `all-jsondecoder`, and `all-no3`).
