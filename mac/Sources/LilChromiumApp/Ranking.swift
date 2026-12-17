import Foundation
import LilShared

/// History ranking for the palette (issue #59): Firefox's model, Places. It
/// decides what matches and in what order; the palette's own rules only limit
/// rows (one per page, three per origin).
///
/// - **Match** (`MatchAutoCompleteFunction` and `findInString`,
///   `toolkit/components/places/SQLFunctions.cpp`): every typed word occurs in
///   the title or the URL, in any order, ignoring case and diacritics.
/// - **Order** (`UrlbarProviderPlaces.sys.mjs`): first the rows where every
///   word starts a word, most frecent first; then, only while there is room,
///   the rows where some word sits inside one, most frecent first.
/// - **Frecency** (`CalculateFrecencyFunction`, `SQLFunctions.cpp`): how often
///   and how recently a page was visited. An origin's is the total of its pages'.
///
/// Ported from the algorithm in Firefox 160; no Firefox code is copied
/// (MPL-2.0). Each adaptation says why where it is made. Why this model and not
/// Chromium's: `.mayo/adr/0005-history-ranking-is-firefox-places.md`. The
/// hoverbar ranks the same way (`extension/ranking.js`), and
/// `fixtures/history-ranking.json` holds both: a change here is a change there.
///
/// Pure functions: `buildIndex` does the per-page work once per history
/// snapshot and `rank` runs per keystroke. The same history gives the same rows
/// whatever order the browser reported it in.
enum Ranking {

    // MARK: - Index

    /// A host plus its port: what the palette groups history by (issue #54).
    /// `localhost:3000` and `localhost:5173` are two origins; `http` and
    /// `https` pages, with or without `www.`, share one. Unlike a web origin
    /// it has no scheme, as Firefox's origin autofill groups history
    /// (`moz_origins`).
    struct Origin: Hashable {
        /// Lowercased, `www.` stripped.
        let host: String
        /// `host`, plus `:port` unless it is the scheme's default
        /// (`localhost:3000`). The palette shows it and completes the field to
        /// it.
        let text: String

        init(host: String, port: Int?) {
            self.host = host
            self.text = port.map { "\(host):\($0)" } ?? host
        }
    }

    /// A row history can give: a page, or an origin.
    struct Entry {
        let title: String
        let url: String
        let origin: Origin
        let isOrigin: Bool
        /// A label borrowed from another page or the URL isn't searchable.
        fileprivate let hasOwnTitle: Bool
        fileprivate var ownTitle: String { hasOwnTitle ? title : "" }
        /// `URLParts.pageKey` of `url`.
        let pageKey: String
        let frecency: Double
        fileprivate var visitCount = 0
        fileprivate var lastVisitTime = 0.0

        /// Most frecent first. Ties go to origins, then the URL, so history
        /// order never decides.
        fileprivate static func isBefore(_ a: Entry, _ b: Entry) -> Bool {
            if a.frecency != b.frecency { return a.frecency > b.frecency }
            if a.isOrigin != b.isOrigin { return a.isOrigin }
            return a.url < b.url
        }
    }

    /// One URL's contribution to a page and its origin. A revisit replaces
    /// the counts for this exact URL, even when a different spelling won.
    fileprivate struct Visit {
        let item: HistoryItem
        let pageKey: String
        let score: Double

        static func isBefore(_ a: Visit, _ b: Visit) -> Bool {
            if a.score != b.score { return a.score > b.score }
            if a.item.lastVisitTime != b.item.lastVisitTime { return a.item.lastVisitTime > b.item.lastVisitTime }
            return a.item.url < b.item.url
        }
    }

    /// One origin is the unit of aggregation. Keep the inputs so a changed
    /// title, losing URL variant or expired visit can change the winner.
    final class Site: Sendable {
        fileprivate let visits: [Visit]
        let first, last: Double
        let count: Int
        let row: Entry

