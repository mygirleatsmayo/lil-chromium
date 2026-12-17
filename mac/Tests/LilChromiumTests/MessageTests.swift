import Foundation
import Testing
@testable import LilShared

/// Wire behavior for the app <-> host <-> extension messages
/// (docs/MESSAGES.md): what an older component may send, and exactly what bytes
/// this component puts back on the wire.
struct MessageTests {
    @Test(arguments: [
        (#"{"type":"history-result","id":"a","items":[]}"#, true),
        (#" { "id" : "été", "extra": "", "type" : "history-result" } "#, true),
        (#"{"items":[{"type":"open-settings","id":"wrong"}],"id":"a","type":"history-result"}"#, false),
        (#"{"nested":{"type":"open-settings"},"id":"a"}"#, false),
        (#"{"type":"history-result","id":"a\u0062"}"#, false),
        (#"{"t\u0079pe":"history-result","id":"a"}"#, false),
        (#"{"type":"open-settings"}"#, false),
        (#"{"count":1,"type":"history-result","id":"a"}"#, false),
        (#"{"type":"history-result" "id":"a"}"#, false),
    ])
    func envelopeRoutingAgreesWithJSONDecoder(json: String, usesPrefix: Bool) {
        let data = Data(json.utf8)
        let prefix = LilCodec.peekEnvelope(from: data)
        let decoded = try? LilCodec.decode(LilMessage.self, from: data)
        let routed = prefix ?? decoded
        #expect((prefix != nil) == usesPrefix)
        #expect(routed?.type == decoded?.type)
        #expect(routed?.id == decoded?.id)
    }

    // MARK: - open

    /// v0.3 compatibility: an `open` written before incognito lils existed still
    /// decodes, and means "not incognito".
    @Test func legacyOpenDecodesWithoutIncognito() throws {
        let msg = try Fixture.decode(OpenMessage.self, from: "message-open-legacy")

        #expect(msg.type == "open")
        #expect(msg.url == "https://example.com/docs")
        #expect(msg.left == 120)
        #expect(msg.top == 80)
        #expect(msg.incognito == nil)
        #expect(msg.priorContext == nil)
    }

    /// A normal lil carries no `incognito` key at all — the extension must not
    /// have to distinguish `false` from `null`.
    @Test func normalOpenOmitsIncognitoOnTheWire() throws {
        let encoded = try LilCodec.encode(OpenMessage(url: "https://example.com", left: 1, top: 2))
        let out = try jsonObject(encoded)

        #expect(out.keys.sorted() == ["left", "top", "type", "url"])
    }

    /// Palette ⌘-Enter: its own message type, which an older extension ignores
    /// instead of opening the link in a normal window.
    @Test func incognitoOpenMatchesTheSharedFixture() throws {
        let sent = OpenMessage(url: "https://private.example/", left: 10, top: 20, incognitoID: "o-1")
        let wire = try jsonObject(Fixture.data("message-open-incognito"))

        #expect(try jsonObject(LilCodec.encode(sent)) as NSDictionary == wire as NSDictionary)
    }

    @Test func allowAccessSendsOnlyTheRequestType() throws {
        let wire = try jsonObject(Fixture.data("message-open-extension-details"))
        #expect(try jsonObject(LilCodec.encode(LilMessage.openExtensionDetails)) as NSDictionary == wire as NSDictionary)
    }

    @Test func openCarriesTheExternalAppThatPrecededTheLil() throws {
        let msg = try Fixture.decode(OpenMessage.self, from: "message-open-prior-context")

        #expect(msg.priorContext == .externalApp(pid: 4242, bundleId: "com.apple.mail"))
    }

    @Test func restoreFocusCarriesTheSameTypedPriorContext() throws {
        let msg = try Fixture.decode(RestoreFocusMessage.self, from: "message-restore-focus")

        #expect(msg.type == "restore-focus")
        #expect(msg.priorContext == .externalApp(pid: 4242, bundleId: "com.apple.mail"))
    }

    /// ADR-0004 (issue #31): a lil the user focused from outside the browser
    /// records no process — the host resolves the app from its own activation
    /// history — so the message carries only the kind.
    @Test(.bug(id: 31)) func restoreFocusWithoutAPidLeavesTheExternalAppToTheHost() throws {
        let msg = try Fixture.decode(RestoreFocusMessage.self, from: "message-restore-focus-live")

        #expect(msg.priorContext == .externalApp(pid: nil, bundleId: nil))
    }

    @Test func frontLilNamesTheWindowByItsBounds() throws {
        let msg = try Fixture.decode(FrontLilMessage.self, from: "message-front-lil")

        #expect(msg.id == "lil-1")
        #expect(msg.bounds == .init(left: 120, top: 80, width: 1100, height: 800))
        #expect(msg.raise == nil)
    }

    @Test func closeButtonMatchesTheSharedFixture() throws {
        let sent = CloseButtonMessage(pressed: true, bounds: .init(left: 120, top: 80, width: 1100, height: 800))
        let wire = try jsonObject(Fixture.data("message-close-button"))

        #expect(try jsonObject(LilCodec.encode(sent)) as NSDictionary == wire as NSDictionary)
    }

    @Test func focusLilMatchesTheSharedFixture() throws {
        let out = try jsonObject(LilCodec.encode(FocusLilMessage(id: "lil-1", via: .init(left: -1220, top: 330))))
        let wire = try jsonObject(Fixture.data("message-focus-lil"))

        #expect(out as NSDictionary == wire as NSDictionary)
    }

    @Test(arguments: [
        PriorContext.lil(windowId: 17),
        PriorContext.normalWindow(windowId: 23),
        PriorContext.externalApp(pid: 4242, bundleId: "com.apple.mail"),
        PriorContext.externalApp(pid: nil, bundleId: nil),
    ])
    func everyPriorContextKindRoundTrips(_ original: PriorContext) throws {
        let decoded = try LilCodec.decode(PriorContext.self, from: LilCodec.encode(original))

        #expect(decoded == original)
    }

    // MARK: - ping / pong

    /// v0.3 compatibility: a pong from a host that predates per-browser sockets
    /// reports an unknown browser rather than failing the decode.
    @Test func legacyPongDefaultsToUnknownBrowser() throws {
        let pong = try Fixture.decode(PongMessage.self, from: "message-pong-legacy")

        #expect(pong.id == "7f1c")
        #expect(pong.extensionConnected)
        #expect(pong.browser == "unknown")
    }

    // MARK: - context

    /// The context reply carries the full config objects verbatim plus the host's
    /// own identity, so the extension needs no second read of config.json.
    /// `fixtures/message-context.json` is the shared wire meaning (Issue #2
    /// Testing Decision 4); its keys are the closed context set.
    @Test func contextCarriesConfigObjectsAndHostIdentity() throws {
        let bytes = try Fixture.data("message-context")
        let wire = try jsonObject(bytes)
        let ctx = try Fixture.decode(ContextMessage.self, from: "message-context")

        #expect(wire.keys.sorted() == [
            "browser", "browserName", "ephemeralDefault",
            "history", "hoverBar", "id", "knownBrowsers", "linkBehavior", "palette",
            "primaryBrowser", "primaryBrowserName", "searchEngine", "sleep", "type",
        ])

        // Host identity is the host's, not the config's.
        #expect(ctx.browser == "brave")
        #expect(ctx.browserName == "Brave")
        #expect(ctx.browser != ctx.primaryBrowser)
        // Routing targets come from the config.
        #expect(ctx.primaryBrowser == "helium")
        #expect(ctx.primaryBrowserName == "Helium")
        #expect(ctx.linkBehavior == "new-lil")
        // Config sections arrive whole.
        #expect(ctx.ephemeralDefault == "6h")
        #expect(ctx.sleep.afterMinutes == 45)
        #expect(ctx.sleep.formGuard == false)
        #expect(ctx.sleep.localGuard == false)
        #expect(ctx.sleep.tint == "#3311aa")
        #expect(ctx.sleep.whitelist == ["mail.google.com"])
        #expect(ctx.searchEngine.name == "Kagi")
        #expect(ctx.searchEngine.template == "https://kagi.com/search?q=%s")
        #expect(ctx.hoverBar.style == "solid")
        #expect(ctx.hoverBar.tint == "#112233")
        #expect(ctx.history.windowDays == 30)
        #expect(ctx.palette.maxResults == 10)
        #expect(ctx.palette.wordMatch == .phrase)
        // Browsers are the trimmed context shape: no bundle ids.
        #expect(ctx.knownBrowsers.map(\.slug) == ["helium", "brave"])
        #expect(ctx.knownBrowsers.map(\.name) == ["Helium", "Brave"])
        let wireText = try #require(String(data: bytes, encoding: .utf8))
        #expect(wireText.contains("bundleId") == false, "context wires never carry bundle ids")
    }

    /// A context built from a config round-trips unchanged through the wire.
    @Test func contextRoundTripsThroughEncoding() throws {
        let original = try Fixture.decode(ContextMessage.self, from: "message-context")
        let reloaded = try LilCodec.decode(ContextMessage.self, from: LilCodec.encode(original))

        #expect(reloaded.browser == original.browser)
        #expect(reloaded.sleep.whitelist == original.sleep.whitelist)
        #expect(reloaded.searchEngine.name == original.searchEngine.name)
        #expect(reloaded.hoverBar.tint == original.hoverBar.tint)
        #expect(reloaded.knownBrowsers.map(\.name) == original.knownBrowsers.map(\.name))
    }

    /// Reconnect `context` and Settings `config-update` share ContextPayload
    /// for every config field. Host identity stays on `context` only.
    @Test func contextAndConfigUpdateShareBrowserNormalization() throws {
        var config = try Fixture.decode(LilConfig.self, from: "config-v3-complete")
        config.hoverBar.revealHeight = 100

        let ctx = ContextMessage(id: "ctx-1", browser: "brave", config: config)
        let update = ConfigUpdateMessage(config: config)

        #expect(ctx.type == "context")
        #expect(ctx.id == "ctx-1")
        #expect(ctx.browser == "brave")
        #expect(ctx.browserName == "Brave")
        #expect(ctx.primaryBrowser == "helium")
        #expect(ctx.primaryBrowserName == "Helium")
        #expect(ctx.primaryBrowser == update.primaryBrowser)
        #expect(ctx.primaryBrowserName == update.primaryBrowserName)
        #expect(ctx.linkBehavior == update.linkBehavior)
        #expect(ctx.ephemeralDefault == update.ephemeralDefault)
        #expect(ctx.sleep.whitelist == update.sleep.whitelist)
        #expect(ctx.searchEngine.name == update.searchEngine.name)
        #expect(ctx.hoverBar.revealHeight == 48, "both messages carry the clamped value")
        #expect(ctx.hoverBar.revealHeight == update.hoverBar.revealHeight)
        #expect(ctx.history == config.history)
        #expect(ctx.history == update.history)
        #expect(ctx.palette == config.palette)
        #expect(ctx.palette == update.palette)
        #expect(ctx.knownBrowsers.map(\.slug) == ["helium", "chrome", "vivaldi"])
        #expect(ctx.knownBrowsers.map(\.slug) == update.knownBrowsers.map(\.slug))
        #expect(ctx.knownBrowsers.map(\.name) == update.knownBrowsers.map(\.name))
        #expect(ctx.knownBrowsers.map(\.installed) == update.knownBrowsers.map(\.installed))

        let empty = ContextMessage(id: "ctx-empty", browser: "chrome", config: .defaults)
        let emptyUpdate = ConfigUpdateMessage(config: .defaults)
        #expect(empty.knownBrowsers.count == BrowserTable.all.count)
        #expect(empty.knownBrowsers.map(\.slug) == emptyUpdate.knownBrowsers.map(\.slug))
        #expect(empty.knownBrowsers.allSatisfy { $0.installed == false })
        #expect(empty.primaryBrowserName == emptyUpdate.primaryBrowserName)
    }

    // MARK: - config-update (issue #12 hot-apply)

    /// The shared wire meaning: a native Settings write published to every
    /// live relay carries the normalized full configuration — the context
    /// payload minus the host's own identity, which each worker already has.
    @Test func configUpdateDecodesFromFixture() throws {
        let bytes = try Fixture.data("message-config-update")
        let wire = try jsonObject(bytes)
        let msg = try Fixture.decode(ConfigUpdateMessage.self, from: "message-config-update")

        #expect(wire.keys.sorted() == [
            "ephemeralDefault", "history", "hoverBar", "knownBrowsers",
            "linkBehavior", "palette", "primaryBrowser", "primaryBrowserName", "searchEngine",
            "sleep", "type",
        ])
        #expect(msg.type == "config-update")
        #expect(msg.primaryBrowser == "vivaldi")
        #expect(msg.primaryBrowserName == "Vivaldi")
        #expect(msg.linkBehavior == "same-lil")
        #expect(msg.ephemeralDefault == "12h")
        #expect(msg.sleep.afterMinutes == 60)
        #expect(msg.sleep.audioGuard == false)
        #expect(msg.sleep.localGuard)
        #expect(msg.sleep.whitelist == ["example.com", "mail.google.com"])
        #expect(msg.searchEngine.name == "Bing")
        #expect(msg.hoverBar.style == "glass")
        #expect(msg.hoverBar.tint == "#4455ff")
        #expect(msg.hoverBar.revealHeight == 8)
        #expect(msg.history.windowDays == 7)
        #expect(msg.palette.maxResults == 6)
        #expect(msg.palette.wordMatch == .anyOrder)
        #expect(msg.knownBrowsers.map(\.slug) == ["vivaldi", "chrome"])
        let wireText = try #require(String(data: bytes, encoding: .utf8))
        #expect(wireText.contains("bundleId") == false, "config-update wires never carry bundle ids")
    }

    /// The app builds the broadcast straight from the config it just wrote:
    /// trimmed browsers (no bundle ids), resolved display names, and the
    /// model-clamped reveal height.
    @Test func configUpdateCarriesTheNormalizedFullConfig() throws {
        var config = try Fixture.decode(LilConfig.self, from: "config-v3-complete")
        config.hoverBar.revealHeight = 100 // the model clamps before broadcast

        let msg = ConfigUpdateMessage(config: config)
        let wireText = try #require(String(data: LilCodec.encode(msg), encoding: .utf8))

        #expect(msg.type == "config-update")
        #expect(msg.primaryBrowser == "helium")
        #expect(msg.primaryBrowserName == "Helium")
        #expect(msg.linkBehavior == "new-lil")
        #expect(msg.ephemeralDefault == "6h")
        #expect(msg.sleep.afterMinutes == 45)
        #expect(msg.searchEngine.name == "Kagi")
        #expect(msg.hoverBar.style == "solid")
        #expect(msg.hoverBar.tint == "#112233")
        #expect(msg.hoverBar.revealHeight == 48, "the broadcast carries the clamped value")
        #expect(msg.history.windowDays == 30)
        #expect(msg.palette.maxResults == 10)
        #expect(msg.palette.wordMatch == .phrase)
        #expect(msg.knownBrowsers.map(\.slug) == ["helium", "chrome", "vivaldi"])
        #expect(msg.knownBrowsers.map(\.installed) == [true, true, false])
        #expect(wireText.contains("bundleId") == false)
    }

    /// With no scan in the config, the broadcast still carries the full
    /// catalog marked not-installed — the same fallback the host's context
    /// reply uses, so the extension's menu never loses its choices.
    @Test func configUpdateFallsBackToCatalogBrowsers() throws {
        let msg = ConfigUpdateMessage(config: .defaults)

        #expect(msg.knownBrowsers.count == BrowserTable.all.count)
        #expect(msg.knownBrowsers.allSatisfy { $0.installed == false })
        #expect(msg.primaryBrowserName == "Helium")
    }

    // MARK: - history-result

    /// The palette's snapshot asks for the whole history window, not a count
    /// (issue #41): `maxResults: 0` is the protocol's "no cap".
    @Test(.bug(id: 41)) func historyWindowQueryAsksForEveryItem() throws {
        let encoded = try LilCodec.encode(HistoryQueryMessage.historyWindow(id: "q-1"))

        #expect(try jsonObject(encoded) as NSDictionary == jsonObject(Fixture.data("message-history-query-window")) as NSDictionary)
    }

    /// Chrome omits fields on some rows; one odd row must never fail the batch.
    @Test func historyResultToleratesSparseRows() throws {
        let result = try Fixture.decode(HistoryResultMessage.self, from: "message-history-result")

        #expect(result.id == "h-1")
        let sparse = try #require(result.items.first { $0.url == "https://docs.swift.org/guide" })
        #expect(sparse.title == "")
        #expect(sparse.visitCount == 0)
        #expect(sparse.typedCount == 0)
        #expect(sparse.lastVisitTime == 0)
    }

    /// A failed history search is a failure on the wire, never an empty
    /// success the palette would install (issue #41).
    @Test(.bug(id: 41)) func failedHistoryResultCarriesItsFailure() throws {
        let failed = try Fixture.decode(HistoryResultMessage.self, from: "message-history-result-failed")
        let ok = try Fixture.decode(HistoryResultMessage.self, from: "message-history-result")

        #expect(failed.error == .historySearchFailed)
        #expect(ok.error == nil)
        let encoded = try LilCodec.encode(HistoryResultMessage.failed(id: "h-2", .historySearchFailed))
        #expect(try jsonObject(encoded) as NSDictionary == jsonObject(Fixture.data("message-history-result-failed")) as NSDictionary)
    }

    // MARK: - host-only messages

    /// The host validates rather than trusts: a malformed edit degrades to empty
    /// fields, which its handler drops.
    /// Both sides of Remove from History match the shared fixtures (issue #57).
    @Test(.bug(id: 57)) func historyDeleteMatchesTheSharedFixtures() throws {
        func matches(_ message: some Encodable, _ fixture: String) throws -> Bool {
            try jsonObject(LilCodec.encode(message)) as NSDictionary == jsonObject(Fixture.data(fixture)) as NSDictionary
        }
        let urls = ["http://example.com/pricing", "https://www.example.com/pricing"]
        #expect(try matches(HistoryDeleteMessage(id: "d-1", urls: urls), "message-history-delete"))
        #expect(try matches(HistoryDeletedMessage(id: "d-1"), "message-history-deleted"))
        #expect(try matches(HistoryDeletedMessage(id: "d-1", error: .historyDeleteFailed), "message-history-deleted-failed"))
    }

    @Test func whitelistOpDecodesDefensively() throws {
        let msg = try LilCodec.decode(WhitelistOpMessage.self, from: Data(#"{"type":"whitelist-op"}"#.utf8))

        #expect(msg.op == "")
        #expect(msg.domain == "")
    }

    @Test func openExternalDecodesDefensively() throws {
        let msg = try LilCodec.decode(OpenExternalMessage.self, from: Data(#"{"type":"open-external"}"#.utf8))

        #expect(msg.browser == "")
        #expect(msg.url == "")
    }

    /// Issue #47: the relay hands web pages and local files to another browser,
    /// and nothing else.
    @Test(arguments: [
        ("https://example.com/docs", true),
        ("HTTP://localhost:5173/", true),
        ("file:///Users/me/index.html", true),
        ("chrome://settings/", false),
        ("javascript:alert(1)", false),
        ("", false),
    ])
    func openExternalLaunchesOnlyWebAndFileURLs(url: String, launchable: Bool) {
        #expect(OpenExternalMessage(browser: "helium", url: url).isLaunchable == launchable)
    }

    /// Issue #9: extension → host, no extra fields. The host launches Lil
    /// Chromium's dedicated Settings action; it never forwards this to a browser.
    @Test func openSettingsIsTypeOnly() throws {
        let msg = try Fixture.decode(OpenSettingsMessage.self, from: "message-open-settings")
        let encoded = try LilCodec.encode(msg)
        let out = try jsonObject(encoded)

        #expect(msg.type == "open-settings")
        #expect(out.keys.sorted() == ["type"])
        #expect(out["type"] as? String == "open-settings")
    }

    /// Dispatch only needs `type` and `id`; unknown fields never break routing.
    @Test func envelopeDecodesAnyMessageForDispatch() throws {
        let envelope = try Fixture.decode(LilMessage.self, from: "message-context")

        #expect(envelope.type == "context")
        #expect(envelope.id == "ctx-1")
    }

    // MARK: - lil-focus-trace (private diagnostic control, issue #30)

    /// Every operation the diagnostic control defines decodes to exactly the
    /// payload `FocusTraceControlMessage` gives it, and validates.
    @Test("the diagnostic control's four operations decode and validate", .bug(id: 30))
    func focusTraceControlOperationsDecode() throws {
        let arm = try LilCodec.decodeLine(
            FocusTraceControlMessage.self,
            from: Data(#"{"type":"lil-focus-trace","op":"arm","runId":"2026-08-25T21-40-45-475Z","port":8931,"ttlMs":600000}"#.utf8)
        )
        #expect(arm.operation == .arm(runId: "2026-08-25T21-40-45-475Z", port: 8931, ttlMs: 600_000))

        let disarm = try LilCodec.decodeLine(
            FocusTraceControlMessage.self, from: Data(#"{"type":"lil-focus-trace","op":"disarm"}"#.utf8)
        )
        #expect(disarm.operation == .disarm)

        let snapshot = try LilCodec.decodeLine(
            FocusTraceControlMessage.self, from: Data(#"{"type":"lil-focus-trace","op":"snapshot","label":"before"}"#.utf8)
        )
        #expect(snapshot.operation == .snapshot(label: "before"))

        let close = try LilCodec.decodeLine(
            FocusTraceControlMessage.self,
            from: Data(#"{"type":"lil-focus-trace","op":"close-lil","runId":"run-1","windowId":901}"#.utf8)
        )
        #expect(close.operation == .closeLil(runId: "run-1", windowId: 901))
    }

    /// The host is the only way into the extension, so a control line it cannot
    /// recognise is dropped rather than forwarded. Each of these is a way the
    /// seam could otherwise be pointed somewhere it must never reach.
    @Test(
        "a control line the host cannot vouch for never reaches the extension",
        .bug(id: 30),
        arguments: [
            #"{"type":"lil-focus-trace"}"#,
            #"{"type":"lil-focus-trace","op":"detonate"}"#,
            #"{"type":"lil-focus-trace","op":"arm","runId":"run-1"}"#,
            #"{"type":"lil-focus-trace","op":"arm","runId":"run-1","port":0}"#,
            #"{"type":"lil-focus-trace","op":"arm","runId":"run-1","port":70000}"#,
            #"{"type":"lil-focus-trace","op":"arm","runId":"../../etc","port":8931}"#,
            #"{"type":"lil-focus-trace","op":"snapshot"}"#,
            #"{"type":"lil-focus-trace","op":"close-lil","runId":"run-1"}"#,
            #"{"type":"lil-focus-trace","op":"close-lil","windowId":901}"#,
        ]
    )
    func unvouchableControlLinesAreDropped(_ line: String) throws {
        let msg = try LilCodec.decodeLine(FocusTraceControlMessage.self, from: Data(line.utf8))
        #expect(msg.operation == nil)
    }

    // MARK: - Line framing

    /// The app <-> host transport is one compact JSON object per line.
    @Test func encodedLineIsCompactAndNewlineTerminated() throws {
        let line = try LilCodec.encodeLine(PingMessage(id: "abc"))
        let text = try #require(String(data: line, encoding: .utf8))

        #expect(text == "{\"id\":\"abc\",\"type\":\"ping\"}\n", "sorted keys, no padding, single trailing newline")
    }

    @Test func decodeLineToleratesTheTrailingNewline() throws {
        let framed = try LilCodec.encodeLine(PingMessage(id: "abc"))
        let terminated = try LilCodec.decodeLine(PingMessage.self, from: framed)
        #expect(terminated.id == "abc")

        var bare = framed
        bare.removeLast()
        let unterminated = try LilCodec.decodeLine(PingMessage.self, from: bare)
        #expect(unterminated.id == "abc")
    }

    /// A socket read can split a line anywhere; the buffer only yields complete
    /// lines and keeps the remainder for the next read.
    @Test func lineBufferReassemblesSplitReads() throws {
        let buffer = LineBuffer()

        #expect(buffer.append(Data(#"{"type":"pi"#.utf8)).count == 0)
        let lines = buffer.append(Data("ng\",\"id\":\"a\"}\n{\"type\":\"ping\",\"id\":\"b\"}\n{\"partial\":".utf8))

        #expect(lines.count == 2)
        let first = try LilCodec.decodeLine(PingMessage.self, from: lines[0])
        let second = try LilCodec.decodeLine(PingMessage.self, from: lines[1])
        #expect(first.id == "a")
        #expect(second.id == "b")
        #expect(String(data: buffer.pending, encoding: .utf8) == "{\"partial\":")
    }
}
