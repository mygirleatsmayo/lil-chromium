import AppKit
import Carbon.HIToolbox

/// A window of Settings or Welcome: Esc closes it once no control wants the
/// key, and the last one to close gives the front back to the user's app.
@MainActor
final class EscapableWindow: NSWindow {

    /// An app without a Dock icon stays in front when its last window closes,
    /// and the keyboard then reaches nothing. Hiding is how it steps aside.
    // verified: macOS 27, 2026-12-16 — the app that was in front before Settings
    // stayed inactive until a click without this, and is back at once with it.
    override func close() {
        super.close()
        guard NSApp.isActive, !NSApp.windows.contains(where: { $0.isVisible && $0.canBecomeMain }) else { return }
        NSApp.hide(nil)
    }

    /// Keys nothing handled end here; AppKit gives Esc no meaning of its own.
    override func keyDown(with event: NSEvent) {
        if event.keyCode == UInt16(kVK_Escape), Set(event.modifierFlags).isEmpty {
            cancelOperation(nil)
        } else {
            super.keyDown(with: event)
        }
    }

    /// Controls that interpret keys themselves pass Esc on as this command.
    override func cancelOperation(_ sender: Any?) {
        performClose(sender)
    }
}