        fileprivate init?(origin: Origin, visits: [Visit], pages: Set<String>?, rows: inout [Entry]) {
            self.visits = visits.sorted(by: Visit.isBefore)
            // The best remaining visit supplies the scheme, host spelling and
            // port. When the last visit ages out the whole site disappears.
            guard let best = self.visits.first, let url = URLParts(best.item.url)?.originURL else { return nil }
            let root = pageKey(url)
            var first = Double.infinity, last = 0.0, count = 0, score = 0.0
            var title = ""
            var bestRoot: Visit?
            for visit in self.visits {
                let item = visit.item
                first = min(first, item.lastVisitTime)
                last = max(last, item.lastVisitTime)
                count += item.visitCount
                if title.isEmpty { title = item.title }
                // Firefox multiplies typed pages' average by the days typed
                // (#recalculateSomeOriginsFrecencies). Without days, sum them.
                score += visit.score

                if visit.pageKey == root, item.visitCount > (bestRoot?.item.visitCount ?? -1) { bestRoot = visit }
                guard pages?.contains(visit.pageKey) != false else { continue }
                rows.append(Entry(title: item.title.isEmpty ? item.url : item.title, url: item.url,
                                  origin: origin, isOrigin: false, hasOwnTitle: !item.title.isEmpty,
                                  pageKey: visit.pageKey, frecency: visit.score,
                                  visitCount: item.visitCount, lastVisitTime: item.lastVisitTime))
            }
            self.first = first
            self.last = last
            self.count = count
            let rootTitle = bestRoot?.item.title ?? ""
            if title.isEmpty { title = capitalizedHost(origin.host) }
            // A borrowed title labels the origin but doesn't match searches.
            row = Entry(title: rootTitle.isEmpty ? title : rootTitle, url: url, origin: origin, isOrigin: true,
                        hasOwnTitle: !rootTitle.isEmpty, pageKey: root, frecency: score)
            rows.append(row)
        }
    }

    /// The cold snapshot and the small set of changed rows each have one
    /// sorted search buffer. Keystrokes merge the two streams of matches.
    fileprivate struct Rows {
        let entries: [Entry]
        let text: SearchText
        private var variants: [Int: [Int]] = [:]

        init(_ rows: [Entry]) {
            entries = rows.sorted(by: Entry.isBefore)
            text = SearchText(entries)
            // A changed page always replaces all its spellings together.
            // Among matches prefer the most visited, breaking ties as Visit does.
            let pages = entries.indices.filter { !entries[$0].isOrigin }
            for group in Dictionary(grouping: pages, by: { entries[$0].pageKey }).values where group.count > 1 {
                let ordered = group.sorted { i, j in
                    let a = entries[i], b = entries[j]
                    if a.visitCount != b.visitCount { return a.visitCount > b.visitCount }
                    if a.frecency != b.frecency { return a.frecency > b.frecency }
                    if a.lastVisitTime != b.lastVisitTime { return a.lastVisitTime > b.lastVisitTime }
                    return i < j
                }
                for i in group { variants[i] = ordered }
            }
        }

        func matches(_ terms: [[UInt8]], skipping replaced: Removed = Removed(), offset: Int = 0)
            -> AnyIterator<(index: Int, startsWords: Bool)> {
            var next = 0
            var winners: [Int: Int] = [:]
            return AnyIterator {
                while let found = text.firstEntry(containing: terms, from: next) {
                    next = found.entry + 1
                    if replaced.contains(entries[found.entry]) { continue }
                    if let group = variants[found.entry] {
                        // A page can have many fragments. Search its spellings once per query.
                        let key = group[0]
                        if winners[key] == nil {
                            winners[key] = group.first { text.contains(terms, in: $0) }
                        }
                        if winners[key] != found.entry { continue }
                    }
                    return (offset + found.entry, found.startsWords)
                }
                return nil
            }
        }
    }

    struct HistoryIndex {
        private let referenceTime: Double
        private(set) var sites: [Origin: Site] = [:]
        private var oldest = Double.infinity
        fileprivate var base = Rows([])
        fileprivate var changes = Rows([])
        fileprivate var replaced = Removed()
        private var frecent: [Site] = [], recent: [Site] = [], mostVisited: [Site] = []
        var origins: some RandomAccessCollection<Entry> { origins(orderedBy: .frecent) }

        static let empty = HistoryIndex(items: [], nowMs: 0)

        fileprivate init(items: [HistoryItem], nowMs: Double) {
            referenceTime = nowMs
            var rows: [Entry] = []
            rows.reserveCapacity(items.count)
            for (origin, visits) in grouped(items, nowMs: nowMs) {
                sites[origin] = Site(origin: origin, visits: visits, pages: nil, rows: &rows)
            }
            base = Rows(rows)
            orderOrigins()
        }

