import AppKit

/// The material behind the palette's panels: Liquid Glass on macOS 26 and
/// later, a visual-effect view before it. Both follow Reduce Transparency, and
/// the glass draws its own edge, so nothing is drawn on top of it.
@MainActor
enum PaletteGlass {

    /// Corner radius of the palette.
    static let cornerRadius: CGFloat = 20

    /// Wrap `content`, which fills the container. The window's
    /// `backgroundColor` MUST be `.clear` for the glass to show through.
    static func makeContainer(content: NSView, cornerRadius: CGFloat) -> NSView {
        content.translatesAutoresizingMaskIntoConstraints = false

        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = cornerRadius
            glass.clipsToBounds = true
            // Only `contentView` is guaranteed to render inside the glass.
            glass.contentView = content
            return glass
        }
        let material = NSVisualEffectView()
        material.blendingMode = .behindWindow
        material.state = .active
        material.material = .popover
        // The mask is what clips the blur: a layer's cornerRadius does not.
        material.maskImage = roundedMask(cornerRadius: cornerRadius)
        let edge = EdgeView(cornerRadius: cornerRadius)
        edge.translatesAutoresizingMaskIntoConstraints = false
        for view in [content, edge] {
            material.addSubview(view)
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: material.leadingAnchor),
                view.trailingAnchor.constraint(equalTo: material.trailingAnchor),
                view.topAnchor.constraint(equalTo: material.topAnchor),
                view.bottomAnchor.constraint(equalTo: material.bottomAnchor),
            ])
        }
        return material
    }

    /// A stretchable rounded rectangle; black is opaque.
    private static func roundedMask(cornerRadius r: CGFloat) -> NSImage {
        let img = NSImage(size: NSSize(width: r * 2 + 1, height: r * 2 + 1), flipped: false) { rect in
            NSColor.black.set()
            NSBezierPath(roundedRect: rect, xRadius: r, yRadius: r).fill()
            return true
        }
        img.capInsets = NSEdgeInsets(top: r, left: r, bottom: r, right: r)
        img.resizingMode = .stretch
        return img
    }

    /// The edge a visual-effect view lacks.
    private final class EdgeView: NSView {
        private let cornerRadius: CGFloat

        init(cornerRadius: CGFloat) {
            self.cornerRadius = cornerRadius
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used from a nib") }

        override func draw(_ dirtyRect: NSRect) {
            let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5),
                                    xRadius: cornerRadius - 0.5, yRadius: cornerRadius - 0.5)
            (NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast ? NSColor.labelColor : .separatorColor).setStroke()
            path.stroke()
        }

        /// The rows and the field below take the clicks.
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
}
