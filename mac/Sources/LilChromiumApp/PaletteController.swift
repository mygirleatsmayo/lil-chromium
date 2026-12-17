import AppKit
import LilShared

/// Drives the Spotlight-style palette: the field, the rows, the selection, and
/// what each key does. One long-lived instance, whose panel is shown and hidden
/// on demand. `PaletteContentView` draws it, `PaletteHistory` feeds it, and
/// `PaletteActions` is its ⌘K panel.
///
/// Entry points `show()` / `toggle()` are called by AppDelegate — keep them.
@MainActor
final class PaletteController: NSObject, NSTextFieldDelegate {

    private let model: PaletteModel
    private let history: PaletteHistory
    private let actions = PaletteActions()
    private let content = PaletteContentView()
    private lazy var panel = PalettePanel(content: content, cornerRadius: PaletteGlass.cornerRadius)
    private var field: PaletteSearchField { content.field }

    /// Whether the palette is up. The panel itself stays visible for as long as
    /// it takes to fade out.
    private(set) var isOpen = false

    private var rows: [PaletteRow] = []
    private var selection = PaletteSelection()
    private var currentReturnChord: PaletteReturnChord = .plain
    private var browsers = PaletteBrowsers.none

    /// Typed text plus any displayed inline completion. Rows and Return derive
    /// from this, never from the raw field text.
    private var input = PaletteInput()
    /// True while the controller itself writes the field (a completion or a
    /// row preview), so the selection changes it causes are not read as the
    /// user accepting a completion.
    /// verified: setting `stringValue` on an editing field posts
    /// didChangeSelection with the caret at the end — an apparent acceptance.
    private var isWritingField = false

    /// Typed queries rank off the main actor, so a keystroke never waits for
    /// one however long the history window is (issue #41). Each edit cancels
    /// the ranking in flight and takes a new model ranking ticket, so a result
    /// that lands after a newer edit is dropped.
    private var pendingRank: Task<Void, Never>?

    /// The panel's top left corner, set as it opens. Rows change the height
    /// below it.
    private var topLeft = NSPoint.zero

    /// What just happened ("URL copied"), for as long as it shows.
    private var note: (text: String, accessBrowser: String?, timer: Task<Void, Never>)?
    private var privateOpen: Task<Void, Never>?

    /// What VoiceOver last heard, so results that leave the selected row as it
    /// was say nothing.
    private var announced: String?

    init(model: PaletteModel = PaletteModel(), history: PaletteHistory? = nil) {
        self.model = model
        self.history = history ?? PaletteHistory(model: model)
        super.init()
        self.history.onChange = { [weak self] in self?.historyChanged() }
        content.field.delegate = self
        content.onSettings = { [weak self] in self?.requestSettings() }
        content.onClose = { [weak self] in self?.close() }
        content.list.onPointerChange = { [weak self] in self?.syncHoverToPointer() }
        content.tabHint.onPress = { [weak self] in self?.searchFromTab() }
        content.status.action.onPress = { [weak self] in self?.resolveStatus() }
        content.footer.returnHint.onPress = { [weak self] in self?.activateSelection(chord: self?.currentReturnChord ?? .plain) }
        content.footer.actionsHint.onPress = { [weak self] in self?.openActions() }
        content.footer.accessHint.onPress = { [weak self] in self?.allowAccess() }
        content.footer.undoHint.onPress = { [weak self] in self?.undoRemoval() }
        // The modifiers may have changed while the other panel had them.
        actions.onClose = { [weak self] in self?.modifierFlagsDidChange(NSEvent.modifierFlags) }

        let center = NotificationCenter.default
        // NSTextFieldDelegate has no selection callback; the field editor posts
        // this one. Filtered to our field editor in the handler.
        center.addObserver(self, selector: #selector(fieldSelectionDidChange(_:)),
                           name: NSTextView.didChangeSelectionNotification, object: nil)
        center.addObserver(self, selector: #selector(appWillTerminate),
                           name: NSApplication.willTerminateNotification, object: nil)
    }

    @objc private func appWillTerminate() { history.appWillQuit() }

    // MARK: - Public entry points (called by AppDelegate)

    /// Toggle the palette. Called from the palette shortcut and the menu item.
    func toggle() {
        if isOpen { close() } else { show() }
    }

