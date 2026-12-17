import AppKit
import LilShared

/// A single selectable row in the palette.
struct PaletteRow: Equatable {
    enum Kind {
        case history     // a page or origin match (favicon)
        case openURL     // "Open <url>" — input parses as a URL (globe/arrow)
        case search      // "Search {engine} for '<query>'" (magnifier)
        case settings    // native Settings window (gear)
    }

    let kind: Kind
    let title: String        // primary line
    let subtitle: String     // secondary line: dimmed domain / shortened URL
    let actionURL: String    // final URL to open on Enter
    let host: String?        // host for favicon lookup (nil for search/openURL)

    /// A history row's origin: its host plus any non-default port
    /// (`localhost:3000`). Inline completion completes the field to it.
    /// Only history rows carry it.
    let origin: Ranking.Origin?

    /// Whether a history row stands for its whole origin rather than one page.
    var isSite = false
}

/// The line the palette shows in place of history rows, when it has none. Each
/// names one reason and offers at most one action.
enum PaletteStatus: Equatable {
    /// The first snapshot is on its way.
    case loading
    /// There is no snapshot, and the browser that would give one isn't running.
    case browserClosed(name: String)
    /// There is no snapshot, and the browser runs without the extension.
    case disconnected(name: String)
    /// The snapshot is empty.
    case noHistory(windowDays: Int)
    case noMatch

    var text: String {
        switch self {
        case .loading: "Loading history…"
        case .browserClosed(let name): "\(name) isn’t open, so there’s no history to show."
        case .disconnected(let name): "\(name)’s Lil Chromium extension isn’t connected."
        case .noHistory(windowDays: 0): "No history yet"
        case .noHistory(windowDays: 1): "No history from the last day"
        case .noHistory(let days): "No history from the last \(days) days"
        case .noMatch: "No matches in history"
        }
    }

    /// Why no browser answers, once none has: the Primary browser is closed, or
    /// it runs without the extension.
    static func primaryOutage(config: LilConfig = .load()) -> PaletteStatus {
        let name = ContextPayload.displayName(forSlug: config.primaryBrowser, in: config)
        let isRunning = BrowserTable.bundleId(forSlug: config.primaryBrowser)
            .map { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).isEmpty } ?? false
        return isRunning ? .disconnected(name: name) : .browserClosed(name: name)
    }

    var actionTitle: String? {
        switch self {
        case .browserClosed(let name): "Open \(name)"
        case .disconnected: "Try Again"
        case .loading, .noHistory, .noMatch: nil
        }
    }
}

/// The fully resolved action produced by pressing Return in the palette.
struct PaletteAction: Equatable {
    enum Kind {
        case open
        case search
        case settings
    }

    let kind: Kind
    let url: String
    let incognito: Bool
    let hint: PaletteHint
}

/// One query's rows and inline type-ahead origin, from a single ranking pass.
struct PaletteResults {
    let rows: [PaletteRow]
    let autocompleteOrigin: Ranking.Origin?
}

/// What the palette field holds (issue #38): the text the user typed and, while
/// inline type-ahead shows one, the history row it completes to. On the top
/// row the field displays `text` with `completionRange` selected; on another
/// row, that row's preview (`display(previewing:)`). The completion is the
/// default action, so the field, the selected row, and Return never disagree.
struct PaletteInput {
    /// Text the user entered; excludes the auto-appended remainder.
    fileprivate(set) var typed = ""
    /// The origin row the field is completed to, if any.
    fileprivate(set) var completion: PaletteRow?

    /// The full field text: typed text plus the completed origin's remainder,
    /// with the user's casing kept for the typed prefix.
    var text: String {
        guard let origin = completion?.origin?.text else { return typed }
        return typed + origin.dropFirst(typed.count)
    }

    /// The selected remainder in UTF-16 units (NSRange), nil with no completion.
    var completionRange: NSRange? {
        guard completion != nil else { return nil }
        let base = (typed as NSString).length
        return NSRange(location: base, length: (text as NSString).length - base)
    }

