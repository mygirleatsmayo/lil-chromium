import Testing
@testable import LilShared
@testable import lilchromium_host

/// The app counts an `open` as delivered once the host has it, so a link the
/// extension cannot take must still open, never sit in a queue nothing flushes.
struct HostOpenFallbackTests {

    @Test func aLinkTheExtensionCannotTakeOpensInTheHostsBrowser() throws {
        let open = OpenMessage(url: "https://example.com/a", left: 10, top: 20)

        let external = try #require(Relay.fallback(for: open, browser: "helium"))

        #expect(external.browser == "helium")
        #expect(external.url == "https://example.com/a")
        #expect(external.isLaunchable)
    }

    /// A normal window would keep a private link in its history.
    @Test func anIncognitoLinkNeverOpensInANormalWindow() {
        let open = OpenMessage(url: "https://example.com/private", left: 0, top: 0, incognito: true)

        #expect(Relay.fallback(for: open, browser: "helium") == nil)
    }
}
