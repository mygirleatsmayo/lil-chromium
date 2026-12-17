import AppKit
import Testing
@testable import LilChromiumApp
@testable import LilShared

private let nowMs = 1_800_000_000_000.0

private func visit(_ url: String, _ title: String = "", visits: Int = 1, hoursAgo: Double = 1) -> HistoryItem {
    HistoryItem(url: url, title: title, lastVisitTime: nowMs - hoursAgo * 3_600_000, visitCount: visits, typedCount: 0)
}

private let site = [
    visit("https://example.com/", "Example", visits: 9),
    visit("https://example.com/a", "Page A", visits: 5),
    visit("http://www.example.com/a#part", "Page A", visits: 1),
    visit("https://example.com/b", "Page B", visits: 3),
    visit("https://other.example/", "Other", visits: 20, hoursAgo: 40),
]

private func install(_ items: [HistoryItem], in model: PaletteModel, from ticket: PaletteModel.RefreshTicket? = nil) {
    model.install(Ranking.buildIndex(items: items, nowMs: nowMs), from: ticket ?? model.beginRefresh(), browser: "helium")
}

private func model(_ items: [HistoryItem] = site) -> PaletteModel {
    let model = PaletteModel()
    install(items, in: model)
    return model
}

private func titles(_ model: PaletteModel, _ query: String) -> [String] { model.rows(for: query).map(\.title) }

/// Remove from History hides at once, deletes later, and never lets a page
/// back in from a snapshot older than its delete.
struct PaletteRemovalTests {

    private func removal(_ title: String, _ query: String, in model: PaletteModel) throws -> PaletteRemoval {
        let row = try #require(model.rows(for: query).first { $0.title == title && !$0.isOrigin })
        return try #require(model.removal(of: row))
    }

    @Test("A page takes every URL history holds for it", .bug(id: 57))
    func aPageTakesEveryURLOfIt() throws {
        let model = model()
        let removal = try removal("Page A", "page", in: model)
        #expect(Set(removal.urls) == ["https://example.com/a", "http://www.example.com/a#part"])
        #expect(removal.browser == "helium")
        #expect(removal.commandTitle == "Remove from History")
        model.remove(removal)
        #expect(titles(model, "page").contains("Page A") == false)
        #expect(titles(model, "page").contains("Page B"))
    }

    @Test("A site row takes the whole site, and says how much", .bug(id: 57))
    func aSiteTakesEveryPage() throws {
        let model = model()
        let row = try #require(model.rows(for: "").first { $0.origin?.text == "example.com" })
        let removal = try #require(model.removal(of: row))
        #expect(removal.urls.count == 4)
        #expect(removal.commandTitle == "Remove 3 Pages from example.com")
        #expect(removal.name == "3 pages from example.com")
        model.remove(removal)
        #expect(titles(model, "") == ["Other"])
        #expect(model.results(for: "exam").autocompleteOrigin == nil)
    }