    /// The user changed the field text (typing, deleting, pasting): it is the
    /// query now, with no completion until its ranking lands
    /// (`PaletteModel.completing`). Returns whether that ranking may offer
    /// one, as Chrome decides: the edit extends the typed text (never a
    /// deletion), leaves the caret at the end (`selection` starts there), and
    /// is not a paste. Chrome: `OmniboxViewViews::UpdatePopup`,
    /// `OmniboxEditModel::StartAutocomplete`. Only edits offer a completion,
    /// so a paste blocks it until the next edit, as Chrome's paste state does
    /// (`OmniboxEditModel::OnAfterPossibleChange`).
    mutating func edit(to newText: String, selection: NSRange, pasted: Bool) -> Bool {
        let offers = !pasted
            && selection.location == (newText as NSString).length
            && newText.count > typed.count
            && newText.lowercased().hasPrefix(typed.lowercased())
        typed = newText
        completion = nil
        return offers
    }

    /// The field's selection moved. If the field still shows the completed
    /// text but the remainder is no longer exactly selected (→, ⌘→, End, a
    /// click), the user accepted it: the full text becomes the typed query.
    /// Returns whether the query changed. A selection change that arrives
    /// with different text belongs to an edit and is left to `edit`.
    mutating func selectionDidChange(to range: NSRange, in fieldText: String) -> Bool {
        guard let completionRange, fieldText == text, range != completionRange else {
            return false
        }
        acceptCompletion()
        return true
    }

    /// What the field shows while `row` is selected, nil for the top row.
    /// The top row shows `text` with the completion's remainder selected.
    /// Any other row previews, caret at the end: a history row's URL as
    /// Chrome's field shows it (`URLIntent.fieldText`), an Open row's URL
    /// with no scheme the user didn't type, or the typed text (Search,
    /// Settings). A preview never changes the query; editing it does, through
    /// `edit`.
    /// Browser precedent (r04 §2): Chrome and Firefox show the arrow-selected
    /// result in the field; Firefox restores the autofill on reselecting the
    /// top row.
    func display(previewing row: PaletteRow?) -> (text: String, selection: NSRange) {
        func caretAtEnd(of text: String) -> NSRange {
            NSRange(location: (text as NSString).length, length: 0)
        }
        guard let row else { return (text, completionRange ?? caretAtEnd(of: text)) }
        let shown = switch row.kind {
        case .history: URLIntent.fieldText(forHistoryURL: row.actionURL, typed: typed)
        case .openURL: URLIntent.fieldText(forOpenURL: row.actionURL, typed: typed)
        case .search, .settings: typed
        }
        return (shown, caretAtEnd(of: shown))
    }

    /// A key command reached the field, which shows `fieldText`, before its
    /// editor runs it. End accepts a displayed completion here because its
    /// command only scrolls; → and ⌘→ move the caret and accept through
    /// `selectionDidChange`. A field previewing another row has no completion
    /// to accept. Returns whether the query changed (the caller then consumes
    /// the command).
    /// verified: StandardKeyBinding.dict plus a live field editor — → sends
    /// moveRight: and ⌘→ moveToRightEndOfLine:, each then posting the caret at
    /// the end; End sends scrollToEndOfDocument: and leaves the selection.
    mutating func handle(_ command: Selector, in fieldText: String) -> Bool {
        guard command == #selector(NSResponder.scrollToEndOfDocument(_:)),
              completion != nil, fieldText == text else {
            return false
        }
        acceptCompletion()
        return true
    }

    private mutating func acceptCompletion() {
        typed = text
        completion = nil
    }
}

/// The only modifier keys that participate in a palette Return chord.
/// AppKit lock state and key-origin metadata never cross this boundary.
struct PaletteReturnChord: OptionSet, Equatable, Sendable {
    let rawValue: UInt8

    static let shift = Self(rawValue: 1 << 0)
    static let command = Self(rawValue: 1 << 1)
    static let option = Self(rawValue: 1 << 2)
    static let control = Self(rawValue: 1 << 3)
    static let plain: Self = []
}

