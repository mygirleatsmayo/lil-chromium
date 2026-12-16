import CoreGraphics
import Testing
@testable import LilChromiumApp

/// Giving focus back for a press that closes nothing makes the lil blink, so
/// the watcher has to hit the button and not the title bar around it.
struct CloseButtonWatcherTests {
    private let lil = CGRect(x: 1044, y: -1126, width: 1100, height: 800)

    @Test(arguments: [
        (CGPoint(x: 16, y: 16), true),
        (CGPoint(x: 9, y: 9), true),
        (CGPoint(x: 4, y: 16), false),
        (CGPoint(x: 39, y: 16), false), // minimize
        (CGPoint(x: 16, y: 30), false),
    ])
    func onlyTheButtonCounts(offset: CGPoint, isButton: Bool) {
        let point = CGPoint(x: lil.minX + offset.x, y: lil.minY + offset.y)
        #expect(CloseButtonWatcher.isCloseButton(point, in: lil) == isButton)
    }
}
