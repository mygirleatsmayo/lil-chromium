import AppKit
import Foundation
import LilShared
import Synchronization

#if canImport(Glibc)
import Glibc
#else
import Darwin
#endif

// lilchromium-host — native messaging host + unix-socket relay.
//
// Lifecycle: launched by Chrome when the extension calls connectNative(). Lives
// only while Chrome holds the stdio port open. On stdin EOF it exits cleanly and
// removes the socket. See docs/MESSAGES.md for the wire contract.
//
// Routing:
//   socket "open"          -> forward to extension (stdout); if it cannot take
//                             the link, open it in this browser (incognito:
//                             drop it).
//   socket "history-query", "history-delete", "open-incognito"
//                          -> forward to extension; remember the requesting
//                             connection by id so the matching reply can be
//                             routed back to it.
//   socket "ping"          -> answer directly with pong (extensionConnected:true
//                             while this process lives).
//   stdin "history-result", "history-deleted", "incognito-result"
//                          -> route to the connection that asked.
//   stdin "restore-focus"  -> reactivate the last external app.
//   stdin "front-lil"      -> bring a new lil forward alone; reply focus-lil.
//   unknown from socket     -> forward to extension.
//   unknown from extension  -> drop.

final class Relay {
    private let native = NativeMessaging()
    private let urlOpener = HostURLOpener()

    // The browser that launched us (detected at startup) and the socket path
    // we bind for it.
    private let browserSlug: String
    private let socketPath: String
    private let server: SocketServer
    // Where the user was before the browser, for restore-focus without a pid
    // (ADR-0004). Main-actor state the entry point creates and hands in.
    private let activationHistory: ActivationHistory
    private let lilFronter: LilFronter

    init(browserSlug slug: String, activationHistory: ActivationHistory, lilFronter: LilFronter) {
        self.browserSlug = slug
        self.socketPath = LilPaths.socketPath(forBrowser: slug)
        self.server = SocketServer(path: self.socketPath)
        self.activationHistory = activationHistory
        self.lilFronter = lilFronter
    }

    private let pendingReplies = PendingReplies()

    // The extension port (stdout) is considered up for the life of the process.
    // Accessed from both the socket thread and native-messaging threads, so it
    // is guarded by a lock (only ever transitions true -> false).
    private var extensionUpBacking = true
    private let extensionUpLock = NSLock()
    private var extensionUp: Bool {
        get { extensionUpLock.lock(); defer { extensionUpLock.unlock() }; return extensionUpBacking }
        set { extensionUpLock.lock(); extensionUpBacking = newValue; extensionUpLock.unlock() }
    }

    func run() {
        LilPaths.ensureStateDir()
        hlog("host: starting (pid \(getpid())) browser=\(browserSlug) socket=\(socketPath)")

        // 1) Bind the socket first so we can detect another live host.
        let bind = server.bindAndListen()
        if !bind.ok {
            if bind.otherLiveHost {
                exit(0) // another host already owns the socket
            }
            hlog("host: could not bind socket; exiting")
            exit(1)
        }

        // 2) Wire the socket -> relay handler.
        server.onLine = { [weak self] line, conn in
            self?.handleSocketLine(line, from: conn)
        }
        server.onDisconnect = pendingReplies.remove(for:)
        server.start()

        // 3) Wire native messaging (extension) -> relay handler.
        native.onMessage = { [weak self] data in
            self?.handleExtensionMessage(data)
        }
        native.onEOF = { [weak self] in
            self?.shutdown(reason: "stdin EOF (Chrome closed port)")
        }
        native.start()

        // 4) Park the main thread on the run loop; work happens on worker
        //    threads and calls exit() directly on shutdown.
        RunLoop.main.run()
    }

    // MARK: - Socket -> relay

