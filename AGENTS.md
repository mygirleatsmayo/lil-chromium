# AGENTS.md

lil chromium: a macOS menu-bar agent (the system default browser) that opens links as **lils** — ephemeral popup windows of the user's real Chromium browser. Three components: `mac/` (Swift package: LilChromiumApp agent + lilchromium-host relay) and `extension/` (MV3, loaded unpacked, no build step).

- Contracts between the components land in all three or none:
  - **Messages**: read `docs/MESSAGES.md` before you send, handle, or change one.
  - **`config.json`**: `mac/Sources/LilShared/Config.swift` and `ConfigMerge.swift`.
  - **Browser list**: `mac/Sources/LilShared/Browsers.swift`.
  - **Channels and pinned IDs** (extension ID, host name, bundle ID): `scripts/channel.sh` and `mac/Sources/LilShared/Channel.swift`.
  - **URL intent and history ranking**: `fixtures/url-intent.json` and `fixtures/history-ranking.json`; Swift and JavaScript both pass them.
- Source of truth: the `main` worktree owns `docs/`, `.mayo/`, `GLOSSARY.md`, and this `AGENTS.md`; land them on `main` too, never only on a trial or release worktree.
- Review rules: `CODING_STANDARDS.md`.
- Validate with `swift test` in `mac/` (behavior tests for config, messages, routing, URL intent, and the palette) and `pnpm test` (extension suite: production service worker in Node, no browser). Fixtures live in the repo-root `fixtures/`, shared by both suites. `make app` is the release build. `make install` goes further: it replaces the live app in /Applications and rewrites every browser's native-host manifest.
- App and extension share one version: `version` in `extension/manifest.json`, which `scripts/bundle-app.sh` also stamps as the app's `CFBundleShortVersionString` (its `CFBundleVersion` is the commit count). Every PR that changes shipped files in `extension/` or `mac/` (tests aside) raises `version`, three-number SemVer, and sets `version_name` to that version plus a slug for the PR (`0.5.7-lint`). The hoverbar's caret menu shows `version_name`, so a live check can tell which build runs. CI enforces both (`scripts/check-version.mjs`).
- Never overwrite mygirleatsmayo's human-facing prose.

## mayo SDLC

This project uses the mayo dev workflow. 

### Issue tracker

See `.mayo/agents/issue-tracker.md`.

### Triage labels

See `.mayo/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `.mayo/adr/` at the repo root. See `.mayo/agents/domain.md`.
