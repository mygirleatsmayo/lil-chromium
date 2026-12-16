import Foundation

// User configuration shared by the app and the hosts. Written by the app
// (Settings window / menu) AND by each host (whitelist-op merges); read fresh by
// each host on every `get-context`. Stored at ~/.lilchromium/config.json.
// See docs/PROTOCOL.md (Config file).
//
// Decoding is deliberately defensive: any missing field falls back to its
// per-field default, and any hard decode failure (corrupt JSON, wrong types
// at the top level) yields `.defaults` rather than throwing. Config is never
// load-bearing enough to justify crashing a menu-bar agent or a relay host.
//
// Schema version 3 (v0.4): uses Primary-browser vocabulary while retaining
// read compatibility with v0.3's `defaultBrowser` key.
//
// CRITICAL — unknown-field preservation: plain Codable round-trips DROP any
// JSON key not declared on the struct. The v3 contract requires all writers
// (app AND host) to PRESERVE unknown fields. `save()` therefore never encodes
// the whole struct over the file: it reads the current JSON object, merges only
// the top-level keys this struct owns (nested objects are replaced whole), and
// atomically rewrites. See ConfigMerge.swift for the merge machinery.

/// One browser the app has discovered (or that appears in config). Treated as
/// read-only truth by hosts and the extension.
public struct KnownBrowser: Codable, Sendable {
    public let slug: String
    public let name: String
    public let bundleId: String
    public let installed: Bool

    public init(slug: String, name: String, bundleId: String, installed: Bool) {
        self.slug = slug
        self.name = name
        self.bundleId = bundleId
        self.installed = installed
    }

    // Defensive decode: a single malformed entry (missing name/bundleId/
    // installed) degrades to blanks/false rather than failing the whole array.
    // `slug` is the only truly required field.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.slug = (try? c.decode(String.self, forKey: .slug)) ?? ""
        self.name = (try? c.decode(String.self, forKey: .name)) ?? ""
        self.bundleId = (try? c.decode(String.self, forKey: .bundleId)) ?? ""
        self.installed = (try? c.decode(Bool.self, forKey: .installed)) ?? false
    }
}

// MARK: - v2 nested config objects

/// Resource-saver ("sleep") configuration. See PROTOCOL.md `sleep`.
public struct SleepConfig: Codable, Sendable {
    public var enabled: Bool
    public var afterMinutes: Int
    public var audioGuard: Bool
    public var formGuard: Bool
    public var localGuard: Bool   // skip file: and localhost/loopback pages
    public var tint: String        // "gray" | "purple" | "#rrggbb"
    public var whitelist: [String] // domains never auto-slept (lowercased hosts)

    public init(
        enabled: Bool = false,
        afterMinutes: Int = 30,
        audioGuard: Bool = true,
        formGuard: Bool = true,
        localGuard: Bool = true,
        tint: String = "purple",
        whitelist: [String] = []
    ) {
        self.enabled = enabled
        self.afterMinutes = afterMinutes
        self.audioGuard = audioGuard
        self.formGuard = formGuard
        self.localGuard = localGuard
        self.tint = tint
        self.whitelist = whitelist
    }

    public static let defaults = SleepConfig()

    // Per-field defensive decode over `.defaults`.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = SleepConfig.defaults
        self.enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? d.enabled
        self.afterMinutes = (try? c.decode(Int.self, forKey: .afterMinutes)) ?? d.afterMinutes
        self.audioGuard = (try? c.decode(Bool.self, forKey: .audioGuard)) ?? d.audioGuard
        self.formGuard = (try? c.decode(Bool.self, forKey: .formGuard)) ?? d.formGuard
        self.localGuard = (try? c.decode(Bool.self, forKey: .localGuard)) ?? d.localGuard
        self.tint = (try? c.decode(String.self, forKey: .tint)) ?? d.tint
        self.whitelist = (try? c.decode([String].self, forKey: .whitelist)) ?? d.whitelist
    }
}

/// Search engine used by BOTH the palette and the lil hover-bar omnibox.
/// See PROTOCOL.md `searchEngine`. `provider` is the explicit Settings
/// selection; `name`/`template` are what palette and hoverbar consume.
public struct SearchEngineConfig: Codable, Equatable, Sendable {
    public var name: String
    public var template: String   // contains "%s" when committed
    /// Explicit Settings selection (`google`, `ddg`, `bing`, `kagi`,
    /// `startpage`, `custom`). Never inferred from `template`.
    public var provider: String

    private enum CodingKeys: String, CodingKey {
        case name, template, provider
    }

    public init(
        name: String = SearchProviders.startpage.name,
        template: String = SearchProviders.startpageTemplate,
        provider: String? = nil
    ) {
        self.name = name
        self.template = template
        if let provider, !provider.isEmpty {
            self.provider = provider
        } else {
            self.provider = SearchProviders.idMatching(name: name)
        }
    }

