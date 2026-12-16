import Foundation
import Testing
@testable import LilShared

/// `scripts/channel.sh` and `LilChannel` each spell out a build's identity. If
/// they drift, the app looks for a settings folder or bundle nothing installed.
struct ChannelTests {

    @Test(arguments: [nil, "next"])
    func scriptAndAppAgreeOnEveryChannel(name: String?) throws {
        let channel = LilChannel(name: name)
        let script = try identity(ofChannel: name)

        #expect(channel.displayName == script["DISPLAY_NAME"])
        #expect(channel.bundleId == script["BUNDLE_ID"])
        #expect(channel.settingsScheme == script["SETTINGS_SCHEME"])
        #expect("/home/\(channel.stateDirectoryName)" == script["STATE_DIR"])
    }

    @Test func aChannelSharesNothingWithTheStableApp() throws {
        let stable = try identity(ofChannel: nil)
        for (key, value) in try identity(ofChannel: "next") {
            #expect(value != stable[key], "\(key) is the same in both builds")
        }
    }

    /// The tests run outside any app bundle, so this is the default.
    @Test func noInfoPlistKeyMeansTheStableApp() {
        #expect(LilChannel.current == LilChannel(name: nil))
    }

    private func identity(ofChannel name: String?) throws -> [String: String] {
        let script = Fixture.directory.deletingLastPathComponent().appendingPathComponent("scripts/channel.sh")
        let keys = ["APP_PATH", "DISPLAY_NAME", "BUNDLE_ID", "HOST_NAME", "SETTINGS_SCHEME", "STATE_DIR", "EXTENSION_ID"]
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = ["-c", "source '\(script.path)'; for k in \(keys.joined(separator: " ")); do echo \"${!k}\"; done"]
        process.environment = ["HOME": "/home", "LIL_CHANNEL": name ?? ""]
        let output = Pipe()
        process.standardOutput = output
        try process.run()
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        #expect(process.terminationStatus == 0)
        return Dictionary(uniqueKeysWithValues: zip(keys, text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)))
    }
}