    private func handleSocketLine(_ line: Data, from conn: SocketConnection) {
        guard let env = try? LilCodec.decodeLine(LilMessage.self, from: line) else {
            hlog("socket: undecodable line dropped")
            return
        }

        switch env.type {
        case MessageType.ping.rawValue:
            let id = env.id ?? ""
            if let reply = try? LilCodec.encodeLine(
                PongMessage(id: id, extensionConnected: extensionUp, browser: browserSlug)
            ) {
                conn.writeLine(reply)
            }
            // Ping is a short probe; the app closes right after. Leave the
            // connection for the peer to close.

        case MessageType.historyQuery.rawValue:
            // No extension to ask is a failure, not an empty history: the
            // app keeps its snapshot.
            let id = env.id ?? UUID().uuidString
            ask(Self.historyRequest(line), id: id, kind: env.type, for: conn,
                ifDisconnected: HistoryResultMessage.failed(id: id, .extensionDisconnected))

        case MessageType.historyDelete.rawValue:
            let id = env.id ?? UUID().uuidString
            ask(line, id: id, kind: env.type, for: conn,
                ifDisconnected: HistoryDeletedMessage(id: id, error: .extensionDisconnected))

        case MessageType.openIncognito.rawValue:
            guard let id = env.id else { return }
            ask(line, id: id, kind: env.type, for: conn,
                ifDisconnected: IncognitoResultMessage(id: id, status: .disconnected))

        case MessageType.open.rawValue:
            FocusTrace.logOpen(line)
            // The app counts a written line as delivered, so a link the
            // extension cannot take is this host's to open.
            if !(extensionUp && forwardToExtension(line, kind: "open")) {
                openInBrowser(line)
            }

        case MessageType.configUpdate.rawValue:
            // Hot-apply (issue #12): the app published the normalized full
            // config; forward it to the extension verbatim. If the port is
            // down this host is exiting anyway, and the extension's reconnect
            // get-context re-reads config.json fresh.
            forwardToExtension(line, kind: "config-update")

        case MessageType.lilFocusTrace.rawValue:
            // LILFOCUS (issue #30): the private diagnostic control. The host is
            // the only way into the extension, so a line it cannot vouch for is
            // dropped here rather than forwarded.
            FocusTrace.forwardControl(line, forward: { forwardToExtension($0, kind: "lil-focus-trace") })

        default:
            // Unknown from socket -> forward to extension verbatim.
            forwardToExtension(line, kind: "unknown(\(env.type))")
        }
    }

    /// An older host forwards the socket line unchanged. Only opt in when
    /// the app supplied a cursor, and only re-encode the small request.
    static func historyRequest(_ line: Data) -> Data {
        guard var query = try? LilCodec.decodeLine(HistoryQueryMessage.self, from: line),
              query.cursor != nil else { return line }
        query.allowDelta = true
        return (try? LilCodec.encode(query)) ?? line
    }

    /// Forward a request the extension answers, and remember who asked. With no
    /// extension to ask, `failure` is the reply.
    private func ask(_ line: Data, id: String, kind: String, for conn: SocketConnection,
                     ifDisconnected failure: some Encodable) {
        let replyDisconnected = {
            if let reply = try? LilCodec.encodeLine(failure) { conn.writeLine(reply) }
        }
        guard extensionUp else { return replyDisconnected() }
        pendingReplies.insert(conn, for: id)
        if !forwardToExtension(line, kind: kind), pendingReplies.take(id) != nil { replyDisconnected() }
    }

    /// Open a link the extension could not take in this host's browser.
    private func openInBrowser(_ line: Data) {
        guard let open = try? LilCodec.decodeLine(OpenMessage.self, from: line) else { return }
        guard let external = Self.fallback(for: open, browser: browserSlug) else {
            hlog("host: incognito open dropped with no extension to open it")
            return
        }
        // This runs on a socket thread as the native port is closing. The
        // child can finish handing the link to Launch Services after our exit.
        openExternal(external, detached: true)
    }

    /// Where an `open` goes when the extension cannot take it: a normal tab of
    /// `browser`. Nil for an incognito link, which a normal window would keep
    /// in its history, and the host cannot open a private window it can vouch
    /// for in every browser.
    static func fallback(for open: OpenMessage, browser: String) -> OpenExternalMessage? {
        open.incognito == true ? nil : OpenExternalMessage(browser: browser, url: open.url)
    }

    /// Forward a raw newline-delimited line to the extension as a native message
    /// (strip the trailing newline; native messaging carries no newline). If the
    /// write fails, the port is gone -> shut down.
    @discardableResult
    private func forwardToExtension(_ line: Data, kind: String) -> Bool {
        var payload = line
        if payload.last == 0x0A { payload.removeLast() }
        let ok = native.send(payload)
        if !ok {
            hlog("host: stdout write failed on \(kind)")
            extensionUp = false
        }
        return ok
    }

    // MARK: - Extension -> relay

