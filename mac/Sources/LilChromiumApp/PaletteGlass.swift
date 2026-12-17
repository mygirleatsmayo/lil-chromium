import AppKit

/// The Liquid Glass behind the palette's panels. It follows Reduce Transparency
/// and draws its own edge, so nothing is drawn on top of it.
@MainActor
enum PaletteGlass {

    /// Corner radius of the palette.
    static let cornerRadius: CGFloat = 20

    /// Wrap `content`, which fills the container. The window's
    /// `backgroundColor` MUST be `.clear` for the glass to show through.
    static func makeContainer(content: NSView, cornerRadius: CGFloat) -> NSView {
        content.translatesAutoresizingMaskIntoConstraints = false
        let glass = NSGlassEffectView()
        glass.cornerRadius = cornerRadius
        glass.clipsToBounds = true
        // Only `contentView` is guaranteed to render inside the glass.
        glass.contentView = content
        return glass
    }
}