/// Owns the in-memory history snapshot (as a prebuilt `Ranking.HistoryIndex`)
/// and turns a query string into ordered rows.
///
/// Each open refreshes the snapshot. Ranking a keystroke still scans the
/// whole window, so the controller runs it off the main thread on a `copy()`.
final class PaletteModel {

    // A page might have been deleted in the browser while the palette was
    // closed. Never flash the previous rows or complete to one during a read.
    private(set) var snapshot: Ranking.HistoryIndex = .empty
    private var refreshing = false
    var index: Ranking.HistoryIndex { refreshing ? .empty : snapshot }

    /// The browser the snapshot came from; nil until one lands.
    private(set) var source: String?
    /// Why there is no snapshot, once a refresh failed. Never shown over a
    /// snapshot, however old.
    var outage: PaletteStatus?
    /// `history.windowDays`, for the empty-history line.
    var windowDays = HistoryConfig.defaults.windowDays

    private var removals = PaletteRemovals()
    private var removed = Ranking.Removed()

    /// Row budget and word matching (issue #43). Cached per palette open like
    /// `searchEngine`. `maxResults` counts every row and arrives clamped.
    var config: PaletteConfig = .defaults
    private var maxRows: Int { config.maxResults }

    /// The search engine used to build the "Search {name} for …" row and its
    /// action URL. Cached per palette open (set by the controller in show()) so
    /// per-keystroke row building doesn't re-read config.json. Defaults to
    /// Startpage.
    var searchEngine: SearchEngineConfig = .defaults

    /// An independent copy of the snapshot and engine, so a keystroke can be
    /// ranked off the main thread while the original keeps changing (issue #41).
    /// `sending`: the copy shares no state, so it can move to another task.
    func copy() -> sending PaletteModel {
        let copy = PaletteModel()
        copy.snapshot = index
        copy.searchEngine = searchEngine
        copy.config = config
        copy.removed = removed
        return copy
    }

    // MARK: - Out-of-date results (issue #41)

    /// A history refresh in flight. Only the newest may install its snapshot.
    struct RefreshTicket: Equatable { fileprivate let number: Int }
    /// A keystroke ranking in flight. Only the newest may render.
    struct RankingTicket: Equatable { fileprivate let number: Int }

    private var newestRefresh = 0
    private var newestRanking = 0

    func beginRefresh() -> RefreshTicket {
        refreshing = true
        newestRefresh += 1
        return RefreshTicket(number: newestRefresh)
    }

    /// Install `index` unless a newer refresh began after `ticket`'s, so an
    /// older refresh that lands last never replaces a newer snapshot.
    @discardableResult
    func install(_ index: Ranking.HistoryIndex, from ticket: RefreshTicket, browser: String = "") -> Bool {
        guard ticket.number == newestRefresh else { return false }
        refreshing = false
        snapshot = index
        source = browser
        outage = nil
        removals.snapshotInstalled(refresh: ticket.number)
        updateRemoved()
        return true
    }

    func refreshFailed() {
        refreshing = false
        if source == nil { outage = .primaryOutage() }
    }

    /// Whether `ticket`'s refresh is still the newest.
    func isNewest(_ ticket: RefreshTicket) -> Bool { ticket.number == newestRefresh }

    /// Begin a ranking; every earlier ranking is now out of date.
    func beginRanking() -> RankingTicket {
        newestRanking += 1
        return RankingTicket(number: newestRanking)
    }

    /// Put every ranking in flight out of date (close, or Return settling).
    func outdateRankings() {
        newestRanking += 1
    }

    /// The results to render for a ranking that landed, or nil when a newer
    /// ranking began or rankings were outdated since `ticket` was taken.
    func land(_ results: PaletteResults, from ticket: RankingTicket) -> PaletteResults? {
        ticket.number == newestRanking ? results : nil
    }

    // MARK: - Remove from History (issue #57)

