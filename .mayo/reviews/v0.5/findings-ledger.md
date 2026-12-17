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

## Spec findings

Both reviews read `81563f9`. That commit is the pre-fix point for the first fix round.

- P1 · `extension/background.js:1460`, `:1514`, `PaletteController.swift:374`: an incognito request opens a normal lil when access is off or the private window fails to open; a denied incognito `file:` link opens a normal notice window · fix · D4 and D5 apply to every way to ask for incognito and to every failure. The link itself opens nowhere. The message shows where the user asked: palette or hoverbar. A request from a normal tab's context menu has neither, so it uses the notice page that denied files use, without the link in its address.
- P2 · `extension/background.js:795`: Chromium can retitle a synced visit without an event, so the palette keeps the old title · fix · A title that changed only on another device may be up to 4 hours late. Catch up with a full fetch in the background, never while the palette waits.
- P3 · `extension/background.js:789`, `:2906`, `hoverbar/address.js:106`: after a history deletion, a reply in flight or a list already on screen can still offer the deleted page · fix · Applies to the palette and the hoverbar.
- P4 · `extension/background.js:1324`, `:1407`: open A, open B from A, refocus A, close A; B then has itself as predecessor, and closing B can raise an unrelated window · fix · When no valid predecessor is left, use the existing recovery for a lil with none.
- P5 · `PaletteHistory.swift:45`, `extension/background.js:821`: the first open after a shorter history range can still show older pages · fix · A message change lands in all three components and `docs/MESSAGES.md`.
- P6 · `Ranking.swift:196`, `:248`: one revisited page rebuilds its origin and sorts every origin three times · fix only if measured · Measure a refresh with 100 changed pages in 40,000 items. Under 16 ms is accepted: record the number here and change nothing.
- P7 · `extension/overlay.js:216`: a draft in a rich-text editor or a changed select, made before the tab became a lil, does not stop Lil Nap · fix · When the state at adoption is unknown, keep the page awake: a draft matters more than a nap.
- P8 · `extension/ranking.js:26`: the hoverbar picks one URL variant before it matches, so a title match on another variant finds nothing · fix · Match first, then dedupe by host and path (#61).
- P9 · `OpenRouter.swift:141`: when the Primary browser is missing or does not launch, the link opens in another installed browser · won't-fix: the alternative is a lost link · D1 sets the first choice. If that browser cannot launch, any supported browser is better than none.
- P10 · `README.md:44`, `scripts/bundle-app.sh:86`: a build without full Xcode has no app icon · fix · The documented install gets the icon without full Xcode: package a committed fallback icon.

## Standards findings

- S1 · `RelayClient.swift:186`, `SocketServer.swift:207`: a close key's release can overtake its press, so a lil that survives the close loses its focus recovery · fix · Order holds from the app to the worker, with a test for reversed delivery.
- S2 · `RelayClient.swift:347`, `RelayHistoryTests.swift:137`: a history deletion accepts a reply of any type or ID as success · fix · The refusal test asserts the specific error.
- S3 · `extension/ranking.js:31`, `background.js:845`: without `visitCount` or `typedCount`, the hoverbar drops a page or scores it `NaN`, and the palette does not · fix · One normalization, plus a shared fixture case with omitted counts (ADR-0005).
- S4 · `extension/background.js:2782`, `hoverbar/bar.js:175`: Back drops entries before the navigation succeeds, so a failure loses them silently · fix
- S5 · `LilNapSettings.swift:36`, `Config.swift:91`: duplicate domains in a hand-edited whitelist share one row identity · fix · Keep the first of each.
- S6 · `extension/background.js:2892`: a late 10-second timer lets stale suggestions live on · fix · Check the age at lookup.
- S7 · `extension/back-ledger.js:22`, `SystemStatus.swift:67`: two confirmed behaviors lack a searchable `verified:` · fix
- S8 · `lilchromium-host/main.swift:366`, `ExternalAppRestorer.swift:25`: comments describe the wrong focus order and deny the private call · fix
- S9 · `BrowserConnectionTests.swift:39`, `PaletteActionsTests.swift:241`, `SettingsActionTests.swift:26`, `SystemStatusTests.swift:29`: a negated Boolean inside `#expect` hides the value on failure · fix
- S10 · `BrowserConnection.swift:120`, `RelayClient.swift:201`: Welcome can name the wrong browser, because the ping result and its browser are read separately · fix
- S11 · `PaletteModel.swift:25`, `PaletteRemoval.swift:8`: `isSite` means an origin row, which the glossary separates from a site row · fix
- S12 · `hoverbar/address.js:94`, `background.js:2943`: the hoverbar and the worker each trim whitespace with their own copy · fix with a check · No new shared file. One shared test case proves that both trim alike.
- S13 · `extension/background.js:813`, `:2819`, `:3266`: one file holds unrelated features · won't-fix in v0.5: moving code adds risk just before a release and changes nothing for the user · Worth its own issue after v0.5.
- S14 · `extension/manifest.json:17`: `bookmarks` is a required permission, not an optional one · won't-fix: the star shows whether a page is already bookmarked, so it needs the permission before the first click
- S15 · `extension/test/bookmarks.test.js:49`: a real 150 ms sleep can fail on a slow machine · fix · Use the harness clock.
- S16 · `SystemStatus.swift:10`: `ObservableObject`, not `@Observable` · won't-fix: the extra redraw is not visible, and every other model in the app uses the same type
