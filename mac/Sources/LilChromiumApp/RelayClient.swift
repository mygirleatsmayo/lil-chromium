import Foundation
import LilShared

#if canImport(Glibc)
import Glibc
#else
import Darwin
#endif

/// Blocking unix-socket CLIENT for the app side. One short-lived connection per
/// request: connect, write a line, optionally read one reply line, close.
///
/// Most methods block the calling thread, so call them off the main thread.
/// `historyWindow()` and `deleteHistory` suspend instead, and
/// `broadcastConfigAsync` returns at once. A connect timeout keeps the UI responsive when the relay is down.
enum RelayClient {

    enum RelayError: Error, Equatable {
        case incognitoFailed(IncognitoResultMessage.Status, browser: String)
        case socketCreateFailed
        case connectFailed
        case connectTimeout
        case writeFailed
        /// No reply line arrived: EOF, a read timeout, or a line over the cap.
        case noReplyLine
        case decodeFailed
        /// The relay answered with a failure (`history-result.error`,
        /// `history-deleted.error`).
        case reportedFailure
    }

    /// The routing order for sockets:
    /// 1. relay-<primaryBrowser>.sock
    /// 2. any other live relay-*.sock (`liveSlugs`, newest mtime first).
    /// Deduped, preserving order; empty slugs are dropped.
    static func socketOrder(primaryBrowser: String, liveSlugs: [String]) -> [String] {
        var seen = Set<String>()
        return ([primaryBrowser] + liveSlugs).filter { slug in
            !slug.isEmpty && seen.insert(slug).inserted
        }
    }

    /// `socketOrder` bound to the live world: config read fresh, sockets scanned.
    private static func routedSockets() -> [(slug: String, path: String)] {
        let cfg = LilConfig.load()
        let order = socketOrder(
            primaryBrowser: cfg.primaryBrowser,
            liveSlugs: LilPaths.allSocketURLs().map(\.slug)
        )
        return order.map { (slug: $0, path: LilPaths.socketPath(forBrowser: $0)) }
    }

    /// Connect to the relay socket at `path` with a millisecond connect timeout.
    /// Returns a connected fd on success. Caller must close it.
    private static func connect(path: String, timeoutMs: Int) throws -> Int32 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        if fd < 0 { throw RelayError.socketCreateFailed }

        guard var addr = UnixSocket.makeAddress(path: path) else {
            Darwin.close(fd)
            throw RelayError.connectFailed
        }

