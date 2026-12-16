import Foundation

/// Which Lil Chromium this process belongs to. A channel build runs beside the
/// stable app and shares nothing with it. `scripts/channel.sh` is the other
/// half: it names the bundle, extension and native host, and stamps
/// `LilChannel` into Info.plist. The stable app has no such key.
public struct LilChannel: Sendable, Equatable {
    /// `nil` is the stable app.
    public let name: String?

    public init(name: String?) {
        self.name = name
    }

    /// verified: macOS 27, 2026-12-15 — the host is a second executable in the
    /// app's Contents/MacOS, and its `Bundle.main` is the app, so one Info.plist
    /// answers for both processes.
    public static let current = LilChannel(name: Bundle.main.object(forInfoDictionaryKey: "LilChannel") as? String)

    public var displayName: String {
        name.map { "Lil Chromium \($0.capitalized)" } ?? "Lil Chromium"
    }

    public var bundleId: String { "com.lilchromium.\(name ?? "app")" }

    /// Scheme of the app-owned Settings URL.
    public var settingsScheme: String { "lilchromium\(suffix)" }

    /// State directory, relative to the home directory.
    public var stateDirectoryName: String { ".lilchromium\(suffix)" }

    private var suffix: String { name.map { "-\($0)" } ?? "" }
}
