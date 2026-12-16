import LilShared
import SwiftUI

/// What a lil does, and how its hoverbar looks.
struct LilSettings: View {
    @ObservedObject private var store = SettingsStore.shared

    var body: some View {
        Form {
            Section {
                Picker(selection: $store.config.linkBehavior) {
                    Text("Open in a new lil").tag("new-lil")
                    Text("Open in the same lil").tag("same-lil")
                } label: {
                    Text("New-window links")
                    Text(store.config.linkBehavior == "same-lil"
                         ? "Can break some sign-in popups."
                         : "⌘-click opens the link in the same lil.")
                }
                Picker("Close lils automatically", selection: $store.config.ephemeralDefault) {
                    Text("Never").tag("never")
                    Text("After 6 hours idle").tag("6h")
                    Text("After 12 hours idle").tag("12h")
                    Text("After 24 hours idle").tag("24h")
                    Text("When the browser quits").tag("quit")
                }
            }
            Section("Hoverbar") {
                Picker("Style", selection: $store.config.hoverBar.style) {
                    Text("Glass").tag("glass")
                    Text("Solid").tag("solid")
                }
                TintEditor(committed: tint, reloadToken: store.reloadToken, label: "Tint")
                LabeledContent {
                    HStack {
                        Slider(value: revealHeight, in: revealRange) { Text("Reveal zone") }
                            .labelsHidden()
                            .frame(maxWidth: 180)
                            .accessibilityValue(revealDescription)
                        Text(revealDescription)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .frame(width: 40, alignment: .trailing)
                            .accessibilityHidden(true)
                    }
                } label: {
                    Text("Reveal zone")
                    Text("Pointer distance from the top edge.")
                }
            }
        }
    }

    private var revealDescription: String {
        let height = store.config.hoverBar.revealHeight
        return height == 0 ? "Off" : "\(height) px"
    }

    private var revealRange: ClosedRange<Double> {
        Double(HoverBarConfig.revealHeightRange.lowerBound)...Double(HoverBarConfig.revealHeightRange.upperBound)
    }

    /// Slider is Double; the model is Int pixels. Not the slider's own `step`,
    /// which draws a tick mark for each of the 49 values.
    private var revealHeight: Binding<Double> {
        Binding(get: { Double(store.config.hoverBar.revealHeight) },
                set: {
                    let height = Int($0.rounded())
                    guard height != store.config.hoverBar.revealHeight else { return }
                    store.config.hoverBar.revealHeight = height
                })
    }

    private var tint: Binding<String?> {
        Binding(
            get: { TintValue.committedHex(fromHoverBar: store.config.hoverBar.tint) },
            set: { newHex in
                let current = TintValue.committedHex(fromHoverBar: store.config.hoverBar.tint)
                guard current != newHex else { return }
                store.config.hoverBar.tint = TintValue.hoverBarStorage(fromCommitted: newHex)
            }
        )
    }
}
