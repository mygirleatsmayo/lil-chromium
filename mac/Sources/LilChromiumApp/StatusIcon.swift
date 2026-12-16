import AppKit
import LilShared

/// The menu bar glyph: one small browser window. The stable app draws it as an
/// outline with a solid title bar. A channel build draws the negative, a solid
/// window with its address field cut out, so two running copies never look alike.
enum StatusIcon {

    private static let size = NSSize(width: 18, height: 18)

    static func image(for channel: LilChannel = .current) -> NSImage {
        let isChannelBuild = channel.name != nil
        let image = NSImage(size: size, flipped: false) { _ in
            // Whole device pixels at 1x and 2x: a 1.5 pt line blurs on a 1x display.
            let scale = NSGraphicsContext.current?.cgContext.ctm.a ?? 1
            let path = isChannelBuild ? solidWindow(line: scale >= 2 ? 1.5 : 1)
                                      : outlinedWindow(line: scale >= 2 ? 1.5 : 1)
            NSColor.black.setFill()
            path.fill()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = channel.displayName
        return image
    }

    private static let window = NSRect(x: 2, y: 3, width: 14, height: 12)
    private static let cornerRadius: CGFloat = 3
    private static let titleBarHeight: CGFloat = 4

    private static func outlinedWindow(line: CGFloat) -> NSBezierPath {
        let page = NSRect(x: window.minX + line, y: window.minY + line,
                          width: window.width - 2 * line,
                          height: window.height - titleBarHeight - line)
        // Only the page's bottom corners follow the window's; its top edge is
        // the straight underside of the title bar.
        let r = cornerRadius - line
        let hole = NSBezierPath()
        hole.move(to: NSPoint(x: page.minX, y: page.maxY))
        hole.appendArc(withCenter: NSPoint(x: page.minX + r, y: page.minY + r),
                       radius: r, startAngle: 180, endAngle: 270)
        hole.appendArc(withCenter: NSPoint(x: page.maxX - r, y: page.minY + r),
                       radius: r, startAngle: 270, endAngle: 360)
        hole.line(to: NSPoint(x: page.maxX, y: page.maxY))
        hole.close()
        return windowShape(minus: hole)
    }

    private static func solidWindow(line: CGFloat) -> NSBezierPath {
        let field = NSRect(x: window.minX + 2, y: window.maxY - 3 - line,
                           width: window.width - 4, height: line)
        return windowShape(minus: NSBezierPath(roundedRect: field, xRadius: line / 2, yRadius: line / 2))
    }

    private static func windowShape(minus hole: NSBezierPath) -> NSBezierPath {
        let path = NSBezierPath(roundedRect: window, xRadius: cornerRadius, yRadius: cornerRadius)
        path.append(hole)
        path.windingRule = .evenOdd
        return path
    }
}
