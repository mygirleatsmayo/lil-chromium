import AppKit
import LilShared

/// Brings a new lil in front of the user's apps while every other window of its
/// browser stays where it was (ADR-0006).
///
/// Focusing a window of a background browser makes macOS activate the browser.
/// WindowServer then moves the active display to the one holding the browser's
/// top window, and AppKit gives key to a window on that display. A lil that
/// shares the display gets it. A lil on another display loses to the browser
/// window the user last used, which comes forward over their work.
///
/// `WindowFocus` gives such a lil key directly. It cannot reach every lil, and
/// then the lil has to be the browser's top window before the activation that
/// counts, which takes a first activation. That exchange with the extension is:
/// raise the lil and have it focused (turn one), give the front back to the app
/// that had it and have the lil focused again (turn two).
// verified: Chrome 159 on macOS 27, 2026-12-15 — a browser's top window on the
// lil's display needs one focus, and both turns would raise that window; on
// another display it needs both turns. Same result with a second lil open,
// several browser windows, one browser window, and a minimized one.
@MainActor
final class LilFronter {
    private let browser: pid_t
    private let activationHistory: ActivationHistory
    /// Request id -> the app the user was in before turn one.
    private var wasInFront: [String: pid_t] = [:]

    /// WindowServer switches apps at once; the two apps hear of it a moment
    /// later, and a focus that overtakes them leaves the lil without key.
    // verified: Chrome 159 on macOS 27, 2026-12-16 — opens that ended right:
    // 8/12 with no wait, 12/12 with 20 ms, 12/12 with 50 ms.
    private static let handover = Duration.milliseconds(50)

    init(browser: pid_t, activationHistory: ActivationHistory) {
        self.browser = browser
        self.activationHistory = activationHistory
    }

    func front(_ request: FrontLilMessage) async -> FocusLilMessage {
        if request.raise == true {
            if let lil = Self.newestWindow(at: CGRect(request.bounds), among: Self.windows(of: browser, .optionOnScreenOnly)),
               FrontProcess.bringForward(browser, window: lil.id) {
                await waitUntilFront(browser)
            }
            return FocusLilMessage(id: request.id, again: false)
        }
        if let app = wasInFront.removeValue(forKey: request.id) {
            if FrontProcess.bringForward(app) {
                await waitUntilFront(app)
                try? await Task.sleep(for: Self.handover)
            }
            return FocusLilMessage(id: request.id, again: false)
        }
        // Without a Space per display there is only one active display.
        guard !Self.displaysShareOneSpace,
              let inFront = NSWorkspace.shared.frontmostApplication?.processIdentifier, inFront != browser,
              let lil = await windowToRaise(at: CGRect(request.bounds))
        else { return FocusLilMessage(id: request.id, again: false) }
        if WindowFocus.give(to: lil), await waitUntilFront(browser) {
            return FocusLilMessage(id: request.id, again: false)
        }
        guard FrontProcess.bringForward(browser, window: lil) else {
            return FocusLilMessage(id: request.id, again: false)
        }
        // A link from another app leaves Lil Chromium in front, which has no
        // window to take key: the browser would keep it through turn two.
        // verified: Chrome 159 on macOS 27, 2026-12-16 — 12/12 opens failed that
        // way, with no focus change reported between the turns.
        wasInFront[request.id] = activationHistory.lastExternal?.pid ?? inFront
        await waitUntilFront(browser)
        return FocusLilMessage(id: request.id, again: true)
    }

    /// The lil's window when it has to be raised first; nil when one focus does.
    private func windowToRaise(at bounds: CGRect) async -> CGWindowID? {
        var placement = Placement.missing
        await poll {
            placement = Self.placement(
                of: bounds, onScreen: Self.windows(of: self.browser, .optionOnScreenOnly),
                all: Self.windows(of: self.browser, .optionAll), displays: Self.displays())
            return placement != .missing
        }
        guard case let .anotherDisplay(lil) = placement else { return nil }
        return lil
    }

    @discardableResult
    private func waitUntilFront(_ pid: pid_t) async -> Bool {
        await poll { NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }
    }

    /// Check every 2 ms, for 150 ms at most. The extension stops waiting at 400.
    @discardableResult
    private func poll(_ isDone: () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + .milliseconds(150)
        while !isDone() {
            guard ContinuousClock.now < deadline else { return false }
            try? await Task.sleep(for: .milliseconds(2))
        }
        return true
    }

    /// "Displays have separate Spaces" is off in System Settings.
    // verified: macOS 27, 2026-12-15 — NSScreen.screensHaveSeparateSpaces says
    // false for either setting in a process that, like this host, has no
    // NSApplication. This default is what the setting writes.
    private static var displaysShareOneSpace: Bool {
        UserDefaults(suiteName: "com.apple.spaces")?.bool(forKey: "spans-displays") ?? false
    }

    // MARK: - Placement

    struct Window: Equatable {
        let id: CGWindowID
        let bounds: CGRect
    }

    enum Placement: Equatable {
        /// The lil is not on screen yet.
        case missing
        /// The browser's top window is on the lil's display, or there is none.
        case sameDisplay
        case anotherDisplay(lil: CGWindowID)
    }

    /// Where a lil is relative to its browser's other windows on screen, given
    /// front to back. `all` also has the windows that are not on screen: a new
    /// lil has the frame of one already open and can come on screen later than
    /// the request about it.
    nonisolated static func placement(of bounds: CGRect, onScreen: [Window], all: [Window], displays: [CGRect]) -> Placement {
        guard let lil = newestWindow(at: bounds, among: all), onScreen.contains(lil) else { return .missing }
        guard let top = onScreen.first(where: { $0.id != lil.id }) else { return .sameDisplay }
        return display(of: top, in: displays) == display(of: lil, in: displays) ? .sameDisplay : .anotherDisplay(lil: lil.id)
    }

    /// Of windows with the same frame, the newest is the lil just opened.
    nonisolated private static func newestWindow(at bounds: CGRect, among windows: [Window]) -> Window? {
        windows.filter { $0.bounds == bounds }.max { $0.id < $1.id }
    }

    /// macOS counts a window to the display that shows most of it.
    nonisolated private static func display(of window: Window, in displays: [CGRect]) -> CGRect? {
        func shown(on display: CGRect) -> CGFloat {
            let overlap = display.intersection(window.bounds)
            return overlap.isNull ? 0 : overlap.width * overlap.height
        }
        return displays.max { shown(on: $0) < shown(on: $1) }
    }

    private static func windows(of pid: pid_t, _ which: CGWindowListOption) -> [Window] {
        let list = CGWindowListCopyWindowInfo([which, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        return (list ?? []).compactMap { info in
            guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
                  info[kCGWindowLayer as String] as? Int == 0,
                  let id = info[kCGWindowNumber as String] as? CGWindowID,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: bounds)
            else { return nil }
            return Window(id: id, bounds: frame)
        }
    }

    private static func displays() -> [CGRect] {
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        var count: UInt32 = 0
        CGGetActiveDisplayList(UInt32(ids.count), &ids, &count)
        return ids.prefix(Int(count)).map(CGDisplayBounds)
    }
}

private extension CGRect {
    init(_ bounds: WindowBounds) {
        self.init(x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height)
    }
}
