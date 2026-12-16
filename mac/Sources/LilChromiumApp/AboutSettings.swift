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

    /// Info.plist (`make app`); nil when run outside a bundle.
    private var version: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    }
}

/// The glyph from the menu bar, large, over a title. Shared by About and Welcome,
/// so the app looks like one thing.
struct AppHeader: View {
    let title: String
    let subtitle: String?

    @ScaledMetric(relativeTo: .title) private var iconSide = 56.0

    var body: some View {
        VStack(spacing: 6) {
            Image(nsImage: StatusIcon.image())
                .resizable()
                .scaledToFit()
                .frame(width: iconSide, height: iconSide)
                .foregroundStyle(.tint)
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
