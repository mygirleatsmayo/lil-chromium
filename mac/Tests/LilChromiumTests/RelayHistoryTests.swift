import Foundation
import Testing
@testable import LilChromiumApp
@testable import LilShared
@testable import lilchromium_host

/// The palette's history snapshot over a real relay socket (issue #41): the
/// host's own `SocketServer` on one side, the app's `RelayClient` on the other.
struct RelayHistoryTests {

    @Test func onlyTheSameBrowserAndACapableHostCanRequestADelta() throws {
        let cursor = RelayClient.HistoryCursor(browser: "chrome", token: "snapshot-1")
        let query = HistoryQueryMessage.historyWindow(id: "q-2", cursor: cursor.token(for: "chrome"))
        let line = try LilCodec.encodeLine(query)
        #expect(try jsonObject(line)["allowDelta"] == nil)
        #expect(try jsonObject(Relay.historyRequest(line)) as NSDictionary ==
                jsonObject(Fixture.data("message-history-query-delta")) as NSDictionary)

        let other = HistoryQueryMessage.historyWindow(id: "q-1", cursor: cursor.token(for: "brave"))
        #expect(try jsonObject(Relay.historyRequest(LilCodec.encodeLine(other))) as NSDictionary ==
                jsonObject(Fixture.data("message-history-query-window")) as NSDictionary)

        let reply = try Fixture.decode(HistoryResultMessage.self, from: "message-history-result-delta")
        #expect(reply.delta == true)
        #expect(reply.windowStart == 1_692_224_000_000)
        #expect(reply.cursor == "snapshot-2")
        #expect(reply.items.first?.lastVisitTime == 1_699_999_999_999.75)
    }

    /// A full-window reply is tens of thousands of rows and several megabytes,
    /// and the browser may take seconds to gather it. Neither may turn it into
    /// an empty or cut-off result.
    @Test(.bug(id: 41)) func aSlowMultiMegabyteHistoryReplyArrivesIntact() throws {
        let count = 30_000
        let items = (0..<count).map { i in
            HistoryItem(
                url: "https://site\(i).example/" + String(repeating: "p", count: 200),
                title: "Page \(i) " + String(repeating: "t", count: 60),
                lastVisitTime: Double(i), visitCount: 1, typedCount: 0
            )
        }
        // Short path: sun_path holds 104 bytes.
        let path = "/tmp/lil-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max)).sock"
        let server = SocketServer(path: path)
        try #require(server.bindAndListen().ok)
        defer { server.stop() }
        server.onLine = { line, conn in
            guard let query = try? LilCodec.decodeLine(HistoryQueryMessage.self, from: line) else { return }
            // Longer than any single-read timeout the client used to allow.
            Thread.sleep(forTimeInterval: 2.5)
            let reply = try! LilCodec.encode(HistoryResultMessage(id: query.id, items: items))
            #expect(reply.count > 8 * 1024 * 1024, "the reply must exceed the old 8 MB read cap")
            conn.writeLine(reply, appendNewline: true)
        }
        server.start()

        let received = try RelayClient.historyQuery(.historyWindow(id: "q-1"), socketPath: path).items

        #expect(received.count == count)
        #expect(received.last == items.last)
    }

    @Test func disconnectClearsAnUnansweredHistoryRequest() throws {
        let path = "/tmp/lil-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max)).sock"
        let server = SocketServer(path: path)
        try #require(server.bindAndListen().ok)
        defer { server.stop() }

        let pending = PendingReplies()
        let disconnected = DispatchSemaphore(value: 0)
        server.onLine = { _, conn in
            pending.insert(conn, for: "unanswered")
            pending.insert(conn, for: "answered")
            conn.writeLine(Data([0x0A]))
        }
        server.onDisconnect = { conn in
            pending.remove(for: conn)
            disconnected.signal()
        }
        server.start()

        var address = try #require(UnixSocket.makeAddress(path: path))
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        try #require(fd >= 0)
        defer { close(fd) }
        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        try #require(UnixSocket.withSockaddr(&address) { connect(fd, $0, $1) } == 0)
        let request = Data("{}\n".utf8)
        try #require(request.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) } == request.count)
        var byte: UInt8 = 0
        try #require(read(fd, &byte, 1) == 1)
        #expect(pending.take("answered") != nil)

        shutdown(fd, SHUT_RDWR)
        try #require(disconnected.wait(timeout: .now() + 2) == .success)
        #expect(pending.take("unanswered") == nil)
    }

    /// A relay that reports a failure (no extension connected, or a failed
    /// search) is a failure to the app, so the palette keeps its snapshot.
    @Test(.bug(id: 41)) func aReportedFailureIsNotAnEmptyHistory() throws {
        let path = "/tmp/lil-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max)).sock"
        let server = SocketServer(path: path)
        try #require(server.bindAndListen().ok)
        defer { server.stop() }
        server.onLine = { line, conn in
            guard let query = try? LilCodec.decodeLine(HistoryQueryMessage.self, from: line),
                  let reply = try? LilCodec.encodeLine(HistoryResultMessage.failed(id: query.id, .extensionDisconnected))
            else { return }
            conn.writeLine(reply)
        }
        server.start()

        #expect(throws: RelayClient.RelayError.reportedFailure) {
            try RelayClient.historyQuery(.historyWindow(id: "q-2"), socketPath: path)
        }
    }

    /// A delete succeeds only when the browser says so (issue #57): the palette
    /// puts the row back on anything else.
    @Test(.bug(id: 57), arguments: [
        (#"{"type":"history-deleted","id":"d-1"}"#, nil),
        (#"{"type":"history-deleted","id":"d-1","error":"history-delete-failed"}"#, RelayClient.RelayError.reportedFailure),
        (#"{"type":"history-deleted","id":"other"}"#, .decodeFailed),
        (#"{"type":"history-result","id":"d-1","items":[]}"#, .decodeFailed),
    ])
    func deleteRequiresItsOwnAcknowledgement(reply: String, failure: RelayClient.RelayError?) throws {
        let path = "/tmp/lil-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max)).sock"
        let server = SocketServer(path: path)
        try #require(server.bindAndListen().ok)
        defer { server.stop() }
        server.onLine = { line, conn in
            let request = try? LilCodec.decodeLine(HistoryDeleteMessage.self, from: line)
            #expect(request?.urls == ["https://a.example/"])
            conn.writeLine(Data(reply.utf8), appendNewline: true)
        }
        server.start()

        let request = HistoryDeleteMessage(id: "d-1", urls: ["https://a.example/"])
        if let failure {
            #expect(throws: failure) { try RelayClient.deleteHistory(request, socketPath: path) }
        } else {
            try RelayClient.deleteHistory(request, socketPath: path)
        }
    }

    /// The reply cap bounds the line itself: a line exactly at the cap is
    /// read, one byte over is rejected, never accepted.
    @Test(.bug(id: 41), arguments: [(length: 16, accepted: true), (length: 17, accepted: false)])
    func aReplyLineIsReadUpToTheCapAndNoFurther(length: Int, accepted: Bool) throws {
        var fds: [Int32] = [0, 0]
        // Fail before touching either descriptor: both start at 0 (stdin).
        try #require(socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0)
        defer { close(fds[0]) }
        let line = Data(repeating: UInt8(ascii: "x"), count: length) + Data([0x0A])
        let written = line.withUnsafeBytes { write(fds[1], $0.baseAddress, line.count) }
        // Close before the require, so a failed write leaks nothing; the read
        // then ends at EOF instead of waiting.
        close(fds[1])
        try #require(written == line.count)

        let read = RelayClient.readLine(fds[0], maxBytes: 16)

        #expect(read == (accepted ? line.dropLast() : nil))
    }
}
