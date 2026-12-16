---
schema: mayo-research-a2a/1
skill: mayo-research@2.2.1
project: lil-chromium
worktree: /Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-428be854-6cb3738ec42e9089
branch: next
scope: focused
status: partial
created: 26-12-15 22:15
updated: 26-12-15 22:15
research_cutoff: 26-12-15
sources: 53
agent_harness: T3 Code / Claude Code
model: claude-opus-5-5
---

# Question

The bar: match the recent quality of T3 Code, be something its team would proudly ship, and feel part of the host browser (mostly Helium), not a bolt-on.

1. What did T3 Code ship in the last three months for polish, UX, speed and onboarding? Which conventions transfer (palette, keyboard hints, menus, settings, empty and error states, toasts, motion, type and spacing, release and update flow, README, first run)?
2. What do users expect of an address bar or palette in late 2026 (Chrome, Helium, Arc, Dia, Raycast, Spotlight): opening state, row count, Search position, inline completion, history deletion, ⌘K actions, empty states?
3. How does hold or right-click on Back work in Chrome, Safari, Arc and Helium on macOS? Can an MV3 extension read a tab's session history, or must it keep a ledger? How does it jump several entries?
4. Bookmarking from an extension UI: permission warning, Chrome's star bubble, a minimal equivalent.
5. How to ship a small OSS macOS agent plus extension, with and without a paid Apple account: Gatekeeper, Homebrew, Sparkle, CI, Chrome Web Store (CWS), Helium. What is the least-friction install for a stranger?
6. macOS 26/27 guidance for a floating palette, a Settings window, a menu bar extra and icons.
7. A prioritized list of gaps between this repo and that bar.

# Conclusion

**Recommended route: fix the stranger's first five minutes before adding features.** The palette and hoverbar are already close in look. The large gaps are install, first run, failure states, and keyboard and accessibility coverage. Order: (1) releasable build plus CWS listing, (2) one Welcome window that shows live state, (3) honest empty and error states, (4) Back menu and ⌘K actions, (5) extras.

- **T3 Code's quality is mostly habits, not effects.** One primitive per pattern, state plus one action on each row, undo instead of confirmation, short motion, outcome-worded release notes. **confirmed** (the habits); **likely** (that they are the cause).
- **Best install with a paid account ($99/yr [S53]):** notarized DMG or ZIP on GitHub Releases, own Homebrew tap, Sparkle 2, extension on CWS, and a Welcome window that links them. **likely** (each part confirmed; the whole is untested here).
- **Best install without one:** publish the extension on CWS anyway, because it does not depend on Apple. Ship the app as a source-build Homebrew formula, or as a ZIP with "Open Anyway" steps. A cask does not remove the Gatekeeper prompt. **likely**
- **The contract must handle a second extension ID before CWS.** Assume the store assigns an ID that differs from the pinned one. **likely**
- **An extension cannot list a tab's session history.** Keep a per-tab ledger from `webNavigation` in `storage.session`; jump with `history.go(-n)`. **confirmed** for the API limit; **likely** for the ledger design.
- **Copy Chromium's Back menu:** 500 ms hold, drag down or right-click to open at once, nearest first, page titles with favicons, 12 entries at most, ⌘-click for a background tab. **confirmed** for Chromium; **likely** for Helium (no patch found that changes it).
- **History deletion needs both a key and a visible control.** Chrome uses ⇧Fn⌫ and a remove button. Raycast uses ⌃X. Arc uses a hover X. Recommend ⌃X, ⇧Fn⌫ and a ⌘K item. **confirmed** for Chrome and Raycast; **likely** for Arc.
- **⌘K panel:** primary action first (↵), secondary second (⌘↵), then sections, shortcut at the right of each row, type to filter, destructive action last. **confirmed** for Raycast, except "destructive last", which is a recommendation.
- **Bookmarks:** save at once, then show a small Name / Folder / Remove / Done bubble. Put `bookmarks` in `optional_permissions`. The request must come from an extension page, because the hoverbar is a content script. **confirmed** for the parts; **likely** for the combination.
- **macOS look:** one regular Liquid Glass surface, no glass on rows, no hand-drawn rim, toolbar panes in Settings, a menu (not a popover) from the status item, and an Icon Composer app icon. **confirmed** as Apple guidance, except the rim (inference).