    /// Show (or re-focus) the palette on the display the user works on.
    func show() {
        connectPanel()
        actions.close(returningTo: nil)
        // Read config fresh at each show() (always current), cached until the
        // next so no keystroke reads the file.
        let cfg = LilConfig.load()
        model.searchEngine = cfg.searchEngine
        model.config = cfg.palette
        model.windowDays = cfg.history.windowDays
        browsers = PaletteBrowsers(cfg)
        if let screen = PalettePlacement.activeScreen {
            topLeft = PalettePlacement.topLeft(anchor: cfg.paletteAnchor, width: PaletteContentView.width, on: screen)
        }

        isOpen = true
        announced = nil
        input = PaletteInput()
        field.stringValue = ""
        content.tabHint.show(nil)
        currentReturnChord = .plain

        // The field is ready while the browser checks the snapshot.
        cancelPendingRank()
        history.refresh()
        render(model.rows(for: ""), resetSelection: true)

        panel.appear()
        history.watchForReturn(to: panel)
        panel.makeFirstResponder(field)
        // Hover reflects only where the pointer is now, never a past session.
        syncHoverToPointer()
    }

    /// Close the palette. The ONLY paths that call this: Esc, the shortcut again, the X
    /// button, opening a result, and showing Settings. No resignKey /
    /// deactivation path exists.
    func close() {
        guard isOpen else { return }
        isOpen = false
        privateOpen?.cancel()
        privateOpen = nil
        cancelPendingRank()
        endNote()
        actions.close(returningTo: nil)
        panel.disappear()
        history.paletteClosed()
    }

    /// The shared Settings launch path: dismiss the palette first so the
    /// surfaces never compete for focus, then present the singleton window.
    func requestSettings() {
        close()
        SettingsWindowController.show()
    }

    private func connectPanel() {
        guard panel.onKeys == nil else { return }
        panel.onKeys = { [weak self] in self?.handle($0) ?? false }
        panel.onCancel = { [weak self] in self?.close() }
        panel.onModifierFlags = { [weak self] in self?.modifierFlagsDidChange($0) }
        panel.onPressMoved = { [weak self] in self?.syncHoverToPointer() }
        // A click beside the open ⌘K panel only closes it, as with a menu.
        panel.onPress = { [weak self] in
            guard let self, self.actions.isOpen else { return false }
            self.actions.close(returningTo: self.panel)
            return true
        }
    }

    // MARK: - Data flow

    /// Render the typed text's rows again after the history under them changed.
    private func historyChanged() {
        guard isOpen else { return }
        reload()
        // The undo strip and a failure don't wait for the ranking.
        refreshFooter()
    }

    /// Recompute rows for the typed text off the main actor, then render them
    /// if no newer edit arrived meanwhile. `autocomplete` also offers inline
    /// type-ahead for the top hit once the rows land.
    private func reload(autocomplete: Bool = false) {
        pendingRank?.cancel()
        let ticket = model.beginRanking()
        let worker = model.copy()
        let query = input.typed
        // Nonisolated, so `worker` moves into the task rather than staying
        // shared with the main actor.
        pendingRank = Task { @concurrent [weak self] in
            // A newer edit may have cancelled this ranking before it began.
            guard !Task.isCancelled else { return }
            let ranked = worker.results(for: query)
            await self?.land(ranked, from: ticket, rankedFor: query, offeringCompletion: autocomplete)
        }
    }

    /// Render a ranking that landed, unless a newer edit outdated it.
    private func land(_ ranked: PaletteResults, from ticket: PaletteModel.RankingTicket,
                      rankedFor query: String, offeringCompletion autocomplete: Bool) {
        guard let results = model.land(ranked, from: ticket) else { return }
        pendingRank = nil
        renderResults(results, offeringCompletion: autocomplete && fieldStillShows(query))
    }

    /// Drop the queued or in-flight ranking; its result will not render.
    private func cancelPendingRank() {
        pendingRank?.cancel()
        pendingRank = nil
        model.outdateRankings()
    }

    /// A completion applies only to the field state it was ranked for: the
    /// same text, caret at its end, nothing selected. Any edit, caret move or
    /// selection change since drops it (issue #41).
    static func completionApplies(rankedFor query: String, text: String, selection: NSRange) -> Bool {
        text == query && selection == NSRange(location: (query as NSString).length, length: 0)
    }

