---
schema: mayo-research-a2a/1
skill: mayo-research@2.2.1
project: lil-chromium
worktree: /Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-428be854-6cb3738ec42e9089
branch: next
scope: focused
status: partial
created: 26-12-15 22:40
updated: 26-12-15 22:40
research_cutoff: 26-12-15
sources: 39
agent_harness: Claude Code (T3 Code)
model: claude-opus-5-5
---

# r05: macOS single-window focus for lils (December 2026)

## Question

Two lil defects remain on macOS 27.0.1 with Helium 0.23.1.1 (Chromium 159.0.8154.58) and Chrome:

- **Open:** creating a focused lil while another app is frontmost also raises the browser's previously-main window, often on another display.
- **Close:** closing the focused lil makes Chromium/AppKit hand key status to the browser's next window and raise it, before or despite our request to reactivate the previous app.

The task asked seven questions:

1. What Chromium really does for `windows.create` with `focused` true or false, and for `windows.update({focused:true})`.
2. What AppKit/WindowServer does to an app's other windows on activation and on key-window order-out.
3. The private SkyLight/CPS calls: modes, permissions, and current use by window managers.
4. Detecting and pre-empting a close without Accessibility, including ⌘W and `type:"panel"`.
5. PWA app shims as a separate window owner.
6. Prior art.
7. A ranked list of mechanisms, each with its permission, failure modes and cheapest experiment.

Status is `partial` because no live focus experiment ran: the brief forbids opening, focusing or closing windows on this Mac. The open-side winner below is only partly proven: its key-window step is unverified. The close-side winner is confirmed from disassembly.

## Conclusion

**Recommended route, in order:**

1. **Close, no permission, public API (confirmed mechanism):** make the browser inactive *before* the lil closes.
   - Order: intercept the close intent (⌘W in a content script, hoverbar close), have the host activate the previous app, wait for `chrome.windows.onFocusChanged(WINDOW_ID_NONE)`, then call `windows.remove(lil)`.
   - AppKit order-fronts a replacement key/main sibling during `orderOut:` **only when `[NSApp isActive]`** (disassembly below). An inactive browser raises nothing.
   - ⌘W reaches the page first in lils, because extension popups are `TYPE_APP_POPUP` and reserve no keys.
   - Not covered: the red close button, ⌘⇧W, File › Close, and `window.close()`. These keep today's tab-removed restore as the fallback.
2. **Open, no TCC permission, private SkyLight (mechanism confirmed, final key step unverified):**
   - Create the lil with `focused:false`. This is honored today: the lil is ordered below the browser's main window, with no activation.
   - The host finds the lil's CGWindowID through CGWindowList, then calls `_SLPSSetFrontProcessWithOptions(psn, lilWID, 0x200)`.
   - WindowServer checks only front-eligibility for this call, not TCC. The activation event then carries the window ID, so AppKit takes its "click-activation" branch. That branch skips the key-window search and `_NXOrderKeyAndMain`, which raises the old key and main windows.
   - The lil must then become key without a synthetic click. The candidate is the extension's `windows.update(lil,{focused:true})` once the browser is already frontmost. **unverified**. This is the cheapest experiment to run first (E1).
3. **If E1 fails, the field-proven recipe (confirmed in AltTab, yabai, spaceman, Loop, DockDoor, BTT):**
   - Call SLPS front, then post the synthetic key-window event pair with `SLPSPostEventRecordTo`.
   - The event post is gated in WindowServer by `CGXSenderCanSynthesizeEvents` → TCC `PostEvent`.
   - In System Settings this is the Accessibility pane: a post-events-only right, not full AX.
   - On macOS 27.3 it moves under "System & App Protection Override", with harsher consent.
4. **Permission-free alternative for both defects:** a Helium fork patch that gives lil windows `activationIndependence`, the nonactivating-panel path Chromium already uses for Glic and Omnibox Everywhere. **likely**.
   - The lil takes key without activating the app, so neither defect can occur.
   - Costs: an own Chromium build, Helium only, and lil ⌘-shortcuts and menus under another app's menu bar.

**Stale claims in r01/r02:**