# Evidence

## 1. T3 Code, 2026-09-15 to 2026-12-15

**Cadence and notes. confirmed**
- 21 stable releases from v0.0.42 (09-16) to v0.1.16 (12-12) [S01].
- Notes use a fixed form: "N changes from M contributors", about seven bold user benefits with one sentence each, a count of other fixes, then the full changelog in a fold [S01].
- PR titles state the visible result. Example: "first run is one Welcome page instead of a 3-step wizard" [S02].
- `AGENTS.md` requires before/after images for UI changes and a short video for motion or timing. The README says a dropped frame is treated as a bug [S03].

**Transferable conventions. confirmed in source or PR**

| Area | What T3 Code does | Apply here |
| --- | --- | --- |
| First run | One Welcome page. Each item shows its state and the one action it needs (Ready / Sign in / Install / Update). The user can skip it and reopen it from Settings → About [S02] | Welcome window: browser, extension, relay, default browser, test lil |
| Palette | Search icon, rounded rows, results capped near 420 px, footer behind a hairline: ↑↓ Navigate, Enter {action}, Backspace Back, Esc Close [S04] | Footer names the real Return action |
| Key hints | One keycap per key, right-aligned, 20 px high, 7% foreground fill [S04] | Replace plain hint text |
| Palette search | Searches inside submenus; shows at most three such suggestions; exact name first [S05] | Let typed text reach actions later |
| Palette speed | Virtualized results (#15266) and filtering without re-rendering rows (#42988) [S06] | Reuse row views; do not rebuild per key |
| Menus | Keyboard-opened context menus start on the first action (#41674). Disabled items carry a tooltip (#51930) [S06] | Caret menu focus and disabled reasons |
| Tooltips | One shared tooltip with one timing (#42671) [S06] | Replace native `title` on the hoverbar |
| Undo | Settle, snooze and archive show an undo toast and accept ⌘Z. A stale toast never reverses a newer action [S07] | History delete, nap, close |
| Empty and error | Named states: "No matching actions.", "Searching…", "Couldn't search thread messages." The empty component has icon, title, description, one action [S04] | Separate "no history", "no match", "relay offline" |
| Motion | Dialogs: 200 ms, opacity plus 0.98 scale in both directions. Sidebar: 150 ms ease-out. Reduced motion handled in 58 files [S04] | Palette 120–200 ms; hoverbar unchanged; honor Reduce Motion |
| Settings | Sidebar, search, ⌘F, highlighted target, per-setting reset, searchable keybindings with Unassign and Reset [S04][S06] | Take reset and key recorder. Search is too much for about 20 settings |
| Updates | Available → downloading N% → "Click to restart and install" → failed with retry. Asks before it interrupts work. Stable or Nightly track in Settings → About [S08] | Sparkle plus a status-menu line |
| README | Logo, one-line promise, hero image, what you get, one install command per platform, docs, license [S03] | Same order; move the architecture diagram lower |

## 2. Address bars and palettes

| Product | Opening state and count | Search row and completion | Delete a history row | Secondary actions |
| --- | --- | --- | --- | --- |
| Chrome | Focus suggestions are mostly searches, not URLs. Typed list: 8, or up to 10 with no URL matches [S09] | Highest-relevance eligible match is the default, inline-completed [S09] | Select row, ⇧Fn⌫ [S10]. Also a remove button: Tab, then Enter [S11] | Buttons in the row |
| Helium | Same engine; remote suggestions off by default [S09]. Toggles for history and bookmark suggestions [S12] | As Chrome, most pedals removed [S12] | Likely as Chrome | ⌘⇧C copies the page URL by default [S12] |
| Arc | ⌘T opens the Command Bar; Tab at once searches actions [S13]. Cap unverified | Unverified | Hover, click X at the far right. Not in Little Arc [S14] (**likely**) | Actions share the same list [S13] |
| Dia | At most two onboarding suggestions in week one, then they fade [S15] | ⇧⌘↵ sends to Google, ⌃⌘↵ to Chat [S15] | Unverified | Bookmarks ranked with history [S15] |
| Raycast | Favorites, suggestions, recent items. Compact Mode shows only the search bar until input [S16] | Ranked commands; fallbacks for no match | ⌃X item, ⌃⇧X all [S17] | ⌘K, see below |
| Spotlight (27) | Search field first; best match at top; ↑ recalls the previous search; drag position is remembered [S18] | Best match first [S18] | Unverified | Quick Actions below the selected result [S18] |

**⌘K panel (Raycast). confirmed** [S17][S19]
- ⌘K opens and closes. ↵ runs the first action, ⌘↵ the second.
- Sections follow the primary group. Shortcuts sit at the right. Typing filters and flattens sections. Submenus go back with Esc.
- Common keys: ⌘C copy, ⌘O open, ⌥⌘O open with, ⌘. pin, ⌃N/⌃P move, ⌥↑/↓ page, ⌘↑/↓ section.

**Recommended ⌘K order here** (inference, for #58 and #57):
1. Open lil ↵ · Open incognito ⌘↵ · Open in {Primary} ⌘O
2. Open in… ▸ · Open in background · Open on display ▸
3. Pin ⌘. · Copy URL ⌘⇧C (Helium's key)
4. Remove from History ⌃X, in red, with an undo toast

Undo caveat: `chrome.history.addUrl` re-adds a URL with the current time and cannot restore the visit count. **likely** (not checked here). Delay the real delete until the toast expires instead.

**Recommended opening state** (inference, for #45): keep recent or frequent sites, with no Search row until the user types. After typing, put Search second unless no URL matches, then first. Keep it in one fixed place. Offer a compact option later.

## 3. Back button history

**Chromium. confirmed** [S20][S21]
- Hold delay: 500 ms. A downward drag past the threshold opens the menu early. Right-click opens it at once.
- At most 12 entries, nearest first. If 12 are filled, up to 5 "chapter stops" follow: the last entry of each earlier domain. Then a separator and "Show Full History" (hidden in incognito).
- Rows are favicon plus page title, elided at the tail at 700 px.
- Back lists only back entries. Forward entries are on the Forward button.
- A modifier-click follows normal rules, so ⌘-click opens a background tab.
- The menu aligns to the button's leading edge. The button stays pressed while the menu is open.

**Others**
- Safari: click and hold Back or Forward to choose a site [S22]. Option-hold lists URLs instead of names [S23]. **confirmed**. Delay and count: **unverified**.
- Arc: long-press on the toolbar Back button shows tab history. ⌘-click on Back opens a new tab [S24]. **confirmed**. Count and delay: **unverified**.
- Helium: no patch found for this menu. It also turns on Chromium's "back to opener" row [S12]. **likely** same as Chromium.

**API limits. confirmed**
- `chrome.tabs.goBack` moves one step and fails if the tab cannot go back. It returns no entries or count [S25].
- `chrome.sessions` covers closed tabs and synced devices, not a tab's back stack [S25].
- `navigation.entries()` exposes only same-origin entries in the current browsing context [S26].
- `chrome.debugger` could reach browser history over CDP, but attaching shows a browser-level infobar [S27]. Reject it.
- Two issue searches in w3c/webextensions for a tab session-history API were **empty**. That is weak proof that none is planned.

**Ledger design. likely**
- Add an entry on main-frame `webNavigation.onCommitted`, `onHistoryStateUpdated` and `onReferenceFragmentUpdated` [S28]. The permission is already in the manifest.
- `forward_back` in `transitionQualifiers` marks a traversal but gives no index [S28]. Match the URL to the nearest entry. Duplicate URLs are ambiguous, so also store `navigation.currentEntry.key` from the content script and match that first. Test that isolated worlds can read it.
- A normal commit after a traversal cuts the forward entries. A `replace` updates the current entry.
- Store by tabId in `storage.session`, cap at 50, delete on `tabs.onRemoved`. Never write incognito entries to disk.
- A promoted, restored or pre-update tab has an incomplete ledger. Show what is known; never invent entries.
- Jump with `history.go(-n)` in the page. Chromium's own Back button can skip entries that a page added without user activation, and `history.go` may not. Check parity live.
- The menu lives inside a small page viewport: width `min(320px, 100vw - 16px)`, tail ellipsis, scroll past the height, no second column (#28).

## 4. Bookmarks

- Warning for `bookmarks`: "Read and change your bookmarks". It is a new line beside the existing warnings [S29]. **confirmed**
- As a required permission, an update can disable the extension until the user accepts. Optional permissions avoid that [S30]. **confirmed**
- `permissions.request()` needs a user gesture [S30]. Content scripts have only a short API list, without `permissions` [S31]. So a click in the hoverbar must open an extension page. **confirmed**
- Chrome: the first click saves at once and shows "Bookmark added". A later click shows "Edit bookmark". Both have Name, Folder, Remove and Done [S32]. **confirmed** (the save-first order comes from known behavior and the two titles).
- Minimal equivalent: star outline → filled at once → toast "Bookmarked in {folder}" with Edit and Undo. Edit opens Name and Folder. Use ⌘D only while the hoverbar has focus; do not take it from pages. Request the permission once, on first use.

## 5. Distribution

**Gatekeeper. confirmed**
- An app that is not notarized is blocked. The user must go to System Settings → Privacy & Security → Open Anyway, available for about an hour after the attempt [S33].
- No Apple page was found with a macOS 27-specific change.

**Homebrew. confirmed** [S34][S35][S36]
- The official cask tap requires apps to pass Gatekeeper. Failing casks were scheduled to be disabled in September 2026.
- `--no-quarantine` is gone. Downloads are quarantined in every tap, so an own-tap cask of an ad-hoc app still hits Open Anyway.
- Homebrew 6+ asks users to trust third-party taps. The full name (`brew install <owner>/tap/<name>`) trusts only that item.
- A formula that builds from source avoids quarantine, but needs build tools and is a weak fit for an app in /Applications. **likely**

**Sparkle 2.11.0** (2026-12-13, macOS 12+) [S37]
- Uses EdDSA-signed updates and recommends Developer ID with notarization. Apps without a Dock icon should add gentle reminders. **confirmed**
- Needs a comparable `CFBundleVersion`. `scripts/bundle-app.sh:23` writes `git describe` text into it, which is not safe to compare. **confirmed**
- Ship Sparkle after Developer ID, not before. **likely**

**GitHub Actions. confirmed**
- Standard runners are free for public repositories; larger runners are billed [S38].
- `macos-latest` is macOS 26 on arm64. Xcode 27 has a separate `xcode-27-arm64` image [S39].

**Chrome Web Store. confirmed unless marked**
- One-time registration fee [S40]. The amount is not on that page.
- Requires a single purpose, the narrowest permissions, a privacy policy and a Limited Use statement [S41].
- Review takes days to weeks; broad host access slows it [S42].
- Justify each of `history`, `nativeMessaging`, `<all_urls>` and `tabs` in the listing. No policy found that bans this set. **likely** to pass with a slow review.
- To keep one ID in development, upload once, copy the store's public key, and put it in `manifest.json` [S43]. This changes the pinned ID. Until all users move, host manifests must allow both IDs.

**Helium. confirmed in patches** [S12]
- It installs and updates CWS extensions through its own proxy. If the user turns that service off, neither works.
- It also reads Chrome's native-messaging host folders. `README.md:88` says it reads only its own folder; that is out of date. Writing Helium's own folder is still correct.
- Unpacked extensions do not auto-update. **likely**

**Optional shortcut. unverified in Helium**
- Chrome on macOS can offer a CWS extension from a JSON file in `External Extensions`; the user must still confirm [S44]. Chromium resolves the per-user folder from the browser's own data folder [S45], so Helium may support it. Use it only after a click in the Welcome window, never silently.

**Stranger's path, with Developer ID**
1. `brew install --cask <owner>/tap/lil-chromium`, or drag from a DMG.
2. Welcome opens and finds the browser.
3. "Add to Helium" opens the store page. The row turns Ready when the relay connects.
4. "Set as Default" shows the macOS prompt, then Ready.
5. "Open a test lil" proves the whole chain.

## 6. macOS 26/27 design

**Palette**
- Liquid Glass is for the control layer. Do not put it in content, and use it sparingly. Use the regular variant where there is much text [S46]. The current single `NSGlassEffectView` is right. **confirmed**
- Apple advises against custom backgrounds and effects over system glass, and asks for tests with reduced transparency and motion [S47]. So remove the 14% white rim (`PalettePanel.swift:143`) on macOS 26+. **likely**
- HUD panels are for media apps; Apple prefers standard panels [S48]. The pre-26 fallback uses `.hudWindow` (`PalettePanel.swift:105`). Test `.popover` or `.menu`. **likely**
- macOS 27 adds concentric corners (`cornerConfiguration`, `.containerConcentric`) and advises gesture recognizers or control events over `mouseDown` [S49]. Rows use an 8 pt radius in a 20 pt panel and handle `mouseDown` (`PaletteRowView.swift:263`). **confirmed**
- Apple publishes no size for a floating palette. The 620 pt width and 44 pt rows are reasonable. **unverified** against measured Spotlight sizes.

**Settings** [S50] **confirmed**
- Use a toolbar with panes, always show the active one, title the window after the pane, and restore the last pane.
- Dim minimize and maximize. The current window allows minimize (`SettingsWindow.swift:53`).
- A fixed size per pane is normal. Do not make it resizable only for polish.
- Choose toolbar panes over a sidebar: General, Palette, Lils, Hoverbar, About. A sidebar fits larger sets such as T3 Code's. **likely**

**Menu bar extra** [S51] **confirmed**
- Show a menu, not a popover. Use a template symbol. Let people choose whether it shows.
- Do not rely on it: macOS can hide it when space is short. No `applicationShouldHandleReopen` exists in `mac/Sources`, so opening the app again gives no way back in. Open Settings on reopen.
- Disable unavailable items; do not hide them.
- The `sparkle` symbol (`AppDelegate.swift:60`) now reads as "AI". Use a small-window glyph. (Judgment.)

**Icon** [S52] **confirmed**
- 1024×1024 square, layered, unmasked. The system adds corners, shadows and highlights.
- Appearances: default, dark, clear light, clear dark, tinted light, tinted dark.
- Icon Composer is preferred. A flat bitmap works, but the system guesses the layers.
- Compiling an Icon Composer file probably needs full Xcode, not only Command Line Tools. Build it in CI and keep an `.icns` fallback for `make app`. **likely**

## 7. Gap checklist

Repo facts were read at `next` @ 5a2ba5c. "#" is this repo's issue number. Ranks are recommendations.

### Must: needed before strangers install it

| # | Gap | File or surface |
| --- | --- | --- |
| M1 | No license. Others cannot legally reuse or package it | `LICENSE` |
| M2 | No CI or release build. Add test, universal build, sign, notarize, checksum, upload (#29) | `.github/workflows/` |
| M3 | Ad-hoc signature, no hardened runtime, host arch only, non-numeric `CFBundleVersion` | `scripts/bundle-app.sh:23,37,83,156` |
| M4 | Not on CWS, and the contract allows one extension ID | `docs/PROTOCOL.md`, host manifests, `extension/manifest.json` |
| M5 | No privacy policy, though the extension reads history and all sites | `PRIVACY.md`, CWS listing |
| M6 | First run is the plain Settings window. Add Welcome with live state per step; reopen from About | new window in `mac/Sources/LilChromiumApp/`, `AppDelegate.swift` |
| M7 | Relay offline, no history and no match look alike. Add three named states, each with one action | `PaletteController.swift` |
| M8 | Failed default-browser and login-item changes go only to `NSLog`. Show them | `AppDelegate.swift:142`, `SettingsWindow.swift` |
| M9 | No app or extension icon (#24) | `scripts/bundle-app.sh`, `extension/manifest.json` `icons` |
| M10 | Caret menu has menu roles but no arrow keys, focus move or `aria-expanded`; buttons have no visible focus ring | `extension/overlay.js:548,1165-1230` |
| M11 | Palette rows have no accessibility role or label and react only to the mouse | `PaletteRowView.swift:71,263` |
| M12 | No Reduce Motion, Reduce Transparency or Increase Contrast handling | `extension/overlay.js`, `extension/sleep.html`, `PalettePanel.swift` |
| M13 | If macOS hides the status item, reopening the app does nothing useful | `AppDelegate.swift` |

### Should: reaches the T3 Code bar

| # | Gap | File or surface |
| --- | --- | --- |
| S1 | Back has no hold or right-click menu and no disabled state (#28) | `extension/overlay.js:535,1228`, service worker ledger |
| S2 | No ⌘K action panel (#58) | `PaletteController.swift`, new panel view |
| S3 | No history delete by key, pointer or ⌘K (#57). Needs a new protocol message | `docs/PROTOCOL.md`, service worker, `PaletteController.swift` |
| S4 | Key hints are plain text; no footer | `PaletteRowView.swift`, palette footer |
| S5 | Settings is one long form. Use toolbar panes; disable minimize; restore the last pane | `SettingsWindow.swift:53,204-218` |
| S6 | ⌘⌥N is fixed and conflicts with Arc. Add a recorder with Reset | `SettingsWindow.swift`, hotkey code |
| S7 | Default-browser item shows no current state. Add a checkmark, relay status, About and Check for Updates | `AppDelegate.swift:67-97` |
| S8 | No update path. Add Sparkle with gentle reminders, after M2 and M3 | `mac/Package.swift`, `AppDelegate.swift` |
| S9 | Palette opens on the primary display, not the active one. Confirm this is intended first | `PaletteController.swift:310,560` |
| S10 | Toast stays 7 s with no Undo. Use about 4 s for information; keep 7 s with Undo | `extension/overlay.js:586` |
| S11 | Palette opens and closes with no transition. Try 120–150 ms fade and 0.98 scale; keep input live from frame one | `PalettePanel.swift` |
| S12 | README has no image, download or one-line install, and its Helium claim is out of date. The maintainer writes or approves prose | `README.md:42-51,88` |
| S13 | Changelog stops at v0.3 while the extension is at 0.4.2 (#63) | `CHANGELOG.md` |
| S14 | File-access-off is silent (#50) | Welcome, hoverbar |
| S15 | Hand-drawn rim over system glass | `PalettePanel.swift:143` |

### Nice

| # | Gap | File or surface |
| --- | --- | --- |
| N1 | Bookmark star with optional permission (#48) | `extension/manifest.json`, hoverbar, small extension page |
| N2 | Compact opening and dynamic row count (#45) | `PaletteController.swift`, Settings → Palette |
| N3 | ⌘⇧C copies the URL, as in Helium | `extension/overlay.js` |
| N4 | Concentric row corners on macOS 27 | `PaletteRowView.swift` |
| N5 | Styled tooltips with shortcut and one timing | `extension/overlay.js` |
| N6 | Before/after media rule for UI PRs | PR template |
| N7 | `minimum_chrome_version` and `homepage_url` | `extension/manifest.json` |
| N8 | Nightly track; Raycast extension (#49) | release workflow; separate repo |

# Gaps

**Blocks a decision**
- Paid Apple Developer account: the maintainer must decide. It controls M2, M3, S8 and the install text. It does not block CWS work.
- First CWS upload: not verified whether it can keep the currently pinned ID. Test with an unpublished upload before editing the contract.

**Needs a live test; does not block planning**
- `External Extensions` in Helium.
- Isolated-world access to `navigation.currentEntry.key`, and `history.go(-n)` compared with the browser's Back.
- Whether compiling an Icon Composer file works with Command Line Tools only.
- All UI gaps come from source reading. The app was not run, and no VoiceOver, contrast or frame-rate check was made.

**Unknown; does not block**
- Arc row cap and completion; Dia deletion and row count; Spotlight deletion and measured sizes; Safari hold delay and count.
- Arc's hover-X article was read through a search result. A later direct fetch returned 404.
- The macOS 27 AppKit release-notes URL tried returned 404. The WWDC26 session was used instead.
- Chromium facts come from `main` (162) and can differ from Helium's 159 base.

# Sources

Chromium files are from `main`.

- [S01] T3 Code releases: https://github.com/pingdotgg/t3code/releases. 2026-12-15. `fresh`
- [S02] T3 Code PR #33209, merged 2026-11-09: https://github.com/pingdotgg/t3code/pull/33209. 2026-12-15. `fresh`
- [S03] T3 Code `README.md` and `AGENTS.md` at v0.1.16: https://github.com/pingdotgg/t3code/tree/v0.1.16. 2026-12-15. `fresh`
- [S04] T3 Code v0.1.16 source, under `apps/web/src/components/`: `ui/command.tsx`, `ui/kbd.tsx`, `ui/dialog-styles.ts`, `ui/empty.tsx`, `CommandPalette.tsx`, `CommandPaletteContent.tsx`, `CommandPaletteResults.tsx`, `Sidebar.motion.ts`, `settings/SettingsSidebarNav.tsx`, `settings/settingsSearch.ts`. 2026-12-15. `fresh`
- [S05] T3 Code PR #24709, merged 2026-10-25: https://github.com/pingdotgg/t3code/pull/24709. 2026-12-15. `fresh`
- [S06] T3 Code PRs #15266, #42988, #41674, #51930, #42671, #17859, #12175: https://github.com/pingdotgg/t3code/pulls. 2026-12-15. `fresh`
- [S07] T3 Code PR #12848, merged 2026-09-21: https://github.com/pingdotgg/t3code/pull/12848. 2026-12-15. `fresh`
- [S08] T3 Code v0.1.16: `desktopUpdate.logic.ts`, `docs/user/updating.md`, `docs/operations/03_release.md`. 2026-12-15. `fresh`
- [S09] Earlier report in this repo: `.mayo/research/r03-omnibox-count-defaults-licensing.md` (confirmed 2026-11-19; not checked again). 2026-12-15. `cached`
- [S10] Chrome shortcuts: https://support.google.com/chrome/answer/157179?hl=en; handler: https://github.com/chromium/chromium/blob/main/chrome/browser/ui/views/omnibox/omnibox_view_views.cc. 2026-12-15. `fresh`
- [S11] Chromium omnibox strings: https://github.com/chromium/chromium/blob/main/components/omnibox_strings.grdp. 2026-12-15. `fresh`
- [S12] Helium patches: https://github.com/imputnet/helium/blob/main/patches/helium/ (`core/omnibox-suggestions`, `core/clean-omnibox-suggestions`, `core/keyboard-shortcuts`, `core/enable-back-to-opener`, `core/scan-chrome-native-messaging-hosts`, `core/proxy-extension-downloads`). 2026-12-15. `fresh`
- [S13] Arc command bar: https://start.arc.net/command-bar-actions; release notes: https://resources.arc.net/hc/en-us/articles/20498293324823. 2026-12-15. `fresh`
- [S14] Arc, removing suggested URLs: https://resources.arc.net/hc/en-us/articles/25500065173399 (search result read first; direct fetch then returned 404). 2026-12-15. `failed`
- [S15] Dia changelog: https://www.diabrowser.com/changelog. 2026-12-15. `fresh`
- [S16] Raycast search bar: https://manual.raycast.com/search-bar. 2026-12-15. `fresh`
- [S17] Raycast keyboard shortcuts: https://manual.raycast.com/keyboard-shortcuts. 2026-12-15. `fresh`
- [S18] Apple, Spotlight on macOS 27: https://support.apple.com/guide/mac-help/mchlp1008/mac. 2026-12-15. `fresh`
- [S19] Raycast action panel: https://manual.raycast.com/action-panel. 2026-12-15. `fresh`
- [S20] Chromium Back menu model: https://github.com/chromium/chromium/blob/main/chrome/browser/ui/toolbar/back_forward_menu_model.cc. 2026-12-15. `fresh`
- [S21] Chromium toolbar button: https://github.com/chromium/chromium/blob/main/chrome/browser/ui/views/toolbar/toolbar_button.cc. 2026-12-15. `fresh`
- [S22] Apple, Safari history: https://support.apple.com/guide/safari/ibrw1009/mac. 2026-12-15. `fresh`
- [S23] Apple, Safari shortcuts: https://support.apple.com/guide/safari/cpsh003/mac. 2026-12-15. `fresh`
- [S24] Arc release notes, 2023: https://resources.arc.net/hc/en-us/articles/20498377604887-2023-Release-Notes. 2026-12-15. `fresh`
- [S25] Chrome tabs and sessions APIs: https://developer.chrome.com/docs/extensions/reference/api/tabs, https://developer.chrome.com/docs/extensions/reference/api/sessions; implementation: https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/api/tabs/tabs_api.cc. 2026-12-15. `fresh`
- [S26] MDN Navigation API: https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API. 2026-12-15. `fresh`
- [S27] Chrome debugger API: https://developer.chrome.com/docs/extensions/reference/api/debugger; infobar: https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/api/debugger/extension_dev_tools_infobar_delegate.cc. 2026-12-15. `fresh`
- [S28] Chrome webNavigation API: https://developer.chrome.com/docs/extensions/reference/api/webNavigation. 2026-12-15. `fresh`
- [S29] Chromium permission messages: https://github.com/chromium/chromium/blob/main/chrome/common/extensions/permissions/chrome_permission_message_rules.cc and https://github.com/chromium/chromium/blob/main/chrome/app/generated_resources.grd. 2026-12-15. `fresh`
- [S30] Chrome permissions API: https://developer.chrome.com/docs/extensions/reference/api/permissions. 2026-12-15. `fresh`
- [S31] Chrome content scripts: https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts. 2026-12-15. `fresh`
- [S32] Chromium bookmark bubble: https://github.com/chromium/chromium/blob/main/chrome/browser/ui/views/bookmarks/bookmark_bubble_view.cc; strings: https://github.com/chromium/chromium/blob/main/chrome/app/bookmarks_strings.grdp. 2026-12-15. `fresh`
- [S33] Apple, opening apps safely: https://support.apple.com/en-us/102445. 2026-12-15. `fresh`
- [S34] Homebrew, acceptable casks: https://docs.brew.sh/Acceptable-Casks; 6.0.0 notes: https://brew.sh/blog/. 2026-12-15. `fresh`
- [S35] Homebrew, security: https://docs.brew.sh/Homebrew-Security-and-Supply-Chain; removal PR: https://github.com/Homebrew/brew/pull/23363. 2026-12-15. `fresh`
- [S36] Homebrew, tap trust: https://docs.brew.sh/Tap-Trust. 2026-12-15. `fresh`
- [S37] Sparkle releases: https://github.com/sparkle-project/Sparkle/releases; docs: https://sparkle-project.org/documentation/. 2026-12-15. `fresh`
- [S38] GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions. 2026-12-15. `fresh`
- [S39] GitHub runner images: https://github.com/actions/runner-images. 2026-12-15. `fresh`
- [S40] CWS registration: https://developer.chrome.com/docs/webstore/register. 2026-12-15. `fresh`
- [S41] CWS program policies: https://developer.chrome.com/docs/webstore/program-policies. 2026-12-15. `fresh`
- [S42] CWS review process: https://developer.chrome.com/docs/webstore/review-process. 2026-12-15. `fresh`
- [S43] Chrome manifest key: https://developer.chrome.com/docs/extensions/reference/manifest/key. 2026-12-15. `fresh`
- [S44] Chrome alternative install methods: https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions. 2026-12-15. `fresh`
- [S45] Chromium paths: https://github.com/chromium/chromium/blob/main/chrome/common/chrome_paths.cc. 2026-12-15. `fresh`
- [S46] Apple HIG, Materials: https://developer.apple.com/design/human-interface-guidelines/materials. 2026-12-15. `fresh`
- [S47] Apple, Adopting Liquid Glass: https://developer.apple.com/documentation/TechnologyOverviews/adopting-liquid-glass. 2026-12-15. `fresh`
- [S48] Apple HIG, Panels: https://developer.apple.com/design/human-interface-guidelines/panels. 2026-12-15. `fresh`
- [S49] Apple WWDC26 session 289, Modernize your AppKit app (2026-06-08): https://developer.apple.com/videos/play/wwdc2026/289/. 2026-12-15. `fresh`
- [S50] Apple HIG, Settings: https://developer.apple.com/design/human-interface-guidelines/settings. 2026-12-15. `fresh`
- [S51] Apple HIG, The menu bar: https://developer.apple.com/design/human-interface-guidelines/the-menu-bar. 2026-12-15. `fresh`
- [S52] Apple HIG, App icons: https://developer.apple.com/design/human-interface-guidelines/app-icons. 2026-12-15. `fresh`
- [S53] Apple Developer Program fee: https://developer.apple.com/support/enrollment/. 2026-12-15. `fresh`
