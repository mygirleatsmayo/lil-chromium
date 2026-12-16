import Testing
@testable import LilChromiumApp
@testable import LilShared

/// The status line has to name the real state and offer the one action that helps.
struct BrowserConnectionTests {

    private func connection(
        installed: Bool = true, running: Bool = true, servedBy: String? = nil
    ) -> BrowserConnection {
        var config = LilConfig.defaults
        config.primaryBrowser = "helium"
        config.knownBrowsers = [
            KnownBrowser(slug: "helium", name: "Helium", bundleId: "net.imput.helium", installed: installed),
            KnownBrowser(slug: "chrome", name: "Google Chrome", bundleId: "com.google.Chrome", installed: true),
        ]
        return .resolve(config: config, servedBy: servedBy) { $0 == "net.imput.helium" && running }
    }

    @Test func connectedPrimaryNeedsNoFix() {
        let connection = connection(servedBy: "helium")
        #expect(connection.summary == "Connected to Helium")
        #expect(connection.isConnected)
        #expect(connection.fix == nil)
    }

    @Test func eachBrokenStateNamesItsOwnFix() {
        #expect(connection().summary == "Not connected to Helium")
        #expect(connection().fix == .setUpExtension)
        #expect(connection(running: false).summary == "Helium isn’t running")
        #expect(connection(running: false).fix == .openBrowser(name: "Helium"))
        #expect(connection(installed: false, running: false).summary == "Helium isn’t installed")
        #expect(connection(installed: false, running: false).fix == .chooseBrowser)
    }

    @Test func aStandInIsNamedButThePrimaryStillNeedsFixing() {
        let connection = connection(running: false, servedBy: "chrome")
        #expect(connection.summary == "Helium isn’t running, using Google Chrome")
        #expect(!connection.isConnected)
        #expect(connection.fix == .openBrowser(name: "Helium"))
    }
}
