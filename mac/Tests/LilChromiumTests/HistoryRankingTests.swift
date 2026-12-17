import Testing
@testable import LilChromiumApp
@testable import LilShared

/// The ranking the palette shares with the hoverbar
/// (`fixtures/history-ranking.json`). What only the palette has, such as origin rows, is in
/// `PaletteOrderingTests`.
struct HistoryRankingTests {

    private struct Contract: Decodable {
        struct Case: Decodable {
            let name: String
            let history: [Visit]
            let queries: [Query]
        }
        struct Visit: Decodable {
            let url, title: String
            let visits, typed: Int?
            let daysAgo: Double
        }
        struct Query: Decodable {
            let query: String
            /// The pages listed, best first.
            let pages: [String]
        }
        let nowMs: Double
        let cases: [Case]
    }

    @Test(.bug(id: 59)) func pagesRankInTheSharedOrder() throws {
        let contract = try Fixture.decode(Contract.self, from: "history-ranking")
        for c in contract.cases {
            let index = Ranking.buildIndex(items: c.history.map {
                HistoryItem(url: $0.url, title: $0.title, lastVisitTime: contract.nowMs - $0.daysAgo * 86_400_000,
                            visitCount: $0.visits ?? 0, typedCount: $0.typed ?? 0)
            }, nowMs: contract.nowMs)
            for q in c.queries {
                let pages = Ranking.rank(query: q.query, index: index, limit: 12).filter { !$0.isOrigin }
                #expect(pages.map(\.url) == q.pages, "\(c.name): \(q.query)")
            }
        }
    }

    @Test("A word start after multibyte text outranks an inside match at every bit position")
    func wordStartsAcrossStorageBoundaries() {
        for padding in 0..<64 {
            let prefix = "東京" + String(repeating: "x", count: padding)
            let items = [
                HistoryItem(url: "https://example.com/a", title: "github", lastVisitTime: 0, visitCount: 10, typedCount: 0),
                HistoryItem(url: "https://example.com/b", title: prefix + "GitHub", lastVisitTime: 0, visitCount: 1, typedCount: 0),
            ]
            let index = Ranking.buildIndex(items: items, nowMs: 0)
            let rows = Ranking.rank(query: "hub", index: index, limit: 2)
            #expect(rows.map(\.url) == [items[1].url, items[0].url])
        }
    }

    @Test("Merging visits gives the same rows, completion, ordering and deletion targets as a full read")
    func mergedHistoryMatchesFullWindow() {
        let day = 86_400_000.0
        let now = 1_700_000_000_000.0
        func visit(_ url: String, _ title: String, _ count: Int, age: Double = 0, typed: Int = 0) -> HistoryItem {
            HistoryItem(url: url, title: title, lastVisitTime: now - age * day, visitCount: count, typedCount: typed)
        }
        let root = visit("https://a.example/", "Original", 5, age: 4)
        let page = visit("http://www.a.example/doc#one", "Old title", 8, age: 2)
        let variant = visit("https://a.example/doc", "Guide", 4, age: 1)
        let other = visit("https://b.example/guide", "Another guide", 31, age: 1)
        let initial = [
            root, page, variant, other, visit("https://a.example/about", "Guide", 2),
            visit("https://a.example/help", "Guide", 1), visit("https://a.example/extra", "Guide", 3),
            visit("https://c.example/first", "Tideguide", 50, age: 5),
            visit("https://d.example/", "Expires", 40, age: 6), visit("not a URL", "Invalid", 90),
        ]
        var items = Dictionary(uniqueKeysWithValues: initial.map { ($0.url, $0) })
        var index = Ranking.buildIndex(items: initial, nowMs: now)
        let batches = [
            [visit(root.url, "New root", 5, age: 4), visit(variant.url, "Café guide", 10, typed: 4),
             visit("https://e.example/doc", "Guide", 12), other],
            [visit(page.url, "Winning guide", 15, age: -0.5), visit(other.url, "Retitled", 31, age: 1)],
            [], // the moving window expires pages and entire sites with no new visit
            [visit("https://a.example/doc#three", "Another spelling", 1, age: -2)],
        ]
        for (step, batch) in batches.enumerated() {
            let time = now + Double(step) * day
            let start = time - 6 * day
            for item in batch { items[item.url] = item }
            items = items.filter { $0.value.lastVisitTime >= start }
            index = index.merging(batch, windowStart: start, nowMs: time)
            let actual = PaletteModel(), full = PaletteModel()
            actual.install(index, from: actual.beginRefresh())
            full.install(Ranking.buildIndex(items: Array(items.values), nowMs: time), from: full.beginRefresh())
            #expect(index.sites.mapValues(\.count) == full.index.sites.mapValues(\.count))
            for order in PaletteOpening.allCases {
                actual.config.opening = order
                full.config.opening = order
                #expect(actual.rows(for: "") == full.rows(for: ""), "step \(step), \(order)")
            }
            for query in ["a", "example", "guide", "cafe", "old title", "retitled", "doc", "new root", "expires"] {
                let a = actual.results(for: query), b = full.results(for: query)
                #expect(a.rows == b.rows, "step \(step), \(query)")
                #expect(a.autocompleteOrigin == b.autocompleteOrigin)
                for row in b.rows where row.kind == .history {
                    #expect(actual.removal(of: row) == full.removal(of: row))
                }
            }
        }
    }

    @Test("A large update, then a revisit, leaves no stale or duplicate search hits")
    func compaction() {
        func page(_ id: Int, _ title: String) -> HistoryItem {
            HistoryItem(url: "https://example.com/\(id)", title: title, lastVisitTime: 1, visitCount: 1, typedCount: 0)
        }
        let initial = Ranking.buildIndex(items: [page(0, "Before"), page(600, "Unchanged")], nowMs: 1)
        let many = initial.merging((0..<550).map { page($0, "Batch \($0)") }, windowStart: 0, nowMs: 1)
        let latest = many.merging([page(0, "After")], windowStart: 0, nowMs: 1)
        #expect(Ranking.rank(query: "before", index: latest, limit: 5).isEmpty)
        #expect(Ranking.rank(query: "after", index: latest, limit: 5).map(\.url) == [page(0, "").url])
        #expect(Ranking.rank(query: "unchanged", index: latest, limit: 5).count == 1)
        #expect(latest.sites.values.first?.count == 551)
    }
}
