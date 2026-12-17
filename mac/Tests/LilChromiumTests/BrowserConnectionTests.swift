import Foundation
import Testing
@testable import lilchromium_host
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

    @Test func anotherRequestCannotChangeWhichBrowserAnswered() throws {
        let path = "/tmp/lil-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max)).sock"
        let server = SocketServer(path: path)
        try #require(server.bindAndListen().ok)
        defer { server.stop() }
        server.onLine = { line, conn in
            guard let ping = try? LilCodec.decodeLine(PingMessage.self, from: line),
                  let reply = try? LilCodec.encodeLine(PongMessage(id: ping.id, extensionConnected: true))
            else { return }
            conn.writeLine(reply)
        }
        server.start()

        let servedBy = try RelayClient.ping(targets: [("helium", path)])
        _ = try RelayClient.ping(targets: [("chrome", path)])
        #expect(connection(servedBy: servedBy).summary == "Connected to Helium")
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
        #expect(connection.isConnected == false)
        #expect(connection.fix == .openBrowser(name: "Helium"))
    }
}
