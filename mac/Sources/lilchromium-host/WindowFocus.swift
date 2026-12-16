import CoreGraphics
import Foundation

/// Gives one window the keyboard and brings it forward alone, in one step:
/// the call behind ⌃F4, "Move focus to active or next window".
///
/// Raising a window through `FrontProcess` tells AppKit a click is on its way,
/// and AppKit then refuses to move key inside that app until the click comes.
/// This call sends the message that stands in for the click (ADR-0006).
///
/// WindowServer steps from the window it is given to the next one in a list of
/// on-screen windows. It makes that list on the first call and keeps it until a
/// mouse button goes down or up, so a window opened since then is out of reach
/// until the user clicks, wherever that is.
// verified: Chrome 159 on macOS 27, 2026-12-16 — needs no permission, also from
// a faceless process. The lil got key and no other window moved in 38/38 opens
// with a click since the last call; in 0/7 without one.
@MainActor
struct WindowFocus {
    /// False when the window is out of reach. True is no promise: check that
    /// its app came forward.
    mutating func give(to window: CGWindowID) -> Bool {
        guard let mainConnection = Self.mainConnection, let cycleWindows = Self.cycleWindows, canReachNewWindows,
              let step = Self.step(to: window, in: Self.onScreenWindows())
        else { return false }
        lastUse = ProcessInfo.processInfo.systemUptime
        return cycleWindows(mainConnection(), step.from, step.forward ? 1 : 0) == .success
    }

    struct Step: Equatable {
        let from: CGWindowID
        let forward: Bool
    }

    /// The neighbor to start from, given every on-screen window front to back.
    nonisolated static func step(to window: CGWindowID, in windows: [CGWindowID]) -> Step? {
        guard let index = windows.firstIndex(of: window), windows.count > 1 else { return nil }
        return index > 0 ? Step(from: windows[index - 1], forward: true) : Step(from: windows[1], forward: false)
    }

    // MARK: - WindowServer's list

    /// System uptime at the last call. The list outlives the process that had it
    /// made, so a host that has made no call counts from its own start.
    private var lastUse = ProcessInfo.processInfo.systemUptime

    private var canReachNewWindows: Bool {
        let buttons: [CGEventType] = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp]
        let sinceClick = buttons.map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min()!
        return sinceClick < ProcessInfo.processInfo.systemUptime - lastUse
    }

    private static func onScreenWindows() -> [CGWindowID] {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]
        return (list ?? []).compactMap { $0[kCGWindowNumber as String] as? CGWindowID }
    }

    private typealias MainConnection = @convention(c) () -> Int32
    private typealias CycleWindows = @convention(c) (Int32, CGWindowID, Int32) -> CGError

    private static let mainConnection: MainConnection? = FrontProcess.lookUp("SLSMainConnectionID")
    private static let cycleWindows: CycleWindows? = FrontProcess.lookUp("SLSCycleWindows")
}