- "macOS ignores `focused:false`" (r02) is **wrong at source level** today (confirmed).
- "AltTab's route needs Accessibility" (r02) is **half right**: SLPS front needs no TCC; only the synthetic event post does (confirmed).
- r01's "activation raises the previous main/key window" is **confirmed**, and the mechanism is now pinned: `_handleActivatedEvent:` → `_NXOrderKeyAndMain`.
- `update({focused:false})` is still `NOTIMPLEMENTED` on Mac (confirmed).

**Public API:** macOS 26/27 adds no window-specific or cooperative-with-window activation API. `NSWorkspace.OpenConfiguration` has nothing window-specific (confirmed in SDK 27.2 headers).

## Evidence

### Q1 Chromium (confirmed from source, tag 159.0.8154.58 = Helium 0.23.1.1; `main` same for these paths)

- **Create path** (`windows_api.cc`):
  - `kPanel` and `kPopup` share one case (L611-612: "TODO(stevenjb): Remove 'panel' from windows.json"). For extension callers both become `TYPE_APP_POPUP`, with `app_name = GenerateApplicationNameFromAppId(extension_id)` (L676-691). [S3]
  - Navigations set `SetNavigationCapturingForceOff(true)` (L764), so they are never captured into PWA windows. [S3]
- **`focused` true or omitted** → `GetWindow()->Show()` (L910) → `NativeWidgetNSWindowBridge::SetVisibilityState(kShowAndActivateWindow)`. That calls `[NSApp activateIgnoringOtherApps:YES]` (skipped only if `activationIndependence`), then `[window_ makeKeyAndOrderFront:nil]` (bridge L1007-1015). [S1]
  - Chromium's own comment: reversing that order while inactive loses `NSWindowDidBecomeKeyNotification`. [S1]
- **`focused:false`** → `ShowInactive()` (L914-926; `ScopedPinBrowserAtFront` only if the last active browser `IsActive()`) → bridge L1016-1031. [S1][S3]
  - If `NSApp.mainWindow` is on the lil's screen *or is not key* (always true while the browser is inactive), Chromium calls `[window_ orderWindow:NSWindowBelow relativeTo:NSApp.mainWindow.windowNumber]`. Otherwise it calls `orderFrontKeepWindowKeyState`.
  - **So `focused:false` is honored.** With the browser inactive, the lil lands directly below the browser's main window. **confirmed** (source). If `mainWindow` is nil the call is relative to window 0, which should put it at the back of its level (**likely**). Either way it is unraised and usually hidden under other apps.
- **`windows.update({focused:true})`** → `browser_window->Activate()` (L1217-1219) → `NativeWidgetMac::Activate` → the same `kShowAndActivateWindow` path (native_widget_mac.mm L829-835). [S3][S7]
- **`update({focused:false})`** → `Deactivate()` = `NOTIMPLEMENTED()` (native_widget_mac.mm L837-839). [S7]
- **Close:** `NativeWidgetNSWindowBridge::CloseWindow` → `[window orderOut:nil]` first (L831), then a deferred `close`. That `orderOut:` is where AppKit picks and raises the next key window (Q2). [S1]
- **2026 changes:**
  - `activationIndependence` (`_isNonactivatingPanel` returns YES; native_widget_mac_nswindow.mm L676, L870-873) has new internal users: `glic_floating_ui.cc` and `omnibox_everywhere_ui_manager.cc`. It is not reachable from any extension API (code search at `main`; setter in [S2]).
  - `windows.json` `create` still has no always-on-top or window-level option. [S11]
  - Not checked: new sidePanel or document-PiP behavior (Gaps).
- **Why the open defect happens (likely):** `activateIgnoringOtherApps` is asynchronous. `makeKeyAndOrderFront` runs while the app is still inactive, so AppKit can record the lil as key while `mainWindow` stays the old window. The later activation event runs `_NXOrderKeyAndMain`, which order-fronts **both** the main window and the key window (Q2). That matches "previously-main window raised, often on another display" exactly. Not measured live.

### Q2 AppKit/WindowServer (confirmed by disassembling this Mac's AppKit and SkyLight, macOS 27.0.1, from a windowless CLI process) [S13][S14]