    public static let defaults = SearchEngineConfig()

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = SearchEngineConfig.defaults
        self.name = (try? c.decode(String.self, forKey: .name)) ?? d.name
        self.template = (try? c.decode(String.self, forKey: .template)) ?? d.template
        // Missing `provider` on an existing file: the stored `name` is the
        // explicit identity. Never recover selection by matching `template`.
        if let stored = try? c.decode(String.self, forKey: .provider), !stored.isEmpty {
            self.provider = stored
        } else {
            self.provider = SearchProviders.idMatching(name: self.name)
        }
    }

    /// Build a search URL for `query` (PROTOCOL.md *URL intent*): the trimmed
    /// query, encoded as one query value, replaces every `%s`. Falls back to
    /// the default (Startpage) template if this one has no `%s`. Used by the
    /// palette and (mirrored) the extension.
    public func searchURL(for query: String) -> String {
        let trimmed = query.trimmingWhitespace()
        let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: Self.queryValueCharacters) ?? trimmed
        let tmpl = template.contains("%s") ? template : SearchEngineConfig.defaults.template
        return tmpl.replacingOccurrences(of: "%s", with: encoded)
    }

    /// The characters a query value keeps as typed: JavaScript's
    /// `encodeURIComponent` set, which the hoverbar encodes with, so `&`, `+`
    /// and `=` stay inside the value (`R&D` → `R%26D`).
    private static let queryValueCharacters = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
    )
}

/// Hover-bar appearance. See PROTOCOL.md `hoverBar`.
public struct HoverBarConfig: Codable, Sendable {
    public var style: String     // "glass" | "solid"
    public var tint: String?     // optional "#rrggbb"

    /// Hover-reveal zone height in pixels (v0.4, issue #12). Zero disables
    /// mouse reveal while ⌘L still reveals the bar. Always clamped into
    /// `revealHeightRange` — this model is the single clamp site ("before
    /// use"), so hosts reading the file and app broadcasts both carry an
    /// in-range value and consumers never re-clamp.
    public var revealHeight: Int {
        didSet { revealHeight = Self.clampRevealHeight(revealHeight) }
    }

    public static let defaultRevealHeight = 15
    public static let revealHeightRange = 0...48

    public static func clampRevealHeight(_ value: Int) -> Int {
        min(max(value, revealHeightRange.lowerBound), revealHeightRange.upperBound)
    }

    // Explicit CodingKeys: both init(from:) and encode(to:) are custom.
    private enum CodingKeys: String, CodingKey {
        case style, tint, revealHeight
    }

    public init(
        style: String = "glass",
        tint: String? = nil,
        revealHeight: Int = HoverBarConfig.defaultRevealHeight
    ) {
        self.style = style
        self.tint = tint
        self.revealHeight = HoverBarConfig.clampRevealHeight(revealHeight)
    }

    public static let defaults = HoverBarConfig()

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = HoverBarConfig.defaults
        self.style = (try? c.decode(String.self, forKey: .style)) ?? d.style
        // tint is nullable: absent OR explicit null both decode to nil.
        self.tint = (try? c.decodeIfPresent(String.self, forKey: .tint)) ?? d.tint
        let rawReveal = (try? c.decode(Int.self, forKey: .revealHeight)) ?? d.revealHeight
        self.revealHeight = HoverBarConfig.clampRevealHeight(rawReveal)
    }

    // Encode tint only when present so we never emit an explicit `null`.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(style, forKey: .style)
        try c.encodeIfPresent(tint, forKey: .tint)
        try c.encode(revealHeight, forKey: .revealHeight)
    }
}

/// How far back palette history and hoverbar suggestions reach (issue #43).
/// See PROTOCOL.md `history`.
public struct HistoryConfig: Codable, Equatable, Sendable {
    /// Whole days; 0 means everything the browser retains. Chromium itself
    /// expires history after 90 days, so a longer window only helps browsers
    /// that keep more.
    public var windowDays: Int

    public init(windowDays: Int = 90) {
        self.windowDays = windowDays
    }

    public static let defaults = HistoryConfig()

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A negative or non-integer window is unusable; it takes the default
        // rather than silently becoming "All".
        if let raw = try? c.decode(Int.self, forKey: .windowDays), raw >= 0 {
            self.windowDays = raw
        } else {
            self.windowDays = Self.defaults.windowDays
        }
    }
}

/// How a multi-word palette query matches history (issue #43).
public enum PaletteWordMatch: String, Codable, CaseIterable, Sendable {
    /// Every word, in any order, anywhere in host, title, or URL (#42).
    case anyOrder = "any-order"
    /// The whole query as one string — the matching before #42.
    case phrase
}