        private func grouped(_ items: [HistoryItem], nowMs: Double) -> [Origin: [Visit]] {
            var groups: [Origin: [Visit]] = [:]
            for item in items {
                guard let parts = URLParts(item.url), !parts.origin.host.isEmpty else { continue }
                // All scores decay by the same factor. Express later visits
                // on the original time scale so untouched rows stay comparable.
                let score = frecency(of: item, nowMs: nowMs, referenceTime: referenceTime)
                let key = parts.pageKey == item.url ? item.url : parts.pageKey
                groups[parts.origin, default: []].append(Visit(item: item, pageKey: key, score: score))
            }
            return groups
        }

        func merging(_ items: [HistoryItem], windowStart: Double,
                     nowMs: Double = Date().timeIntervalSince1970 * 1000) -> HistoryIndex {
            var updates = grouped(items, nowMs: nowMs)
            if oldest < windowStart {
                for (origin, site) in sites where site.first < windowStart && updates[origin] == nil {
                    updates[origin] = []
                }
            }
            guard !updates.isEmpty else { return self }

            var result = self
            var dirty = Removed()
            var rows: [Entry] = []
            for (origin, incoming) in updates {
                let site = sites[origin]
                // The lower bound is inclusive. An unchanged overlap is the
                // usual reply and mustn't cause a copy of the site table.
                var changed = Dictionary(incoming.map { ($0.item.url, $0) }, uniquingKeysWith: { _, last in last })
                let previous = site?.visits ?? []
                for old in previous {
                    if changed.isEmpty { break }
                    if changed[old.item.url]?.item == old.item { changed.removeValue(forKey: old.item.url) }
                }
                guard !changed.isEmpty || (site?.first ?? .infinity) < windowStart else { continue }

                dirty.origins.insert(origin)
                dirty.pages.formUnion(changed.values.map(\.pageKey))
                var visits = Array(changed.values)
                for old in previous {
                    if old.item.lastVisitTime < windowStart { dirty.pages.insert(old.pageKey) }
                    else if changed[old.item.url] == nil { visits.append(old) }
                }
                result.sites[origin] = Site(origin: origin, visits: visits, pages: dirty.pages, rows: &rows)
            }
            guard !dirty.origins.isEmpty else { return self }
            result.replaced.pages.formUnion(dirty.pages)
            result.replaced.origins.formUnion(dirty.origins)
            rows += changes.entries.filter { !dirty.contains($0) }
            // Keep the second search buffer small over a long-lived worker.
            // Compact locally, without another trip through the browser.
            if result.replaced.pages.count >= 512 {
                rows += base.entries.filter { !result.replaced.contains($0) }
                result.base = Rows(rows)
                result.changes = Rows([])
                result.replaced = Removed()
            } else {
                result.changes = Rows(rows)
            }
            result.orderOrigins()
            return result
        }

        private mutating func orderOrigins() {
            oldest = sites.values.lazy.map(\.first).min() ?? .infinity
            frecent = sites.values.sorted { Entry.isBefore($0.row, $1.row) }
            // Stable sort leaves ties most frecent first.
            recent = frecent.sorted { $0.last > $1.last }
            mostVisited = frecent.sorted { $0.count > $1.count }
        }

        func firstOrigin(without removed: Removed, where matches: (Origin) -> Bool) -> Entry? {
            for site in frecent where matches(site.row.origin) && !removed.contains(site.row) { return site.row }
            return nil
        }

        func origins(orderedBy order: PaletteOpening) -> some RandomAccessCollection<Entry> {
            let ordered = switch order {
            case .frecent: frecent
            case .recent: recent
            case .mostVisited: mostVisited
            case .empty: [Site]()
            }
            return ordered.lazy.map(\.row)
        }

        /// Deletion covers all spellings, including those that lost to a
        /// more visited variant. A site skips pages already waiting for Undo.
        func removal(for url: String, isOrigin: Bool, without removed: Removed)
            -> (origin: Origin, pages: Set<String>, urls: [String])? {
            guard let parts = URLParts(url), let site = sites[parts.origin] else { return nil }
            let visits = site.visits.filter {
                (isOrigin || $0.pageKey == parts.pageKey) && !removed.pages.contains($0.pageKey)
            }
            guard !visits.isEmpty else { return nil }
            return (parts.origin, Set(visits.map(\.pageKey)), visits.map(\.item.url))
        }
    }

    /// What the user removed from a snapshot that still lists it (issue #57).
    struct Removed {
        fileprivate(set) var pages: Set<String> = []
        /// Origins with no page left.
        fileprivate(set) var origins: Set<Origin> = []

        init() {}

        init(pages: Set<String>, from removedOrigins: Set<Origin>, in index: HistoryIndex) {
            self.pages = pages
            origins = removedOrigins.filter { origin in
                index.sites[origin]?.visits.allSatisfy { pages.contains($0.pageKey) } ?? true
            }
        }

