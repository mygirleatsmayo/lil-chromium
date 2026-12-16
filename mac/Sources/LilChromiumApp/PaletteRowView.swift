import AppKit

/// A single 44pt palette row:
///   [favicon 20×20 rounded 4] [title 13 medium] [flex] [dimmed domain 11]
@MainActor
final class PaletteRowView: PaletteListRow {

    static let height: CGFloat = 44

    private let iconView = NSImageView()
    private let titleLabel = NSTextField.paletteLabel(size: 13, weight: .medium, color: .labelColor)
    // Truncates from the HEAD so the informative tail stays (PROTOCOL.md).
    private let domainLabel = NSTextField.paletteLabel(size: 11, color: .secondaryLabelColor, truncating: .byTruncatingHead)

    private var icon: Icon?

    /// What the icon slot shows. A row that keeps its icon across an update
    /// leaves the image alone, so typing never blinks a favicon.
    private enum Icon: Equatable {
        case favicon(host: String)
        case symbol(String)
    }

    init() {
        super.init(pill: RowBackgroundView(inset: NSSize(width: 8, height: 3), panelRadius: PaletteGlass.cornerRadius))

        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.contentTintColor = .secondaryLabelColor
        iconView.wantsLayer = true
        iconView.layer?.masksToBounds = true
        domainLabel.alignment = .right

        addSubview(iconView)
        addSubview(titleLabel)
        addSubview(domainLabel)

        // The list sets the width, and the labels share it: the domain takes
        // what it needs up to its cap, and the title truncates in the rest.
        titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
        titleLabel.setContentCompressionResistancePriority(.init(rawValue: 200), for: .horizontal)
        domainLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)

        NSLayoutConstraint.activate([
            iconView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: PaletteContentView.inset),
            iconView.centerYAnchor.constraint(equalTo: centerYAnchor),
            iconView.widthAnchor.constraint(equalToConstant: 20),
            iconView.heightAnchor.constraint(equalToConstant: 20),

            titleLabel.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 12),
            titleLabel.centerYAnchor.constraint(equalTo: centerYAnchor),

            domainLabel.leadingAnchor.constraint(greaterThanOrEqualTo: titleLabel.trailingAnchor, constant: 16),
            domainLabel.firstBaselineAnchor.constraint(equalTo: titleLabel.firstBaselineAnchor),
            domainLabel.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -PaletteContentView.inset),
            domainLabel.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, multiplier: 0.42),
        ])
    }

    /// What VoiceOver reads for `row`.
    static func spokenText(for row: PaletteRow) -> String {
        row.subtitle.isEmpty ? row.title : "\(row.title), \(row.subtitle)"
    }

    /// The dimmed grey is too faint on the selected row's tint.
    private static let domainOnTint = NSColor(name: nil) { _ in .labelColor.withAlphaComponent(0.7) }

    override func setHighlight(_ highlight: PaletteSelection.Highlight) {
        super.setHighlight(highlight)
        domainLabel.textColor = highlight == .selected ? Self.domainOnTint : .secondaryLabelColor
    }

    /// Show `row`. The highlight is set separately so a pointer move never
    /// touches the content.
    func configure(_ row: PaletteRow) {
        titleLabel.show(row.title)
        domainLabel.show(row.subtitle)
        setAccessibilityLabel(Self.spokenText(for: row))
        switch row.kind {
        case .search: show(.symbol("magnifyingglass"))
        case .settings: show(.symbol("gearshape"))
        case .openURL: show(row.host.map { .favicon(host: $0) } ?? .symbol("arrow.up.forward.app"))
        case .history: show(row.host.map { .favicon(host: $0) } ?? .symbol("globe"))
        }
    }

    private func show(_ icon: Icon) {
        guard icon != self.icon else { return }
        self.icon = icon
        iconView.layer?.removeAnimation(forKey: kCATransition)
        switch icon {
        case .symbol(let name):
            iconView.layer?.cornerRadius = 0
            showGlyph(PaletteSymbol.image(name))
        case .favicon(let host):
            iconView.layer?.cornerRadius = 4
            let source = FaviconCache.shared.icon(for: host) { [weak self] image in
                // A late fetch lands only if the row still shows its host. After
                // a failed one the next update asks again.
                guard let self, self.icon == icon else { return }
                if let image { self.showFavicon(image) } else { self.icon = nil }
            }
            switch source {
            case .memory: break
            // A few milliseconds away: an empty slot for a frame is calmer
            // than a globe that turns into the icon.
            case .disk: iconView.image = nil
            case .network: showGlyph(PaletteSymbol.image("globe"))
            }
        }
    }

    private func showGlyph(_ image: NSImage?) {
        iconView.imageScaling = .scaleProportionallyDown
        iconView.image = image
    }

    private func showFavicon(_ image: NSImage) {
        // Fade out of the globe a slow fetch was shown as.
        if iconView.image?.isTemplate == true, window != nil,
           !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let fade = CATransition()
            fade.type = .fade
            fade.duration = 0.15
            iconView.layer?.add(fade, forKey: kCATransition)
        }
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.image = image
    }
}

/// Template SF Symbols at the palette's one size, made once each.
@MainActor
enum PaletteSymbol {
    private static var images: [String: NSImage] = [:]

    static func image(_ name: String) -> NSImage? {
        if let image = images[name] { return image }
        let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
        image?.isTemplate = true
        images[name] = image
        return image
    }

    /// A browser's own icon.
    static func appIcon(_ bundleId: String) -> NSImage? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
            .map { NSWorkspace.shared.icon(forFile: $0.path) } ?? image("macwindow")
    }
}
