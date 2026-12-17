import Foundation
import ServiceManagement
import Testing
@testable import LilChromiumApp

@MainActor
struct SystemStatusTests {

    private let refused = NSError(domain: "SMAppServiceErrorDomain", code: 1)

    @Test func aLoginItemMacOSBlocksAsksForApprovalWhetherOrNotRegisterThrew() {
        for error in [nil, refused] {
            #expect(SystemStatus.loginItemProblem(status: .requiresApproval, wanted: true, error: error)?.fix
                    == .openLoginItems)
        }
    }

    @Test func anErrorIsAProblemOnlyWhenTheSwitchDidNotMove() {
        #expect(SystemStatus.loginItemProblem(status: .enabled, wanted: true, error: refused) == nil)
        #expect(SystemStatus.loginItemProblem(status: .notRegistered, wanted: true, error: refused) != nil)
        #expect(SystemStatus.loginItemProblem(status: .notRegistered, wanted: nil, error: nil) == nil)
    }

    @Test func keepingTheOldBrowserIsAnAnswerNotAFailure() {
        let cancelled = NSError(domain: NSOSStatusErrorDomain, code: -128)
        let wrapped = NSError(domain: "LSErrorDomain", code: 1, userInfo: [NSUnderlyingErrorKey: cancelled])
        #expect(SystemStatus.isCancellation(cancelled))
        #expect(SystemStatus.isCancellation(wrapped))
        #expect(SystemStatus.isCancellation(refused) == false)
    }
}
