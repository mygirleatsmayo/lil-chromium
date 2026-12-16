import LilShared

/// One Remove from History (issue #57): everything a row stands for. A page is
/// every URL history holds for it (PROTOCOL.md *Same page*); an origin row is
/// the whole site.
struct PaletteRemoval: Equatable {
    /// The row, which Undo selects again.
    let row: PaletteRow
    let origin: Ranking.Origin
    let isSite: Bool
    /// Page keys (`Ranking.URLParts.pageKey`).
    let pages: Set<String>
    /// The URLs to delete, spelled as history reported them.
    let urls: [String]
    /// The browser whose snapshot listed them.
    let browser: String

    /// What was removed, for "Removed …": the page's title, or how much of a
    /// site.
    var name: String {
        isSite && pages.count > 1 ? "\(pages.count) pages from \(origin.text)" : row.title
    }

    /// The ⌘K item, in title case.
    var commandTitle: String {
        isSite && pages.count > 1 ? "Remove \(pages.count) Pages from \(origin.text)" : "Remove from History"
    }
}

/// The removals a snapshot doesn't show yet. `chrome.history` can't restore
/// visits, so a removal waits, hidden and undoable, before the browser deletes
/// anything.
struct PaletteRemovals {

    private enum State: Equatable {
        /// Undoable; nothing is deleted.
        case waiting
        /// The browser was asked.
        case deleting
        /// The browser deleted it while this refresh was the newest. Any
        /// refresh up to it may have read history before the delete, so the
        /// removal stays hidden until a later one lands.
        case deleted(during: Int)
    }

    private var all: [(removal: PaletteRemoval, state: State)] = []

    var pages: Set<String> { all.reduce(into: []) { $0.formUnion($1.removal.pages) } }
    var origins: Set<Ranking.Origin> { Set(all.map(\.removal.origin)) }

    /// The removal Undo takes back: the last one still waiting.
    var undoable: PaletteRemoval? { all.last { $0.state == .waiting }?.removal }

    mutating func add(_ removal: PaletteRemoval) {
        all.append((removal, .waiting))
    }

    mutating func undo() -> PaletteRemoval? {
        guard let last = all.lastIndex(where: { $0.state == .waiting }) else { return nil }
        return all.remove(at: last).removal
    }

    /// Every waiting removal is now the browser's to delete.
    mutating func beginDeleting() -> [PaletteRemoval] {
        let waiting = all.filter { $0.state == .waiting }.map(\.removal)
        for i in all.indices where all[i].state == .waiting { all[i].state = .deleting }
        return waiting
    }

    /// The browser deleted `removals`, or it failed and their rows return.
    mutating func finishDeleting(_ removals: [PaletteRemoval], deleted: Bool, newestRefresh: Int) {
        for removal in removals {
            guard let i = all.firstIndex(where: { $0.removal == removal && $0.state == .deleting }) else { continue }
            if deleted { all[i].state = .deleted(during: newestRefresh) } else { all.remove(at: i) }
        }
    }

    /// A snapshot that `refresh` read is installed.
    mutating func snapshotInstalled(refresh: Int) {
        all.removeAll { if case .deleted(let during) = $0.state { refresh > during } else { false } }
    }
}