    /// Whether the field is still in the state `query` was ranked for.
    private func fieldStillShows(_ query: String) -> Bool {
        guard let editor = field.fieldText else { return false }
        return Self.completionApplies(rankedFor: query, text: field.stringValue, selection: editor.selectedRange)
    }

    /// Render `results`, ranked for the typed text. Rows depend on the text
    /// alone. A displayed completion is worked out again from them, so after
    /// a history refresh one the new history doesn't offer is dropped;
    /// `offeringCompletion` lets them add one.
    /// The selection follows `row`, the selected one unless the caller names
    /// another.
    private func renderResults(_ results: PaletteResults, offeringCompletion: Bool, selecting row: PaletteRow? = nil) {
        if offeringCompletion || input.completion != nil { input = model.completing(input, with: results) }
        render(model.rows(for: input, typedRows: results.rows), selecting: row ?? movedRow)
        showSelection()
        announceSelection(urgently: false)
    }

    /// The row the user arrowed or clicked to. The top row is only where the
    /// selection starts, so there a better match may take its place.
    private var movedRow: PaletteRow? { selection.selected == 0 ? nil : selectedRow }

    /// Keyboard selection and Return act on the rows for what is typed now:
    /// if they are still being ranked, rank them here instead of acting on the
    /// previous query's rows. Clicks and hover act on the rows on screen.
    private func settleRows() {
        if pendingRank != nil { rankNow() }
    }

    /// Rank the typed text here and now (~1 ms), for a change the user made to
    /// the rows themselves.
    private func rankNow(selecting row: PaletteRow? = nil) {
        cancelPendingRank()
        renderResults(model.results(for: input.typed), offeringCompletion: false, selecting: row)
    }

    /// Show `rows`. A fresh open sends the selection back to the top;
    /// otherwise it stays with `row`, or where it was.
    private func render(_ rows: [PaletteRow], resetSelection: Bool = false, selecting row: PaletteRow? = nil) {
        self.rows = rows
        selection.rowsChanged(count: rows.count, resetSelection: resetSelection, movedTo: row.flatMap { row in
            rows.firstIndex { $0.kind == row.kind && $0.actionURL == row.actionURL }
        })
        content.show(rows, status: model.status(for: input.typed, rows: rows))
        for view in content.list.rows where view.onPress == nil {
            view.onPress = { [weak self] in self?.clickRow($0) }
            view.onSecondaryPress = { [weak self] in self?.openActions(forRow: $0) }
        }
        refreshHighlights()
        refreshFooter()
    }

    /// Give the panel the height its content needs. The top edge stays.
    private func fitPanel() {
        let height = content.height
        let frame = NSRect(x: topLeft.x, y: topLeft.y - height, width: PaletteContentView.width, height: height)
        if panel.frame != frame {
            panel.setFrame(frame, display: true)
            actions.paletteMoved()
        }
        // Rows (and the panel) moved under a possibly parked pointer, which
        // fires no tracking event; hit-test it directly.
        syncHoverToPointer()
    }

    private func clickRow(_ index: Int) {
        guard select(index) else { return }
        activateSelection()
    }

    /// Select the row on screen at `index`. A stale index selects nothing.
    private func select(_ index: Int) -> Bool {
        guard rows.indices.contains(index) else { return false }
        selection.click(index)
        refreshHighlights()
        refreshFooter()
        return true
    }

    /// Hover follows the row actually under the pointer, read from the window
    /// rather than inferred from enter/exit events, so changed rows, a resized
    /// panel, and a reopened palette all land on the truth. Visual only.
    /// PalettePanel also calls this while a press's tracking loop runs.
    private func syncHoverToPointer() {
        let hovered = isOpen ? content.list.rowIndex(atWindowPoint: panel.mouseLocationOutsideOfEventStream) : nil
        guard hovered != selection.hovered else { return }
        selection.hover(hovered)
        refreshHighlights()
    }

    // MARK: - Selection & activation

    private var selectedRow: PaletteRow? {
        rows.indices.contains(selection.selected) ? rows[selection.selected] : nil
    }

    private func moveSelection(_ direction: PaletteSelection.Direction) {
        selection.move(direction)
        refreshHighlights()
        refreshFooter()
        showSelection()
        announceSelection(urgently: true)
    }

