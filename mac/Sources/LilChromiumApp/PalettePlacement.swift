import AppKit

/// Where a centered palette sits on a display, and how another window lines up
/// with it.
///
/// Shared by the palette itself and the Settings window so "near the centered
/// palette position" means exactly one thing in both places.
@MainActor
enum PalettePlacement {

    /// The display the user works on: the one with keyboard focus, which is
    /// what `NSScreen.main` means. The palette asks before it becomes key, so
    /// this is the front app's display and not its own.
    static var activeScreen: NSScreen? {
        NSScreen.main ?? NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) }
    }

    /// Top left corner of a palette `width` wide, for config `paletteAnchor`.
    /// The panel keeps this corner while its height follows the rows.
    static func topLeft(anchor: String, width: CGFloat, on screen: NSScreen) -> NSPoint {
        let vf = screen.visibleFrame
        if anchor == "top-right" { return NSPoint(x: vf.maxX - width - 24, y: vf.maxY - 24) }
        // "top-center", and any unknown value.
        let origin = centeredOrigin(forSize: CGSize(width: width, height: 0), on: screen)
        return NSPoint(x: origin.x.rounded(), y: origin.y.rounded())
    }

    /// Where a lil opens from a palette at `frame`: Chrome coordinates
    /// (PROTOCOL.md), left of the palette and level with its top, on the
    /// palette's own display. That display can sit left of or above the primary
    /// one, so neither number has to be positive.
    static func lilOrigin(palette frame: NSRect, visibleFrame: NSRect, primaryHeight: CGFloat) -> (left: Int, top: Int) {
        (left: Int(max(visibleFrame.minX, frame.minX - 300)), top: Int((primaryHeight - frame.maxY).rounded()))
    }

    /// Fraction of a display's visible height between its top edge and the top
    /// edge of a centered palette. Matches PROTOCOL.md ("panel top at 20% of the
    /// display's visibleFrame height").
    static let topInsetFraction: CGFloat = 0.20

    /// AppKit Y (bottom-left origin) of the top edge of a centered palette.
    static func centeredTopEdgeY(on screen: NSScreen) -> CGFloat {
        let vf = screen.visibleFrame
        return vf.maxY - topInsetFraction * vf.height
    }

    /// Origin for a window of `size` that shares the centered palette's top edge
    /// and horizontal center on `screen`. Callers pass a fixed, known size, so
    /// the 20% top-edge rule holds unconditionally (no clamping).
    static func centeredOrigin(forSize size: CGSize, on screen: NSScreen) -> NSPoint {
        let vf = screen.visibleFrame
        let x = vf.minX + (vf.width - size.width) / 2
        let y = centeredTopEdgeY(on: screen) - size.height
        return NSPoint(x: x, y: y)
    }
}
