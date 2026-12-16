import AppKit
import LilShared

/// Tells the browser in front that the user pressed the close button of one of
/// its windows. The extension hears of a close only once it has begun, too late
/// to give focus back first, and macOS then raises another browser window over
/// the user's other apps. A press comes before the close: the button acts when
/// it is released (ADR-0006).
///
/// Reads where a click landed and nothing else, and only while a browser with
/// a relay is in front.
// verified: macOS 27, 2026-12-16 — a press reaches another app's monitor
// 5–25 ms after it happens, and a window whose app lost the front during the
// press still closes on the release.
@MainActor
enum CloseButtonWatcher {
    private static var monitor: Any?
    private static var pressed: (browser: String, bounds: WindowBounds)?

    static func start() {
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { event in
            if event.type == .leftMouseDown {
                pressed = closeButton(under: event)
                if let pressed { report(pressed, isDown: true) }
            } else if let released = pressed {
                pressed = nil
                report(released, isDown: false)
            }
        }
    }

    private static func report(_ button: (browser: String, bounds: WindowBounds), isDown: Bool) {
        RelayClient.sendCloseButton(CloseButtonMessage(pressed: isDown, bounds: button.bounds), to: button.browser)
    }

    /// The front browser's window whose close button is under the pointer.
    private static func closeButton(under event: NSEvent) -> (browser: String, bounds: WindowBounds)? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              let browser = BrowserTable.slug(forBundleId: app.bundleIdentifier),
              let point = event.cgEvent?.location,
              let window = CGWindowID(exactly: NSWindow.windowNumber(at: NSEvent.mouseLocation, belowWindowWithWindowNumber: 0)),
              let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String: Any]])?.first,
              info[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
              let dictionary = info[kCGWindowBounds as String] as? NSDictionary,
              let frame = CGRect(dictionaryRepresentation: dictionary),
              isCloseButton(point, in: frame)
        else { return nil }
        return (browser, WindowBounds(frame))
    }

    /// Where macOS draws the close button of a window with a plain title bar,
    /// which is what a lil is.
    // verified: macOS 27, 2026-12-16 — 16 pt square, 8 pt from the top left
    // corner, in Chrome 159 and Helium popups. Elsewhere the press goes
    // unreported and the close is the browser's own, as without this watcher.
    nonisolated static func isCloseButton(_ point: CGPoint, in window: CGRect) -> Bool {
        CGRect(x: window.minX + 8, y: window.minY + 8, width: 16, height: 16).contains(point)
    }
}

private extension WindowBounds {
    init(_ frame: CGRect) {
        self.init(left: Int(frame.minX), top: Int(frame.minY), width: Int(frame.width), height: Int(frame.height))
    }
}
