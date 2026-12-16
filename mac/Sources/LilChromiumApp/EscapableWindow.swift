import AppKit
import Carbon.HIToolbox

/// A window that Esc closes once no control wants the key.
@MainActor
final class EscapableWindow: NSWindow {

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
