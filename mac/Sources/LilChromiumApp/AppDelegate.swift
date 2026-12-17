import AppKit
import LilShared

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {

    private var statusMenu: StatusMenu?
    private let palette = PaletteController()

    // Dedupe: default-browser opens may arrive via BOTH application(_:open:)
    // and the kAEGetURL Apple Event. Collapse duplicates by URL within 300ms.
    private var lastOpenedURL: String?
    private var lastOpenedAt: Date = .distantPast

    // MARK: - Apple Event registration (must be in willFinishLaunching)

    func applicationWillFinishLaunching(_ notification: Notification) {
        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(handleGetURLEvent(_:withReplyEvent:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        LilPaths.ensureStateDir()
        DispatchQueue.global(qos: .utility).async { FaviconCache.trimDiskCache() }

        // First-run detection must happen BEFORE we scan+write config, since
        // the scan creates config.json.
        let isFirstRun = !LilConfig.fileExists

        // Scan installed browsers, merge into config (preserving user choices),
        // and persist so hosts/extension see current truth.
        let store = SettingsStore.shared
        if isFirstRun, let primary = BrowserCatalog.suggestedPrimary(
            from: store.config.knownBrowsers,
            defaultBrowserBundleId: SystemStatus.shared.defaultBrowserBundleId
        ) {
            store.config.primaryBrowser = primary
        }

        // Install the menu bar BEFORE anything can take focus: it is what makes
        // ⌘, and the standard Edit commands work at all (see MainMenu).
        NSApp.mainMenu = MainMenu.make(target: self)

        statusMenu = StatusMenu(target: self)
        GlobalHotKey.shared.start(
            store.config.paletteShortcut ?? LilChannel.current.defaultPaletteShortcut
        ) { [weak self] in
            // Out of Carbon's handler before any window work.
            DispatchQueue.main.async { self?.palette.toggle() }
        }
        OpenRouter.startActivationHistory()
        CloseButtonWatcher.start()

        if isFirstRun { WelcomeWindowController.show() }
    }

    /// Opening the app again (Finder, Spotlight) is the way back in when macOS
    /// has no room for the status item.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if WelcomeWindowController.isVisible {
            WelcomeWindowController.show()
        } else {
            showSettings()
        }
        return false
    }

    // MARK: - Menu actions
    //
    // Shared by the status menu and the application menu bar (MainMenu).

    @objc func showPalette() {
        palette.show()
    }

    @objc func showSettings() {
        palette.requestSettings()
    }

    @objc func showAbout() {
        palette.close()
        SettingsWindowController.show(.about)
    }

    @objc func fixConnection() {
        ConnectionMonitor.shared.connection?.fix?.perform()
    }

    @objc func setAsDefaultBrowser() {
        Task {
            // There is no window to show a failure in, so open the one that does.
            if await !SystemStatus.shared.becomeDefaultBrowser() {
                palette.close()
                SettingsWindowController.show(.general)
            }
        }
    }

    @objc func quit() {
        NSApp.terminate(nil)
    }

    // MARK: - URL intake

    /// Finder / file-based and some URL opens arrive here.
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls {
            handleIncomingURL(url.absoluteString)
        }
    }

    /// The canonical default-browser path: kInternetEventClass / kAEGetURL.
    @objc func handleGetURLEvent(_ event: NSAppleEventDescriptor,
                                 withReplyEvent reply: NSAppleEventDescriptor) {
        guard let urlString = event
            .paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?
            .stringValue else { return }
        handleIncomingURL(urlString)
    }

    /// Central intake: dedupe, then Settings-first, then ordinary open
    /// (relay-first, browser fallback), always anchored to the mouse.
    private func handleIncomingURL(_ urlString: String) {
        let now = Date()
        if urlString == lastOpenedURL,
           now.timeIntervalSince(lastOpenedAt) < 0.3 {
            return // duplicate within 300ms
        }
        lastOpenedURL = urlString
        lastOpenedAt = now

        switch URLIntent.destination(for: urlString) {
        case .settings:
            showSettings()
        case .open(let url):
            OpenRouter.openAnchoredToMouse(url)
        }
    }
}
