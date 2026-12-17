# v0.5 findings ledger

Whole-branch review of v0.5 on `perf/fetch-new-history`.

Original fixed point: `5a2ba5c`
Initial reviewed point: the commit that adds this file

## Settled before the review

Decisions by mygirleatsmayo that replace older spec text.

- D1 · #2 stories 2 to 5 ask for a Fallback browser · #27 replaces this: there is no Fallback browser. With no browser relay, links open as tabs in the Primary browser.
- D2 · #31 and #32 ask for public platform behavior only · ADR-0006 replaces this: a private call brings one lil forward.
- D3 · The app needs macOS 26 or later.
- D4 · An incognito link never opens in a normal window. With no browser open, the palette stays open and shows a short message.
- D5 · With "Allow in Incognito" off, an incognito link opens nothing and shows a message. This replaces v0.4's normal lil with a notice. Decided on 2026-12-16; not built yet.
- D6 · The speed and memory work changes no feature, look, or behavior. What we chose to leave out stays out: Settings teardown, the focus fast path, SIMD search, a custom URL parser, a custom streaming JSON decoder, and a baked nap blur.

## The bar

Fix a finding when a user would meet it in normal use, or when the fix makes the code easier to change at little risk. A fault that needs an unlikely chain of events is not fixed.

## Spec findings

Both reviews read `81563f9`. That commit is the pre-fix point for the first fix round.

