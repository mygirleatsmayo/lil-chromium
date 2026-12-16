import AppKit
import LilShared
import SwiftUI

/// The Settings panes, in toolbar order. ⌘1…⌘5 follow the same order.
enum SettingsPane: String, CaseIterable {
    case general, palette, lils, lilNap, about

    var title: String {
        switch self {
        case .general: return "General"
        case .palette: return "Palette"
        case .lils: return "Lils"
        case .lilNap: return "Lil Nap"
        case .about: return "About"
        }
    }

    var symbolName: String {
        switch self {
        case .general: return "gearshape"
        case .palette: return "magnifyingglass"
        case .lils: return "macwindow"
        case .lilNap: return "moon.zzz"
        case .about: return "info.circle"
        }
    }

    @MainActor @ViewBuilder fileprivate var content: some View {
        switch self {
        case .general: GeneralSettings()
        case .palette: PaletteSettings()
        case .lils: LilSettings()
        case .lilNap: LilNapSettings()
        case .about: AboutSettings()
        }
    }
}

/// The Settings window: one standard macOS preferences window with toolbar
/// panes, opened from the status item, the palette, a lil's menu, ⌘, and by
/// opening the app again.
///
/// Exactly one of these exists for the life of the process: the controller is
/// never dropped and the window is not released on close, so every entry point
/// reaches the same window.
@MainActor
final class SettingsWindowController: NSWindowController, NSWindowDelegate {
    private static var shared: SettingsWindowController?

    /// AppKit stores the frame under "NSWindow Frame <name>" in standard
    /// defaults once the user moves the window.
    private static let frameAutosaveName = "LilChromiumSettings"

    let panes = SettingsPanesController()

    /// Show (creating if needed) the singleton Settings window, at `pane` or at
    /// the pane the user last had open. Always re-reads config.json and the
    /// installed browsers, so the form reflects current truth.
    ///
    /// Activating Lil Chromium is the only focus effect: no NSWorkspace open, no
    /// relay message, so showing Settings can never create or focus a normal
    /// browser window.
    static func show(_ pane: SettingsPane? = nil) {
        let controller = shared ?? SettingsWindowController()
        shared = controller
        SettingsStore.shared.reload()
        if let pane { controller.panes.select(pane) }
        controller.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    init() {
        // Neither .miniaturizable nor .resizable: macOS dims both buttons.
        let window = EscapableWindow(
            contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        super.init(window: window)
        window.toolbarStyle = .preference
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentViewController = panes
        panes.showPaneInWindow(animated: false)

        // verified: setFrameUsingName(_:) reads defaults directly and returns
        // false when nothing is stored, and setFrameAutosaveName(_:) does not
        // itself write a frame — but every frame change AFTER the name is set
        // does. So: restore the user's frame if one exists, otherwise do the
        // first-run placement, and only THEN start autosaving. (Probed on macOS
        // 27, Xcode-beta toolchain.)
        // `force` takes the stored size too, which keeps the stored top edge;
        // the pane then sets its own height below that edge.
        if window.setFrameUsingName(Self.frameAutosaveName, force: true) {
            panes.showPaneInWindow(animated: false)
        } else if let screen = PalettePlacement.activeScreen {
            // Line up with a centered palette, on the palette's display.
            window.setFrameOrigin(PalettePlacement.centeredOrigin(forSize: window.frame.size, on: screen))
        }
        window.setFrameAutosaveName(Self.frameAutosaveName)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // The user may come back from System Settings, or from a lil whose menu
    // edited the whitelist.
    func windowDidBecomeKey(_ notification: Notification) {
        SettingsStore.shared.refresh()
        SystemStatus.shared.refresh()
        ConnectionMonitor.shared.refresh()
    }

    func windowWillClose(_ notification: Notification) {
        SystemStatus.shared.dismissProblems()
    }
}

/// Toolbar panes, each as tall as its content. The window keeps its top edge and
/// follows the selected pane's height, also while a pane changes.
@MainActor
final class SettingsPanesController: NSTabViewController {

    private static let lastPaneKey = "SettingsPane"
    static let paneWidth: CGFloat = 500

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        super.init(nibName: nil, bundle: nil)
        tabStyle = .toolbar
        transitionOptions = []
        for pane in SettingsPane.allCases {
            let host = NSHostingController(rootView: pane.content
                .formStyle(.grouped)
                .frame(width: Self.paneWidth))
            host.sizingOptions = .preferredContentSize
            let item = NSTabViewItem(viewController: host)
            item.identifier = pane.rawValue
            item.label = pane.title
            item.image = NSImage(systemSymbolName: pane.symbolName, accessibilityDescription: nil)
            addTabViewItem(item)
        }
        if let last = defaults.string(forKey: Self.lastPaneKey).flatMap(SettingsPane.init) { select(last) }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func select(_ pane: SettingsPane) {
        selectedTabViewItemIndex = SettingsPane.allCases.firstIndex(of: pane) ?? 0
    }

    /// The View menu's ⌘1…⌘5; `tag` is the pane's index.
    @objc func selectSettingsPane(_ sender: NSMenuItem) {
        selectedTabViewItemIndex = sender.tag
    }

    override func tabView(_ tabView: NSTabView, didSelect tabViewItem: NSTabViewItem?) {
        super.tabView(tabView, didSelect: tabViewItem)
        if isViewLoaded, view.window != nil {
            defaults.set(tabViewItem?.identifier as? String, forKey: Self.lastPaneKey)
        }
        showPaneInWindow(animated: true)
    }

    override func preferredContentSizeDidChange(for viewController: NSViewController) {
        super.preferredContentSizeDidChange(for: viewController)
        showPaneInWindow(animated: true)
    }

    /// Give the window the selected pane's title and its height, at most what the
    /// display shows; a taller pane scrolls.
    func showPaneInWindow(animated: Bool) {
        guard isViewLoaded, let window = view.window,
              tabViewItems.indices.contains(selectedTabViewItemIndex),
              let pane = tabViewItems[selectedTabViewItemIndex].viewController else { return }
        let ideal = pane.preferredContentSize
        guard ideal.height > 0 else { return }

        // HIG: the window is titled after the pane. A channel build adds its
        // name, because both builds' windows can be open at once.
        let title = SettingsPane.allCases[selectedTabViewItemIndex].title
        window.title = LilChannel.current.name == nil ? title : "\(title) – \(LilChannel.current.displayName)"

        var frame = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: Self.paneWidth, height: ideal.height))
        let visible = (window.screen ?? OpenRouter.primaryScreen)?.visibleFrame
        if let visible { frame.size.height = min(frame.height, visible.height) }
        frame.origin = NSPoint(x: window.frame.minX, y: window.frame.maxY - frame.height)
        // Grow upward once there is no room left below.
        if let visible { frame.origin.y = max(frame.origin.y, visible.minY) }
        guard frame != window.frame else { return }

        let animates = animated && window.isVisible
            && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        window.setFrame(frame, display: true, animate: animates)
    }
}
