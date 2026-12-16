import AppKit
import LilShared

/// The one live copy of `config.json` in this app, shared by Settings and
/// Welcome. It is not `@AppStorage`, because hosts write the same file.
@MainActor
final class SettingsStore: ObservableObject {

    static let shared = SettingsStore()

    /// Persisting is suppressed while `refresh()` swaps in a fresh disk copy, so
    /// re-reading the file never immediately writes it straight back.
    private var suppressSave = false

    /// Bumped by every `reload()`. Views observe it to re-seed local editing
    /// buffers when the singleton window is presented again — `onAppear` only
    /// fires once for a window that is never torn down.
    @Published private(set) var reloadToken = 0

    @Published var config: LilConfig {
        didSet {
            guard !suppressSave else { return }
            config.save()  // atomic, unknown-field-preserving (see ConfigMerge)
            // Hot-apply (issue #12): publish the normalized full config to
            // EVERY live relay so all browsers and lils converge at once.
            RelayClient.broadcastConfigAsync(config)
        }
    }

    private init() {
        // Load current config, merge a fresh browser scan, and persist so the
        // pickers and downstream readers agree.
        let scanned = BrowserCatalog.merged(into: LilConfig.load())
        self.config = scanned
        scanned.save()
    }

    /// Re-read config.json (a host may have edited the whitelist) and re-scan
    /// installed browsers. Does not save, and leaves half-typed text alone.
    func refresh() {
        suppressSave = true
        config = BrowserCatalog.merged(into: LilConfig.load())
        suppressSave = false
    }

    /// `refresh()` for a window that is being shown again: drafts start over.
    func reload() {
        refresh()
        reloadToken += 1
    }

    /// Browsers Launch Services could resolve — the only valid picker choices.
    var installedBrowsers: [KnownBrowser] {
        BrowserCatalog.installedChoices(from: config.knownBrowsers)
    }

    var primaryBrowserName: String? {
        installedBrowsers.first { $0.slug == config.primaryBrowser }?.name
    }
}