    @Test("Removing a site skips a hidden page and keeps every spelling of the others")
    func siteAfterPageRemoval() throws {
        let model = model([
            visit("https://example.com/a", "Page A"),
            visit("http://www.example.com/b#one", "Recent", visits: 3),
            visit("https://example.com/b", "Most visits", visits: 5, hoursAgo: 1_000),
            visit("https://example.com/b#two", "Another"),
            visit("http://www.example.com/c#part", "Page C"),
        ])
        model.remove(try removal("Page A", "page", in: model))
        let row = try #require(model.rows(for: "").first)
        let site = try #require(model.removal(of: row))
        #expect(site.pages.count == 2)
        #expect(site.urls.sorted() == ["http://www.example.com/b#one", "http://www.example.com/c#part",
                                      "https://example.com/b", "https://example.com/b#two"])
        model.remove(site)
        #expect(model.rows(for: "").isEmpty)
    }

    @Test("Undo takes back the last removal first", .bug(id: 57))
    func undoTakesBackTheLastFirst() throws {
        let model = model()
        model.remove(try removal("Page A", "page", in: model))
        model.remove(try removal("Page B", "page", in: model))
        #expect(model.undoRemoval()?.row.title == "Page B")
        #expect(titles(model, "page").contains("Page B"))
        #expect(titles(model, "page").contains("Page A") == false)
        _ = model.beginDeleting()
        #expect(model.undoRemoval() == nil)
    }

    @Test("A refresh that began before the delete ended can't bring a page back", .bug(id: 57))
    func aRefreshInFlightKeepsItHidden() throws {
        let model = model()
        model.remove(try removal("Page A", "page", in: model))
        // A snapshot that lands while Undo is offered still lists it.
        install(site, in: model)
        #expect(titles(model, "page").contains("Page A") == false)

        let removals = model.beginDeleting()
        let inFlight = model.beginRefresh()
        model.finishDeleting(removals, deleted: true)
        install(site, in: model, from: inFlight)
        #expect(titles(model, "page").contains("Page A") == false)

        // Visited again after the delete: history again.
        install(site, in: model)
        #expect(titles(model, "page").contains("Page A"))
    }

    @Test("A failed batch only restores URLs the browser still has", .timeLimit(.minutes(1)))
    @MainActor func partialDelete() async throws {
        let model = model()
        let history = PaletteHistory(model: model, fetch: { _ in
            let reply = HistoryResultMessage(id: "1", items: [site[2]])
            return RelayClient.HistoryWindow(browser: "helium", result: reply)
        }, delete: { _, _ in throw CancellationError() })
        history.remove(try removal("Page A", "page", in: model))
        await withCheckedContinuation { ready in
            history.onChange = { if history.failure != nil { ready.resume() } }
            history.paletteClosed()
        }
        let remaining = try removal("Page A", "page", in: model)
        #expect(remaining.urls == [site[2].url])
    }

    @Test("A failed delete brings the rows back and says so", .bug(id: 57), .timeLimit(.minutes(1)))
    @MainActor func aFailedDeleteBringsTheRowsBack() async throws {
        let model = model()
        try await confirmation { asked in
            let history = PaletteHistory(model: model, fetch: { _ in
                RelayClient.HistoryWindow(browser: "helium", result: HistoryResultMessage(id: "1", items: site))
            }, delete: { urls, browser in
                #expect(urls.count == 2)
                #expect(browser == "helium")
                asked()
                throw CancellationError()
            })
            history.remove(try removal("Page A", "page", in: model))
            #expect(titles(model, "page").contains("Page A") == false)
            let failed = AsyncStream<Void> { stream in
                history.onChange = { if history.failure != nil { stream.yield(); stream.finish() } }
            }
            history.paletteClosed()
            for await _ in failed {}
            #expect(history.failure == "Couldn’t remove “Page A”. Try again.")
            #expect(titles(model, "page").contains("Page A"))
        }
    }
}

struct PaletteHistoryTests {
    @Test("Only a return from outside the palette hides rows until a new reply arrives", arguments: [
        (leaving: false, menuOpen: true, confirmed: true),
        (leaving: true, menuOpen: false, confirmed: false),
        (leaving: true, menuOpen: true, confirmed: false),
    ])
    @MainActor func returningToPalette(leaving: Bool, menuOpen: Bool, confirmed: Bool) {
        let model = model()
        let history = PaletteHistory(model: model, fetch: { _ in
            RelayClient.HistoryWindow(browser: "helium", result: .init(id: "empty", items: []))
        })
        let makePanel = { NSPanel(contentRect: .zero, styleMask: [], backing: .buffered, defer: true) }
        let (palette, menu) = (makePanel(), makePanel())
        func post(_ name: Notification.Name, _ window: NSWindow) {
            NotificationCenter.default.post(name: name, object: window)
        }
        history.watchForReturn(to: palette)
        defer { history.paletteClosed() }

        if menuOpen {   // ⌘K takes the keyboard from the palette
            palette.addChildWindow(menu, ordered: .above)
            post(NSWindow.didResignKeyNotification, palette)
            post(NSWindow.didBecomeKeyNotification, menu)
        }
        if leaving { post(NSWindow.didResignKeyNotification, menuOpen ? menu : palette) }
        if menuOpen {
            palette.removeChildWindow(menu)
            if !leaving { post(NSWindow.didResignKeyNotification, menu) }
        }
        post(NSWindow.didBecomeKeyNotification, palette)

        #expect(titles(model, "page").contains("Page A") == confirmed)
    }

    @Test("The palette hides unconfirmed rows, merges only its own window and resets on a window change",
          .timeLimit(.minutes(1)))
    @MainActor func refresh() async {
        let model = PaletteModel()
        let history = PaletteHistory(model: model, fetch: { cursor in
            let reply: HistoryResultMessage
            if let cursor {
                #expect(cursor.browser == "chrome")
                #expect(cursor.token == "first")
                reply = HistoryResultMessage(id: "2", items: [visit("https://new.example/", "New")],
                                             cursor: "second", delta: true, windowStart: 0)
            } else {
                reply = HistoryResultMessage(id: "1", items: [visit("https://original.example/", "Original")],
                                             cursor: "first")
            }
            return RelayClient.HistoryWindow(browser: "chrome", result: reply)
        })
        func open() async -> Set<String> {
            await withCheckedContinuation { ready in
                history.onChange = { ready.resume() }
                history.refresh()
                #expect(model.rows(for: "").isEmpty)
                #expect(model.copy().results(for: "ori").autocompleteOrigin == nil)
            }
            return Set(model.rows(for: "").map(\.title))
        }
        #expect(await open() == ["Original"])
        #expect(await open() == ["Original", "New"])
        model.windowDays = 1
        #expect(await open() == ["Original"])
    }
}