    /// What removing `row` takes out, or nil for a row that isn't history.
    func removal(of row: PaletteRow) -> PaletteRemoval? {
        guard row.kind == .history, let source,
              let deletion = index.removal(for: row.actionURL, isOrigin: row.isSite, without: removed) else { return nil }
        return PaletteRemoval(row: row, origin: deletion.origin, isSite: row.isSite,
                              pages: deletion.pages, urls: deletion.urls, browser: source)
    }

    /// The removal Undo takes back now.
    var undoableRemoval: PaletteRemoval? { removals.undoable }

    /// Hide everything `removal` covers. Nothing is deleted yet.
    func remove(_ removal: PaletteRemoval) {
        removals.add(removal)
        updateRemoved()
    }

    func undoRemoval() -> PaletteRemoval? {
        defer { updateRemoved() }
        return removals.undo()
    }

    /// The removals to delete now; they can't be undone any more.
    func beginDeleting() -> [PaletteRemoval] { removals.beginDeleting() }

    /// Their delete ended. A failed one brings the rows back.
    func finishDeleting(_ deleting: [PaletteRemoval], deleted: Bool) {
        removals.finishDeleting(deleting, deleted: deleted, newestRefresh: newestRefresh)
        updateRemoved()
    }

    /// Whether `origin` has no page left, so nothing of it should stay behind.
    func isGone(_ origin: Ranking.Origin) -> Bool { removed.origins.contains(origin) }

    private func updateRemoved() {
        removed = Ranking.Removed(pages: removals.pages, from: removals.origins, in: snapshot)
    }

    /// Resolve Return at the native palette boundary. Unsupported modifier
    /// combinations return nil so extra keys cannot fall through to an action.
    func action(
        for query: String,
        selectedRow: PaletteRow?,
        chord: PaletteReturnChord
    ) -> PaletteAction? {
        if chord == [.shift] || chord == [.command, .shift] {
            let incognito = chord == [.command, .shift]
            return searchAction(
                for: query.trimmingWhitespace(),
                incognito: incognito,
                keys: .return(chord)
            )
        }
        let incognito: Bool
        switch chord {
        case .plain:
            incognito = false
        case [.command]:
            incognito = true
        default:
            return nil
        }
        guard let selectedRow else { return nil }

        if selectedRow.kind == .settings {
            return PaletteAction(
                kind: .settings,
                url: selectedRow.actionURL,
                incognito: false,
                hint: PaletteHint(title: "Open Settings", keys: .return(.plain))
            )
        }

        let searches = selectedRow.kind == .search
        return PaletteAction(
            kind: searches ? .search : .open,
            url: selectedRow.actionURL,
            incognito: incognito,
            hint: PaletteHint(title: Self.returnTitle(searches: searches, incognito: incognito), keys: .return(chord))
        )
    }

    private static func returnTitle(searches: Bool, incognito: Bool) -> String {
        switch (searches, incognito) {
        case (true, false): "Search"
        case (true, true): "Search in Incognito Lil"
        case (false, false): "Open in Lil"
        case (false, true): "Open in Incognito Lil"
        }
    }

    /// What Return does right now: the selected row's action, never the
    /// hovered one's. The controller's Return handler and the selected row's
    /// hint both resolve through here, so they cannot disagree.
    func returnAction(
        for query: String,
        rows: [PaletteRow],
        selection: PaletteSelection,
        chord: PaletteReturnChord
    ) -> PaletteAction? {
        guard rows.indices.contains(selection.selected) else { return nil }
        return action(for: query, selectedRow: rows[selection.selected], chord: chord)
    }

    /// Resolve Tab: search for the typed text whatever row is selected (the
    /// Raycast Tab-to-Quick-AI pattern). Same action as ⇧Return. The hint sits
    /// at the end of the input row; nil (no action, no hint) for an empty
    /// query.
    func tabAction(for query: String) -> PaletteAction? {
        let trimmed = query.trimmingWhitespace()
        guard !trimmed.isEmpty else { return nil }
        return searchAction(for: trimmed, incognito: false, keys: .tab)
    }

