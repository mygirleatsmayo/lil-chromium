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

        /// Most frecent first. Ties go to origins, then the URL, so history
        /// order never decides.
        fileprivate static func isBefore(_ a: Entry, _ b: Entry) -> Bool {
            if a.frecency != b.frecency { return a.frecency > b.frecency }
            if a.isOrigin != b.isOrigin { return a.isOrigin }
            return a.url < b.url
        }
    }

    /// One history snapshot, built when it arrives and read on every keystroke.
    struct HistoryIndex {
        /// Every origin and page, most frecent first.
        fileprivate let entries: [Entry]
        /// What a query is matched against, entry by entry.
        fileprivate let text: SearchText
        /// Three orders for the same origin rows (issue #45).
        private let frecent, recent, mostVisited: [Int]
        /// Only pages with multiple spellings need a list for removal (#57).
        private let variants: [String: [String]]

        static let empty = HistoryIndex(entries: [], visits: [:], variants: [:])

        fileprivate init(entries: [Entry], visits: [Origin: OriginVisits], variants: [String: [String]]) {
            self.entries = entries
            self.text = SearchText(entries)
            self.variants = variants

            // `sorted` is stable, so equal origins stay most frecent first.
            let origins = entries.indices.filter { entries[$0].isOrigin }
            func sorted(by value: (OriginVisits) -> Double) -> [Int] {
                origins.map { ($0, visits[entries[$0].origin].map(value) ?? 0) }
                    .sorted { $0.1 > $1.1 }
                    .map(\.0)
            }
            frecent = origins
            recent = sorted { $0.last }
            mostVisited = sorted { Double($0.count) }
        }

        var origins: some RandomAccessCollection<Entry> { origins(orderedBy: .frecent) }

        /// On each keystroke, copy only the matching row.
        func firstOrigin(without removed: Removed, where matches: (Origin) -> Bool) -> Entry? {
            for i in frecent where matches(entries[i].origin) && !removed.contains(entries[i]) {
                return entries[i]
            }
            return nil
        }

        func origins(orderedBy order: PaletteOpening) -> some RandomAccessCollection<Entry> {
            let indices = switch order {
            case .frecent: frecent
            case .recent: recent
            case .mostVisited: mostVisited
            case .empty: [Int]()
            }
            return indices.lazy.map { entries[$0] }
        }

        /// Only removal needs the pages grouped by origin.
        func pages(of entry: Entry) -> [Entry] {
            guard entry.isOrigin else { return [entry] }
            return entries.filter { !$0.isOrigin && $0.origin == entry.origin }
        }

        func urls(of page: Entry) -> [String] {
            variants[page.pageKey] ?? [page.url]
        }

        /// The entry whose row opens `url`.
        func entry(opening url: String, isOrigin: Bool) -> Entry? {
            if isOrigin { return origins.first { $0.url == url } }
            return entries.first { !$0.isOrigin && $0.url == url }
        }
    }

    /// What the user removed from a snapshot that still lists it (issue #57).
    struct Removed {
        private(set) var pages: Set<String> = []
        /// Origins with no page left.
        private(set) var origins: Set<Origin> = []

        init() {}

        init(pages: Set<String>, from removedOrigins: Set<Origin>, in index: HistoryIndex) {
            self.pages = pages
            origins = removedOrigins
            for entry in index.entries {
                if origins.isEmpty { break }
                if !entry.isOrigin && origins.contains(entry.origin) && !pages.contains(entry.pageKey) {
                    origins.remove(entry.origin)
                }
            }
        }

        func contains(_ entry: Entry) -> Bool {
            entry.isOrigin ? origins.contains(entry.origin) : pages.contains(entry.pageKey)
        }
    }

    /// The first visit supplies the origin's spelling and opening URL.
    fileprivate struct OriginVisits {
        let origin: Origin
        let url: String
        var title = ""
        var frecency = 0.0
        var last = 0.0
        var count = 0
    }

    static func buildIndex(items: [HistoryItem], nowMs: Double = Date().timeIntervalSince1970 * 1000) -> HistoryIndex {
        // Best first, in an order that depends on nothing but the items: the
        // first item of a page or origin is its most frecent, ties going to the
        // most recent visit, then the URL.
        let visited = items.map { (item: $0, frecency: frecency(of: $0, nowMs: nowMs)) }.sorted { a, b in
            if a.frecency != b.frecency { return a.frecency > b.frecency }
            if a.item.lastVisitTime != b.item.lastVisitTime { return a.item.lastVisitTime > b.item.lastVisitTime }
            return a.item.url < b.item.url
        }

        var pages: [String: (item: HistoryItem, origin: Origin, frecency: Double)] = [:]
        pages.reserveCapacity(visited.count)
        var origins: [Origin: OriginVisits] = [:]
        var variants: [String: [String]] = [:]
        for (item, score) in visited {
            guard let parts = URLParts(item.url), !parts.origin.host.isEmpty else { continue }
            var site = origins[parts.origin] ?? OriginVisits(origin: parts.origin, url: parts.originURL)
            site.last = max(site.last, item.lastVisitTime)
            site.count += item.visitCount
            if site.title.isEmpty { site.title = item.title }
            // Adapted: Firefox scores an origin as its typed pages' average
            // times the days it was typed on
            // (`#recalculateSomeOriginsFrecencies`,
            // `PlacesFrecencyRecalculator.sys.mjs`). History doesn't give those
            // days, so the pages are added up instead.
            site.frecency += score
            origins[site.origin] = site

            // Share the URL's storage for canonical keys and the site's host
            // strings across all its pages.
            let key = parts.pageKey == item.url ? item.url : parts.pageKey
            if let previous = pages[key] {
                variants[key, default: [previous.item.url]].append(item.url)
                // One row per page: its most visited entry (issue #51).
                guard item.visitCount > previous.item.visitCount else { continue }
            }
            pages[key] = (item, site.origin, score)
        }

        var entries: [Entry] = []
        entries.reserveCapacity(pages.count + origins.count)
        for site in origins.values {
            // The row opens the most frecent page with its path removed, so its
            // scheme, host and port come from history, never assumed (#54).
            let rootKey = pageKey(site.url)
            let rootTitle = pages[rootKey]?.item.title ?? ""
            let title = [rootTitle, site.title, capitalizedHost(site.origin.host)].first { !$0.isEmpty } ?? ""
            // The row is the origin's root page, so it matches as that page. A
            // title borrowed from another page only labels it; matching on it
            // would list the origin for words that page alone has.
            entries.append(Entry(title: title, url: site.url, origin: site.origin, isOrigin: true,
                                 hasOwnTitle: !rootTitle.isEmpty, pageKey: rootKey, frecency: site.frecency))
        }
        for (key, page) in pages {
            let item = page.item
            entries.append(Entry(title: item.title.isEmpty ? item.url : item.title, url: item.url,
                                 origin: page.origin, isOrigin: false, hasOwnTitle: !item.title.isEmpty,
                                 pageKey: key, frecency: page.frecency))
        }
        entries.sort(by: Entry.isBefore)
        return HistoryIndex(entries: entries, visits: origins, variants: variants)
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
    static func frecency(of item: HistoryItem, nowMs: Double) -> Double {
        let typed = Double(item.typedCount)
        let visits = max(Double(item.visitCount), typed, 1)
        let ageDays = max(0, nowMs - item.lastVisitTime) / 86_400_000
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

        var insideWords: [Int] = []
        var next = 0
        while rows.count < limit, let found = index.text.firstEntry(containing: terms, from: next) {
            if found.startsWords { add(index.entries[found.entry]) } else { insideWords.append(found.entry) }
            next = found.entry + 1
        }
        for entry in insideWords where rows.count < limit { add(index.entries[entry]) }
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