/// What the palette shows before the user types (issue #45).
public enum PaletteOpening: String, Codable, CaseIterable, Sendable {
    /// Sites by frecency, the order typed text also ranks by.
    case frecent
    /// Sites by last visit.
    case recent
    /// Sites by visit count.
    case mostVisited = "most-visited"
    /// The field alone.
    case empty
}

/// Where the Search row sits among typed results (issue #45).
public enum PaletteSearchRow: String, Codable, CaseIterable, Sendable {
    /// Above history, so Return on plain text searches.
    case first
    /// Below history, so Return on plain text opens the best match.
    case last
}

/// Palette appearance and matching. See PROTOCOL.md `palette`.
public struct PaletteConfig: Codable, Equatable, Sendable {
    /// Rows the palette shows, counting every row (Open, Search, Settings,
    /// history). Always clamped into `maxResultsRange`: this model is the
    /// single clamp site, like `HoverBarConfig.revealHeight`.
    public var maxResults: Int {
        didSet { maxResults = Self.clampMaxResults(maxResults) }
    }
    public var wordMatch: PaletteWordMatch
    public var opening: PaletteOpening
    public var searchRow: PaletteSearchRow

    public static let defaultMaxResults = 8
    public static let maxResultsRange = 4...12

    public static func clampMaxResults(_ value: Int) -> Int {
        min(max(value, maxResultsRange.lowerBound), maxResultsRange.upperBound)
    }

    private enum CodingKeys: String, CodingKey {
        case maxResults, wordMatch, opening, searchRow
    }

    public init(
        maxResults: Int = PaletteConfig.defaultMaxResults,
        wordMatch: PaletteWordMatch = .anyOrder,
        opening: PaletteOpening = .frecent,
        searchRow: PaletteSearchRow = .first
    ) {
        self.maxResults = PaletteConfig.clampMaxResults(maxResults)
        self.wordMatch = wordMatch
        self.opening = opening
        self.searchRow = searchRow
    }

    public static let defaults = PaletteConfig()

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = PaletteConfig.defaults
        let rawMax = (try? c.decode(Int.self, forKey: .maxResults)) ?? d.maxResults
        self.maxResults = PaletteConfig.clampMaxResults(rawMax)
        self.wordMatch = (try? c.decode(PaletteWordMatch.self, forKey: .wordMatch)) ?? d.wordMatch
        self.opening = (try? c.decode(PaletteOpening.self, forKey: .opening)) ?? d.opening
        self.searchRow = (try? c.decode(PaletteSearchRow.self, forKey: .searchRow)) ?? d.searchRow
    }
}

/// The full user config.
public struct LilConfig: Codable, Sendable {
    public var version: Int
    public var primaryBrowser: String   // browser-installation slug
    public var paletteAnchor: String    // "top-center" | "top-right"
    public var linkBehavior: String     // "same-lil" | "new-lil"
    public var ephemeralDefault: String // "never" | "6h" | "12h" | "24h" | "quit"
    public var sleep: SleepConfig
    public var searchEngine: SearchEngineConfig
    public var hoverBar: HoverBarConfig
    public var history: HistoryConfig
    public var palette: PaletteConfig
    /// The palette's global shortcut; nil means the channel's default
    /// (`LilChannel.defaultPaletteShortcut`), so a changed default reaches
    /// everyone who never recorded their own.
    public var paletteShortcut: KeyShortcut?
    public var knownBrowsers: [KnownBrowser]

    public init(
        version: Int,
        primaryBrowser: String,
        paletteAnchor: String,
        linkBehavior: String,
        ephemeralDefault: String,
        sleep: SleepConfig,
        searchEngine: SearchEngineConfig,
        hoverBar: HoverBarConfig,
        history: HistoryConfig = .defaults,
        palette: PaletteConfig = .defaults,
        paletteShortcut: KeyShortcut? = nil,
        knownBrowsers: [KnownBrowser]
    ) {
        self.version = version
        self.primaryBrowser = primaryBrowser
        self.paletteAnchor = paletteAnchor
        self.linkBehavior = linkBehavior
        self.ephemeralDefault = ephemeralDefault
        self.sleep = sleep
        self.searchEngine = searchEngine
        self.hoverBar = hoverBar
        self.history = history
        self.palette = palette
        self.paletteShortcut = paletteShortcut
        self.knownBrowsers = knownBrowsers
    }

    /// Built-in defaults (schema v3): helium / top-center / new-lil /
    /// never / sleep-off / Startpage / glass / 90-day history / 8 any-order
    /// palette rows / [].
    public static let defaults = LilConfig(
        version: 3,
        primaryBrowser: "helium",
        paletteAnchor: "top-center",
        linkBehavior: "new-lil",
        ephemeralDefault: "never",
        sleep: .defaults,
        searchEngine: .defaults,
        hoverBar: .defaults,
        knownBrowsers: []
    )