- **Ordinary activation** (`NSApp activate`, `activateIgnoringOtherApps:`, `NSRunningApplication.activate`, notification click):
  - `-[NSApplication _handleActivatedEvent:]` calls `_findKeyWindowConsideringSpaces…`.
  - If a key window is on screen, it schedules a block (`__block_literal_global.805`, resolved to `_handleActivatedEvent:_block_invoke_2`) that calls **`_NXOrderKeyAndMain`** and then `_NXShowKeyAndMain`.
  - `_NXOrderKeyAndMain` calls `_NSSafeOrderFront` on main and key and `_NSSafeOrderMainBelowKey`. It raises **key + main only**, not all windows.
  - Event flag `0x10` (SLPS `allWindows` 0x100) adds `_orderWindowsAndSwitchToSpaceIfNeeded:` → `_NSReorderWindows` (all windows).
  - `NSRunningApplication.h` agrees: by default only the main and key windows come forward. [S15]
- **Activation whose event carries a window ID** (a click on a window, or SLPS with a WID):
  - If `[event windowNumber]` maps to a visible window that can become key, AppKit sets `_setMouseActivationInProgress:YES` and **skips `_findKeyWindow…` and the order block** (offsets +396…+1316).
  - So no sibling is raised by AppKit. The window becomes key and front when the mouse-down arrives.
  - WindowServer does not order windows here: `SetFrontProcessInternal` only posts `kCGSEventResume` (type 0x14) carrying the flags (0x100→0x10, 0x200→0x20, 0x400→0x400) and the WID.
- **`noWindows` (0x400):** AppKit passes `isAppleEventPending:YES` to `_findKeyWindow…`. That function still returns YES early if the current `_keyWindow` is "active and on screen", so the existing key window may still be raised. **unverified**. Prefer the WID form.
- **Already frontmost:** `SetFrontProcessInternal` logs "Application was already frontmost so merely bring all windows forward" only when `allWindows` is set. Otherwise it only notifies. Whether AppKit's own `_NXActivateSelf` passes `allWindows` was not decoded (Gaps).
- **Key window ordered out or closed** (`-[NSWindow _orderOut:calculatingKeyWithOptions:documentWindow:]`):
  - The method reads `[NSApp isActive]` (+236) into w22.
  - The new-main path (`proposeMainWindow` → `_changeJustMain`, +424…+464) **returns early if w22 == 0** (+468), before any `_NSSafeOrderFront`.
  - The key path (`proposeKeyWindow` → `_changeKeyAndMainLimitedOK:`, +868…+916) **skips its order-front if w22 == 0** (+920 → +1240) and goes straight to `_NSOrderWindow` for the order-out.
  - If `_mouseActivationInProgress` is set, key recalculation is skipped entirely (+112…+128).
  - **So the sibling raise on close is avoidable by making the browser inactive first. A browser that is already inactive raises nothing. "Another app becomes active first" works once the browser has processed its deactivate event** (WindowServer posts type 0x13 to the old front process; asynchronous). confirmed.
- **Field corroboration:**
  - AltTab #5974 (macOS 26.5.2): a Chrome notification click raised all four Chrome windows 29 ms apart. Path not decoded. [S18]
  - StackOverflow 22695602: the main window becomes key and is ordered front on order-out. [S36]

### Q3 SkyLight/CPS (permission confirmed from WindowServer code inside SkyLight; usage confirmed from source)

- **Symbols:** `_SLPSSetFrontProcessWithOptions`, `SLPSPostEventRecordTo`, `GetProcessForPID`, `SLSSpaceSetFrontPSN`, `_SLPSGetFrontProcess` resolve by `dlsym` on 27.0.1 and are in the SDK 27.2 `.tbd`. `SLSSetFrontProcess` is absent. [S14]
- **Modes** (client log string in `_SLPSSetFrontProcessWithOptions`): `0x100 allWindows`, `0x200 causedByUser` (aka userGenerated), `0x400 noWindows`, `0x800 dontUnhide`. Field definitions: yabai `src/window_manager.h:4-6` [S19]; AltTab `SkyLight.framework.swift:103-128` [S17].
- **Permission for `_SLPSSetFrontProcessWithOptions`: none in TCC.**
  - Server path: `_XSetFrontProcess` → `_CGXSetFrontProcess` → `isProcessEligibleForSetFront`. On denial it returns `-13066`.
  - The eligibility rules: the target must be in `permittedFrontASNs`; denied while Secure Input belongs to another process; denied while "cursor securing is active" and the request was not caused by user activity.
  - Special entitlements are checked for Universal Control and AutoFill. There is **no `audit_token_check_tcc_access` on this path**. confirmed [S14]
  - Still unmeasured: whether an LSUIElement agent passes eligibility at the moment of a link click (E1).
