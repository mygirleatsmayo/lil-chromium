import AppKit

/// Keycaps, one per key: rounded boxes quiet enough to sit beside text.
@MainActor
final class KeycapsView: NSView {

    private static let height: CGFloat = 18
    private static let gap: CGFloat = 3
    private static let font = NSFont.systemFont(ofSize: 11, weight: .medium)

    var caps: [String] = [] {
        didSet {
            guard caps != oldValue else { return }
            widths = caps.map { max(Self.height, ceil(($0 as NSString).size(withAttributes: [.font: Self.font]).width) + 8) }
            invalidateIntrinsicContentSize()
            needsDisplay = true
        }
    }
    private var widths: [CGFloat] = []

    override var intrinsicContentSize: NSSize {
        NSSize(width: widths.reduce(0, +) + CGFloat(max(0, caps.count - 1)) * Self.gap, height: Self.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        let strong = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        var x: CGFloat = 0
        for (cap, width) in zip(caps, widths) {
            let box = NSRect(x: x, y: 0, width: width, height: bounds.height)
            NSColor.labelColor.withAlphaComponent(strong ? 0.16 : 0.08).setFill()
            NSBezierPath(roundedRect: box, xRadius: 5, yRadius: 5).fill()
            if strong {
                NSColor.labelColor.withAlphaComponent(0.6).setStroke()
                NSBezierPath(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), xRadius: 4.5, yRadius: 4.5).stroke()
            }
            let text = NSAttributedString(string: cap, attributes: [.font: Self.font, .foregroundColor: NSColor.secondaryLabelColor])
            let size = text.size()
            text.draw(at: NSPoint(x: box.midX - size.width / 2, y: box.midY - size.height / 2))
            x += width + Self.gap
        }
    }
}

/// What a key does, and a button that does it: a title with its keycaps. With
/// no key, only the button.
@MainActor
final class PaletteHintButton: NSView {

    var onPress: (() -> Void)?

    private let title = NSTextField.paletteLabel(size: 12, color: .secondaryLabelColor)
    private let keycaps = KeycapsView()
    private var isHovered = false { didSet { recolor() } }

    init() {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        keycaps.translatesAutoresizingMaskIntoConstraints = false
        title.setContentCompressionResistancePriority(.required, for: .horizontal)
        title.setContentHuggingPriority(.required, for: .horizontal)
        let stack = NSStackView(views: [title, keycaps])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.spacing = 6
        stack.setHuggingPriority(.required, for: .horizontal)
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            // Taller than its text, so it is easy to click.
            heightAnchor.constraint(equalToConstant: 28),
        ])
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                       owner: self, userInfo: nil))
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    /// Show `hint`, or nothing.
    func show(_ hint: PaletteHint?) { show(hint?.title, keys: hint?.keys) }

    /// Show `text` with the keys that do it, if any; nothing when nil.
    func show(_ text: String?, keys: PaletteKeys?) {
        isHidden = text == nil
        guard let text else { return }
        title.show(text)
        keycaps.caps = keys?.caps ?? []
        keycaps.isHidden = keys == nil
        setAccessibilityLabel(keys.map { "\(text), \($0.spoken)" } ?? text)
        recolor()
    }

    /// A button with no keycap has only its title to say it is one.
    private func recolor() {
        title.textColor = isHovered || keycaps.isHidden ? .labelColor : .secondaryLabelColor
    }

    override func mouseEntered(with event: NSEvent) { isHovered = true }
    override func mouseExited(with event: NSEvent) { isHovered = false }

    /// The whole hint is one target, its label included.
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

    override func mouseDown(with event: NSEvent) { onPress?() }

    override func accessibilityPerformPress() -> Bool {
        onPress?()
        return onPress != nil
    }
}

/// The footer behind a hairline: a passing message at the left, what Return
/// does now and ⌘K at the right.
@MainActor
final class PaletteFooterView: NSView {

    static let height: CGFloat = 40

    let returnHint = PaletteHintButton()
    let actionsHint = PaletteHintButton()
    let undoHint = PaletteHintButton()
    let accessHint = PaletteHintButton()
    private let message = NSTextField.paletteLabel(size: 12, color: .secondaryLabelColor, truncating: .byTruncatingMiddle)

    init() {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        let hairline = NSBox()
        hairline.boxType = .separator
        hairline.translatesAutoresizingMaskIntoConstraints = false
        addSubview(hairline)

        // Hidden views leave a stack's layout, so the message gets the room.
        let left = NSStackView(views: [message, undoHint, accessHint])
        left.spacing = 12
        let right = NSStackView(views: [returnHint, actionsHint])
        right.spacing = 16
        for stack in [left, right] {
            stack.translatesAutoresizingMaskIntoConstraints = false
            addSubview(stack)
        }
        left.setHuggingPriority(.defaultLow, for: .horizontal)
        right.setHuggingPriority(.required, for: .horizontal)

        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: Self.height),
            hairline.topAnchor.constraint(equalTo: topAnchor),
            hairline.leadingAnchor.constraint(equalTo: leadingAnchor),
            hairline.trailingAnchor.constraint(equalTo: trailingAnchor),
            left.leadingAnchor.constraint(equalTo: leadingAnchor, constant: PaletteContentView.inset),
            left.centerYAnchor.constraint(equalTo: centerYAnchor),
            right.leadingAnchor.constraint(greaterThanOrEqualTo: left.trailingAnchor, constant: 16),
            right.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -PaletteContentView.inset),
            right.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        show(message: nil, undo: false)
        actionsHint.show(PaletteHint(title: "Actions", keys: .actions))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    func show(message text: String?, undo: Bool, access: Bool = false) {
        accessHint.show(access ? PaletteHint(title: "Allow Access", keys: .allowAccess) : nil)
        message.isHidden = text == nil
        message.show(text ?? "")
        undoHint.show(undo ? PaletteHint(title: "Undo", keys: .undo) : nil)
    }
}

/// The one line that stands in for history rows (`PaletteStatus`).
@MainActor
final class PaletteStatusView: NSView {

    static let height: CGFloat = 44

    let action = PaletteHintButton()
    private let text = NSTextField.paletteLabel(size: 13, color: .secondaryLabelColor)

    init() {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        let stack = NSStackView(views: [text, action])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.spacing = 16
        // The text takes the slack, so the action keeps the right edge.
        text.setContentHuggingPriority(.init(1), for: .horizontal)
        stack.setHuggingPriority(.init(1), for: .horizontal)
        addSubview(stack)
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: Self.height),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: PaletteContentView.inset),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -PaletteContentView.inset),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    /// `onReturn` says whether Return runs the action, so its keycap shows.
    func show(_ status: PaletteStatus?, onReturn: Bool) {
        isHidden = status == nil
        guard let status else { return }
        text.show(status.text)
        action.show(status.actionTitle, keys: onReturn ? .return(.plain) : nil)
    }
}
