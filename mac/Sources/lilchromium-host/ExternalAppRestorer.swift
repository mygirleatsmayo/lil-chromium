import AppKit
import LilShared

/// Native focus restoration for external-app prior contexts.
@MainActor
enum ExternalAppRestorer {
    /// What the restoration attempt actually did. Returned (rather than only
    /// logged) so the LILFOCUS trace can tell "the wrong app was recorded" from
    /// "the right app was recorded but activation had no visible effect" —
    /// the two live hypotheses in issue #30.
    enum Outcome: String {
        case notExternal = "not-external"
        case activatedExactPid = "activated-exact-pid"
        case activatedByBundleId = "activated-by-bundle-id"
        case noEligibleProcess = "no-eligible-process"
        case activationRefused = "activation-refused"
        case noActivationHistory = "no-activation-history"
        case launchServicesRequested = "launch-services-requested"
    }

    /// The process a restore request brings forward: the app the activation
    /// history saw the user leave (ADR-0004: live history, not creation
    /// time), or, when the host has no history, the process the app recorded
    /// when the lil opened.
    nonisolated static func target(pid: pid_t?, bundleId: String?, history: ActivatedApp?) -> ActivatedApp? {
        history ?? pid.map { ActivatedApp(pid: $0, bundleId: bundleId) }
    }

    /// Try the private FrontProcess call before asking Launch Services
    /// to activate the whole app (ADR-0006).
    @discardableResult
    static func restore(_ priorContext: PriorContext, history: ActivatedApp?) -> Outcome {
        guard case let .externalApp(recordedPid, recordedBundleId) = priorContext else {
            hlog("host: restore-focus ignored non-external prior context")
            return .notExternal
        }
        guard let target = target(pid: recordedPid, bundleId: recordedBundleId, history: history) else {
            return .noActivationHistory
        }
        let exact = NSRunningApplication(processIdentifier: target.pid)
        let sameBundle = target.bundleId.map(NSRunningApplication.runningApplications(withBundleIdentifier:)) ?? []
        let eligible = ([exact].compactMap { $0 } + sameBundle.filter { $0.processIdentifier != target.pid })
            .filter { isEligible($0, bundleId: target.bundleId) }
        guard let preferred = eligible.first else { return .noEligibleProcess }

        for app in eligible {
            guard FrontProcess.bringForward(app.processIdentifier) else { continue }
            return app === exact ? .activatedExactPid : .activatedByBundleId
        }
        // Opening the bundle through NSWorkspace, the path `open -a` takes, is
        // the activation macOS still allows a faceless host without
        // FrontProcess. It is slower, and raises all of the app's windows.
        guard let bundleURL = preferred.bundleURL else { return .activationRefused }
        NSWorkspace.shared.openApplication(at: bundleURL, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            hlog("[\(FocusTrace.tag)] restore-focus launch-services bundle=\(bundleURL.lastPathComponent)"
                 + " \(error.map { "error=\($0.localizedDescription)" } ?? "requested")")
        }
        return .launchServicesRequested
    }

    private static func isEligible(_ app: NSRunningApplication, bundleId: String?) -> Bool {
        guard app.isTerminated == false, app.activationPolicy != .prohibited else { return false }
        return bundleId == nil || app.bundleIdentifier == bundleId
    }
}