        // Non-blocking connect + poll() for the timeout, then restore blocking.
        let flags = fcntl(fd, F_GETFL, 0)
        _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)

        let rc = UnixSocket.withSockaddr(&addr) { sp, size in
            Darwin.connect(fd, sp, size)
        }

        if rc != 0 {
            if errno != EINPROGRESS {
                Darwin.close(fd)
                throw RelayError.connectFailed
            }
            // Wait for writability (connect completion) up to the timeout using
            // poll() — Swift does not import the FD_SET macros cleanly, and
            // poll() sidesteps the whole fd_set tuple problem entirely.
            var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
            var polled: Int32 = -1
            repeat {
                polled = poll(&pfd, 1, Int32(timeoutMs))
            } while polled < 0 && errno == EINTR
            if polled <= 0 {
                Darwin.close(fd)
                throw RelayError.connectTimeout
            }
            // Check SO_ERROR to confirm the connect actually succeeded.
            var soErr: Int32 = 0
            var len = socklen_t(MemoryLayout<Int32>.size)
            getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &len)
            if soErr != 0 {
                Darwin.close(fd)
                throw RelayError.connectFailed
            }
        }

        // Restore blocking mode for straightforward read/write with SO_*TIMEO.
        _ = fcntl(fd, F_SETFL, flags)
        // Apply read/write timeouts so a wedged relay never hangs the caller.
        var rtv = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &rtv, socklen_t(MemoryLayout<timeval>.size))
        var stv = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &stv, socklen_t(MemoryLayout<timeval>.size))
        return fd
    }

    private static func writeAll(_ fd: Int32, _ data: Data) -> Bool {
        data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Bool in
            guard let base = raw.baseAddress else { return true }
            var total = 0
            while total < data.count {
                let n = write(fd, base.advanced(by: total), data.count - total)
                if n < 0 {
                    if errno == EINTR { continue }
                    return false
                }
                if n == 0 { return false }
                total += n
            }
            return true
        }
    }

    /// Read one newline-delimited line of at most `maxBytes` (newline
    /// excluded). Returns nil on EOF, on timeout without a complete line, or
    /// for a line over the cap.
    static func readLine(_ fd: Int32, maxBytes: Int = 8 * 1024 * 1024) -> Data? {
        // Reserve the whole line (plus its delimiter) once. Only the received
        // prefix occupies physical pages, even for a tiny reply under a 64 MiB cap.
        var buffer = LilCodec.receiveBuffer(count: maxBytes + 1)
        let length = buffer.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) -> Int? in
            guard let base = raw.baseAddress else { return nil }
            var used = 0
            while used < raw.count {
                let start = base.advanced(by: used)
                let n = read(fd, start, min(65536, raw.count - used))
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { return nil }
                if let newline = memchr(start, 0x0A, n) {
                    return base.distance(to: newline)
                }
                used += n
            }
            return nil
        }
        return length.map { buffer.prefix($0) }
    }

    // MARK: - Public operations

    /// Hot-apply (issue #12): the relays a Settings write converges on — EVERY
    /// live relay, not the routing order. Slug-sorted, deduped, no empties, so
    /// the fanout order is normalized and independent of socket mtimes.
    static func broadcastTargets(liveSlugs: [String]) -> [String] {
        var seen = Set<String>()
        return liveSlugs.filter { !$0.isEmpty && seen.insert($0).inserted }.sorted()
    }

    /// Serial queue so a burst of Settings edits reaches each relay in write
    /// order (last write wins everywhere, matching config.json).
    private static let broadcastQueue = DispatchQueue(label: "com.lilchromium.config-broadcast")

    /// Publish the just-persisted config to every live relay, off the caller's
    /// thread. Fire-and-forget per relay: a missed relay (browser quit, dead
    /// socket) catches up from config.json on its extension's next (re)connect
    /// `get-context`, which the host always answers with a fresh read.
    static func broadcastConfigAsync(_ config: LilConfig) {
        broadcastQueue.async { broadcastConfig(config) }
    }

    /// Send the normalized full configuration to every live relay socket.
    /// Synchronous; call from a background queue (see broadcastConfigAsync).
    static func broadcastConfig(_ config: LilConfig, connectTimeoutMs: Int = 300) {
        guard let line = try? LilCodec.encodeLine(ConfigUpdateMessage(config: config)) else { return }
        for slug in broadcastTargets(liveSlugs: LilPaths.allSocketURLs().map(\.slug)) {
            guard let fd = try? connect(
                path: LilPaths.socketPath(forBrowser: slug),
                timeoutMs: connectTimeoutMs
            ) else { continue }
            _ = writeAll(fd, line)
            Darwin.close(fd)
        }
    }

    /// Send in order. The host serves each socket on its own thread, so
    /// the press usually arrives first but can still lose the race.
    private static let closeButtonQueue = DispatchQueue(label: "com.lilchromium.close-button", qos: .userInteractive)

    /// Report a press or release of a close button to that browser's relay.
    /// Returns at once; with no relay there is no lil to look after.
    static func sendCloseButton(_ message: CloseButtonMessage, to browser: String) {
        closeButtonQueue.async {
            guard let line = try? LilCodec.encodeLine(message),
                  let fd = try? connect(path: LilPaths.socketPath(forBrowser: browser), timeoutMs: 100)
            else { return }
            _ = writeAll(fd, line)
            Darwin.close(fd)
        }
    }

    /// The access switch belongs to the browser that refused the request.
    static func openExtensionDetails(in browser: String) async throws {
        try await offConcurrencyPool {
            let message = LilMessage(type: MessageType.openExtensionDetails.rawValue)
            let fd = try connect(path: LilPaths.socketPath(forBrowser: browser), timeoutMs: 300)
            defer { Darwin.close(fd) }
            guard writeAll(fd, try LilCodec.encodeLine(message)) else { throw RelayError.writeFailed }
        }
    }

    /// Route once. A normal link only needs a successful write. For an
    /// incognito link, wait for this browser's answer before closing the palette.
    static func sendOpen(
        url: String,
        left: Int,
        top: Int,
        incognito: Bool = false,
        priorContext: PriorContext? = nil,
        targets: [(slug: String, path: String)] = routedSockets(),
        connectTimeoutMs: Int = 300
    ) throws {
        let id = incognito ? UUID().uuidString : nil
        let line = try LilCodec.encodeLine(OpenMessage(
            url: url, left: left, top: top, incognito: incognito ? true : nil, priorContext: priorContext, id: id
        ))
        var lastError: Error = RelayError.connectFailed
        for target in targets {
            let fd: Int32
            do {
                fd = try connect(path: target.path, timeoutMs: connectTimeoutMs)
            } catch {
                lastError = error
                continue
            }
            defer { Darwin.close(fd) }
            guard writeAll(fd, line) else {
                lastError = RelayError.writeFailed
                continue
            }
            guard let id else { return }
            // Never retry after delivery: a missing reply can still mean it opened.
            guard let reply = readLine(fd),
                  let result = try? LilCodec.decodeLine(IncognitoResultMessage.self, from: reply),
                  result.type == MessageType.incognitoResult.rawValue, result.id == id else {
                throw RelayError.incognitoFailed(.failed, browser: target.slug)
            }
            guard result.status == .opened else { throw RelayError.incognitoFailed(result.status, browser: target.slug) }
            return
        }
        throw lastError
    }

    /// The first answering relay's browser, or nil if its extension is disconnected.
    static func ping(targets: [(slug: String, path: String)] = routedSockets(), connectTimeoutMs: Int = 300) throws -> String? {
        var lastError: Error = RelayError.connectFailed
        for target in targets {
            do {
                let fd = try connect(path: target.path, timeoutMs: connectTimeoutMs)
                defer { Darwin.close(fd) }
                let id = UUID().uuidString
                let line = try LilCodec.encodeLine(PingMessage(id: id))
                if !writeAll(fd, line) { throw RelayError.writeFailed }
                guard let reply = readLine(fd) else { throw RelayError.noReplyLine }
                guard let pong = try? LilCodec.decodeLine(PongMessage.self, from: reply) else {
                    throw RelayError.decodeFailed
                }
                return pong.extensionConnected ? target.slug : nil
            } catch {
                lastError = error
                continue
            }
        }
        throw lastError
    }

    struct HistoryCursor: Sendable {
        let browser: String
        let token: String

        func token(for target: String) -> String? { target == browser ? token : nil }
    }

    struct HistoryWindow: Sendable {
        let browser: String
        let result: HistoryResultMessage
    }

    /// Only the browser that supplied the snapshot may update it. A stand-in
    /// gets a plain request for the full window, even on a retry.
    private static func blockingHistoryWindow(after cursor: HistoryCursor?) throws -> HistoryWindow {
        var lastError: Error = RelayError.connectFailed
        for target in routedSockets() {
            do {
                let message = HistoryQueryMessage.historyWindow(id: UUID().uuidString, cursor: cursor?.token(for: target.slug))
                let result = try historyQuery(message, socketPath: target.path)
                return HistoryWindow(browser: target.slug, result: result)
            } catch {
                lastError = error
            }
        }
        throw lastError
    }

    /// Each read waits up to 15 s for data. Keep blocking work off Swift
    /// concurrency's pool, which has one thread per core.
    static func historyWindow(after cursor: HistoryCursor?) async throws -> HistoryWindow {
        try await offConcurrencyPool { try blockingHistoryWindow(after: cursor) }
    }

    /// Delete `urls` from the history of `browser`, the one whose snapshot
    /// listed them: another browser would report success and keep the pages.
    static func deleteHistory(_ urls: [String], from browser: String) async throws {
        try await offConcurrencyPool { try blockingDeleteHistory(urls, from: browser) }
    }

    /// `deleteHistory` for app termination, which waits for no task.
    static func blockingDeleteHistory(_ urls: [String], from browser: String) throws {
        try deleteHistory(HistoryDeleteMessage(id: UUID().uuidString, urls: urls),
                          socketPath: LilPaths.socketPath(forBrowser: browser))
    }

    static func offConcurrencyPool<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result(catching: work))
            }
        }
    }

    /// One history-query on one relay socket. The reply waits on the browser
    /// gathering the whole window (~0.4 s for 12,400 items on Helium) and then
    /// streams several MB, so its reads get a longer bound and the relay's full
    /// message cap (`LilCodec.maxMessageBytes`). A reported failure throws.
    static func historyQuery(_ message: HistoryQueryMessage, socketPath: String) throws -> HistoryResultMessage {
        let result = try ask(message, expecting: HistoryResultMessage.self, socketPath: socketPath)
        if result.error != nil { throw RelayError.reportedFailure }
        guard result.id == message.id,
              result.delta != true || (message.cursor != nil && result.cursor != nil && result.windowStart != nil)
        else { throw RelayError.decodeFailed }
        return result
    }

    /// One history-delete on one relay socket. A whole site is one browser call
    /// per page, so the reply can take as long as a history window's.
    static func deleteHistory(_ message: HistoryDeleteMessage, socketPath: String) throws {
        let result = try ask(message, expecting: HistoryDeletedMessage.self, socketPath: socketPath)
        guard result.type == MessageType.historyDeleted.rawValue, result.id == message.id else { throw RelayError.decodeFailed }
        if result.error != nil { throw RelayError.reportedFailure }
    }

    /// Send one request the extension answers and wait for its reply line.
    private static func ask<Reply: Decodable>(
        _ message: some Encodable, expecting: Reply.Type, socketPath: String
    ) throws -> Reply {
        let fd = try connect(path: socketPath, timeoutMs: 500)
        defer { Darwin.close(fd) }
        var tv = timeval(tv_sec: 15, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        if !writeAll(fd, try LilCodec.encodeLine(message)) { throw RelayError.writeFailed }
        guard let reply = readLine(fd, maxBytes: LilCodec.maxMessageBytes) else { throw RelayError.noReplyLine }
        guard let decoded = try? LilCodec.decodeLine(Reply.self, from: reply) else { throw RelayError.decodeFailed }
        return decoded
    }
}
