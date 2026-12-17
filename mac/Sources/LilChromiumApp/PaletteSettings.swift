import LilShared
import SwiftUI

/// Where the palette sits, what opens it, and what it lists.
struct PaletteSettings: View {
    @ObservedObject private var store = SettingsStore.shared

    var body: some View {
        Form {
            Section {
                ShortcutRow(title: "Shortcut", defaultShortcut: defaultShortcut) { shortcut in
                    // The default is stored as "none recorded", so it can change
                    // with the app.
                    store.config.paletteShortcut = shortcut == defaultShortcut ? nil : shortcut
                }
                Picker("Position", selection: $store.config.paletteAnchor) {
                    Text("Centered near top").tag("top-center")
                    Text("Top right").tag("top-right")
                }
                LabeledContent("Rows shown") {
                    HStack {
                        Text("\(store.config.palette.maxResults)")
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        Stepper("Rows shown", value: $store.config.palette.maxResults,
                                in: PaletteConfig.maxResultsRange)
                            .labelsHidden()
                            .accessibilityValue("\(store.config.palette.maxResults) rows")
                    }
                }
            }
            Section("Results") {
                Picker("Before you type", selection: $store.config.palette.opening) {
                    Text("Frequent & recent sites").tag(PaletteOpening.frecent)
                    Text("Recent sites").tag(PaletteOpening.recent)
                    Text("Top sites").tag(PaletteOpening.mostVisited)
                    Text("Nothing").tag(PaletteOpening.empty)
                }
                Picker(selection: $store.config.palette.searchRow) {
                    Text("Above history").tag(PaletteSearchRow.first)
                    Text("Below history").tag(PaletteSearchRow.last)
                } label: {
                    Text("Search row")
                    Text(store.config.palette.searchRow == .first
                         ? "Return searches for what you typed."
                         : "Return opens the best match.")
                }
                Picker("Match words", selection: $store.config.palette.wordMatch) {
                    Text("In any order").tag(PaletteWordMatch.anyOrder)
                    Text("As one phrase").tag(PaletteWordMatch.phrase)
                }
                Picker(selection: $store.config.history.windowDays) {
                    ForEach(historyWindowChoices, id: \.self) { days in
                        Text(days == 0 ? "All history" : "Past \(days) days").tag(days)
                    }
                } label: {
                    Text("Search history from")
                    Text((1...90).contains(store.config.history.windowDays)
                         ? "Also limits hoverbar suggestions."
                         : "Most browsers keep about 90 days.")
                }
            }
        }
    }

    private var defaultShortcut: KeyShortcut { LilChannel.current.defaultPaletteShortcut }

    /// The offered windows, shortest first and All (0) last, plus any
    /// hand-edited value so the picker never shows a blank selection.
    private var historyWindowChoices: [Int] {
        Set([7, 30, 90, store.config.history.windowDays]).subtracting([0]).sorted() + [0]
    }
}