    /// The forced-search action shared by ⇧Return, ⇧⌘Return, and Tab:
    /// search the configured engine for `query` (already trimmed).
    private func searchAction(for query: String, incognito: Bool, keys: PaletteKeys) -> PaletteAction {
        PaletteAction(
            kind: .search,
            url: searchRow(query).actionURL,
            incognito: incognito,
            hint: PaletteHint(title: Self.returnTitle(searches: true, incognito: incognito), keys: keys)
        )
    }

    /// The rows to display for `query` (see `results(for:)`).
    func rows(for query: String) -> [PaletteRow] {
        results(for: query).rows
    }

    /// The ranking of `input.typed` landed: complete the field to its
    /// type-ahead origin when the typed text strictly prefixes that origin. The
    /// completion is worked out afresh, so after a history refresh one the
    /// new history doesn't offer is dropped, as Chrome re-applies the default
    /// match's completion whenever results change
    /// (`OmniboxEditModel::OnCurrentMatchChanged`).
    func completing(_ input: PaletteInput, with results: PaletteResults) -> PaletteInput {
        var next = input
        next.completion = nil
        guard !input.typed.isEmpty, let origin = results.autocompleteOrigin,
              origin.text.lowercased().hasPrefix(input.typed.lowercased()),
              origin.text.count > input.typed.count else { return next }
        next.completion = originRow(for: origin)
        return next
    }

    /// Rows for the field state, ranked now (see `rows(for:typedRows:)`).
    func rows(for input: PaletteInput) -> [PaletteRow] {
        rows(for: input, typedRows: rows(for: input.typed))
    }

    /// Rows for the field state, given `typedRows` ranked for `input.typed`.
    /// A displayed completion leads; below it sit the typed text's own rows,
    /// minus the history row for the same page. Open and Search rows
    /// always stay.
    func rows(for input: PaletteInput, typedRows: [PaletteRow]) -> [PaletteRow] {
        guard let top = input.completion else { return typedRows }
        let rest = typedRows.filter {
            $0.kind != .history || !Ranking.isSamePage($0.actionURL, top.actionURL)
        }
        // Over budget, the weakest history goes: Search may be the last row.
        var rows = [top] + rest
        while rows.count > maxRows, let weakest = rows.lastIndex(where: { $0.kind == .history }) {
            rows.remove(at: weakest)
        }
        return rows
    }

    /// The line to show under `rows` for `query`, when no history is among
    /// them. Text that names a page or Settings has its answer, so a missing
    /// match says nothing there.
    func status(for query: String, rows: [PaletteRow]) -> PaletteStatus? {
        let isOpening = query.trimmingWhitespace().isEmpty
        if rows.contains(where: { $0.kind == .history }) || (isOpening && config.opening == .empty) { return nil }
        if refreshing { return .loading }
        if source == nil { return outage ?? .loading }
        if isOpening { return .noHistory(windowDays: windowDays) }
        return rows.first?.kind == .search ? .noMatch : nil
    }