    private func refreshHighlights() {
        content.list.highlight(selection)
        // The field keeps the keyboard, and VoiceOver learns here which row
        // goes with it.
        field.setAccessibilitySharedFocusElements(content.list.rows.filter { $0.isAccessibilitySelected() })
    }

    private func announceSelection(urgently: Bool) {
        let text = selectedRow.map { "\(PaletteRowView.spokenText(for: $0)), \(selection.selected + 1) of \(rows.count)" }
            ?? model.status(for: input.typed, rows: rows)?.text
        guard let text, text != announced else { return }
        announced = text
        panel.announce(text, urgently: urgently)
    }

    /// The footer names exactly what Return would do with the held modifiers,
    /// and says what just happened to the history. With neither, it is gone.
    private func refreshFooter() {
        let undoable = model.undoableRemoval
        let message = note?.text ?? undoable.map { "Removed \($0.name)" } ?? history.failure
        let access = note?.accessBrowser != nil
        content.footer.show(message: message, undo: undoable != nil && note == nil, access: access)
        content.footer.returnHint.show(access ? nil : returnAction(chord: currentReturnChord)?.hint)
        content.footer.actionsHint.isHidden = rows.isEmpty || access
        content.footer.isHidden = rows.isEmpty && message == nil
        fitPanel()
    }

    private func returnAction(chord: PaletteReturnChord) -> PaletteAction? {
        model.returnAction(for: input.typed, rows: rows, selection: selection, chord: chord)
    }

    /// Resolve and open the current Return action. Mouse clicks use the plain
    /// chord; keyboard submission uses the current event's semantic chord.
    private func activateSelection(chord: PaletteReturnChord = .plain) {
        guard let action = returnAction(chord: chord) else { return }
        perform(action)
    }

    private func searchFromTab() {
        if let action = model.tabAction(for: input.typed) { perform(action) }
    }

    private func resolveStatus() {
        if model.status(for: input.typed, rows: rows)?.actionTitle != nil { history.resolveOutage() }
    }

    /// Run a resolved palette action: Settings, or open a lil and close.
    private func perform(_ action: PaletteAction) {
        if action.kind == .settings {
            requestSettings()
            return
        }
        let origin = PalettePlacement.lilOrigin(
            palette: panel.frame,
            visibleFrame: panel.screen?.visibleFrame ?? panel.frame,
            primaryHeight: OpenRouter.primaryScreen?.frame.height ?? panel.frame.maxY
        )
        guard action.incognito else {
            close()
            return OpenRouter.open(action.url, left: origin.left, top: origin.top)
        }
        guard privateOpen == nil else { return }
        privateOpen = Task {
            defer { if !Task.isCancelled { privateOpen = nil } }
            do {
                try await OpenRouter.openIncognito(action.url, left: origin.left, top: origin.top)
                if !Task.isCancelled { close() }
            } catch {
                guard !Task.isCancelled else { return }
                switch error {
                case RelayClient.RelayError.incognitoFailed(let status, let browser):
                    switch status {
                    case .incognitoDisabled, .fileAccessDisabled:
                        let setting = status == .incognitoDisabled ? "Allow in Incognito" : "Allow access to file URLs"
                        show(note: "Turn on “\(setting)” for Lil Chromium.", for: .seconds(7), accessBrowser: browser)
                    case .failed, .disconnected:
                        show(note: "Couldn’t open an incognito lil.", for: .seconds(5))
                    case .opened:
                        break
                    }
                case RelayClient.RelayError.incognitoUnconfirmed:
                    show(note: "Couldn’t confirm an incognito lil opened.", for: .seconds(5))
                default:
                    show(note: incognitoFailure(.primaryOutage()), for: .seconds(5))
                }
            }
        }
    }

    private func allowAccess() {
        guard let browser = note?.accessBrowser else { return }
        Task {
            do { try await RelayClient.openExtensionDetails(in: browser) }
            catch { show(note: "Couldn’t open extension settings.", for: .seconds(5)) }
        }
    }

    private func incognitoFailure(_ outage: PaletteStatus) -> String {
        if case .browserClosed(let name) = outage { "Open \(name) first to use incognito" } else { outage.text }
    }

