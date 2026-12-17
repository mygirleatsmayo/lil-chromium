import AppKit
import LilShared

/// A key with its modifiers, as the palette matches and shows it.
struct PaletteKeys: Equatable {
    let key: String
    let modifiers: NSEvent.ModifierFlags

    static let actions = PaletteKeys(key: "k", modifiers: .command)
    static let allowAccess = PaletteKeys(key: "a", modifiers: [.command, .shift])
    static let openInPrimary = PaletteKeys(key: "o", modifiers: .command)
    static let copyURL = PaletteKeys(key: "c", modifiers: .command)
    static let remove = PaletteKeys(key: "x", modifiers: .control)
    static let undo = PaletteKeys(key: "z", modifiers: .command)
    static let tab = PaletteKeys(key: "⇥", modifiers: [])

    /// Return with a palette chord.
    static func `return`(_ chord: PaletteReturnChord) -> PaletteKeys {
        var modifiers: NSEvent.ModifierFlags = []
        if chord.contains(.control) { modifiers.insert(.control) }
        if chord.contains(.option) { modifiers.insert(.option) }
        if chord.contains(.shift) { modifiers.insert(.shift) }
        if chord.contains(.command) { modifiers.insert(.command) }
        return PaletteKeys(key: "⏎", modifiers: modifiers)
    }

    /// One keycap per key, modifiers in the order macOS menus use.
    var caps: [String] {
        let glyphs: [(NSEvent.ModifierFlags, String)] = [(.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘")]
        return glyphs.filter { modifiers.contains($0.0) }.map(\.1) + [key.uppercased()]
    }

    /// VoiceOver reads the glyphs by name only some of the time.
    var spoken: String {
        let names = ["⌃": "Control", "⌥": "Option", "⇧": "Shift", "⌘": "Command", "⏎": "Return", "⇥": "Tab"]
        return caps.map { names[$0] ?? $0 }.joined(separator: "-")
    }

    init(key: String, modifiers: NSEvent.ModifierFlags) {
        self.key = key
        self.modifiers = modifiers
    }

    /// The command keys in a key-down event. Chrome's ⇧Fn⌫ is ⌃X here. The
    /// character is the one the layout gives with ⌘ held, as menus read it, so
    /// the keys also work on layouts with no Latin letters.
    // verified: macOS 27.0.1, 2026-12-16 probe — a field's delegate gets ⌘Return
    // as `noop:`, not `insertNewline:`, so it has to be read here.
    init?(_ event: NSEvent) {
        guard event.type == .keyDown else { return nil }
        let modifiers = event.modifierFlags.intersection([.command, .control, .option, .shift])
        if event.specialKey == .deleteForward, modifiers == .shift {
            self = .remove
        } else if modifiers.contains(.command), event.specialKey == .carriageReturn || event.specialKey == .enter {
            self = .return(PaletteReturnChord(modifiers))
        } else if !modifiers.isDisjoint(with: [.command, .control]),
                  let key = event.characters(byApplyingModifiers: .command)?.lowercased(), !key.isEmpty {
            self.init(key: key, modifiers: modifiers)
        } else {
            return nil
        }
    }
}

/// What a key does right now, as a hint names it.
struct PaletteHint: Equatable {
    let title: String
    let keys: PaletteKeys
}

/// A browser a palette row can open in.
struct PaletteBrowser: Equatable {
    let name: String
    let bundleId: String
}

/// The installed browsers: the Primary one, and the rest.
struct PaletteBrowsers: Equatable {
    var primary: PaletteBrowser?
    var others: [PaletteBrowser] = []

    static let none = PaletteBrowsers()

    private init() {}

    init(_ config: LilConfig) {
        for known in BrowserCatalog.installedChoices(from: config.knownBrowsers) {
            let browser = PaletteBrowser(name: known.name, bundleId: known.bundleId)
            if known.slug == config.primaryBrowser { primary = browser } else { others.append(browser) }
        }
    }
}

/// One thing ⌘K offers for a row (issue #58).
struct PaletteCommand: Equatable {

    enum Action: Equatable {
        case perform(PaletteAction)
        case openIn(PaletteBrowser)
        /// Shows its commands in place of the list.
        case choose([PaletteCommand])
        case copyURL
        case remove(PaletteRemoval)
    }

    enum Icon: Equatable {
        case symbol(String)
        case app(bundleId: String)
    }

    let action: Action
    let title: String
    let icon: Icon
    var keys: PaletteKeys?

    var isDestructive: Bool { if case .remove = action { true } else { false } }

    /// The commands whose title has every typed word. Filtering reaches inside
    /// a submenu, and the groups no longer matter.
    static func matching(_ text: String, in groups: [[PaletteCommand]]) -> [[PaletteCommand]] {
        let words = text.split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return groups }
        let all = groups.joined().flatMap { command -> [PaletteCommand] in
            if case .choose(let inner) = command.action { inner } else { [command] }
        }
        let found = all.filter { command in words.allSatisfy { command.title.localizedStandardContains($0) } }
        return found.isEmpty ? [] : [found]
    }
}

extension PaletteModel {

    /// What ⌘K offers for `row`, in groups. Each command's keys also work
    /// without opening it, so this list is the only place that says which
    /// commands a row has. The first two are Return and ⌘Return.
    func commands(for row: PaletteRow, query: String, browsers: PaletteBrowsers) -> [[PaletteCommand]] {
        func onReturn(_ chord: PaletteReturnChord, _ symbol: String) -> PaletteCommand? {
            action(for: query, selectedRow: row, chord: chord).map {
                PaletteCommand(action: .perform($0), title: $0.hint.title, icon: .symbol(symbol), keys: $0.hint.keys)
            }
        }
        if row.kind == .settings { return [[onReturn(.plain, "gearshape")].compactMap { $0 }] }

        let verb = row.kind == .search ? "Search" : "Open"
        func open(in browser: PaletteBrowser, keys: PaletteKeys? = nil) -> PaletteCommand {
            PaletteCommand(action: .openIn(browser), title: "\(verb) in \(browser.name)",
                           icon: .app(bundleId: browser.bundleId), keys: keys)
        }
        var elsewhere = browsers.others.map { open(in: $0) }
        if elsewhere.count > 1 {
            elsewhere = [PaletteCommand(action: .choose(elsewhere), title: "\(verb) in", icon: .symbol("square.on.square"))]
        }
        let groups = [
            [
                onReturn(.plain, row.kind == .search ? "magnifyingglass" : "macwindow"),
                onReturn([.command], "eyeglasses"),
                browsers.primary.map { open(in: $0, keys: .openInPrimary) },
            ].compactMap { $0 } + elsewhere,
            row.kind == .search ? [] : [
                PaletteCommand(action: .copyURL, title: "Copy URL", icon: .symbol("doc.on.doc"), keys: .copyURL)
            ],
            removal(of: row).map {
                [PaletteCommand(action: .remove($0), title: $0.commandTitle, icon: .symbol("trash"), keys: .remove)]
            } ?? [],
        ]
        return groups.filter { !$0.isEmpty }
    }
}
