import AppKit
import LilShared

struct HostURLOpener: Sendable {
    typealias Completion = @Sendable (String?) -> Void
    typealias Launch = @MainActor @Sendable (URL, String, @escaping Completion) -> Void

    private let inFlight = DispatchGroup()
    private let launch: Launch

    init(launch: @escaping Launch = { launchWithWorkspace($0, $1, $2) }) {
        self.launch = launch
    }

    func openSettings(completion: @escaping Completion) {
        open(URL(string: SettingsAction.urlString)!, bundleId: SettingsAction.bundleId, completion: completion)
    }

    func open(_ url: URL, bundleId: String, completion: @escaping Completion) {
        // Register on the native read thread before it can observe EOF.
        inFlight.enter()
        Task { @MainActor in
            launch(url, bundleId) { error in
                completion(error)
                inFlight.leave()
            }
        }
    }

    func waitForOpens(until deadline: DispatchTime) -> Bool {
        inFlight.wait(timeout: deadline) == .success
    }

    @MainActor
    private static func launchWithWorkspace(_ url: URL, _ bundleId: String, _ completion: @escaping Completion) {
        let workspace = NSWorkspace.shared
        guard let appURL = workspace.urlForApplication(withBundleIdentifier: bundleId) else {
            completion("no application for \(bundleId)")
            return
        }
        workspace.open([url], withApplicationAt: appURL, configuration: .init()) { _, error in
            completion(error?.localizedDescription)
        }
    }
}