    /// Return and ⇧Return share the `insertNewline:` selector, so the event's
    /// flags tell them apart. ⌘Return never gets that far (see `PaletteKeys`).
    private func returnChordOnCurrentEvent() -> PaletteReturnChord {
        (NSApp.currentEvent?.modifierFlags).map(PaletteReturnChord.init) ?? currentReturnChord
    }

    /// The footer's hint follows the held modifiers.
    private func modifierFlagsDidChange(_ flags: NSEvent.ModifierFlags) {
        let chord = PaletteReturnChord(flags)
        guard chord != currentReturnChord else { return }
        currentReturnChord = chord
        refreshFooter()
    }

    // MARK: - Commands (⌘K and their own keys)

    private func commands(for row: PaletteRow) -> [[PaletteCommand]] {
        model.commands(for: row, query: input.typed, browsers: browsers)
    }

    /// The palette's command keys. Every one is used up here, even where the
    /// selected row has no such command, except where it belongs to the text.
    private func handle(_ keys: PaletteKeys) -> Bool {
        switch keys {
        case .actions:
            openActions()
        case .allowAccess where note?.accessBrowser != nil:
            allowAccess()
        case .undo:
            guard model.undoableRemoval != nil else { return false }
            undoRemoval()
        case .copyURL where hasTextSelection:
            return false
        case .copyURL, .openInPrimary, .remove:
            settleRows()
            if let row = selectedRow, let command = commands(for: row).joined().first(where: { $0.keys == keys }) {
                run(command, for: row)
            }
        case .return([.command]), .return([.command, .shift]):
            settleRows()
            activateSelection(chord: PaletteReturnChord(keys.modifiers))
        default:
            return false
        }
        return true
    }

    /// Whether the user selected text in the field. A completion's remainder
    /// is selected too, but not by the user.
    private var hasTextSelection: Bool {
        guard let range = field.fieldText?.selectedRange, range.length > 0 else { return false }
        return range != input.completionRange
    }

    /// Open ⌘K for the selected row, or for the one a right-click selects.
    private func openActions(forRow index: Int? = nil) {
        if let index {
            guard select(index) else { return }
        } else {
            settleRows()
        }
        guard let row = selectedRow else { return }
        actions.open(commands(for: row), over: panel) { [weak self] in self?.run($0, for: row) }
    }

    /// Run a command of `row`, which a refresh may have moved since ⌘K opened.
    private func run(_ command: PaletteCommand, for row: PaletteRow) {
        switch command.action {
        case .perform(let action): perform(action)
        case .openIn(let browser): open(row.actionURL, in: browser)
        case .copyURL: copy(row.actionURL)
        case .remove(let removal): remove(removal)
        case .choose: break     // the ⌘K panel shows it
        }
    }

    /// Open `address` in a normal tab of `browser`. Never a bare
    /// `NSWorkspace.open`, which would come straight back to this app.
    private func open(_ address: String, in browser: PaletteBrowser) {
        close()
        let workspace = NSWorkspace.shared
        guard let url = URL(string: address),
              let app = workspace.urlForApplication(withBundleIdentifier: browser.bundleId) else {
            return OpenRouter.fallbackOpenInBrowser(address)
        }
        workspace.open([url], withApplicationAt: app, configuration: .init()) { _, error in
            guard error != nil else { return }
            DispatchQueue.main.async { OpenRouter.fallbackOpenInBrowser(address) }
        }
    }

    private func copy(_ address: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(address, forType: .string)
        show(note: "URL copied", for: .seconds(2))
    }

    private func show(note text: String, for duration: Duration, accessBrowser: String? = nil) {
        guard isOpen else { return }
        endNote()
        note = (text, accessBrowser, Task { [weak self] in
            try? await Task.sleep(for: duration)
            guard !Task.isCancelled, let self else { return }
            self.endNote()
            self.refreshFooter()
        })
        refreshFooter()
        panel.announce(text)
    }

    private func endNote() {
        note?.timer.cancel()
        note = nil
    }

    // MARK: - Remove from History (issue #57)

    /// The row leaves at once and the selection moves to the one after it.
    private func remove(_ removal: PaletteRemoval) {
        let next = rows.firstIndex(of: removal.row).map { $0 + 1 } ?? rows.count
        history.remove(removal)
        endNote()
        rankNow(selecting: selection.selected > 0 && rows.indices.contains(next) ? rows[next] : nil)
        panel.announce("Removed \(removal.name)")
    }