        func contains(_ entry: Entry) -> Bool {
            entry.isOrigin ? origins.contains(entry.origin) : pages.contains(entry.pageKey)
        }
    }

    static func buildIndex(items: [HistoryItem], nowMs: Double = Date().timeIntervalSince1970 * 1000) -> HistoryIndex {
        HistoryIndex(items: items, nowMs: nowMs)
    }

    // MARK: - Frecency

    /// Firefox scores a page by its ten latest visits: each is worth 100 points
    /// if typed and 50 if not, halving every 30 days, and the average counts
    /// once per visit the page ever had.
    ///
    /// Adapted: `chrome.history.search` gives a page's visit count, typed count
    /// and last visit time, not each visit. So every visit is dated at the last
    /// one, and the average is over all of them; average times count is then
    /// the plain total. Redirects (20 points in Firefox) can't be told apart.
    static func frecency(of item: HistoryItem, nowMs: Double, referenceTime: Double? = nil) -> Double {
        let typed = Double(item.typedCount)
        let visits = max(Double(item.visitCount), typed, 1)
        let ageDays = ((referenceTime ?? nowMs) - min(nowMs, item.lastVisitTime)) / 86_400_000
        return (100 * typed + 50 * (visits - typed)) * pow(0.5, ageDays / 30)
    }

    // MARK: - Ranking

    /// Up to `limit` rows for a non-empty `query`, best first, without
    /// `removed`.
    ///
    /// Firefox runs a query per pass (word starts, then anywhere). One walk
    /// does both: the entries are in frecency order, so it takes word-start
    /// matches as it meets them, stops once they fill the list, and otherwise
    /// falls back to the rest it passed.
    static func rank(query: String, index: HistoryIndex, limit: Int,
                     wordMatch: PaletteWordMatch = .anyOrder, without removed: Removed = Removed()) -> [Entry] {
        let terms = SearchText.terms(of: query, wordMatch: wordMatch)
        guard !terms.isEmpty else { return [] }

        var rows: [Entry] = []
        var seen = Set<String>()
        var perOrigin: [Origin: Int] = [:]
        /// Adds a row unless its page has one (an origin row is its root page)
        /// or its origin has three, so one chatty origin can't flood the list.
        func add(_ entry: Entry) {
            guard perOrigin[entry.origin, default: 0] < 3, !removed.contains(entry),
                  seen.insert(entry.pageKey).inserted else { return }
            perOrigin[entry.origin, default: 0] += 1
            rows.append(entry)
        }

        // Number changes after the base so even a very common inside-word
        // match costs just an offset until we know it needs a row.
        let split = index.base.entries.count
        func entry(_ i: Int) -> Entry {
            i < split ? index.base.entries[i] : index.changes.entries[i - split]
        }
        let base = index.base.matches(terms, skipping: index.replaced)
        let changes = index.changes.matches(terms, offset: split)
        var original = base.next(), changed = changes.next()
        var insideWords: [Int] = []
        while rows.count < limit {
            let match: (index: Int, startsWords: Bool)
            if let a = original, changed.map({ Entry.isBefore(entry(a.index), entry($0.index)) }) ?? true {
                match = a
                original = base.next()
            } else if let b = changed {
                match = b
                changed = changes.next()
            } else { break }
            if match.startsWords { add(entry(match.index)) } else { insideWords.append(match.index) }
        }
        for i in insideWords where rows.count < limit { add(entry(i)) }
        return rows
    }

    // MARK: - Matching

