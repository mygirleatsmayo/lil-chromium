import AppKit
import Combine
import LilShared

/// Whether links can open as lils right now, and if not, what to do about it.
struct BrowserConnection: Equatable {

    enum PrimaryState: Equatable {
        case connected, extensionMissing, notRunning, notInstalled
    }

    /// The one action that gets the Primary browser closer to connected.
    enum Fix: Equatable {
        case setUpExtension, openBrowser(name: String), chooseBrowser

        var title: String {
            switch self {
            case .setUpExtension: return "Set Up Extension…"
            case .openBrowser(let name): return "Open \(name)"
            case .chooseBrowser: return "Choose a Browser…"
            }
        }
    }

    let primaryName: String
    let primary: PrimaryState
    /// The browser that takes links while the Primary browser can't: the one
    /// whose relay answers first in `RelayClient.socketOrder`.
    let standIn: String?

    var isConnected: Bool { primary == .connected }

    var summary: String {
        let state: String
        switch primary {
        case .connected: return "Connected to \(primaryName)"
        case .extensionMissing: state = "Not connected to \(primaryName)"
        case .notRunning: state = "\(primaryName) isn’t running"
        case .notInstalled: state = "\(primaryName) isn’t installed"
        }
        return standIn.map { "\(state), using \($0)" } ?? state
    }

    var fix: Fix? {
        switch primary {
        case .connected: return nil
        case .extensionMissing: return .setUpExtension
        case .notRunning: return .openBrowser(name: primaryName)
        case .notInstalled: return .chooseBrowser
        }
    }

    /// `servedBy` is the browser whose relay answered with its extension
    /// connected, tried in routing order, so the Primary browser answers first.
    static func resolve(
        config: LilConfig,
        servedBy: String?,
        isRunning: (_ bundleId: String) -> Bool
    ) -> BrowserConnection {
        let slug = config.primaryBrowser
        func name(_ slug: String) -> String {
            config.knownBrowsers.first { $0.slug == slug && !$0.name.isEmpty }?.name
                ?? BrowserTable.name(forSlug: slug)
        }
        let state: PrimaryState
        if servedBy == slug {
            state = .connected
        } else if !BrowserCatalog.isInstalled(slug, in: config) {
            state = .notInstalled
        } else if !(BrowserTable.bundleId(forSlug: slug).map(isRunning) ?? false) {
            state = .notRunning
        } else {
            state = .extensionMissing
        }
        return BrowserConnection(
            primaryName: name(slug),
            primary: state,
            standIn: state == .connected ? nil : servedBy.map(name))
    }
}

/// The live connection, refreshed on demand: when the status menu opens, when a
/// window that shows it becomes key, and every second while Welcome waits.
@MainActor
final class ConnectionMonitor: ObservableObject {

    static let shared = ConnectionMonitor()

    /// Nil until the first answer.
    @Published private(set) var connection: BrowserConnection?

    private var isChecking = false
    private var needsAnotherCheck = false

    /// The socket probe runs off the main thread. One runs at a time; a request
    /// during a probe runs once more after it, because the config may have changed.
    func refresh() {
        guard !isChecking else {
            needsAnotherCheck = true
            return
        }
        isChecking = true
        Task {
            let (config, servedBy) = await Self.probe()
            let new = BrowserConnection.resolve(config: config, servedBy: servedBy) { bundleId in
                !NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty
            }
            if new != connection { connection = new }
            isChecking = false
            if needsAnotherCheck {
                needsAnotherCheck = false
                refresh()
            }
        }
    }

    private nonisolated static func probe() async -> (LilConfig, String?) {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let connected = (try? RelayClient.ping()) ?? false
                continuation.resume(returning: (.load(), connected ? RelayClient.lastServedBrowser : nil))
            }
        }
    }
}
