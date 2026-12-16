import AppKit
import LilShared

/// Opens the Primary browser itself, for setup. Links go through `OpenRouter`.
@MainActor
enum BrowserLauncher {

    /// The extension this build ships, which the user loads unpacked
    /// (scripts/bundle-app.sh).
    static var extensionFolder: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("extension", isDirectory: true)
    }

    /// Every catalogued browser answers to this address for its own page.
    static let extensionsPage = "chrome://extensions"

    static func openPrimaryBrowser() {
        guard let app = primaryBrowserURL else { return }
        NSWorkspace.shared.openApplication(at: app, configuration: .init(), completionHandler: report)
    }

    /// Put the two things the user drags between on screen: the extensions page
    /// and, in front of it, the folder in Finder.
    static func showExtension() {
        let reveal = {
            guard let folder = extensionFolder else { return }
            NSWorkspace.shared.activateFileViewerSelecting([folder])
        }
        guard let app = primaryBrowserURL, let page = URL(string: extensionsPage) else { return reveal() }
        NSWorkspace.shared.open([page], withApplicationAt: app, configuration: .init()) { app, error in
            DispatchQueue.main.async { reveal() }
            report(app, error)
        }
    }

    private static var primaryBrowserURL: URL? {
        BrowserTable.bundleId(forSlug: LilConfig.load().primaryBrowser)
            .flatMap(NSWorkspace.shared.urlForApplication(withBundleIdentifier:))
    }

    @Sendable private nonisolated static func report(_: NSRunningApplication?, _ error: Error?) {
        guard let error else { return }
        DispatchQueue.main.async { NSApp.presentError(error) }
    }
}
