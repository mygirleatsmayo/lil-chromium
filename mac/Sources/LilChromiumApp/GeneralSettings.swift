import LilShared
import SwiftUI

/// What Lil Chromium does as an app.
struct GeneralSettings: View {
    @ObservedObject private var store = SettingsStore.shared
    @ObservedObject private var system = SystemStatus.shared
    @ObservedObject private var monitor = ConnectionMonitor.shared

    var body: some View {
        Form {
            Section {
                PrimaryBrowserPicker(store: store) {
                    Text("Primary browser")
                    if let connection = monitor.connection, !connection.isConnected {
                        Text(connection.summary + ".")
                    } else {
                        Text("New lils open here.")
                    }
                }
                if monitor.connection?.primary == .extensionMissing {
                    LabeledContent("Extension") {
                        Button("Set Up Extension…") { BrowserConnection.Fix.setUpExtension.perform() }
                    }
                }
                SearchEngineSettings(store: store)
            }
            Section {
                LabeledContent("Default browser") {
                    if system.isDefaultBrowser {
                        Text(LilChannel.current.displayName)
                    } else {
                        Button("Set as Default…") { Task { await system.becomeDefaultBrowser() } }
                            .accessibilityLabel("Set \(LilChannel.current.displayName) as the default browser")
                    }
                }
                if let problem = system.defaultBrowserProblem { ProblemLine(problem: problem) }

                Toggle("Open at login", isOn: Binding(
                    get: { system.opensAtLogin },
                    set: { system.setOpensAtLogin($0) }))
                if let problem = system.loginItemProblem { ProblemLine(problem: problem) }
            }
        }
    }
}

/// Provider picker + Custom draft. Selection is the stored `provider` id, not a
/// template match. The draft lives in this view so a refresh of the config
/// cannot overwrite text the user is still typing; a reload starts it over.
/// Paste uses the standard field editor via MainMenu's nil-targeted Edit menu —
/// no custom paste path.
private struct SearchEngineSettings: View {
    @ObservedObject var store: SettingsStore
    @State private var editor: SearchEngineEditor

    init(store: SettingsStore) {
        self.store = store
        _editor = State(initialValue: SearchEngineEditor(config: store.config.searchEngine))
    }

    var body: some View {
        Picker("Search engine", selection: providerBinding) {
            ForEach(SearchProviders.all) { preset in
                Text(preset.name).tag(preset.id)
            }
        }
        .onChange(of: store.reloadToken) { _ in
            editor = SearchEngineEditor(config: store.config.searchEngine)
        }
        if editor.showsCustomField {
            TextField(text: draftBinding, prompt: Text(verbatim: "https://example.com/search?q=%s")) {
                Text("Search URL")
                if editor.showsInvalidDraftExplanation {
                    Text("Put %s where the query goes.").foregroundStyle(.red)
                }
            }
            .autocorrectionDisabled()
            .onSubmit { persistIfNeeded() }
        }
    }

    private var providerBinding: Binding<String> {
        Binding(
            get: { editor.selectedProviderID },
            set: { id in
                editor.selectProvider(id)
                persistIfNeeded()
            }
        )
    }

    private var draftBinding: Binding<String> {
        Binding(
            get: { editor.customDraft },
            set: { text in
                editor.updateCustomDraft(text)
                persistIfNeeded()
            }
        )
    }

    private func persistIfNeeded() {
        if store.config.searchEngine != editor.config {
            store.config.searchEngine = editor.config
        }
    }
}
