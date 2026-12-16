import CoreGraphics
import LilShared
import Testing
@testable import lilchromium_host

/// ADR-0006: whether one focus is enough for a new lil depends only on which
/// display the browser's top window is on.
struct LilFronterTests {
    private let left = CGRect(x: -1920, y: 0, width: 1920, height: 1080)
    private let main = CGRect(x: 0, y: 0, width: 1920, height: 1080)
    private let lil = CGRect(x: 700, y: 400, width: 520, height: 420)

    private func placement(_ onScreen: [LilFronter.Window], offScreen: [LilFronter.Window] = []) -> LilFronter.Placement {
        LilFronter.placement(of: lil, onScreen: onScreen, all: onScreen + offScreen, displays: [main, left])
    }

    @Test func topWindowOnTheLilsDisplayNeedsOneFocus() {
        #expect(placement([
            .init(id: 10, bounds: CGRect(x: 100, y: 100, width: 900, height: 700)),
            .init(id: 11, bounds: CGRect(x: -1800, y: 100, width: 900, height: 700)),
            .init(id: 12, bounds: lil),
        ]) == .sameDisplay)
    }

    @Test func topWindowOnAnotherDisplayNamesTheLilAndThatDisplay() {
        #expect(placement([
            .init(id: 11, bounds: CGRect(x: -1800, y: 100, width: 900, height: 700)),
            .init(id: 10, bounds: CGRect(x: 100, y: 100, width: 900, height: 700)),
            .init(id: 12, bounds: lil),
        ]) == .anotherDisplay(lil: 12, topDisplay: left))
    }

    @Test func aWindowBelongsToTheDisplayThatShowsMostOfIt() {
        #expect(placement([
            .init(id: 10, bounds: CGRect(x: -300, y: 100, width: 900, height: 700)),
            .init(id: 12, bounds: lil),
        ]) == .sameDisplay)
        #expect(placement([
            .init(id: 10, bounds: CGRect(x: -600, y: 100, width: 900, height: 700)),
            .init(id: 12, bounds: lil),
        ]) == .anotherDisplay(lil: 12, topDisplay: left))
    }

    @Test func theNewestOfTwoWindowsWithOneFrameIsTheLil() {
        let browser = CGRect(x: -1800, y: 100, width: 900, height: 700)
        #expect(placement([
            .init(id: 10, bounds: browser), .init(id: 12, bounds: lil), .init(id: 15, bounds: lil),
        ]) == .anotherDisplay(lil: 15, topDisplay: left))
    }

    @Test func theOnlyBrowserWindowNeedsOneFocus() {
        #expect(placement([.init(id: 12, bounds: lil)]) == .sameDisplay)
    }

    @Test func aLilNotYetOnScreenIsMissing() {
        #expect(placement([.init(id: 10, bounds: main)]) == .missing)
    }

    /// Links opened one after the other get the same frame.
    @Test func aLilNotYetOnScreenIsNotTakenForTheOneAlreadyThere() {
        #expect(placement([.init(id: 12, bounds: lil), .init(id: 10, bounds: main)], offScreen: [.init(id: 15, bounds: lil)]) == .missing)
    }

    /// Chromium refuses a move that leaves less than half of a window visible.
    @Test func aLilGoesToTheMiddleOfTheOtherDisplay() {
        let bounds = WindowBounds(left: 700, top: 400, width: 520, height: 420)
        #expect(LilFronter.origin(centering: bounds, on: left) == .init(left: -1220, top: 330))
    }
}
