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
            let visits, typed: Int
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
                            visitCount: $0.visits, typedCount: $0.typed)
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
}
