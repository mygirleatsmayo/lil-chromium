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
    private let fetch: @Sendable () async throws -> RelayClient.HistoryWindow
    private let delete: @Sendable ([String], String) async throws -> Void
    private var undoTimer: Task<Void, Never>?

    init(model: PaletteModel,
         fetch: @escaping @Sendable () async throws -> RelayClient.HistoryWindow = { try await RelayClient.historyWindow() },
         delete: @escaping @Sendable ([String], String) async throws -> Void = { try await RelayClient.deleteHistory($0, from: $1) }) {
        self.model = model
        self.fetch = fetch
        self.delete = delete
    }

    // MARK: - Snapshots

    /// Read the history window off the main actor: the relay read waits until
    /// the reply lands, and parsing every URL in the window is the expensive
    /// part (done once here, not per keystroke). `patience` is how long to keep
    /// asking a browser that is still starting.
    func refresh(patience: Duration = .zero) {
        let ticket = model.beginRefresh()
        let fetch = fetch
        let deadline = ContinuousClock.now + patience
        Task { @concurrent [weak self] in
            while await self?.model.isNewest(ticket) == true {
                if let window = try? await fetch() {
                    let index = Ranking.buildIndex(items: window.items)
                    await self?.install(index, from: ticket, browser: window.browser)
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

    private func install(_ index: Ranking.HistoryIndex, from ticket: PaletteModel.RefreshTicket, browser: String) {
        if model.install(index, from: ticket, browser: browser) { onChange?() }
    }

    /// A failed or timed-out refresh keeps the snapshot the palette has. With
    /// none, say why.
    private func refreshFailed(_ ticket: PaletteModel.RefreshTicket) {
        guard model.isNewest(ticket), model.source == nil else { return }
        let config = LilConfig.load()
        let name = ContextPayload.displayName(forSlug: config.primaryBrowser, in: config)
        let isRunning = BrowserTable.bundleId(forSlug: config.primaryBrowser)
            .map { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).isEmpty } ?? false
        model.outage = isRunning ? .disconnected(name: name) : .browserClosed(name: name)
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
            onChange?()
        }
    }

    /// The app is quitting, and no task outlives it.
    func appWillQuit() {
        for (browser, removals) in Dictionary(grouping: model.beginDeleting(), by: \.browser) {
            try? RelayClient.blockingDeleteHistory(removals.flatMap(\.urls), from: browser)
        }
    }
}
