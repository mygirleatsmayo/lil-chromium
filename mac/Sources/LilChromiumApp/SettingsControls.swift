import SwiftUI

/// A failure under the setting it belongs to, with the one action that fixes it.
struct ProblemLine: View {
    let problem: SystemStatus.Problem

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Label {
                Text(problem.message).fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill").symbolRenderingMode(.multicolor)
            }
            .font(.callout)
            Spacer()
            Button(problem.fix.title) { problem.fix.perform() }
        }
        .accessibilityElement(children: .contain)
    }
}

/// The browsers Launch Services found, bound to the Primary browser.
struct PrimaryBrowserPicker<Label: View>: View {
    @ObservedObject var store: SettingsStore
    @ViewBuilder let label: Label

    var body: some View {
        Picker(selection: $store.config.primaryBrowser) {
            // Without this the picker would show a blank selection.
            if store.primaryBrowserName == nil {
                Text("Choose…").tag(store.config.primaryBrowser)
            }
            ForEach(store.installedBrowsers, id: \.slug) { browser in
                Text(browser.name).tag(browser.slug)
            }
        } label: {
            label
        }
        .onChange(of: store.config.primaryBrowser) { _ in ConnectionMonitor.shared.refresh() }
    }
}

extension BrowserConnection.Fix {
    /// Do it. Setting up the extension is Welcome's job, choosing a browser is
    /// General's.
    @MainActor func perform() {
        switch self {
        case .setUpExtension: WelcomeWindowController.show()
        case .chooseBrowser: SettingsWindowController.show(.general)
        case .openBrowser: BrowserLauncher.openPrimaryBrowser()
        }
    }
}