struct PaletteOpeningTests {

    @Test("An empty field lists sites in the configured order", .bug(id: 45), arguments: [
        (PaletteOpening.recent, ["b.example", "c.example", "a.example"]),
        (.mostVisited, ["a.example", "c.example", "b.example"]),
        (.empty, []),
    ])
    func openingOrder(_ opening: PaletteOpening, _ origins: [String]) {
        let model = model([visit("https://a.example/", "A", visits: 50, hoursAgo: 900),
                           visit("https://b.example/", "B", visits: 2, hoursAgo: 1),
                           visit("https://c.example/", "C", visits: 30, hoursAgo: 300)])
        model.config.opening = opening
        #expect(model.rows(for: "").compactMap { $0.origin?.text } == origins)
        #expect(model.status(for: "", rows: model.rows(for: "")) == nil)
    }

    @Test("Search last follows history, but stays behind an Open row", .bug(id: 45))
    func searchLast() {
        let model = model()
        model.config.searchRow = .last
        #expect(model.rows(for: "page").map(\.kind) == [.history, .history, .search])
        #expect(model.rows(for: "nothing").map(\.kind) == [.search])
        #expect(model.rows(for: "example.com/a").prefix(2).map(\.kind) == [.openURL, .search])
    }

    @Test("Over budget, a completion costs the weakest history, never Search", .bug(id: 45))
    func searchLastKeepsItsRow() {
        let model = model((1...9).map { visit("https://example.com/\($0)", "Example \($0)", visits: $0) }
            + (1...9).map { visit("https://example\($0).org/", "Example site \($0)") })
        model.config = PaletteConfig(maxResults: 4, searchRow: .last)
        var input = PaletteInput()
        _ = input.edit(to: "example.c", selection: NSRange(location: 9, length: 0), pasted: false)
        let results = model.results(for: "example.c")
        let rows = model.rows(for: model.completing(input, with: results), typedRows: results.rows)
        #expect(rows.count <= 4)
        #expect(rows.first?.origin?.text == "example.com")
        #expect(rows.contains { $0.kind == .search })
    }
}

struct PaletteStatusTests {

    @Test("An outage after a browser clears history and quits cannot reveal cached rows")
    func unconfirmedSnapshot() {
        let model = model()
        _ = model.beginRefresh()
        model.outage = .browserClosed(name: "Helium")
        #expect(model.status(for: "", rows: []) == .browserClosed(name: "Helium"))
        #expect(model.rows(for: "").isEmpty)
        #expect(model.copy().results(for: "exam").autocompleteOrigin == nil)
        #expect(model.snapshot.origins.isEmpty == false)
        install([], in: model)
        #expect(model.status(for: "", rows: []) == .noHistory(windowDays: 90))
    }

    @Test("An outage never covers a confirmed snapshot")
    func outageNeverCoversASnapshot() {
        let model = PaletteModel()
        #expect(model.status(for: "", rows: []) == .loading)
        model.outage = .browserClosed(name: "Helium")
        #expect(model.status(for: "", rows: []) == .browserClosed(name: "Helium"))
        install([], in: model)
        #expect(model.status(for: "", rows: []) == .noHistory(windowDays: 90))
        model.outage = .browserClosed(name: "Helium")
        #expect(model.status(for: "", rows: []) == .noHistory(windowDays: 90))
        #expect(model.status(for: "zyzzyva", rows: model.rows(for: "zyzzyva")) == .noMatch)
        #expect(model.status(for: "new.example/x", rows: model.rows(for: "new.example/x")) == nil)
        #expect(model.status(for: "settings", rows: model.rows(for: "settings")) == nil)
    }
}

struct PaletteCommandTests {

    private var browsers: PaletteBrowsers {
        var config = LilConfig.defaults
        config.primaryBrowser = "helium"
        config.knownBrowsers = [("helium", "Helium"), ("chrome", "Google Chrome"), ("brave", "Brave"), ("arc", "Arc")].map {
            KnownBrowser(slug: $0.0, name: $0.1, bundleId: "test.\($0.0)", installed: $0.0 != "arc")
        }
        return PaletteBrowsers(config)
    }

    private func titles(_ groups: [[PaletteCommand]]) -> [[String]] { groups.map { $0.map(\.title) } }

