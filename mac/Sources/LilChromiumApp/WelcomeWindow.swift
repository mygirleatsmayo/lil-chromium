import AppKit
import LilShared
import SwiftUI

/// First run on one page: each requirement with its live state and the one
/// action it needs. Opens by itself only when there is no config.json; after
/// that, from Settings → About and from the status menu's "Set Up Extension…".
@MainActor
final class WelcomeWindowController: NSWindowController, NSWindowDelegate {
    private static var shared: WelcomeWindowController?

    static var isVisible: Bool { shared?.window?.isVisible ?? false }

    static func show() {
        let controller = shared ?? WelcomeWindowController()
        shared = controller
        SettingsStore.shared.refresh()
        controller.startWatching()
        if controller.window?.isVisible != true { controller.window?.center() }
        controller.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private var watch: Timer?

    init() {
        let window = EscapableWindow(
            contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        super.init(window: window)
        window.title = "Welcome to \(LilChannel.current.displayName)"
        // The page says it in large type.
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.delegate = self
        let host = NSHostingController(rootView: WelcomeView { [weak window] in window?.close() })
        host.sizingOptions = .preferredContentSize
        window.contentViewController = host
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    /// Nothing announces a relay socket or a new default browser, so look once
    /// a second, only while the window is open.
    private func startWatching() {
        refresh()
        guard watch == nil else { return }
        watch = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
        watch?.tolerance = 0.2
    }

    private func refresh() {
        ConnectionMonitor.shared.refresh()
        SystemStatus.shared.refreshDefaultBrowser()
    }

    // A browser installed while this window waits.
    func windowDidBecomeKey(_ notification: Notification) {
        SettingsStore.shared.refresh()
        refresh()
    }

    func windowWillClose(_ notification: Notification) {
        watch?.invalidate()
        watch = nil
        SystemStatus.shared.dismissProblems()
    }
}

struct WelcomeView: View {
    let close: () -> Void

    @ObservedObject private var store = SettingsStore.shared
    @ObservedObject private var system = SystemStatus.shared
    @ObservedObject private var monitor = ConnectionMonitor.shared
    @ObservedObject private var hotKey = GlobalHotKey.shared

    private var appName: String { LilChannel.current.displayName }
    private var browserName: String { store.primaryBrowserName ?? "your browser" }
    private var isConnected: Bool { monitor.connection?.isConnected ?? false }
    private var isReady: Bool { isConnected && system.isDefaultBrowser }

    var body: some View {
        VStack(spacing: 0) {
            AppHeader(title: "Welcome to \(appName)",
                      subtitle: "Links open in lils: small windows of the browser you already use.")
            Form {
                Section {
                    browserRow
                    extensionRow
                    connectionRow
                    defaultBrowserRow
                    if let problem = system.defaultBrowserProblem { ProblemLine(problem: problem) }
                    testRow
                }
            }
            .formStyle(.grouped)
            .scrollDisabled(true)
            footer
        }
        .frame(width: 560)
        .fixedSize(horizontal: false, vertical: true)
        .onChange(of: isConnected) { connected in
            if connected { announce("Connected to \(browserName)") }
        }
    }

    // MARK: - Rows

    private var browserRow: some View {
        SetupRow(isDone: store.primaryBrowserName != nil, title: "Choose a browser",
                 detail: store.installedBrowsers.isEmpty
                    ? "Install a Chromium browser, such as Chrome or Helium."
                    : "Lils open here.") {
            PrimaryBrowserPicker(store: store) { Text("Browser") }
                .labelsHidden()
                .fixedSize()
                .disabled(store.installedBrowsers.isEmpty)
        }
    }

    private var extensionRow: some View {
        SetupRow(isDone: isConnected, title: "Add the extension",
                 detail: isConnected
                    ? "Added to \(browserName)."
                    : """
                      1. Turn on Developer mode in \(BrowserLauncher.extensionsPage).
                      2. Drag the folder from Finder onto that page.
                      """) {
            if !isConnected {
                Button("Show Extension") { BrowserLauncher.showExtension() }
                    .disabled(store.primaryBrowserName == nil)
            }
        }
    }

    private var connectionRow: some View {
        SetupRow(isDone: isConnected, title: "Connect to \(browserName)",
                 detail: connectionDetail) {
            if case .openBrowser? = monitor.connection?.fix, let fix = monitor.connection?.fix {
                Button(fix.title) { fix.perform() }
            }
        }
    }

    private var connectionDetail: String {
        switch monitor.connection?.primary {
        case .connected: return "Connected."
        case .notRunning: return "\(browserName) isn’t running."
        default: return "Connects by itself once the extension is added."
        }
    }

    private var defaultBrowserRow: some View {
        SetupRow(isDone: system.isDefaultBrowser, title: "Make \(appName) the default browser",
                 detail: system.isDefaultBrowser
                    ? "Links from other apps open as lils."
                    : "Then links from other apps open as lils.") {
            if !system.isDefaultBrowser {
                Button("Set as Default…") { Task { await system.becomeDefaultBrowser() } }
            }
        }
    }

    private var testRow: some View {
        SetupRow(isDone: nil, title: "Try it",
                 detail: hotKey.problem == nil
                    ? "\(hotKey.shortcut.label) opens the palette from any app."
                    : "Opens example.com.") {
            Button("Open a Test Lil") { OpenRouter.openAnchoredToMouse("https://example.com/") }
                .disabled(!isConnected)
        }
    }

    private var footer: some View {
        HStack {
            Text("Find this again in Settings → About.")
                .font(.callout)
                .foregroundStyle(.secondary)
            Spacer()
            Button(isReady ? "Done" : "Skip for Now", action: close)
                .keyboardShortcut(.defaultAction)
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 20)
    }

    private func announce(_ message: String) {
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested, userInfo: [
            .announcement: message,
            .priority: NSAccessibilityPriorityLevel.medium.rawValue,
        ])
    }
}

/// One requirement: state, what it is, and the one action it needs.
/// `isDone` is nil for a row that is never finished.
private struct SetupRow<Action: View>: View {
    let isDone: Bool?
    let title: String
    let detail: String
    @ViewBuilder let action: Action

    var body: some View {
        HStack(spacing: 12) {
            icon
                .font(.title2)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(detail)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityValue([isDone.map { $0 ? "Ready" : "Not ready" }, detail].compactMap { $0 }.joined(separator: ". "))
            Spacer(minLength: 12)
            action
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder private var icon: some View {
        switch isDone {
        case true?: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case false?: Image(systemName: "circle").foregroundStyle(.tertiary)
        case nil: Image(systemName: "macwindow").foregroundStyle(.secondary)
        }
    }
}