    private func handleExtensionMessage(_ data: Data) {
        guard let env = LilCodec.peekEnvelope(from: data) ?? (try? LilCodec.decode(LilMessage.self, from: data)) else {
            hlog("extension: undecodable message dropped")
            return
        }

        switch env.type {
        case MessageType.historyResult.rawValue, MessageType.historyDeleted.rawValue, MessageType.incognitoResult.rawValue:
            guard let id = env.id else {
                hlog("extension: \(env.type) without id dropped")
                return
            }
            guard let conn = pendingReplies.take(id) else {
                hlog("extension: \(env.type) for unknown id \(id) dropped")
                return
            }
            conn.writeLine(data, appendNewline: true)
            // The app closes after receiving; we leave close to the peer.

        case MessageType.getContext.rawValue:
            // Read config fresh and reply on the port with the runtime context.
            handleGetContext(id: env.id ?? "")

        case MessageType.openExternal.rawValue:
            handleOpenExternal(data)

        case MessageType.whitelistOp.rawValue:
            handleWhitelistOp(data)

        case MessageType.restoreFocus.rawValue:
            handleRestoreFocus(data)

        case MessageType.frontLil.rawValue:
            handleFrontLil(data)

        case MessageType.openSettings.rawValue:
            handleOpenSettings()

        default:
            // Unknown from extension -> drop.
            hlog("extension: dropping unforwarded type \(env.type)")
        }
    }

    // MARK: - get-context / open-external (v2)

    /// Build a `context` reply from a fresh config read + our detected identity
    /// and send it back on the extension port.
    private func handleGetContext(id: String) {
        let cfg = LilConfig.load()

        // v3: carry the full config objects verbatim so the extension has the
        // whole runtime picture (ephemerality, sleep, search, hover bar).
        // Browser/name mapping is ContextPayload — the same path as config-update.
        let ctx = ContextMessage(id: id, browser: browserSlug, browserPid: getppid(), config: cfg)

        guard let payload = try? LilCodec.encode(ctx) else {
            hlog("host: failed to encode context reply")
            return
        }
        if !native.send(payload) {
            hlog("host: stdout write failed on context")
            extensionUp = false
        }
    }

    /// Handle a `whitelist-op` from the extension: add/remove a domain in
    /// config.json's `sleep.whitelist`. Atomic read-modify-write via the shared
    /// ConfigMerge machinery, so every other field (including unknown ones) is
    /// preserved and domains are lowercased + deduped. Fire-and-forget; logged.
    private func handleWhitelistOp(_ data: Data) {
        guard let msg = try? LilCodec.decode(WhitelistOpMessage.self, from: data) else {
            hlog("host: undecodable whitelist-op dropped")
            return
        }
        guard msg.op == "add" || msg.op == "remove" else {
            hlog("host: whitelist-op unknown op \(msg.op)")
            return
        }
        let host = ConfigMerge.normalizedDomain(msg.domain)
        guard !host.isEmpty else {
            hlog("host: whitelist-op empty domain dropped")
            return
        }

        let url = LilConfig.fileURL
        let existing = try? Data(contentsOf: url)
        guard let merged = ConfigMerge.applyWhitelistOp(existing: existing, op: msg.op, domain: host) else {
            hlog("host: whitelist-op \(msg.op) \(host) — merge failed")
            return
        }
        ConfigMerge.atomicWrite(merged, to: url)
        hlog("host: whitelist-op \(msg.op) \(host)")
    }

    private func handleOpenExternal(_ data: Data) {
        guard let msg = try? LilCodec.decode(OpenExternalMessage.self, from: data) else {
            hlog("host: undecodable open-external dropped")
            return
        }
        openExternal(msg)
    }

    /// Launch a validated URL in the browser named by the message.
    private func openExternal(_ msg: OpenExternalMessage, detached: Bool = false) {
        guard msg.isLaunchable, let url = URL(string: msg.url) else {
            hlog("host: open-external refused non-http(s)/file url")
            return
        }
        guard let bundleId = BrowserTable.bundleId(forSlug: msg.browser) else {
            hlog("host: open-external unknown browser slug \(msg.browser)")
            return
        }

        let report = openReport("open-external", destination: "\(msg.browser) \(msg.url)")
        if detached {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            proc.arguments = ["-b", bundleId, msg.url]
            do {
                try proc.run()
                report(nil)
            } catch {
                report(error.localizedDescription)
            }
        } else {
            urlOpener.open(url, bundleId: bundleId, completion: report)
        }
    }