- **Permission for `SLPSPostEventRecordTo`: TCC PostEvent.**
  - `_XPostEventRecordTo` calls `CGXSenderCanSynthesizeEvents` (→ `kWSTCCServicePostEvent`) and returns 1002 when denied. confirmed [S14]
  - Apple DTS: the PostEvent right appears under Privacy & Security › Accessibility, limited to posting events. [S25]
  - On macOS 27.3 it moves under "System & App Protection Override" (Hex `permission_guide.rs` [S26]; AltTab permission specs [S27]).
  - The axcli research note claiming SLPS needs Accessibility [S28] is right only for the event post.
- **Do they raise siblings?** SLPS with a WID: no sibling raise by WindowServer or AppKit (Q2). The target is raised by the follow-up synthetic click or by `AXRaise`.
  - AltTab `Window.swift` L415-490: "passing the wid raises only that window". Steps: SLPS(0x200) → makeKeyWindow event pair → AXRaise → an AXRaise retry after 150 ms (#6064, macOS 26.6.2). [S17][S18]
- **Who does what (Dec 2026 HEADs):**

  | Project | Approach | Where |
  | --- | --- | --- |
  | yabai | focus with or without raise; fronts Finder with noWindows | `window_manager.c` ~L1271-1335 [S19] |
  | spaceman PR #865 (merged 2026-12-02) | exactly our case ("…Brave, Chrome… without pulling its background sibling windows on other displays"): SLPS + KeyWindowRecord pair + AXMain/AXRaise; gated to macOS 14-27; falls back to AXFrontmost | [S20] |
  | Loop | `SkyLightToolBelt.swift:66-230`; warns that NaN coordinates can kill Chromium PWA app-shim Mojo connections (#1132), and that (-1,-1) hits the resize region on 27 | [S21] |
  | AeroSpace | public: AXMain + AXRaise, *then* `NSRunningApplication.activate()` (`MacApp.swift:142-170`); Accessibility | [S22] |
  | rift | `window_server.rs:1138-1159` | [S23] |
  | glide | `window_server.rs:388-411` | [S23] |
  | Amethyst | `Window.swift:13-20,332-352` | [S23] |
  | DockDoor | `PrivateApis.swift:98-127` | [S23] |

  - Installed DockDoor 1.42.5 and BetterTouchTool 6.1216 binaries contain both SLPS symbols [S33]. All of these apps hold Accessibility for other reasons.
- **Timing notes** (hypr.cat, measured on 26.6.2, 27.0 and 27.2) [S24]:
  - SLPS genuinely activates the target.
  - Never post a deactivate record to the real frontmost process: it causes a 1,050 ms stall.
  - Allow a 40 ms gap for same-app A→B, and about 10 ms settle before 27.
- **Public equivalents:** none window-specific (SDK 27.2 grep). `activate(from:options:)` and `yieldActivation` are cooperative. Only the active app can yield, and our agent is never the active app (r01). [S15]

### Q4 Close detection without Accessibility

- **⌘W in lils is page-first (confirmed):**
  - `BrowserCommandController::IsReservedCommandOrKey` returns false for `TYPE_APP` and `TYPE_APP_POPUP` ("In Apps mode, no keys are reserved", L502-507). [S4]
  - `BrowserNativeWidgetMac::WillExecuteCommand` (L629-660) lets non-reserved commands go to the renderer before the menu. [S5]
  - `CommandDispatcher performKeyEquivalent:` redispatches to the menu only if the page leaves the event unhandled (L89-150). [S6]
  - So a capture-phase `keydown` listener (`metaKey && key==='w'`, `preventDefault()`) stops ⌘W in a lil. Website `window.open` popups (`TYPE_POPUP`) and normal windows reserve ⌘W.
  - Failure modes: focus in browser UI (omnibox, bubbles, DevTools); chrome:// and Web Store pages; PDF viewer and cross-origin iframes unless `all_frames`; a hung renderer; page listeners registered earlier (use `document_start`); ⌘⇧W; the red button; `window.close()`.
  - Repo today: `extension/overlay.js` runs at `document_idle` with `all_frames:false`, and has no ⌘W handler.
- **`type:"panel"` (confirmed):** identical to `popup` in 159 (same `TYPE_APP_POPUP`: same title bar, location-bar treatment, ⌘W rules and ⌘Tab identity). It is still accepted from ordinary extensions, although developer.chrome.com calls it deprecated and allowlisted. [S3][S12]
- **Global `NSEvent` monitors:** key events need Accessibility. Mouse events need no permission but are observe-only and asynchronous, so they cannot pre-empt a red-button click. [S38]
- **Carbon `RegisterEventHotKey` (⌘W) while a lil is key:** no permission (not deprecated in SDK 27.2). It pre-empts ⌘W even with focus in the omnibox.
  - Risks: it swallows ⌘W system-wide while registered, so register/unregister races on focus changes matter. It also conflicts with other ⌘W hotkeys. **likely**; not tested.
- **CGWindowList polling:** no permission for number, bounds, pid and layer (titles are redacted without Screen Recording). It detects closes after the fact only. The repo's `LilFocusProbe` already uses it.

### Q5 PWA app shims

- **Separate process (confirmed):** the shim is a separate app that becomes "a remote cocoa host, displaying any windows for the app" [S9]. Its windows live in the shim process with their own ⌘Tab and Dock identity, so activating the shim raises only shim windows.
- **Installation:** `chrome.management.generateAppForLink(url, title)` installs a web app, but **requires a user gesture** and only http(s). [S8]
  - `management.launchApp` rejects non-extension apps (`kNotAnAppError`). [S8]
  - `windows.create` never makes app-shim windows: its `app_name` is the extension's ID, and navigation capturing is forced off. [S3]
  - Launching an installed web app needs `--app-id=<id>` (see the shim README) or opening the shim bundle. [S9][S10]
- **Helium:** installed web apps work (helium-macos #313 and #410, app-shim Channel errors, both closed by 2026-11-26). [S35]
- **Unverified:** whether an extension can `tabs.update` an app window to out-of-scope origins and keep it there (the custom tab bar); content-script and `tabs.move` behavior; whether every lil sharing one shim brings back sibling raises among lils. This is a large architecture change, so it is ranked last.

### Q6 Prior art

- **Little Dia (DiaTweaks, Objective-C dylib injected into Dia, 856★, pushed 2026-12-14):** the same design as ours (extension `windows.create({type:'popup', focused:true})`), fixed in-process: [S29]
  - On open it `orderOut:`s ("puts away") other Dia windows, and veils them with alpha 0 during unhide.
  - On close it activates the source app via `activateFromApplication:` and re-orders Dia's windows behind it: "Dia brings its next window forward as the key one closes" (`Stack.m` `DPReturnToSource`/`DPOrderBehind`).
  - This confirms the close mechanism, and shows that in-process code (a fork or injection) can repair both defects.
- **Arc / Little Arc:**
  - The Little Arc code is in Arc's Swift main binary.
  - `setActivationIndependence` and `_isNonactivatingPanel` strings appear only in ArcCore (its Chromium). [S32][S33]
  - Mechanism not public: **unverified**.
- **Zen "Little Window":** a plain Firefox browser window (`BrowserWindowTracker.openWindow`, `ZenLittleWindow.sys.mjs`), with no focus-isolation code. [S30]
- **Electron `type:'panel'`:** adds `NSWindowStyleMaskNonactivatingPanel`. PR #41750 removed `activateIgnoringOtherApps` from panel Show/Focus so the app never activates. [S31]
- **Dia/Comet "Peek", Atlas "Mini Window":** in-browser previews; no external-app focus mechanism found in the coverage read. Press coverage only, **unverified**. [S39]
- **Velja, Finicky:** routers only; they hand the URL to the browser. [S34]
- Raycast has only `activateIgnoringOtherApps` and `yieldActivation` strings. [S33]
- Not checked: Orion, Kagi, Vivaldi, SigmaOS, Horse.

### Q7 Ranking

**Open: "focus only the lil"**

| # | Mechanism | Permission | Robustness / failure modes | Cheapest experiment |
| --- | --- | --- | --- | --- |
| O1 | `focused:false` create → CGWindowList WID → `_SLPSSetFrontProcessWithOptions(psn, wid, 0x200)` → extension `windows.update(lil,{focused:true})`. Remove today's immediate `focusWindow` call. | none (TCC); front-eligibility only | Private API; a stuck `_mouseActivationInProgress` (nil `keyWindow`); `windows.update`'s self-activation might pass `allWindows`; Space switches; `-13066` denial | **E1:** host-side Swift snippet behind a debug flag. Log `LilFocusProbe` order, browser `keyWindow` and `log stream --predicate 'eventMessage CONTAINS "SetFrontProcess"'` |
| O2 | O1 + `SLPSPostEventRecordTo` key-window pair (+AXRaise optional) | PostEvent right (Accessibility pane; 27.3 Protection Override) | Field-proven; event layout can change per release; avoid NaN/(-1,-1) points (Loop) | E1 with the event pair added |
| O3 | AX: `AXMain` + `AXRaise` on the lil, then `NSRunningApplication.activate()` (AeroSpace) | Accessibility (full) | Public, robust; AeroSpace#101 bug with separate Spaces | One AX call sequence in the host |
| O4 | Helium patch: `setActivationIndependence:YES` for extension `TYPE_APP_POPUP` (or make the lil main before activating) | none | Robust. Costs: Chromium build per Helium release; lil menus and shortcuts change; Helium only | Patch + build; or upstream crbug with a repro |
| O5 | PWA shim lil | none (one gesture) | Unknown navigation/scope behavior; shares one shim | Install any PWA in Helium, open two windows, probe |

**Close: "return to exactly the previous app and raise nothing"**

| # | Mechanism | Permission | Robustness / failure modes | Cheapest experiment |
| --- | --- | --- | --- | --- |
| C1 | ⌘W + hoverbar close intercepted → host `prev.activate()` → await `onFocusChanged(WINDOW_ID_NONE)` → `windows.remove` | none | Confirmed AppKit gate. Misses red button, ⌘⇧W, File › Close, `window.close()`, omnibox-focused ⌘W; deactivation is async (timeout fallback) | **E2:** content script (`document_start`, `all_frames`) logs and blocks ⌘W; run the flow with `LilFocusProbe` |
| C2 | C1 + Carbon ⌘W hotkey registered only while a lil is key (covers omnibox/chrome:// focus) | none | Global swallow races | Register/unregister on `onFocusChanged` |
| C3 | Fallback for unpre-emptable closes: today's `restoreAtTeardown`. The previous app's `activate()` raises its key+main (exactly what the user left) | none | A sibling on another display stays raised | already shipped |
| C4 | O4 fork patch (a nonactivating lil never activates the browser) | none | as O4 | as O4 |

Do not use SLPS with a WID for restore: it leaves the previous app waiting for a mouse-down with no key window. Public `activate()` is the right restore call.

## Gaps

- **E1 unrun (blocks O1 confidence):** whether `windows.update({focused:true})` after a WID-front makes the lil key without raising siblings. Also whether the agent passes `isProcessEligibleForSetFront`. Needs the maintainer's session.
- **E2 unrun:** ⌘W interception and the deactivate-then-remove timing on the real Mac (issue #30 loop).
- Not decoded: whether AppKit's `_NXActivateSelf`/`_NSSetFrontProcessWithInfo` sets `allWindows` when the app is already frontmost. This affects O1.
- Not decoded: `noWindows` behavior when a stale `_keyWindow` exists.
- **SIP is disabled on this Mac.** spaceman's PR states its SLPS path needs no SIP change [S20], but results from this Mac may not generalize.
- Not checked: extension sidePanel/document-PiP changes in 2026; Orion, Kagi, Vivaldi, SigmaOS, Horse, Comet/Atlas internals; the Arc mechanism.
- O4's effect on Chromium keyboard shortcuts and menus in a nonactivating window is not tested. Glic and Omnibox Everywhere are the in-tree precedents.
- Result sets: Parallel and Exa searches were fresh. The GitHub issue search for SLPS terms returned only irrelevant results (empty for the purpose). No source failed.

## Sources

1. https://github.com/chromium/chromium/blob/159.0.8154.58/components/remote_cocoa/app_shim/native_widget_ns_window_bridge.mm (L793-831, L857-1031); retrieved 2026-12-15; fresh
2. https://github.com/chromium/chromium/blob/main/components/remote_cocoa/app_shim/native_widget_ns_window_bridge.mm (`SetVisibilityState` ~L890; same logic) and `native_widget_mac_nswindow.mm`; 2026-12-15; fresh
3. https://github.com/chromium/chromium/blob/159.0.8154.58/chrome/browser/extensions/api/tabs/windows_api.cc (L273-300, L508-926, L1047-1221); 2026-12-15; fresh
4. https://github.com/chromium/chromium/blob/159.0.8154.58/chrome/browser/ui/browser_command_controller.cc (L502-561); 2026-12-15; fresh
5. https://github.com/chromium/chromium/blob/159.0.8154.58/chrome/browser/ui/views/frame/browser_native_widget_mac.mm (L629-660); 2026-12-15; fresh
6. https://github.com/chromium/chromium/blob/159.0.8154.58/ui/base/cocoa/command_dispatcher.mm (L72-150); 2026-12-15; fresh
7. https://github.com/chromium/chromium/blob/159.0.8154.58/ui/views/widget/native_widget_mac.mm (L764-839); 2026-12-15; fresh
8. https://github.com/chromium/chromium/blob/159.0.8154.58/extensions/browser/api/management/management_api.cc (L393-434, L1035-1093); 2026-12-15; fresh
9. https://github.com/chromium/chromium/blob/159.0.8154.58/chrome/app_shim/README.md; 2026-12-15; fresh
10. https://github.com/chromium/chromium/blob/159.0.8154.58/chrome/browser/web_applications/os_integration/mac/README.md; 2026-12-15; fresh
11. https://github.com/chromium/chromium/blob/main/chrome/common/extensions/api/windows.json; 2026-12-15; fresh
12. https://developer.chrome.com/docs/extensions/reference/api/windows (updated 2026-10-29); 2026-12-15; fresh
13. Local: `lldb` disassembly of `/System/Library/Frameworks/AppKit.framework` on macOS 27.0.1 (26A434), windowless CLI host: `_handleActivatedEvent:`, `_NXOrderKeyAndMain`, `_orderOut:calculatingKeyWithOptions:documentWindow:`, `activateIgnoringOtherApps:`, `_findKeyWindowConsideringSpaces…`; 2026-12-15; fresh
14. Local: `lldb` disassembly of SkyLight.framework on macOS 27.0.1: `_SLPSSetFrontProcessWithOptions`, `_XSetFrontProcess`, `isProcessEligibleForSetFront`, `SetFrontProcessInternal`, `_XPostEventRecordTo`, `CGXSenderCanSynthesizeEvents`; plus a `dlsym` check; 2026-12-15; fresh
15. Local: MacOSX27.2.sdk headers `NSRunningApplication.h`, `NSApplication.h`, `NSWorkspace.h` (grep for activation APIs); 2026-12-15; fresh
16. Local: Helium.app 0.23.1.1 framework version 159.0.8154.58; Google Chrome 159.0.8154.60 `Info.plist`; 2026-12-15; fresh
17. https://github.com/lwouis/alt-tab-macos/blob/88e404ca37221a95e5f673a865eed5a96dd0df40/src/switcher/state/Window.swift (L415-490), `src/macos/api-wrappers/SkyLight.framework.swift` (L103-128); 2026-12-15; fresh
18. https://github.com/lwouis/alt-tab-macos/issues/5974 and /issues/6064; 2026-12-15; fresh
19. https://github.com/asmvik/yabai/blob/b96339d1f8c2bbb45387154da830e96c987a116c/src/window_manager.c (~L1271-1335), `src/window_manager.h` (L4-6); 2026-12-15; fresh
20. https://github.com/anomalyco/spaceman/pull/865 (`src/macos/apply/single_window.rs` @fe0025b); 2026-12-15; fresh
21. https://github.com/MrKai77/Loop/blob/5d72ca42940dc2a36e1d0af57ac63abe244b1c49/Loop/Private%20APIs/SkyLightToolBelt.swift (L66-230); 2026-12-15; fresh
22. https://github.com/nikitabobko/AeroSpace/blob/1bca9751bc9ba24da7b7e068231ef4a54f89965f/Sources/AppBundle/tree/MacApp.swift (L142-170); 2026-12-15; fresh
23. rift `src/sys/window_server.rs` L1138-1159 @ed3135a (https://github.com/acsandmann/rift); glide `src/sys/window_server.rs` L388-411 @4e27ba6 (https://github.com/glide-wm/glide); Amethyst `Amethyst/Model/Window.swift` @447338e; DockDoor `DockDoor/Utilities/PrivateApis.swift` L98-127 @7d19f06; 2026-12-15; fresh
24. https://hypr.cat/blog/mac-agent-in-the-background/ (2026-11-13, updated 2026-12-14); 2026-12-15; fresh
25. https://developer.apple.com/forums/thread/789896 and https://developer.apple.com/forums/thread/727984 (PostEvent → Accessibility pane, events only); 2026-12-15; fresh
26. https://github.com/anomalyco/hex/blob/dev/src/desktop/permission_guide.rs (macOS 27.3 PostEvent split); 2026-12-15; fresh
27. https://github.com/lwouis/alt-tab-macos (PermissionFlowSpecs.md / SystemPermissions.swift @88e404c, 27.3 "System & App Protection Override"); 2026-12-15; fresh
28. https://raw.githubusercontent.com/andelf/axcli/main/docs/research/background-click.md; 2026-12-15; fresh
29. https://github.com/JaceThings/DiaTweaks/tree/64a320e1fb04e2d3b4a715add0235b4f0fe51508/src/dylib/Patches/LittleDia (`Stack.m`, `Window.m`, `Extension.m`); 2026-12-15; fresh
30. https://github.com/zen-browser/desktop/blob/83917c6e723cba4349496cd8981d39704f015fd9/src/zen/little-window/ZenLittleWindow.sys.mjs; 2026-12-15; fresh
31. https://www.electronjs.org/docs/latest/api/structures/base-window-options and https://github.com/electron/electron/pull/41750; 2026-12-15; fresh
32. https://resources.arc.net/hc/en-us/articles/19235387524503-Little-Arc-Quick-Lookups-Instant-Triaging; 2026-12-15; fresh
33. Local: `strings` scan of installed Arc 1.164.0, Raycast 2.17.0, DockDoor 1.42.5, BetterTouchTool 6.1216, Chrome 159.0.8154.60, Helium 0.23.1.1; 2026-12-15; fresh
34. https://sindresorhus.com/velja.md; 2026-12-15; fresh
35. https://github.com/imputnet/helium-macos/issues/313 and /issues/410; 2026-12-15; fresh
36. https://stackoverflow.com/questions/22695602; 2026-12-15; fresh
37. Repo: `extension/background.js` (~L390, L1014-1045), `extension/overlay.js`, `mac/Sources/lilchromium-host/ExternalAppRestorer.swift`, `mac/Sources/LilFocusProbe`, `.mayo/research/r01-*.md`, `r02-*.md`; 2026-12-15; fresh
38. https://developer.apple.com/documentation/appkit/nsevent/addglobalmonitorforevents(matching:handler:); 2026-12-15; fresh
39. https://piunikaweb.com/2026/12/14/comet-peek-arc-link-preview/, http://piunikaweb.com/2026/12/01/dia-browser-peek-macos-windows-this-week, https://www.vinitnair.com/post/is-chatgpt-atlas-worth-using-full-review-vs-perplexity-comet-and-dia-browser (search excerpts only); 2026-12-15; fresh
