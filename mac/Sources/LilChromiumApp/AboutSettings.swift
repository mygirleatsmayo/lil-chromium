import LilShared
import SwiftUI

struct AboutSettings: View {
    private static let repository = URL(string: "https://github.com/mygirleatsmayo/lil-chromium")!

    var body: some View {
        Form {
            Section {
                AppHeader(title: LilChannel.current.displayName, subtitle: version.map { "Version \($0)" })
                    .textSelection(.enabled)
            }
            Section {
                LabeledContent("Setup") {
                    Button("Open Welcome") { WelcomeWindowController.show() }
                }
                LabeledContent("Source code") {
                    Link("GitHub", destination: Self.repository)
                }
                LabeledContent("Problems and ideas") {
                    Link("Open an Issue", destination: Self.repository.appendingPathComponent("issues/new"))
                }
            }
        }
    }

    /// "0.4.2 (488, 0ddd6f1)", from Info.plist (`make app`); nil outside a bundle.
    private var version: String? {
        let info = { Bundle.main.object(forInfoDictionaryKey: $0) as? String }
        guard let version = info("CFBundleShortVersionString") else { return nil }
        let build = [info("CFBundleVersion"), info("LilCommit")].compactMap { $0 }.joined(separator: ", ")
        return build.isEmpty ? version : "\(version) (\(build))"
    }
}

/// The app icon over a title. Shared by About and Welcome.
struct AppHeader: View {
    let title: String
    let subtitle: String?

    @ScaledMetric(relativeTo: .title) private var iconSide = 72.0

    var body: some View {
        VStack(spacing: 6) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .scaledToFit()
                .frame(width: iconSide, height: iconSide)
                .accessibilityHidden(true)
            Text(title)
                .font(.title2.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            if let subtitle {
                Text(subtitle)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }
}
