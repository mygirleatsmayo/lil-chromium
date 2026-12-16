import Foundation
import Testing
@testable import LilChromiumApp
@testable import LilShared

/// How long one keystroke takes to rank a large history. Measures and prints;
/// asserts no time, since a shared machine would make that flaky. Runs only
/// through `node scripts/ranking-timing.mjs`, which generates the work, builds
/// for release and reads the `RANKING_TIMING` line.
struct RankingTimingTests {

    private static let workFile = ProcessInfo.processInfo.environment["RANKING_TIMING_WORK"]

    private struct Work: Decodable {
        let items: [HistoryItem]
        let queries: [String]
        let nowMs: Double
    }

    private struct Timing: Encodable {
        let buildMs: Double
        let queryMs: [String: Double]
    }

    @Test(.enabled(if: workFile != nil)) func timeRanking() throws {
        let work = try JSONDecoder().decode(Work.self, from: Data(contentsOf: URL(fileURLWithPath: #require(Self.workFile))))
        let model = PaletteModel()
        let buildMs = medianMs(of: 5) {
            model.install(Ranking.buildIndex(items: work.items, nowMs: work.nowMs), from: model.beginRefresh())
        }
        var queryMs: [String: Double] = [:]
        for query in work.queries {
            queryMs[query] = medianMs(of: 21) { _ = model.results(for: query) }
        }
        let timing = try JSONEncoder().encode(Timing(buildMs: buildMs, queryMs: queryMs))
        print("RANKING_TIMING \(String(decoding: timing, as: UTF8.self))")
    }

    private func medianMs(of runs: Int, _ body: () -> Void) -> Double {
        let clock = ContinuousClock()
        let times = (0..<runs).map { _ in clock.measure(body) / .milliseconds(1) }
        return times.sorted()[runs / 2]
    }
}
