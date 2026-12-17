# Lil Chromium Performance Measurement Rig

Isolated benchmark suite for `lil chromium` (macOS menu-bar app, native messaging host, and MV3 extension). Everything runs on a temporary `perf` channel (`/Applications/Lil Chromium Perf.app`, `com.lilchromium.perf`, `~/.lilchromium-perf`) with throwaway Chrome profiles and synthetic history — never touching `/Applications/LilChromium.app`, `/Applications/Lil Chromium Next.app`, `~/.lilchromium`, `~/.lilchromium-next`, or any real browser profile.

## Prerequisites

- macOS with Developer Mode enabled (for `footprint`, `vmmap`, `heap`)
- Xcode / Swift toolchain, Node, `pnpm`
- Google Chrome installed (for live GUI browser benchmarks only)
- Accessibility permission on the terminal/probe binary (for screen-driving benchmarks only; **headless benchmarks require zero screen permissions**)

## 1. Install / Update / Uninstall the Isolated `perf` Channel

Run from the `lil-chromium` repo/worktree root:

```bash
RIG="/private/tmp/claude-501/-Users-mygirleatsmayo-projects-t3-worktrees-lil-chromium-t3-428be854-6cb3738ec42e9089/c4b384cd-5f4d-4352-8d6d-539574c6bd15/scratchpad/perf-rig"

# Build release Swift binaries + stage extension + install /Applications/Lil Chromium Perf.app
"$RIG/channel-perf.sh" install

# Fast update when only extension/ files changed
"$RIG/channel-perf.sh" rebuild-ext

# Always clean up when finished
"$RIG/channel-perf.sh" uninstall
```

Note: `channel-perf.sh` does **not** install into `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`. Each GUI benchmark writes `com.lilchromium.relay.perf.json` directly into its throwaway `<profile>/NativeMessagingHosts/`.

## 2. Headless Benchmarks (No Screen / No Focus Impact — Safe Anytime)

### End-to-End 40k History Pipeline (`LilChromiumApp` ↔ `lilchromium-host` ↔ `extension/background.js`)

Links the production `LilChromiumApp` sources into `headless-driver` (placed inside `Lil Chromium Perf.app` so `LilChannel.current == "perf"`), spawns the real `lilchromium-host` with piped native messaging, bridges it to the real `extension/background.js` in Node VM backed by 40,000 synthetic history items (~7.08 MB JSON), and runs 6 consecutive refreshes (adding 5 new URLs before open #3):

```bash
node "$RIG/bench-headless-history.mjs" <label> 40000 6 --dump-heap
```

Measures: `driver` and `host` fresh/cold/warm/peak `footprint` & live `heap -s`, cold & warm refresh ms, IPC wire bytes, delta-merge correctness, 40k keystroke ranking (12 queries × 21 reps), `BrowserCatalog.scan`, `RelayClient.sendOpen`, and `RelayClient.ping`.

### Repo Ranking Micro-Benchmark (20k items, Swift release + Node)

```bash
node scripts/ranking-timing.mjs
```

## 3. Screen-Driving Benchmarks (Require Unattended Screen & Accessibility)

All screen benchmarks run a `ScreenGuard` (`HIDIdleTime` check + frontmost-window verification) and use direct `CGEvent` injection via `bin/perf-probe` (compiled from `probe.swift`) so timings exclude CLI/automation overhead.

Compile helper binaries once if needed (`bin/` already contains built binaries):

```bash
swiftc -O "$RIG/probe.swift" -framework AppKit -framework CoreGraphics -framework ApplicationServices -framework IOKit -o "$RIG/bin/perf-probe"
swiftc -O "$RIG/stub.swift" -framework AppKit -o "$RIG/bin/stub"
```

Run benchmarks:

```bash
# Link click -> lil visible & typeable (near, far-click, far-kbd) + lil close (⌘W, red button, hoverbar)
node "$RIG/bench-link-close.mjs" <label> 6

# Palette shortcut, live keystroke, 40k SQLite cold/warm refresh, Settings 5-pane open/close memory
node "$RIG/bench-palette-settings.mjs" <label> 40000 6 --dump-heap

# Hoverbar pointer reveal, ⌘L reveal, 40k first & subsequent omnibox suggestion latency
node "$RIG/bench-hoverbar.mjs" <label> 40000 5

# 20 distinct-origin ordinary tabs (paired multi-trial A/B for isolated worlds + renderer RAM)
node "$RIG/bench-tabs-ab.mjs" <label> 5 20

# Ordinary tabs, 1/5/10 open lils, 1/5/10 napping lils (+ IDB blob sizes), 30-event drag storm, 65s idle
node "$RIG/bench-tabs-lils-idle.mjs" <label> [--skip-idle]
```

## 4. Files & Saved Results

- `channel-perf.sh`: Isolated `perf` channel builder/uninstaller
- `harness.mjs`, `server.mjs`, `gen-history.mjs`, `probe.swift`, `stub.swift`, `headless-driver.swift`: Core harness & helpers
- `bench-*.mjs`: Benchmark drivers listed above
- `results/`: All raw JSON outputs and `vmmap`/`heap` snapshots collected during this study
