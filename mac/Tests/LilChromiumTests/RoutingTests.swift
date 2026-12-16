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

    /// With no relay answering, the app launches browsers in the same preference
    /// order and never bare-opens the URL (it is the system default handler).
    @Test func launchOrderIsPrimaryThenInstalled() {
        var cfg = LilConfig.defaults
        cfg.primaryBrowser = "helium"
        cfg.knownBrowsers = [
            KnownBrowser(slug: "vivaldi", name: "Vivaldi", bundleId: "com.vivaldi.Vivaldi", installed: false),
            KnownBrowser(slug: "brave", name: "Brave", bundleId: "com.brave.Browser", installed: true),
            KnownBrowser(slug: "chrome", name: "Google Chrome", bundleId: "com.google.Chrome", installed: true),
        ]

        #expect(
            OpenRouter.launchBundleIds(config: cfg)
                == ["net.imput.helium", "com.brave.Browser", "com.google.Chrome"],
            "primary, then installed browsers in scan order; uninstalled ones are never launched"
        )
    }

    /// The installation slug is canonical: a stale known-browser row cannot
    /// silently turn the stable channel into its Beta sibling.
    @Test func siblingChannelsKeepTheirCatalogBundleIdentity() {
        var cfg = LilConfig.defaults
        cfg.primaryBrowser = "chrome"
        cfg.knownBrowsers = [
            KnownBrowser(slug: "chrome", name: "Google Chrome", bundleId: "com.google.Chrome.beta", installed: true),
            KnownBrowser(slug: "chrome-beta", name: "Google Chrome Beta", bundleId: "com.google.Chrome", installed: true),
        ]

        #expect(OpenRouter.launchBundleIds(config: cfg) == ["com.google.Chrome", "com.google.Chrome.beta"])
    }

    /// A supported but uninstalled Primary is attempted before the
    /// installed browsers; the launcher advances when it cannot resolve
    /// that first bundle id, so the URL remains in the same ordered operation.
    @Test func missingPrimaryStillKeepsInstalledCandidates() {
        var cfg = LilConfig.defaults
        cfg.primaryBrowser = "chrome-beta"
        cfg.knownBrowsers = [
            KnownBrowser(slug: "chrome-beta", name: "Google Chrome Beta", bundleId: "com.google.Chrome.beta", installed: false),
            KnownBrowser(slug: "chrome", name: "Google Chrome", bundleId: "com.google.Chrome", installed: true),
            KnownBrowser(slug: "brave", name: "Brave", bundleId: "com.brave.Browser", installed: true),
        ]

        #expect(
            OpenRouter.launchBundleIds(config: cfg)
                == ["com.google.Chrome.beta", "com.google.Chrome", "com.brave.Browser"]
        )
    }
}
