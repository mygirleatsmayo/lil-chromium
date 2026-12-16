import AppKit
import Carbon.HIToolbox
import LilShared
import SwiftUI

/// Listens for one shortcut while recording. Key events are taken before the
/// app sees them, so ⌘W records (and is refused) instead of closing the window.
@MainActor
final class ShortcutRecorder: ObservableObject {

    @Published private(set) var isRecording = false
    @Published private(set) var heldModifiers: Set<KeyShortcut.Modifier> = []
    @Published private(set) var refusal: ShortcutRefusal?

    /// Put the recorded shortcut to work, or throw a `ShortcutRefusal`.
    var commit: (KeyShortcut) throws -> Void = { _ in }

    private var monitor: Any?
    private var resignObserver: NSObjectProtocol?

    func start() {
        guard !isRecording else { return }
        isRecording = true
        refusal = nil
        heldModifiers = []
        GlobalHotKey.shared.suspend()
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .flagsChanged]) { [weak self] event in
            let isTaken = MainActor.assumeIsolated { self?.handle(event) ?? false }
            return isTaken ? nil : event
        }
        // Keys typed elsewhere never reach the monitor, so stop waiting for them.
        resignObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didResignKeyNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop() }
        }
    }

    /// Stop without a new shortcut. The old one works again.
    func stop() {
        guard isRecording else { return }
        isRecording = false
        heldModifiers = []
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
        resignObserver.map(NotificationCenter.default.removeObserver)
        resignObserver = nil
        GlobalHotKey.shared.resume()
    }

    func reset(to shortcut: KeyShortcut) {
        stop()
        refusal = nil
        use(shortcut)
    }

    /// True when the event was the recorder's and nothing else may see it.
    func handle(_ event: NSEvent) -> Bool {
        let modifiers = Set(event.modifierFlags)
        guard event.type == .keyDown else {
            heldModifiers = modifiers
            return false
        }
        guard !event.isARepeat else { return true }
        if event.keyCode == UInt16(kVK_Escape), modifiers.isEmpty {
            refusal = nil
            stop()
        } else if let shortcut = KeyShortcut(keyCode: event.keyCode, modifiers: modifiers) {
            use(shortcut)
        } else {
            refuse(.needsModifier)
        }
        return true
    }

    private func use(_ shortcut: KeyShortcut) {
        do {
            try commit(shortcut)
            refusal = nil
            stop()
            announce("Shortcut set to \(shortcut.spokenLabel)")
        } catch let reason as ShortcutRefusal {
            refuse(reason)
        } catch {
            assertionFailure("commit throws only ShortcutRefusal: \(error)")
        }
    }

    /// Keep recording, so the next attempt needs no extra click.
    private func refuse(_ reason: ShortcutRefusal) {
        refusal = reason
        announce(reason.message)
    }

    private func announce(_ message: String) {
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested, userInfo: [
            .announcement: message,
            .priority: NSAccessibilityPriorityLevel.high.rawValue,
        ])
    }
}

/// A Settings row: the shortcut on a button that records a new one, and Reset
/// once it differs from the default.
struct ShortcutRow: View {
    let title: String
    let defaultShortcut: KeyShortcut
    let onChange: (KeyShortcut) -> Void

    @ObservedObject private var hotKey = GlobalHotKey.shared
    @StateObject private var recorder = ShortcutRecorder()

    var body: some View {
        LabeledContent {
            HStack(spacing: 8) {
                if hotKey.shortcut != defaultShortcut, !recorder.isRecording {
                    Button("Reset") { recorder.reset(to: defaultShortcut) }
                        .buttonStyle(.borderless)
                        .help("Use \(defaultShortcut.label)")
                        .accessibilityLabel("Reset \(title) to \(defaultShortcut.spokenLabel)")
                }
                recordButton
            }
        } label: {
            Text(title)
            if let problem = recorder.refusal ?? hotKey.problem {
                Text(problem.message).foregroundStyle(.red)
            } else if recorder.isRecording {
                Text("Press Esc to cancel.")
            }
        }
        .onAppear {
            recorder.commit = { shortcut in
                try GlobalHotKey.shared.change(to: shortcut)
                onChange(shortcut)
            }
        }
        .onDisappear { recorder.stop() }
    }

    private var recordButton: some View {
        Button {
            recorder.isRecording ? recorder.stop() : recorder.start()
        } label: {
            Text(buttonTitle)
                .foregroundStyle(recorder.isRecording ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                .frame(minWidth: 96)
        }
        .help(recorder.isRecording ? "Press the new shortcut" : "Click to record a new shortcut")
        .accessibilityLabel(title)
        .accessibilityValue(recorder.isRecording ? "Recording. Press the new shortcut." : hotKey.shortcut.spokenLabel)
        .accessibilityHint("Records a new shortcut")
    }

    private var buttonTitle: String {
        guard recorder.isRecording else { return hotKey.shortcut.label }
        return recorder.heldModifiers.isEmpty ? "Type Shortcut" : recorder.heldModifiers.symbols
    }
}
