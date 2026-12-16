import ApplicationServices

/// Brings one window of an app forward. AppKit activates whole apps, and macOS
/// refuses that from a process the user is not in, which the host always is.
///
/// `SetFrontProcessWithOptions` is public, but its deprecation hides it from
/// Swift. Naming a window takes SkyLight's private variant, the call window
/// managers such as AltTab and yabai are built on. Both are looked up at run
/// time: a macOS without them costs the single-window behavior, never the host
/// (ADR-0006).
// verified: macOS 27, 2026-12-14 — neither call needs a permission, and from a
// faceless process NSRunningApplication.activate is refused where these work.
enum FrontProcess {
    /// Put an app in front with only its front window; its others stay put.
    static func bringForward(_ pid: pid_t) -> Bool {
        guard let setFront, var psn = serialNumber(of: pid) else { return false }
        return setFront(&psn, frontWindowOnly) == noErr
    }

    /// Put an app in front with only `window` raised.
    static func bringForward(_ pid: pid_t, window: CGWindowID) -> Bool {
        guard let setFrontWindow, var psn = serialNumber(of: pid) else { return false }
        return setFrontWindow(&psn, window, userGenerated) == noErr
    }

    private typealias GetProcessForPID = @convention(c) (pid_t, UnsafeMutablePointer<ProcessSerialNumber>) -> OSStatus
    private typealias SetFront = @convention(c) (UnsafeMutablePointer<ProcessSerialNumber>, UInt32) -> OSStatus
    private typealias SetFrontWindow = @convention(c) (UnsafeMutablePointer<ProcessSerialNumber>, CGWindowID, UInt32) -> OSStatus

    private static let getProcessForPID: GetProcessForPID? = lookUp("GetProcessForPID")
    private static let setFront: SetFront? = lookUp("SetFrontProcessWithOptions")
    private static let setFrontWindow: SetFrontWindow? = lookUp("_SLPSSetFrontProcessWithOptions")

    private static let frontWindowOnly: UInt32 = 1 // kSetFrontProcessFrontWindowOnly
    private static let userGenerated: UInt32 = 0x200 // kCPSUserGenerated

    /// AppKit has already loaded both ApplicationServices and SkyLight.
    private static func lookUp<Function>(_ name: String) -> Function? {
        dlsym(UnsafeMutableRawPointer(bitPattern: -2), name).map { unsafeBitCast($0, to: Function.self) } // RTLD_DEFAULT
    }

    private static func serialNumber(of pid: pid_t) -> ProcessSerialNumber? {
        var psn = ProcessSerialNumber()
        guard let getProcessForPID, getProcessForPID(pid, &psn) == noErr else { return nil }
        return psn
    }
}
