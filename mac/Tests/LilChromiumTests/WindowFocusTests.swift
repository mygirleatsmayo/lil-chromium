import Testing
@testable import lilchromium_host

/// WindowServer moves the keyboard to the window after, or before, the one it
/// is given. Naming the wrong neighbor focuses someone else's window.
struct WindowFocusTests {
    @Test func aWindowIsReachedFromTheOneAboveIt() {
        #expect(WindowFocus.step(to: 12, in: [10, 11, 12, 13]) == .init(from: 11, forward: true))
        #expect(WindowFocus.step(to: 13, in: [10, 11, 12, 13]) == .init(from: 12, forward: true))
    }

    @Test func theTopWindowIsReachedFromTheOneBelowIt() {
        #expect(WindowFocus.step(to: 10, in: [10, 11]) == .init(from: 11, forward: false))
    }

    @Test func aWindowThatIsNotOnScreenOrHasNoNeighborIsOutOfReach() {
        #expect(WindowFocus.step(to: 14, in: [10, 11]) == nil)
        #expect(WindowFocus.step(to: 10, in: [10]) == nil)
    }
}