    /// Launch Lil Chromium's dedicated Settings URL targeted at this app —
    /// never at a browser. Fire-and-forget; failures are logged.
    private func handleOpenSettings() {
        urlOpener.openSettings(completion: openReport("open-settings", destination: SettingsAction.urlString))
    }

    private func openReport(_ action: String, destination: String) -> HostURLOpener.Completion {
        { error in
            if let error {
                hlog("host: \(action) launch failed: \(error)")
            } else {
                hlog("host: \(action) \(destination)")
            }
        }
    }

    /// Prefer the last external app in the host's activation history.
    /// The recorded process is a fallback when that history is empty.
    private func handleRestoreFocus(_ data: Data) {
        guard let msg = try? LilCodec.decode(RestoreFocusMessage.self, from: data) else {
            hlog("host: undecodable restore-focus dropped")
            return
        }
        Task { @MainActor in
            let outcome = ExternalAppRestorer.restore(msg.priorContext, history: activationHistory.lastExternal)
            // LILFOCUS (issue #30): host receipt, activation result, and the
            // frontmost application the request actually produced.
            hlog("[\(FocusTrace.tag)] restore-focus target=\(FocusTrace.describe(msg.priorContext)) outcome=\(outcome.rawValue)")
            FocusTrace.logFrontmostAfterSettling(label: "restore-focus")
        }
    }

    /// Bring a new lil forward without its browser's other windows, and tell
    /// the extension when to focus it.
    private func handleFrontLil(_ data: Data) {
        guard let msg = try? LilCodec.decode(FrontLilMessage.self, from: data) else {
            hlog("host: undecodable front-lil dropped")
            return
        }
        Task { @MainActor in
            let reply = await lilFronter.front(msg)
            guard let payload = try? LilCodec.encode(reply) else { return }
            if !native.send(payload) {
                hlog("host: stdout write failed on focus-lil")
                extensionUp = false
            }
        }
    }

    // MARK: - Shutdown

    private func shutdown(reason: String) {
        hlog("host: shutting down: \(reason)")
        server.stop()
        // Remove the socket file explicitly (server.stop unlinks too — belt and
        // braces in case bind used a path that differs from a symlink target).
        unlink(socketPath)
        if !urlOpener.waitForOpens(until: .now() + .seconds(2)) {
            hlog("host: timed out waiting for Launch Services")
        }
        exit(0)
    }
}

/// Requests awaiting a reply, keyed by message ID.
final class PendingReplies {
    private let connections = Mutex([String: SocketConnection]())

    func insert(_ conn: SocketConnection, for id: String) {
        connections.withLock { $0[id] = conn }
    }

    // Only the reply or a failed forward can claim the requesting connection.
    func take(_ id: String) -> SocketConnection? {
        connections.withLock { $0.removeValue(forKey: id) }
    }

    func remove(for conn: SocketConnection) {
        connections.withLock { $0 = $0.filter { $0.value !== conn } }
    }
}

// Entry point. Route logging to host-<slug>.log before anything else runs.
let browserSlug = BrowserDetect.detectParentBrowser()
// A write to a closed pipe or socket must fail with EPIPE rather than end the
// process: a failed forward is how the host learns the extension is gone, and
// the link it carried still has to open.
signal(SIGPIPE, SIG_IGN)
HostLog.shared.configure(slug: browserSlug)
// The activation history is AppKit-backed and main-actor isolated, so it is
// born here on the main thread and handed to the relay. The process is
// single-threaded until the relay starts its workers, so the assumption holds.
// The browser is excluded by its slug's bundle and, in case the slug is
// unknown, by the process that launched this host.
// verified: Apple Swift 6.4 toolchain in Swift 5 mode, 2026-09-17 — top-level
// code is not main-actor isolated; without assumeIsolated the compiler rejects
// this call as main actor-isolated from a nonisolated context.
let browserBundleIds = Set(
    [BrowserTable.bundleId(forSlug: browserSlug), NSRunningApplication(processIdentifier: getppid())?.bundleIdentifier]
        .compactMap { $0 }
)
let activationHistory = MainActor.assumeIsolated { ActivationHistory.observing(excluding: browserBundleIds) }
let lilFronter = MainActor.assumeIsolated { LilFronter(browser: getppid()) }
let relay = Relay(browserSlug: browserSlug, activationHistory: activationHistory, lilFronter: lilFronter)
relay.run()