    /// The index's titles and URLs as Firefox compares them: without letter
    /// case or diacritics, which it ignores by default
    /// (`places.search.matchDiacritics`). They are folded once per snapshot and
    /// lie end to end, so a keystroke is little more than one `memmem` over
    /// them.
    fileprivate struct SearchText {
        /// UTF-8: each entry's title, NUL, URL, NUL. No term spans a NUL.
        private var bytes: [UInt8] = []
        /// For each byte, whether a word starts there (`isOnBoundary`,
        /// `SQLFunctions.cpp`): anywhere but at a lowercase a–z after a letter.
        /// So `Hub` starts a word in `GitHub`, and `hub` in `github` doesn't.
        private var wordStarts: [UInt64] = []
        /// Where each entry's title starts, then the end of the last entry.
        /// A history reply is capped at 64 MiB, well within 32-bit offsets.
        private var starts: [UInt32] = [0]

        /// Firefox searches the first 255 characters of a title and of a URL
        /// (`MAX_CHARS_TO_SEARCH_THROUGH`).
        init(_ entries: [Entry]) {
            // Estimate before stripping schemes, decoding escapes and folding.
            let estimate = entries.reduce(0) {
                $0 + min($1.ownTitle.utf8.count, 255) + min($1.url.utf8.count, 255) + 2
            }
            bytes.reserveCapacity(estimate)
            wordStarts.reserveCapacity((estimate + 63) / 64)
            starts.reserveCapacity(entries.count + 1)
            for entry in entries {
                appendField(entry.ownTitle)
                appendField(Self.withoutEscapesOrScheme(entry.url))
                starts.append(UInt32(bytes.count))
            }
            // Keep only the used bytes for the lifetime of the snapshot.
            bytes = bytes.withUnsafeBufferPointer { Array($0) }
        }

        private mutating func appendField(_ field: String) {
            append(field.utf8.count <= 255 ? field : String(field.unicodeScalars.prefix(255)))
            appendByte(0, startsWord: true)
        }

        private mutating func appendByte(_ byte: UInt8, startsWord: Bool) {
            let offset = bytes.count
            if offset % 64 == 0 { wordStarts.append(0) }
            if startsWord { wordStarts[offset / 64] |= 1 << (offset % 64) }
            bytes.append(byte)
        }

        /// The strings a row must contain: each typed word, or the whole text
        /// for "As one phrase" (issue #43). The text loses its escapes and
        /// scheme as a URL in history does, so a pasted URL still matches
        /// (`Search`, `UrlbarProviderPlaces.sys.mjs`).
        static func terms(of query: String, wordMatch: PaletteWordMatch) -> [[UInt8]] {
            let text = withoutEscapesOrScheme(query.trimmingWhitespace().lowercased())
            let terms = switch wordMatch {
            case .anyOrder: text.split(whereSeparator: \.isWhitespace)
            case .phrase: text.isEmpty ? [] : [text[...]]
            }
            // A lone combining diacritic folds to nothing.
            return terms.map { term in
                var folded = SearchText([])
                folded.append(String(term))
                return folded.bytes
            }.filter { !$0.isEmpty }
        }

        /// Percent-decoded, if that gives valid text, and without `http://`,
        /// `https://` or `ftp://` (`fixupURISpec`, `SQLFunctions.cpp`).
        private static func withoutEscapesOrScheme(_ url: String) -> String {
            let decoded = url.utf8.contains(UInt8(ascii: "%")) ? (url.removingPercentEncoding ?? url) : url
            for scheme in ["https://", "http://", "ftp://"] where decoded.hasPrefix(scheme) {
                return String(decoded.dropFirst(scheme.count))
            }
            return decoded
        }

        private mutating func append(_ text: String) {
            var text = text
            if !text.utf8.allSatisfy({ $0 < 0x80 }) {
                let combiningDiacritics: ClosedRange<Unicode.Scalar> = "\u{300}"..."\u{36F}"
                text = text.decomposedStringWithCanonicalMapping
                text.unicodeScalars.removeAll(where: combiningDiacritics.contains)
            }
            var afterLetter = false
            for scalar in text.unicodeScalars {
                let isLowercase = ("a"..."z").contains(scalar), isUppercase = ("A"..."Z").contains(scalar)
                let starts = !(isLowercase && afterLetter)
                afterLetter = isLowercase || isUppercase
                if scalar.isASCII {
                    appendByte(UInt8(scalar.value) | (isUppercase ? 0x20 : 0), startsWord: starts)
                } else {
                    for byte in scalar.properties.lowercaseMapping.utf8 {
                        appendByte(byte, startsWord: starts)
                    }
                }
            }
        }

        /// The first entry, from `entry` on, that contains every term, and
        /// whether every term starts a word somewhere in it.
        ///
        /// Each term in turn jumps to the next entry that has it, until all
        /// agree on one. The rarest term sets the pace, so more terms cost
        /// hardly more than one.
        func firstEntry(containing terms: [[UInt8]], from entry: Int) -> (entry: Int, startsWords: Bool)? {
            var entry = entry
            var agreeing = 0
            while agreeing < terms.count {
                for term in terms where agreeing < terms.count {
                    guard let offset = firstOffset(of: term, in: Int(starts[entry])..<bytes.count) else { return nil }
                    if offset >= Int(starts[entry + 1]) {
                        repeat { entry += 1 } while offset >= Int(starts[entry + 1])
                        agreeing = 0
                    }
                    agreeing += 1
                }
            }
            return (entry, terms.allSatisfy { startsWord($0, in: entry) })
        }

        func contains(_ terms: [[UInt8]], in entry: Int) -> Bool {
            let range = Int(starts[entry])..<Int(starts[entry + 1])
            return terms.allSatisfy { firstOffset(of: $0, in: range) != nil }
        }

        private func startsWord(_ term: [UInt8], in entry: Int) -> Bool {
            var rest = Int(starts[entry])..<Int(starts[entry + 1])
            while let offset = firstOffset(of: term, in: rest) {
                if wordStarts[offset / 64] & (1 << (offset % 64)) != 0 { return true }
                rest = offset + 1..<rest.upperBound
            }
            return false
        }

        private func firstOffset(of term: [UInt8], in range: Range<Int>) -> Int? {
            bytes.withUnsafeBytes { bytes in
                let text = UnsafeRawBufferPointer(rebasing: bytes[range])
                guard let base = text.baseAddress,
                      let found = memmem(base, text.count, term, term.count) else { return nil }
                return range.lowerBound + base.distance(to: UnsafeRawPointer(found))
            }
        }
    }

