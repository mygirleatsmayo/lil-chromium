import Foundation
import Testing
@testable import LilChromiumApp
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

    @Test(arguments: ["opened", "denied", "failed", "stale"])
    func incognitoNeedsItsOwnConfirmation(reply: String) throws {
        let path = "/tmp/lil-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max)).sock"
        let server = SocketServer(path: path)
        try #require(server.bindAndListen().ok)
        defer { server.stop() }
        let request = try Fixture.decode(OpenMessage.self, from: "message-open-incognito")
        let denied = try Fixture.decode(IncognitoResultMessage.self, from: "message-incognito-result")
        server.onLine = { line, conn in
            guard let envelope = try? LilCodec.decodeLine(LilMessage.self, from: line),
                  let id = envelope.id else { return }
            #expect(envelope.type == request.type)
            let status: IncognitoResultMessage.Status = switch reply {
            case "denied": denied.status
            case "failed": .failed
            default: .opened
            }
            let result = IncognitoResultMessage(id: reply == "stale" ? "another" : id, status: status)
            if let line = try? LilCodec.encodeLine(result) { conn.writeLine(line) }
        }
        server.start()

        func send() throws {
            try RelayClient.sendOpen(url: request.url, left: 10, top: 20, incognito: true, targets: [("helium", path)])
        }
        if reply == "opened" {
            try send()
        } else if reply == "stale" {
            #expect(throws: RelayClient.RelayError.incognitoUnconfirmed) { try send() }
        } else {
            let status: IncognitoResultMessage.Status = reply == "denied" ? .incognitoDisabled : .failed
            #expect(throws: RelayClient.RelayError.incognitoFailed(status, browser: "helium")) { try send() }
        }
    }

    /// A normal window would keep a private link in its history. An app from
    /// before `open-incognito` asks with a plain `open`.
    @Test func anOlderAppsIncognitoLinkNeverOpensInANormalWindow() throws {
        let line = #"{"type":"open","url":"https://example.com/private","left":0,"top":0,"incognito":true}"#
        let open = try LilCodec.decode(OpenMessage.self, from: Data(line.utf8))

        #expect(Relay.fallback(for: open, browser: "helium") == nil)
    }
}
