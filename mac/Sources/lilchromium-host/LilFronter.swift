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
/// `WindowFocus` gives such a lil key directly, but cannot reach every one. The
/// extension then focuses the lil on the top window's display, where it gets
/// key like any other, and moves it back.
// verified: Chrome 159 on macOS 27, 2026-12-15 — a lil on the top window's
// display needs one focus. Same result with a second lil open, several browser
// windows, one browser window, and a minimized one.
// verified: Chrome 159 on macOS 27, 2026-12-16 — by way of that display a lil
// got key and kept it after the move back, and no other window moved, in 15/15
// opens. Raising it through `FrontProcess` first instead brought up a sibling
// in 5/5, once the user's last browser window was on the lil's display.
@MainActor
final class LilFronter {
    private let browser: pid_t
    private var windowFocus = WindowFocus()

    init(browser: pid_t) {
        self.browser = browser
    }

    func front(_ request: FrontLilMessage) async -> FocusLilMessage {
        if request.raise == true {
            if let lil = Self.newestWindow(at: CGRect(request.bounds), among: Self.windows(of: browser, .optionOnScreenOnly)),
               FrontProcess.bringForward(browser, window: lil.id) {
                await waitUntilFront(browser)
            }
            return FocusLilMessage(id: request.id)
        }
        // Without a Space per display there is only one active display.
        guard !Self.displaysShareOneSpace,
              let inFront = NSWorkspace.shared.frontmostApplication?.processIdentifier, inFront != browser,
              case let .anotherDisplay(lil, topDisplay) = await placement(of: CGRect(request.bounds))
        else { return FocusLilMessage(id: request.id) }
        if windowFocus.give(to: lil), await waitUntilFront(browser) {
            return FocusLilMessage(id: request.id)
        }
        return FocusLilMessage(id: request.id, via: Self.origin(centering: request.bounds, on: topDisplay))
    }

    private func placement(of bounds: CGRect) async -> Placement {
        var placement = Placement.missing
        await poll {
            placement = Self.placement(
                of: bounds, onScreen: Self.windows(of: self.browser, .optionOnScreenOnly),
                all: Self.windows(of: self.browser, .optionAll), displays: Self.displays())
            return placement != .missing
        }
        return placement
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
        case anotherDisplay(lil: CGWindowID, topDisplay: CGRect)
    }

    /// Where a lil is relative to its browser's other windows on screen, given
    /// front to back. `all` also has the windows that are not on screen: a new
    /// lil has the frame of one already open and can come on screen later than
    /// the request about it.
    nonisolated static func placement(of bounds: CGRect, onScreen: [Window], all: [Window], displays: [CGRect]) -> Placement {
        guard let lil = newestWindow(at: bounds, among: all), onScreen.contains(lil) else { return .missing }
        guard let top = onScreen.first(where: { $0.id != lil.id }) else { return .sameDisplay }
        guard let topDisplay = display(of: top, in: displays), topDisplay != display(of: lil, in: displays) else { return .sameDisplay }
        return .anotherDisplay(lil: lil.id, topDisplay: topDisplay)
    }

    /// Chromium refuses a move that leaves less than half of a window visible.
    nonisolated static func origin(centering bounds: WindowBounds, on display: CGRect) -> FocusLilMessage.Origin {
        .init(left: Int(display.midX) - bounds.width / 2, top: Int(display.midY) - bounds.height / 2)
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
