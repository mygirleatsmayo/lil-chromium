import AppKit
import LilShared

/// The palette's history over time: reads each snapshot into the model, and
/// deletes what Remove from History hid once Undo is no longer offered (issue
/// #57). It never logs a URL.
@MainActor
final class PaletteHistory {

    /// How long Undo is offered. Another removal starts the time again, so the
    /// browser hears about all of them at once.
    static let undoTime: Duration = .seconds(7)

    /// The model has a new snapshot, or rows that came back.
    var onChange: (() -> Void)?

    /// What to say about a delete that failed, until the palette closes after
    /// showing it or something else is removed.
    private(set) var failure: String?

    private let model: PaletteModel
    private var cursor: RelayClient.HistoryCursor?
    private var windowDays: Int?
    private let fetch: @Sendable (RelayClient.HistoryCursor?) async throws -> RelayClient.HistoryWindow
    private let delete: @Sendable ([String], String) async throws -> Void
    private var undoTimer: Task<Void, Never>?

    /// The open palette, and whether another app or window has taken the
    /// keyboard from it since it last had it.
    private weak var palette: NSPanel?
    private var userLeft = false

    init(model: PaletteModel,
         fetch: @escaping @Sendable (RelayClient.HistoryCursor?) async throws -> RelayClient.HistoryWindow = {
             try await RelayClient.historyWindow(after: $0)
         },
         delete: @escaping @Sendable ([String], String) async throws -> Void = { try await RelayClient.deleteHistory($0, from: $1) }) {
        self.model = model
        self.fetch = fetch
        self.delete = delete
    }

    // MARK: - Snapshots

    /// The nonactivating panel can stay open while history is cleared elsewhere.
    /// Start watching after it first becomes key, since show() already refreshes.
    func watchForReturn(to palette: NSPanel) {
        stopWatching()
        self.palette = palette
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(windowResignedKey), name: NSWindow.didResignKeyNotification, object: nil)
        center.addObserver(self, selector: #selector(paletteBecameKey), name: NSWindow.didBecomeKeyNotification, object: palette)
    }

    private func stopWatching() {
        let center = NotificationCenter.default
        center.removeObserver(self, name: NSWindow.didResignKeyNotification, object: nil)
        center.removeObserver(self, name: NSWindow.didBecomeKeyNotification, object: nil)
        palette = nil
        userLeft = false
    }

    /// The ⌘K panel is the palette's child exactly while it should have the
    /// keyboard, so only a loss from the topmost of the two goes outside.
    @objc private func windowResignedKey(_ note: Notification) {
        guard let palette, note.object as? NSWindow === palette.childWindows?.last ?? palette else { return }
        userLeft = true
    }

    @objc private func paletteBecameKey() {
        guard userLeft else { return }
        userLeft = false
        refresh()
        onChange?() // hide unconfirmed rows and supersede any pending ranking
    }

    /// Read the history window off the main actor: the relay read waits until
    /// the reply lands, and parsing every URL in the window is the expensive
    /// part (done once here, not per keystroke). `patience` is how long to keep
    /// asking a browser that is still starting.
    func refresh(patience: Duration = .zero) {
        let ticket = model.beginRefresh()
        let fetch = fetch
        let days = model.windowDays
        let after = days == windowDays && cursor?.browser == model.source ? cursor : nil
        let previous = model.snapshot
        let deadline = ContinuousClock.now + patience
        Task { @concurrent [weak self] in
            while await self?.model.isNewest(ticket) == true {
                if let window = try? await fetch(after) {
                    let reply = window.result
                    let index: Ranking.HistoryIndex
                    if reply.delta == true, let start = reply.windowStart {
                        index = previous.merging(reply.items, windowStart: start)
                    } else {
                        index = Ranking.buildIndex(items: reply.items)
                    }
                    await self?.install(index, from: ticket, window: window, days: days)
                    return
                }
                guard ContinuousClock.now < deadline else {
                    await self?.refreshFailed(ticket)
                    return
                }
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
    }

    private func install(_ index: Ranking.HistoryIndex, from ticket: PaletteModel.RefreshTicket,
                         window: RelayClient.HistoryWindow, days: Int) {
        guard model.install(index, from: ticket, browser: window.browser) else { return }
        cursor = window.result.cursor.map { RelayClient.HistoryCursor(browser: window.browser, token: $0) }
        windowDays = days
        onChange?()
    }

    /// Keep the snapshot for a retry. A browser could have cleared its
    /// history just before quitting, so a failure can't confirm old rows.
    private func refreshFailed(_ ticket: PaletteModel.RefreshTicket) {
        guard model.isNewest(ticket) else { return }
        model.outage = .primaryOutage()
        onChange?()
    }

    /// Do what the status line offers: start the Primary browser behind the
    /// palette, or ask again.
    func resolveOutage() {
        guard let outage = model.outage else { return }
        model.outage = nil
        onChange?()
        guard case .browserClosed = outage,
              let bundleId = BrowserTable.bundleId(forSlug: LilConfig.load().primaryBrowser),
              let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { return refresh() }
        let behind = NSWorkspace.OpenConfiguration()
        behind.activates = false
        NSWorkspace.shared.openApplication(at: app, configuration: behind)
        refresh(patience: .seconds(15))
    }

    // MARK: - Remove from History

    /// Hide everything `removal` covers, and delete it when Undo ends.
    func remove(_ removal: PaletteRemoval) {
        failure = nil
        model.remove(removal)
        undoTimer?.cancel()
        undoTimer = Task { [weak self] in
            try? await Task.sleep(for: Self.undoTime)
            guard !Task.isCancelled else { return }
            self?.deleteRemoved()
        }
    }

    /// Take back the last removal. Earlier ones keep waiting.
    func undo() -> PaletteRemoval? { model.undoRemoval() }

    /// The palette closed: Undo is gone with it, and so is a failure that was
    /// on show.
    func paletteClosed() {
        stopWatching()
        failure = nil
        deleteRemoved()
    }

    /// Delete what still waits, one request per browser.
    private func deleteRemoved() {
        undoTimer?.cancel()
        let removals = model.beginDeleting()
        guard !removals.isEmpty else { return }
        onChange?()
        for (browser, removals) in Dictionary(grouping: removals, by: \.browser) {
            let delete = delete
            let urls = removals.flatMap(\.urls)
            Task {
                let deleted = (try? await delete(urls, browser)) != nil
                self.finish(removals, deleted: deleted)
            }
        }
    }

    private func finish(_ removals: [PaletteRemoval], deleted: Bool) {
        model.finishDeleting(removals, deleted: deleted)
        if deleted {
            let gone = Set(removals.map(\.origin)).filter(model.isGone)
            gone.forEach { FaviconCache.shared.forget($0.host) }
        } else {
            failure = removals.count == 1
                ? "Couldn’t remove “\(removals[0].name)”. Try again."
                : "Couldn’t remove \(removals.count) items. Try again."
            // A timeout can lose a successful reply. Chrome can also remove
            // just some of a site's URLs. Show only what is still there.
            if removals.first?.browser == model.source {
                refresh()
            } else {
                onChange?()
            }
        }
    }

    /// The app is quitting, and no task outlives it.
    func appWillQuit() {
        for (browser, removals) in Dictionary(grouping: model.beginDeleting(), by: \.browser) {
            try? RelayClient.blockingDeleteHistory(removals.flatMap(\.urls), from: browser)
        }
    }
}
