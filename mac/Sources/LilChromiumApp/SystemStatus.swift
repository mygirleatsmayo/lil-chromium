import AppKit
import LilShared
import ServiceManagement

/// What macOS, not `config.json`, knows about this app: whether it is the
/// default browser and whether it opens at login. Both can change behind the
/// app's back in System Settings, so every surface that shows them refreshes
/// when its window becomes key.
@MainActor
final class SystemStatus: ObservableObject {

    static let shared = SystemStatus()

    /// What went wrong, and the one thing that fixes it.
    struct Problem: Equatable {
        let message: String
        let fix: Fix
    }

    enum Fix: Equatable {
        case openDesktopAndDock, openLoginItems

        var title: String {
            switch self {
            case .openDesktopAndDock: return "Open Desktop & Dock"
            case .openLoginItems: return "Open Login Items"
            }
        }

        @MainActor func perform() {
            switch self {
            case .openDesktopAndDock:
                // System Settings keeps "Default web browser" in this pane.
                NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Desktop-Settings.extension")!)
            case .openLoginItems:
                SMAppService.openSystemSettingsLoginItems()
            }
        }
    }

    @Published private(set) var isDefaultBrowser = false
    @Published private(set) var defaultBrowserProblem: Problem?
    @Published private(set) var opensAtLogin = false
    @Published private(set) var loginItemProblem: Problem?

    func refresh() {
        refreshDefaultBrowser()
        refreshLoginItem(wanted: nil, error: nil)
    }

    // MARK: - Default browser

    func refreshDefaultBrowser() {
        let isCurrent = defaultBrowserBundleId == LilChannel.current.bundleId
        if isDefaultBrowser != isCurrent { isDefaultBrowser = isCurrent }
        if isCurrent, defaultBrowserProblem != nil { defaultBrowserProblem = nil }
    }

    /// Ask macOS to make this app the default browser. macOS shows its own
    /// confirmation. Returns false when the request failed and
    /// `defaultBrowserProblem` says why; keeping the old browser is an answer,
    /// not a failure.
    @discardableResult
    func becomeDefaultBrowser() async -> Bool {
        defaultBrowserProblem = nil
        do {
            // Only "http": macOS moves https along with it, and asking for https
            // as well typically errors.
            try await NSWorkspace.shared.setDefaultApplication(
                at: Bundle.main.bundleURL, toOpenURLsWithScheme: "http")
            refreshDefaultBrowser()
            return true
        } catch {
            NSLog("lil-chromium: setDefaultApplication(http) failed: \(error)")
            refreshDefaultBrowser()
            if isDefaultBrowser || Self.isCancellation(error) { return true }
            let kept = defaultBrowserURL.map { FileManager.default.displayName(atPath: $0.path) }
            defaultBrowserProblem = Problem(
                message: kept.map { "\($0) is still the default. Choose \(LilChannel.current.displayName) in System Settings." }
                    ?? "macOS made no change. Choose \(LilChannel.current.displayName) in System Settings.",
                fix: .openDesktopAndDock)
            return false
        }
    }

    var defaultBrowserBundleId: String? {
        defaultBrowserURL.flatMap(Bundle.init(url:))?.bundleIdentifier
    }

    private var defaultBrowserURL: URL? {
        NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://example.com")!)
    }

    static func isCancellation(_ error: Error) -> Bool {
        let error = error as NSError
        if error.domain == NSCocoaErrorDomain, error.code == NSUserCancelledError { return true }
        if error.domain == NSOSStatusErrorDomain, error.code == Int(userCanceledErr) { return true }
        return error.underlyingErrors.contains(where: isCancellation)
    }

    // MARK: - Open at login

    func setOpensAtLogin(_ wanted: Bool) {
        var failure: Error?
        do {
            if wanted {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        } catch {
            NSLog("lil-chromium: the login item did not change: \(error)")
            failure = error
        }
        refreshLoginItem(wanted: wanted, error: failure)
    }

    private func refreshLoginItem(wanted: Bool?, error: Error?) {
        let status = SMAppService.mainApp.status
        opensAtLogin = status == .enabled || status == .requiresApproval
        loginItemProblem = Self.loginItemProblem(status: status, wanted: wanted, error: error)
    }

    /// macOS reports a login item it blocks two ways: `register()` throws, or it
    /// succeeds and the status asks for approval. Both need the same click, so
    /// the status decides and the error is only the fallback.
    static func loginItemProblem(status: SMAppService.Status, wanted: Bool?, error: Error?) -> Problem? {
        if status == .requiresApproval {
            return Problem(message: "macOS needs your approval first.", fix: .openLoginItems)
        }
        guard let wanted, let error, wanted != (status == .enabled) else { return nil }
        return Problem(
            message: "macOS couldn’t turn this \(wanted ? "on" : "off"): \(error.localizedDescription)",
            fix: .openLoginItems)
    }

    /// Forget a failure once the window that showed it closes.
    func dismissProblems() {
        defaultBrowserProblem = nil
        loginItemProblem = nil
    }
}
