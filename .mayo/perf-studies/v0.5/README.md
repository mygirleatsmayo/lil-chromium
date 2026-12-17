# v0.5 performance study

Memory and speed study of the app, host, and extension, December 2026. Base: `5c6383d` (on `main`). It measured 13 prototype ideas with an isolated benchmark rig and 40,000 synthetic history items. Its decisions became PRs #76 to #79.

Use it to see why a v0.5 performance choice was made, or to rerun a benchmark and check for a regression.

## Read in this order

1. `decisions.md`: what was built, what was left out, and why. It overrules the "Verdict" lines in `perf-measured.md`.
2. `perf-measured.md`: measured numbers, per idea and combined, with how each was measured.
3. `perf-findings.md`: the first code review that proposed the 13 ideas. Older than the measurements; where they disagree, the measurements win.
4. `rig/README.md`: how to run the benchmarks.

## Layout

| Path | What |
|---|---|
| `rig/` | Benchmark scripts and helpers. Build `bin/` from `probe.swift` and `stub.swift` first (see `rig/README.md`). |
| `rig/results/` | Raw output of every run: JSON, `heap`, `vmmap`, logs. |
| `prototypes/ideas/idea-NN.patch` | Each idea alone, as measured alone (branches `proto/idea-1` to `proto/idea-13`). |
| `prototypes/stack/` | The 15 commits measured as "all" or "combined", in order. |
| `prototypes/lighter-combined.patch` | `test/lighter-combined` (`23efcef`): PRs #76 to #78 merged on `e2bf43a`, before #79. |

## Commit IDs in the docs

The study's commits were never pushed. The short IDs in the docs map to patches in `prototypes/stack/`:

| ID | Patch | ID | Patch |
|---|---|---|---|
| `33294fb` | 0001 (idea 7) | `5c183fa` | 0008 (idea 12) |
| `9ee2c8e` | 0002 (revert idea 7) | `3428209` | 0009 (idea 12 without the nap bake) |
| `113f32c` | 0003 (idea 1) | `1500405` | 0010 (idea 2) |
| `102c3fc` | 0004 (idea 6) | `ed7b887` | 0011 (idea 4) |
| `f942846` | 0005 (idea 8) | `e02c6c2` | 0012 (idea 9) |
| `2d846a4` | 0006 (idea 11) | `c871098` | 0013 (idea 3) |
| `cef62e9` | 0007 (idea 5) | `3b88a3c` | 0014 (idea 10) |
| | | `12a5b45` | 0015 (idea 13; top of the stack) |

Ideas 3, 9, 10, 12, and 13 differ a little between `ideas/` and `stack/`: the stack resolves conflicts between them. `5c6383d`, `ccf0820`, and `e2bf43a` are on `main`.

## Rebuild a prototype

The base commit has no `.mayo/perf-studies/`, so copy the patches out first:

```bash
cp -R .mayo/perf-studies/v0.5/prototypes "$TMPDIR/v0.5-prototypes"
git switch --detach 5c6383d
git am "$TMPDIR/v0.5-prototypes/ideas/idea-02.patch"   # one idea
git am "$TMPDIR"/v0.5-prototypes/stack/*.patch         # or the whole stack
```

For `lighter-combined.patch`: `git switch --detach e2bf43a`, then `git apply`.

## Rerun a benchmark

1. Read `rig/README.md` and `decisions.md` "Using the rig". The screen-driving benchmarks take over the screen; the headless ones do not.
2. From the checkout to measure: `.mayo/perf-studies/v0.5/rig/channel-perf.sh install`. It builds that checkout into an isolated `perf` app.
3. Run a `bench-*.mjs` with a new label. Compare its JSON with the matching file in `rig/results/`.
4. `channel-perf.sh uninstall` when done.

Numbers depend on the machine (see the header of `perf-measured.md`). Rerun the base on the same machine before you compare.

`rig/run-combined.sh` and `bench-link-ab.mjs` expect apps staged by hand in `rig/stage-base/` and `rig/stage-combined/`, and the study's commit IDs. Rebuild those from the patches first.

## Last result sets

These runs came after `perf-measured.md` was written. No doc summarizes them.

| Files | What |
|---|---|
| `*-set-5c6383d-{1,2}.*`, `*-set-ccf0820-{1,2}.*`, `*-set-test-lighter-combined-{1,2}.*` | Palette and Settings runs (2,000 items, 2 reps) with app and host `heap` and `vmmap`: study base, then `main` at PR #74, then `lighter-combined` |
| `*-jobs123.json`, `j123-*` | Link close, palette (40,000 items), and hoverbar runs labeled `jobs123`: jobs 1 to 3 together. The build they ran is not recorded |
| `link-close-main-macos26.json` | Link close on `main` after the macOS 26 minimum (#73) |
| `set-build.log` | Build log of the `lighter-combined` perf app |
