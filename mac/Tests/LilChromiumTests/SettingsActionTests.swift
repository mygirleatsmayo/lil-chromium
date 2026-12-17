import Foundation
import Testing
@testable import LilChromiumApp
@testable import LilShared
@testable import lilchromium_host

/// The dedicated Settings URL/action is protocol surface: the host launches it
/// targeted at Lil Chromium, and the app recognizes it before HTTP routing.
struct SettingsActionTests {

    @Test(.timeLimit(.minutes(1)))
    func settingsOpenTargetsLilChromiumAndSurvivesPortClosure() async throws {
        let (launches, continuation) = AsyncStream.makeStream(
            of: (URL, String, HostURLOpener.Completion).self
        )
        let opener = HostURLOpener { url, bundleId, complete in
            continuation.yield((url, bundleId, complete))
            continuation.finish()
        }
        opener.openSettings { #expect($0 == nil) }

        var received = launches.makeAsyncIterator()
        let (url, bundleId, complete) = try #require(await received.next())
        #expect(url.absoluteString == "lilchromium://settings")
        #expect(bundleId == "com.lilchromium.app")
        #expect(opener.waitForOpens(until: .now()) == false)
        let drain = Task.detached { opener.waitForOpens(until: .now() + 2) }
        complete(nil)
        #expect(await drain.value)
    }

    @Test(arguments: [
        "lilchromium://settings",
        "LILCHROMIUM://SETTINGS",
        "lilchromium://settings/",
    ])
    func dedicatedSettingsURLsMatch(_ url: String) {
        #expect(SettingsAction.matches(url))
        #expect(URLIntent.destination(for: url) == .settings)
    }

    @Test(arguments: [
        "https://example.com",
        "http://example.com/settings",
        "https://lilchromium://settings",
        "lilchromium://open",
        "lilchromium://settings/extra",
        "file:///tmp/page.html",
        "",
    ])
    func ordinaryURLsStayOrdinaryRouting(_ url: String) {
        #expect(SettingsAction.matches(url) == false)
        #expect(URLIntent.destination(for: url) == .open(url))
    }
}