    /// Compute the rows to display for `query`: Settings if the text names it;
    /// "Open <url>" if it is URL-like or names an origin in history; "Search
    /// {engine} for '<query>'"; then the history that matches, in the model's
    /// order (`Ranking`). Empty query: the first `maxRows` origins in the
    /// order `palette.opening` names.
    ///
    /// By default history never leads Search here. It does only as the field's
    /// inline completion (`rows(for:typedRows:)`), as in Chromium and Firefox.
    /// With `palette.searchRow` `"last"` plain text opens its best match, so
    /// Search moves below history; it stays directly after an Open row, where
    /// Return already goes to the URL.
    ///
    /// The autocomplete origin is the most frecent one that starts with the
    /// typed text, as Firefox's origin autofill picks it (`originQuery`,
    /// `UrlbarProviderAutofill.sys.mjs`). Text that names an origin in history
    /// is its own, so it never completes to a longer one, as Chrome makes an
    /// exact visited match the default (`HistoryURLProvider::DoAutocomplete`).
    func results(for query: String) -> PaletteResults {
        let trimmed = query.trimmingWhitespace()

        if trimmed.isEmpty {
            let origins = index.origins(orderedBy: config.opening)
            return PaletteResults(
                rows: origins.lazy.filter { !self.removed.contains($0) }.prefix(maxRows).map(historyRow),
                autocompleteOrigin: nil
            )
        }

        var rows: [PaletteRow] = []
        let namedOrigin = origin(named: trimmed)

        if SettingsAction.matchesQuery(trimmed) {
            rows.append(settingsRow())
        }
        let openURL = namedOrigin?.url ?? URLIntent.intent(of: trimmed).url
        if let openURL {
            // Position 1 is the explicit "Open <url>" row (per contract).
            rows.append(PaletteRow(
                kind: .openURL,
                title: "Open \(trimmed)",
                subtitle: openURL,
                actionURL: openURL,
                host: Ranking.URLParts(openURL)?.origin.host,
                origin: nil
            ))
        }
        let history = Ranking.rank(query: trimmed, index: index, limit: maxRows - rows.count - 1,
                                   wordMatch: config.wordMatch, without: removed).map(historyRow)
        let searchFirst = config.searchRow == .first || openURL != nil
        rows += searchFirst ? [searchRow(trimmed)] + history : history + [searchRow(trimmed)]

        let typed = trimmed.lowercased()
        return PaletteResults(
            rows: rows,
            autocompleteOrigin: (namedOrigin ?? index.firstOrigin(without: removed) { $0.text.hasPrefix(typed) })?.origin
        )
    }

    /// The origin `text` names as its completion shows it (`localhost:3000`).
    /// Its URL opens, so Return opens the same URL whether the text was typed
    /// or accepted (issue #54). Read alone, the text would lose history's
    /// scheme (URL-intent rule 8's `https`, `localhost`'s `http`) or search
    /// (`[::1]:3000`). Chrome's history provider resolves typed text
    /// against visited URLs the same way (`HistoryURLProvider::VisitClassifier`).
    private func origin(named text: String) -> Ranking.Entry? {
        let text = text.lowercased()
        return index.firstOrigin(without: removed) { $0.text == text }
    }

    // MARK: - Row builders

    private func historyRow(_ r: Ranking.Entry) -> PaletteRow {
        PaletteRow(
            kind: .history,
            title: r.title,
            subtitle: displaySubtitle(for: r),
            actionURL: r.url,
            host: r.origin.host,
            origin: r.origin,
            isSite: r.isOrigin
        )
    }

    /// The origin row for `origin`, as ranking would show it.
    private func originRow(for origin: Ranking.Origin) -> PaletteRow? {
        index.firstOrigin(without: removed) { $0 == origin }.map(historyRow)
    }

    private func settingsRow() -> PaletteRow {
        PaletteRow(
            kind: .settings,
            title: "Settings",
            subtitle: LilChannel.current.displayName,
            actionURL: SettingsAction.urlString,
            host: nil,
            origin: nil
        )
    }

    private func searchRow(_ query: String) -> PaletteRow {
        // Build from the configured search engine (template with %s). Subtitle
        // shows the engine's host for a compact hint.
        let actionURL = searchEngine.searchURL(for: query)
        let subtitle = URLIntent.hostForDisplay(actionURL) ?? searchEngine.name.lowercased()
        return PaletteRow(
            kind: .search,
            title: "Search \(searchEngine.name) for “\(query)”",
            subtitle: subtitle,
            actionURL: actionURL,
            host: nil,
            origin: nil
        )
    }

    /// Dimmed origin for origin rows; shortened origin + path for pages.
    private func displaySubtitle(for r: Ranking.Entry) -> String {
        if r.isOrigin { return r.origin.text }
        if let parts = Ranking.URLParts(r.url) {
            if parts.path.isEmpty || parts.path == "/" { return parts.origin.text }
            return parts.origin.text + parts.path
        }
        return r.url
    }
}