    private func undoRemoval() {
        guard let removal = history.undo() else { return }
        rankNow(selecting: removal.row)
        panel.announce("Restored \(removal.name)")
    }

    // MARK: - NSTextFieldDelegate

    /// The verified key-handling hook. Returning `true` CONSUMES the command and
    /// suppresses the field editor's default (this is what fixes the v0.1
    /// "Enter select-alls" bug). `cancelOperation` returns false so Esc bubbles
    /// to the panel's cancelOperation → close().
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if input.handle(selector, in: textView.string) {
            // Drop the selected remainder so the field reads as accepted.
            textView.setSelectedRange(NSRange(location: (textView.string as NSString).length, length: 0))
            queryDidChange()
            return true
        }
        switch selector {
        case #selector(NSResponder.insertNewline(_:)):
            settleRows()
            if rows.isEmpty { resolveStatus() } else { activateSelection(chord: returnChordOnCurrentEvent()) }
            return true
        case #selector(NSResponder.insertTab(_:)):
            // Tab searches the TYPED text (input.typed, never the inline
            // completion) whatever row is selected. Always consumed, so an
            // empty query keeps focus in the field instead of moving it to
            // the Settings/Close buttons.
            // verified: macOS 27.0.1, 2026-11-19 probe — plain Tab arrives here as
            // `insertTab:`; returning true leaves the field editor first
            // responder with its text unchanged.
            searchFromTab()
            return true
        case #selector(NSResponder.moveUp(_:)):
            settleRows()
            moveSelection(.up)
            return true
        case #selector(NSResponder.moveDown(_:)):
            settleRows()
            moveSelection(.down)
            return true
        case #selector(NSResponder.cancelOperation(_:)):
            // Let the panel handle Esc (close). Do not consume here.
            return false
        default:
            return false
        }
    }

    func controlTextDidChange(_ obj: Notification) {
        guard let editor = field.fieldText else { return }
        // The editor has already moved the caret (see fieldSelectionDidChange).
        let pasted = (editor as? PaletteFieldEditor)?.isPasting ?? false
        queryDidChange(offeringCompletion: input.edit(to: field.stringValue, selection: editor.selectedRange,
                                                      pasted: pasted))
    }

    /// The query changed (an edit, or an accepted completion). The hint
    /// depends on the typed text alone, so it updates now, not when the rows
    /// land. The selection goes back to the top so Enter opens the best match;
    /// it resets now, while the new rows still rank: Return settles them
    /// first, and a history refresh landing meanwhile only clamps.
    private func queryDidChange(offeringCompletion: Bool = false) {
        content.tabHint.show(model.tabAction(for: input.typed)?.hint)
        selection.rowsChanged(count: rows.count, resetSelection: true)
        reload(autocomplete: offeringCompletion)
    }

    /// Make the field show the selected row: on the top row, the input with
    /// any completion's remainder SELECTED, so the next keystroke replaces it
    /// ("git" → "git[hub.com]"); on any other row, that row's preview. Writes
    /// only when the text differs, so an edit keeps the caret where it is.
    private func showSelection() {
        guard let editor = field.fieldText else { return }
        // `selection` always counts `rows`, so a nonzero row exists.
        let row = selection.selected == 0 ? nil : rows[selection.selected]
        let display = input.display(previewing: row)
        guard editor.string != display.text else { return }
        isWritingField = true
        defer { isWritingField = false }
        field.stringValue = display.text
        editor.selectedRange = display.selection
    }

    /// →, ⌘→, End, or a click that drops the selected remainder accepts the
    /// completion: rows and hint recompute for the full field text. Reads the
    /// editor's current state, so it is correct whether AppKit posts this
    /// before or after the text-change callback of an edit.
    /// verified: typing over or deleting the selection posts this first, with
    /// the edited text (≠ `input.text`, so a no-op), then controlTextDidChange;
    /// moveRight: and moveToEndOfLine: post it with the text unchanged.
    @objc private func fieldSelectionDidChange(_ note: Notification) {
        guard !isWritingField,
              let editor = field.fieldText,
              (note.object as AnyObject?) === editor,
              input.selectionDidChange(to: editor.selectedRange, in: editor.string)
        else { return }
        queryDidChange()
    }
}