    // MARK: - URL parsing helpers

    /// A URL as the palette groups history (issue #54). An origin is a host plus
    /// its port, as Chrome's host-only suggestion keeps both (`ConvertToHostOnly`
    /// → `GURL::GetWithEmptyPath`, `history_url_provider.cc`).
    struct URLParts {
        let scheme: String   // lowercased
        let origin: Origin
        let path: String     // percent-decoded, no query/fragment

        /// Equal for two URLs that are one page (issue #51), by Chrome's rule:
        /// `http` and `https`, one leading `www.` or none, the host's letter
        /// case, an explicit default port, an empty path and `/`, and the
        /// fragment make no difference; the query, the path's letter case, its
        /// trailing `/` and any other port do
        /// (`AutocompleteMatch::GURLToStrippedGURL`, `autocomplete_match.cc`;
        /// case, default port and empty path are `GURL`'s own canonicalization).
        let pageKey: String

        /// What an origin row opens when this page is its origin's most frecent:
        /// the page with its path, query and fragment removed. Its host keeps
        /// `www.`, as Chrome's does; only the origin drops it.
        let originURL: String

        /// Nil without a scheme and host.
        init?(_ urlString: String) {
            guard let comps = URLComponents(string: urlString),
                  let scheme = comps.scheme?.lowercased(), let rawHost = comps.host else { return nil }
            let fullHost = rawHost.lowercased()
            let host = fullHost.hasPrefix("www.") ? String(fullHost.dropFirst(4)) : fullHost
            let port = significantPort(comps)
            let path = comps.percentEncodedPath
            self.scheme = scheme
            self.origin = Origin(host: host, port: port)
            self.path = comps.path
            self.pageKey = (scheme == "http" ? "https" : scheme) + "://" + origin.text
                + (path.isEmpty ? "/" : path) + (comps.percentEncodedQuery.map { "?\($0)" } ?? "")
            // verified: `URLComponents.host` keeps an IPv6 literal's brackets
            // (`http://[::1]:3000/` → `[::1]`), so this stays a parseable URL.
            self.originURL = "\(scheme)://\(fullHost)" + (port.map { ":\($0)" } ?? "")
        }
    }

    /// `URLParts.pageKey`; a URL that doesn't parse is its own page.
    private static func pageKey(_ url: String) -> String {
        URLParts(url)?.pageKey ?? url
    }

    /// Whether two URLs are one page (issue #51), by the rule the index keeps
    /// one row per page.
    static func isSamePage(_ a: String, _ b: String) -> Bool {
        pageKey(a) == pageKey(b)
    }

    /// The port that names a different origin: nil for none, or for the
    /// scheme's own default (`:80` http, `:443` https), as URL canonicalization
    /// treats them.
    private static func significantPort(_ url: URLComponents) -> Int? {
        switch (url.scheme?.lowercased(), url.port) {
        case ("http", 80), ("https", 443): return nil
        case (_, let port): return port
        }
    }

    /// "github.com" → "Github", "news.ycombinator.com" → "News". Best-effort
    /// label when we have no page title for a host.
    static func capitalizedHost(_ host: String) -> String {
        let firstLabel = host.split(separator: ".").first.map(String.init) ?? host
        return firstLabel.prefix(1).uppercased() + String(firstLabel.dropFirst())
    }
}
