import AppKit
import Combine
import LilShared

/// The status item and its menu. The menu is built each time it opens, so it
/// always shows the real connection, shortcut and default browser.
@MainActor
final class StatusMenu: NSObject, NSMenuDelegate {

    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private unowned let target: AppDelegate
    private var connectionUpdates: AnyCancellable?

    init(target: AppDelegate) {
        self.target = target
        super.init()
        item.button?.image = StatusIcon.image()
        item.button?.toolTip = LilChannel.current.displayName
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        ConnectionMonitor.shared.refresh()
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        SystemStatus.shared.refreshDefaultBrowser()
        Self.fill(menu, connection: ConnectionMonitor.shared.connection, target: target)
    }

    /// Open at once with the last known connection, then correct the open menu
    /// when the probe answers (about a millisecond on a live relay).
    func menuWillOpen(_ menu: NSMenu) {
        connectionUpdates = ConnectionMonitor.shared.$connection.dropFirst().sink { [weak self, weak menu] connection in
            guard let self, let menu else { return }
            Self.fill(menu, connection: connection, target: self.target)
        }
        ConnectionMonitor.shared.refresh()
    }

    func menuDidClose(_ menu: NSMenu) {
        connectionUpdates = nil
    }

    static func fill(_ menu: NSMenu, connection: BrowserConnection?, target: AppDelegate) {
        menu.removeAllItems()

        menu.addItem(status(connection))
        if let fix = connection?.fix {
            menu.addItem(withTitle: fix.title, action: #selector(AppDelegate.fixConnection), keyEquivalent: "")
        }
        menu.addItem(.separator())

        let palette = menu.addItem(
            withTitle: "Open Palette", action: #selector(AppDelegate.showPalette), keyEquivalent: "")
        if GlobalHotKey.shared.problem == nil { GlobalHotKey.shared.shortcut.apply(to: palette) }
        menu.addItem(withTitle: "Settings…", action: #selector(AppDelegate.showSettings), keyEquivalent: ",")
        menu.addItem(.separator())

        if SystemStatus.shared.isDefaultBrowser {
            let current = menu.addItem(withTitle: "Default Browser", action: nil, keyEquivalent: "")
            current.state = .on
        } else {
            menu.addItem(withTitle: "Set as Default Browser…",
                         action: #selector(AppDelegate.setAsDefaultBrowser), keyEquivalent: "")
        }
        // About and Quit carry the app's name, so the stable and channel builds'
        // menus can be told apart.
        let name = LilChannel.current.displayName
        menu.addItem(withTitle: "About \(name)", action: #selector(AppDelegate.showAbout), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit \(name)", action: #selector(AppDelegate.quit), keyEquivalent: "q")

        for item in menu.items where item.action != nil { item.target = target }
    }

    private static func status(_ connection: BrowserConnection?) -> NSMenuItem {
        let item = NSMenuItem(title: connection?.summary ?? "Checking the connection…", action: nil, keyEquivalent: "")
        if connection?.isConnected == false {
            item.image = NSImage(systemSymbolName: "exclamationmark.triangle", accessibilityDescription: "Warning")
        }
        return item
    }
}