- P1 · `extension/background.js:1460`, `:1514`, `PaletteController.swift:374`: an incognito request opens a normal lil when access is off or the private window fails to open; a denied incognito `file:` link opens a normal notice window · fix · D4 and D5 apply to every way to ask for incognito and to every failure. The link itself opens nowhere. The message shows where the user asked: palette or hoverbar. A request from a normal tab's context menu has neither, so it uses the notice page that denied files use, without the link in its address. An incognito request is its own message, so that an older extension cannot open it in a normal window. The palette waits up to 2 seconds for the answer, and does not retry once the request is delivered.
- P2 · `extension/background.js:795`: Chromium can retitle a synced visit without an event, so the palette keeps the old title · won't-fix: it needs one history on several devices, which is not a v0.5 goal, and the next full load corrects it
- P3 · `extension/background.js:789`, `:2906`, `hoverbar/address.js:106`: after a history deletion, a reply in flight or a list already on screen can still offer the deleted page · fix · The palette stays open when the user changes apps, so this is reachable. Refresh the list when the user comes back to it, and drop a reply older than the deletion. No new message.
- P4 · `extension/background.js:1324`, `:1407`: open A, open B from A, refocus A, close A; B then has itself as predecessor, and closing B can raise an unrelated window · fix · Closing both lils returns the user to where they were before the first one. When focus moves from B to A, B takes over A's earlier way back, so the two never point at each other. Round 1's fix failed this on screen; `bf20fe8` replaces it.
- P5 · `PaletteHistory.swift:45`, `extension/background.js:821`: the first open after a shorter history range can still show older pages · won't-fix: the open must come within a split second of the Settings change, and the next open is right
- P6 · `Ranking.swift:196`, `:248`: one revisited page rebuilds its origin and sorts every origin three times · won't-fix: this is part of the work that a full load did on every open before job 4
- P7 · `extension/overlay.js:216`: a draft in a rich-text editor or a changed select, made before the tab became a lil, does not stop Lil Nap · fix · When the state at adoption is unknown, keep the page awake: a draft matters more than a nap.
- P8 · `extension/ranking.js:26`: the hoverbar picks one URL variant before it matches, so a title match on another variant finds nothing · fix · Match first, then dedupe by host and path (#61). Among the variants that match, the most visited one shows.
- P9 · `OpenRouter.swift:141`: when the Primary browser is missing or does not launch, the link opens in another installed browser · won't-fix: the alternative is a lost link · D1 sets the first choice. If that browser cannot launch, any supported browser is better than none.
- P10 · `README.md:44`, `scripts/bundle-app.sh:86`: a build without full Xcode has no app icon · own tickets, #80 and #81 · An install needs neither Xcode nor a build, and everyone gets the whole app, extension, and icon.

## Standards findings

- S1 · `RelayClient.swift:186`, `SocketServer.swift:207`: a close key's release can overtake its press, so a lil that survives the close loses its focus recovery · fix the comment only · The order is very likely, not guaranteed. The comment says so; the protocol does not change.
- S2 · `RelayClient.swift:347`, `RelayHistoryTests.swift:137`: a history deletion accepts a reply of any type or ID as success · fix · The refusal test asserts the specific error.
- S3 · `extension/ranking.js:31`, `background.js:845`: without `visitCount` or `typedCount`, the hoverbar drops a page or scores it `NaN`, and the palette does not · fix · One normalization, plus a shared fixture case with omitted counts (ADR-0005).
- S4 · `extension/background.js:2782`, `hoverbar/bar.js:175`: Back drops entries before the navigation succeeds, so a failure loses them silently · won't-fix: the browser must refuse a page change on a working page, just after a nap
- S5 · `LilNapSettings.swift:36`, `Config.swift:91`: duplicate domains in a hand-edited whitelist share one row identity · fix · Keep the first of each.
- S6 · `extension/background.js:2892`: a late 10-second timer lets stale suggestions live on · fix · Check the age at lookup.
- S7 · `extension/back-ledger.js:22`, `SystemStatus.swift:67`: two confirmed behaviors lack a searchable `verified:` · fix
- S8 · `lilchromium-host/main.swift:366`, `ExternalAppRestorer.swift:25`: comments describe the wrong focus order and deny the private call · fix
- S9 · `BrowserConnectionTests.swift:39`, `PaletteActionsTests.swift:241`, `SettingsActionTests.swift:26`, `SystemStatusTests.swift:29`: a negated Boolean inside `#expect` hides the value on failure · fix
- S10 · `BrowserConnection.swift:120`, `RelayClient.swift:201`: Welcome can name the wrong browser, because the ping result and its browser are read separately · fix
- S11 · `PaletteModel.swift:25`, `PaletteRemoval.swift:8`: `isSite` means an origin row, which the glossary separates from a site row · fix
- S12 · `hoverbar/address.js:94`, `background.js:2943`: the hoverbar and the worker each trim whitespace with their own copy · fix with a check · No new shared file. One shared test case proves that both trim alike.
- S13 · `extension/background.js:813`, `:2819`, `:3266`: one file holds unrelated features · own ticket, #84 · Agreed on merit. Moving this much code just before a release is the risk.
- S14 · `extension/manifest.json:17`: `bookmarks` is a required permission, not an optional one · won't-fix: the star shows whether a page is already bookmarked, so it needs the permission before the first click
- S15 · `extension/test/bookmarks.test.js:49`: a real 150 ms sleep can fail on a slow machine · fix · Use the harness clock.
- S16 · `SystemStatus.swift:10`: `ObservableObject`, not `@Observable` · own ticket, #85 · Move all five models together, so that the app keeps one pattern.

## Not review findings

- Never nap list, own tickets, #82 and #83: an entry covers a whole domain with its subdomains. Settings drops a typed path without a word, so `example.com/page` becomes `example.com`, and `www.example.com` can sit beside it although `example.com` already covers it. mygirleatsmayo wants to keep one path awake, not a whole domain. The section also shows switches and sites as one flat list. At the least, say that entries are domains.

## Remediation round 1

Reviewed `81563f9...e57eae9`. Every finding marked fix is resolved, with one edge of P3 settled here.

- P3, remaining edge · the ⌘K menu for a row stays usable after the user leaves with it open, deletes that page elsewhere, and returns straight to it · won't-fix: an unlikely chain, and it only opens the page · P3 is resolved.
- R1 · `PaletteHistory.swift:45`: closing the ⌘K menu refreshes the palette although the user never left it, so on a slow reply the history rows vanish and the selection resets · fix · Refresh only when the user comes back from outside the palette.
- R2 · `Messages.swift:139`: an incognito open built without an ID is sent as a plain open, which an older extension opens in a normal window · fix · An incognito request cannot be built without an ID. Decoding older messages still works.

## Fix round 2

`8d43de8` fixes R1, `5a099b5` fixes R2, and `bf20fe8` fixes P4. The fixer checked P1, P3, P4, P7, and R1 on a real screen and raised three points, settled here and not built yet.

- R3 · P7's check of dropdowns: a dropdown whose markup selects nothing counts as changed, so many tabs sent to a lil never nap · fix · Untouched means what the browser shows after a form reset: the first option that is not disabled.
- R4 · `hoverbar/address.js`, P3: the refresh on window focus seems never to run, because leaving the lil closes the list · fix · Confirm it, then remove the refresh and its test. Dropping a late reply stays.
- R5 · `PaletteHistory.swift`, P3: every return to the palette moves the selection to the top row, even when nothing changed · not now · mygirleatsmayo may want the palette to close when the user leaves it, which removes the case. Decide that in the palette grill (#69).
- R6 · the notice page, P1: it shows a file icon for "Incognito access is off" · fix · The incognito message gets an icon that means incognito, in the style of the page.

## Remediation round 2

Reviewed `e57eae9...5b56a83`. R1, R2, and P4 are resolved. Two new findings, both from the P4 fix in `bf20fe8`:

- R7 · `extension/background.js:606`: a lookup runs before the focus update is queued, so a quick switch from a window to lil A to lil B can be recorded out of order, and closing B then skips A · won't-fix on its own: both switches must fall within the few milliseconds of one lookup, which no one does by hand · If R8's change also settles the order at no extra cost, take it.
- R8 · `extension/background.js:609`: each switch between ordinary browser windows now reads the lil registry from storage · fix · A switch to a window that is not a lil reads nothing.

## Fix round 3

`208801b` fixes R3, `fef5d42` R4, `d8ddcd0` R6, and `9dffe89` R8. `5f560ca` also settles R7. The fixer saw R3, R6, P4, and the last two cases of P1 on a real screen.

- R9 · `PaletteController.swift:393`, P1: when the browser reports that the private window failed, the palette says it could not confirm that an incognito lil opened · fix, with the next round · A reported failure reads "Couldn't open an incognito lil". Only a missing answer keeps the unsure wording.

## Remediation round 3

Reviewed `5b56a83...298ac43`. R3, R4, R6, R7, and R8 are resolved. Only R9 and R10 are open; neither changes how the app works, so the final full review runs before them.

- R10 · `extension/test/overlay.test.js:174`: the test relies on the browser clearing focus from a field when its window loses focus, with no `verified:` note of where that was seen · fix, with R9

## Final full review

Reviewed `3758dd2`. Findings for the last fix round, with R9 and R10:

- S17 · `extension/hoverbar/bookmark.js:64`: a bookmark refresh while the editor is open can make Save or Remove act on another bookmark for the same page · fix · The editor acts on the bookmark it opened with.
- S18 · `PaletteHintView.swift:167`, `PaletteController.swift:558`: the keyboard cannot reach Allow Access in the palette · fix · A key reaches it, and the palette shows that key the way it shows its other keys.
- S19 · `Makefile:22`: `make -j next` can install before the build ends · won't-fix: no one runs these targets in parallel, and Next is only a side-by-side copy for tests
- S20 · `FaviconCache.swift:146`: an icon still loading when its site's last page is removed can be saved again · won't-fix: the icon must be loading at that moment, and a row on screen has usually loaded it
- S21 · `RelayClient.swift:204`, `extension/test/file-access.test.js:117`: the Allow Access message has no shared fixture · fix · Both suites read one fixture (`docs/MESSAGES.md`).
- S22 · `extension/background.js:29`: the extension finds its channel from its display name · won't-fix: `scripts/channel.sh` sets that name and the host together, and no rename is planned
- P11 · `extension/background.js:836`, `:873`: a title change in an older tab, such as an inbox that shows its unread count, turns the next palette open into a full fetch · fix · An open after a title change stays a small request and a small merge. It falls back to a full fetch only when the new state cannot be confirmed.
- P12 · #61, "at most 3 rows per host and 7 rows in all": the hoverbar shows 7 history rows plus the Search row · won't-fix: #61 lists this under "Kept", and v0.4 shows the same · Search does not count toward the 7.

## Fix round 4

Fix delta `c16b089...8bbc473`. `3b7ec8f` fixes P11, `e0e096c` S17, `c9d1262` S18, `bf19275` S21, `0f108dc` R9, and `57fc47d` R10. The fixer saw #53's moved tab work in Helium on http, https, and file pages, and saw S18 and R9 in AppKit captures. `8bbc473` records R10 as seen live in Helium 0.23.1.1: clicking another window clears focus from the address field and closes its suggestions.

## Remediation round 4

Reviewed `3758dd2...f07f669`. P11, S17, S18, S21, R9, and R10 are resolved.

- R11 · `extension/background.js:854`: a retitled tab whose last visit is older than the palette's window, such as a pinned mail tab open for more than 7 days with a 7-day window, turns every palette open into a full fetch · fix · When history confirms that a page has no visit inside the window, its title change needs no fetch. Only a lookup that fails or cannot be confirmed falls back to a full fetch.
- R12 · `extension/manifest.json`: `version_name` went from `0.5.5-review-fixes` down to `0.5.0-final-review`, so a newer build looks older · fix, with R11 · The next build's name does not look older than `0.5.5-review-fixes`.
- R13 · `extension/background.js:899`: the palette's reply waits on each retitled page's lookup one after another · fix, with R11 · D6 allows it: the lookups do not wait on each other, and no behavior changes.

## Fix round 5

Fix delta `efc4f6d...f41ecee`. `f41ecee` fixes R11, R12 (`0.5.6-history-titles`), and R13. Tests only; no live browser check.
