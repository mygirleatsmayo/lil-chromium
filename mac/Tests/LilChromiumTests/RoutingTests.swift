import Testing
@testable import LilChromiumApp
@testable import LilShared

/// The app's routing order from docs/PROTOCOL.md, "App routing order":
///   1. relay-<primaryBrowser>.sock
///   2. any other relay-*.sock present (newest mtime first)
///   3./4. launch the primary browser, then any other installed one.
///
/// Order is decided by pure functions over a config snapshot and a list of live
/// sockets, so these tests never touch a real socket or the user's config.
struct RoutingOrderTests {

    // MARK: - Steps 1-2: relay sockets

    @Test func primaryThenOtherLiveHostsNewestFirst() {
        let order = RelayClient.socketOrder(
            primaryBrowser: "helium",
            liveSlugs: ["vivaldi", "chrome", "helium", "brave"]   // newest mtime first
        )

        #expect(order == ["helium", "vivaldi", "chrome", "brave"])
    }

    /// The primary browser leads even when its socket is not currently live —
    /// the connect attempt is what decides, not the directory listing.
    @Test func primaryLeadsEvenWithNoLiveSockets() {
        #expect(
            RelayClient.socketOrder(primaryBrowser: "helium", liveSlugs: [])
                == ["helium"]
        )
    }

    /// One browser is never tried twice, however it appears.
    @Test func duplicateTargetsCollapse() {
        #expect(
            RelayClient.socketOrder(
                primaryBrowser: "brave",
                liveSlugs: ["brave", "chrome-beta", "brave"]
            ) == ["brave", "chrome-beta"]
        )
    }

    @Test func siblingChannelsRemainDistinctRelayTargets() {
        #expect(
            RelayClient.socketOrder(
                primaryBrowser: "chrome",
                liveSlugs: ["chrome-beta", "chrome"]
            ) == ["chrome", "chrome-beta"]
        )
    }

    /// An unset primary is skipped, not turned into "relay-.sock".
    @Test func emptySlugsAreDropped() {
        #expect(
            RelayClient.socketOrder(primaryBrowser: "", liveSlugs: ["", "arc"])
                == ["arc"]
        )
    }

    // MARK: - Config broadcast (issue #12 hot-apply)

    /// A Settings write converges on EVERY live relay, ignoring the routing
    /// preference order: slug-sorted, deduped, no empties — a normalized
    /// order both the implementation and its tests can rely on.
    @Test func broadcastReachesEveryLiveRelayInNormalizedOrder() {
        #expect(
            RelayClient.broadcastTargets(liveSlugs: ["vivaldi", "chrome", "brave", "chrome", ""])
                == ["brave", "chrome", "vivaldi"]
        )
    }

    /// No live relays means no targets — the write still lands in config.json
    /// and each relay catches up from the file when its extension reconnects.
    @Test func broadcastTargetsEmptyWhenNoRelaysLive() {
        #expect(RelayClient.broadcastTargets(liveSlugs: []) == [])
    }

    // MARK: - Steps 3-4: direct browser launch

    /// With no relay answering, the app tries Primary, then every other
    /// supported browser; the launcher skips what is not installed. The order
    /// never depends on `knownBrowsers`, so a config whose scan is empty or out
    /// of date still opens the link. Never a bare open: this app is the system
    /// default handler.
    @Test(arguments: ["helium", "chrome-beta"])
    func launchOrderIsPrimaryThenEverySupportedBrowser(primary: String) {
        var cfg = LilConfig.defaults
        cfg.primaryBrowser = primary
        cfg.knownBrowsers = []

        let order = OpenRouter.launchBundleIds(config: cfg)

        #expect(order.first == BrowserTable.bundleId(forSlug: primary))
        #expect(order.count == BrowserTable.all.count, "each browser once")
        #expect(Set(order) == Set(BrowserTable.all.map(\.bundleId)))
    }

    /// A Primary this build does not know must not cost the link.
    @Test func unknownPrimaryStillLaunchesASupportedBrowser() {
        var cfg = LilConfig.defaults
        cfg.primaryBrowser = "unknown"

        #expect(OpenRouter.launchBundleIds(config: cfg) == BrowserTable.all.map(\.bundleId))
    }
}