    @Test("Each row offers only what makes sense for it", .bug(id: 58))
    func commandsFitTheRow() throws {
        let model = model()
        func commands(_ kind: PaletteRow.Kind, _ query: String) throws -> [[PaletteCommand]] {
            let row = try #require(model.rows(for: query).first { $0.kind == kind })
            return model.commands(for: row, query: query, browsers: browsers)
        }
        let open = ["Open in Lil", "Open in Incognito Lil", "Open in Helium", "Open in"]
        #expect(titles(try commands(.history, "page")) == [open, ["Copy URL"], ["Remove from History"]])
        #expect(titles(try commands(.openURL, "new.example/x")) == [open, ["Copy URL"]])
        #expect(titles(try commands(.search, "page"))
            == [["Search", "Search in Incognito Lil", "Search in Helium", "Search in"]])
        #expect(titles(try commands(.settings, "settings")) == [["Open Settings"]])
    }

    @Test("Filtering finds a browser inside the submenu", .bug(id: 58))
    func filteringReachesTheSubmenu() throws {
        let model = model()
        let row = try #require(model.rows(for: "page").first { $0.kind == .history })
        let commands = model.commands(for: row, query: "page", browsers: browsers)
        #expect(titles(PaletteCommand.matching("chrome open", in: commands)) == [["Open in Google Chrome"]])
        #expect(PaletteCommand.matching("zzz", in: commands).isEmpty)
    }

    struct KeyCase: Sendable {
        let characters: String
        let code: UInt16
        let flags: NSEvent.ModifierFlags
        let keys: PaletteKeys?
    }

    @Test("Key events read as the palette's commands", arguments: [
        KeyCase(characters: "k", code: 40, flags: [.command, .capsLock], keys: .actions),
        KeyCase(characters: "A", code: 0, flags: [.command, .shift], keys: .allowAccess),
        KeyCase(characters: "\u{18}", code: 7, flags: .control, keys: .remove),
        KeyCase(characters: "\u{F728}", code: 117, flags: [.shift, .function], keys: .remove),
        KeyCase(characters: "\u{F728}", code: 117, flags: .function, keys: nil),
        KeyCase(characters: "x", code: 7, flags: [], keys: nil),
        KeyCase(characters: "\r", code: 36, flags: .command, keys: .return(.command)),
        KeyCase(characters: "\u{3}", code: 76, flags: [.command, .shift, .numericPad], keys: .return([.command, .shift])),
        KeyCase(characters: "\r", code: 36, flags: .shift, keys: nil),
    ])
    func keysFromEvents(_ test: KeyCase) throws {
        let event = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: test.flags, timestamp: 0, windowNumber: 0, context: nil,
            characters: test.characters, charactersIgnoringModifiers: test.characters, isARepeat: false, keyCode: test.code))
        #expect(PaletteKeys(event) == test.keys)
    }
}

@MainActor
struct PaletteListTests {

    @Test("Rows are reused, and each is a selectable, pressable element")
    func rowsAreAccessibleElements() {
        let list = PaletteListView(rowHeight: PaletteRowView.height) { PaletteRowView() }
        // Settings and Search rows have no favicon to load.
        let rows = PaletteModel().rows(for: "settings")
        list.show(rows.count) { $0.configure(rows[$1]) }
        let first = list.rows.first
        var selection = PaletteSelection()
        selection.rowsChanged(count: rows.count, resetSelection: true)
        selection.move(.down)
        list.highlight(selection)
        #expect(list.rows.map { $0.isAccessibilitySelected() } == [false, true])
        #expect(list.accessibilityChildren()?.count == 2)
        #expect(first?.accessibilityLabel() == "Settings, \(LilChannel.current.displayName)")
        var pressed: Int?
        list.rows.last?.onPress = { pressed = $0 }
        #expect(list.rows.last?.accessibilityPerformPress() == true)
        #expect(pressed == 1)

        list.show(1) { $0.configure(rows[$1 + 1]) }
        #expect(list.rows.first === first)
        #expect(list.accessibilityChildren()?.count == 1)
    }

    @Test("The selection follows its row to a new place, and is clamped when the row is gone")
    func selectionFollowsItsRow() {
        var selection = PaletteSelection()
        selection.rowsChanged(count: 5, resetSelection: true)
        selection.click(2)
        selection.rowsChanged(count: 5, resetSelection: false, movedTo: 4)
        #expect(selection.selected == 4)
        selection.rowsChanged(count: 3, resetSelection: false)
        #expect(selection.selected == 2)
    }

    @Test("A lil opens beside the palette on the palette's own display")
    func lilOpensOnThePalettesDisplay() {
        // A portrait display left of a 2160pt-high primary one.
        let display = NSRect(x: -1080, y: 1215, width: 1080, height: 1890)
        let palette = NSRect(x: -850, y: 2400, width: 620, height: 300)
        let origin = PalettePlacement.lilOrigin(palette: palette, visibleFrame: display, primaryHeight: 2160)
        #expect(origin.left == -1080)
        #expect(origin.top == -540)
    }
}
