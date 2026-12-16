import LilShared
import SwiftUI

/// Lil Nap. The tint also applies to a nap the user starts by hand, so it stays
/// on when automatic naps are off.
struct LilNapSettings: View {
    @ObservedObject private var store = SettingsStore.shared
    @State private var newDomain = ""

    /// Hit area for the icon-only row controls. Scales with Dynamic Type so the
    /// target grows with the text it sits beside.
    @ScaledMetric(relativeTo: .body) private var rowControlSide = 22.0

    var body: some View {
        Form {
            Section {
                Toggle(isOn: $store.config.sleep.enabled) {
                    Text("Let idle lils nap")
                    Text("A napping lil frees its page’s memory. Click it to wake it.")
                }
                Picker("Lil Nap after", selection: $store.config.sleep.afterMinutes) {
                    ForEach(minuteChoices, id: \.self) { Text("\($0) minutes").tag($0) }
                }
                .disabled(!store.config.sleep.enabled)
                TintEditor(
                    committed: tint,
                    reloadToken: store.reloadToken,
                    label: "Tint",
                    offersNoTint: false
                )
            }
            Section("Never nap") {
                Toggle("Lils playing audio", isOn: $store.config.sleep.audioGuard)
                Toggle("Lils with unsaved form input", isOn: $store.config.sleep.formGuard)
                Toggle("Files on this Mac and localhost pages", isOn: $store.config.sleep.localGuard)
                ForEach(store.config.sleep.whitelist, id: \.self, content: domainRow)
                HStack {
                    TextField("Website", text: $newDomain, prompt: Text(verbatim: "example.com"))
                        .autocorrectionDisabled()
                        .onSubmit(addDomain)
                    Button("Add", action: addDomain)
                        .disabled(ConfigMerge.normalizedDomain(newDomain).isEmpty)
                        .accessibilityLabel("Add website")
                }
            }
            .disabled(!store.config.sleep.enabled)
        }
    }

    /// macOS has no reliable swipe-to-delete, so each row has its own button.
    private func domainRow(_ domain: String) -> some View {
        HStack {
            Text(domain)
            Spacer()
            Button {
                store.config.sleep.whitelist.removeAll { $0 == domain }
            } label: {
                Image(systemName: "minus.circle.fill")
                    .foregroundStyle(.secondary)
                    .frame(width: rowControlSide, height: rowControlSide)
                    .contentShape(.rect)
            }
            .buttonStyle(.borderless)
            .help("Remove \(domain)")
            .accessibilityLabel("Remove \(domain)")
        }
    }

    private func addDomain() {
        let host = ConfigMerge.normalizedDomain(newDomain)
        guard !host.isEmpty else { return }
        if !store.config.sleep.whitelist.contains(host) { store.config.sleep.whitelist.append(host) }
        newDomain = ""
    }

    /// Plus any hand-edited value, so the picker never shows a blank selection.
    private var minuteChoices: [Int] {
        Set([15, 30, 60, 120, store.config.sleep.afterMinutes]).sorted()
    }

    /// Hex for the shared editor. Named PROTOCOL tokens display as chips; a
    /// write is skipped when the stored value already shows as that hex so
    /// opening Settings does not rewrite `"purple"`/`"gray"`/`"grey"`. Unusable
    /// `""`/`"none"` display as graphite via the getter fallback but are not
    /// that hex, so a graphite click writes `#8e8e93`.
    private var tint: Binding<String?> {
        Binding(
            get: {
                TintValue.committedHex(fromSleep: store.config.sleep.tint)
                    ?? TintPreset.graphite.hex
            },
            set: { newHex in
                guard let stored = TintValue.sleepTintIfChanged(
                    from: store.config.sleep.tint, committing: newHex
                ) else { return }
                store.config.sleep.tint = stored
            }
        )
    }
}