    // Decode into optionals, then merge each field over `.defaults`. Any field
    // absent or of the wrong type falls back individually; a top-level failure
    // is handled by `load()` returning `.defaults`.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = LilConfig.defaults
        self.version = (try? c.decode(Int.self, forKey: .version)) ?? d.version
        self.primaryBrowser = (try? c.decode(String.self, forKey: .primaryBrowser))
            ?? (try? c.decode(String.self, forKey: .defaultBrowser))
            ?? d.primaryBrowser
        self.paletteAnchor = (try? c.decode(String.self, forKey: .paletteAnchor)) ?? d.paletteAnchor
        self.linkBehavior = (try? c.decode(String.self, forKey: .linkBehavior)) ?? d.linkBehavior
        self.ephemeralDefault = (try? c.decode(String.self, forKey: .ephemeralDefault)) ?? d.ephemeralDefault
        self.sleep = (try? c.decode(SleepConfig.self, forKey: .sleep)) ?? d.sleep
        self.searchEngine = (try? c.decode(SearchEngineConfig.self, forKey: .searchEngine)) ?? d.searchEngine
        self.hoverBar = (try? c.decode(HoverBarConfig.self, forKey: .hoverBar)) ?? d.hoverBar
        self.history = (try? c.decode(HistoryConfig.self, forKey: .history)) ?? d.history
        self.palette = (try? c.decode(PaletteConfig.self, forKey: .palette)) ?? d.palette
        self.paletteShortcut = try? c.decode(KeyShortcut.self, forKey: .paletteShortcut)
        self.knownBrowsers = (try? c.decode([KnownBrowser].self, forKey: .knownBrowsers)) ?? d.knownBrowsers
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case primaryBrowser
        case defaultBrowser // v0.3 read compatibility; never encoded by v0.4
        case paletteAnchor
        case linkBehavior
        case ephemeralDefault
        case sleep
        case searchEngine
        case hoverBar
        case history
        case palette
        case paletteShortcut
        case knownBrowsers
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(version, forKey: .version)
        try c.encode(primaryBrowser, forKey: .primaryBrowser)
        try c.encode(paletteAnchor, forKey: .paletteAnchor)
        try c.encode(linkBehavior, forKey: .linkBehavior)
        try c.encode(ephemeralDefault, forKey: .ephemeralDefault)
        try c.encode(sleep, forKey: .sleep)
        try c.encode(searchEngine, forKey: .searchEngine)
        try c.encode(hoverBar, forKey: .hoverBar)
        try c.encode(history, forKey: .history)
        try c.encode(palette, forKey: .palette)
        try c.encodeIfPresent(paletteShortcut, forKey: .paletteShortcut)
        try c.encode(knownBrowsers, forKey: .knownBrowsers)
    }

    // MARK: - Location

    /// `~/.lilchromium/config.json`.
    public static var fileURL: URL {
        LilPaths.stateDir.appendingPathComponent("config.json", isDirectory: false)
    }

    /// True if config.json is present on disk (used for first-run onboarding).
    public static var fileExists: Bool {
        FileManager.default.fileExists(atPath: fileURL.path)
    }

    // MARK: - Load / Save

    /// Read ~/.lilchromium/config.json. Returns `.defaults` on any failure
    /// (missing file, unreadable, undecodable). Per-field defaults are applied
    /// by the defensive decoder above. Never throws.
    public static func load() -> LilConfig {
        let url = fileURL
        guard let data = try? Data(contentsOf: url) else { return .defaults }
        guard let cfg = try? JSONDecoder().decode(LilConfig.self, from: data) else {
            return .defaults
        }
        return cfg
    }

    /// Atomically write the config, PRESERVING any unknown fields already in the
    /// file. Reads the current JSON object (if any), merges only the top-level
    /// keys this struct owns (nested objects replaced whole), and atomically
    /// rewrites (tmp file + rename). Best-effort: swallows errors so a transient
    /// FS problem never crashes the caller. Ensures the state dir exists first.
    ///
    /// See ConfigMerge.mergedJSONData / atomicWrite — the same machinery the host
    /// uses for whitelist-op merges.
    public func save() {
        LilPaths.ensureStateDir()
        let url = LilConfig.fileURL

        // Read whatever is on disk so unknown fields survive the rewrite.
        let existing = (try? Data(contentsOf: url))
        guard let merged = ConfigMerge.mergedJSONData(existing: existing, applying: self) else {
            return
        }
        ConfigMerge.atomicWrite(merged, to: url)
    }
}
