import AppKit

/// Draws the accent-tinted pill behind a row. Hovered uses the selected pill's
/// shape at lower opacity; a row has exactly one highlight, so the two never
/// stack.
@MainActor
final class RowBackgroundView: NSView {
    var highlight: PaletteSelection.Highlight = .none {
        didSet { if highlight != oldValue { needsDisplay = true } }
    }

    private let inset: NSSize
    private let cornerRadius: CGFloat

    /// `panelRadius` is the corner radius of the panel around the list. The
    /// pill sits `inset.width` inside it, so its own corners are concentric.
    init(inset: NSSize, panelRadius: CGFloat) {
        self.inset = inset
        cornerRadius = panelRadius - inset.width
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    override func draw(_ dirtyRect: NSRect) {
        let strong = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        let alpha: CGFloat
        switch highlight {
        case .none: return
        case .hovered: alpha = strong ? 0.2 : 0.1
        case .selected: alpha = strong ? 0.4 : 0.25
        }
        let rect = bounds.insetBy(dx: inset.width, dy: inset.height)
        let pill = NSBezierPath(roundedRect: rect, xRadius: cornerRadius, yRadius: cornerRadius)
        NSColor.controlAccentColor.withAlphaComponent(alpha).setFill()
        pill.fill()
        // Increase Contrast asks for edges, not only for a stronger tint.
        if strong, highlight == .selected {
            let edge = NSBezierPath(roundedRect: rect.insetBy(dx: 0.75, dy: 0.75),
                                    xRadius: cornerRadius - 0.75, yRadius: cornerRadius - 0.75)
            edge.lineWidth = 1.5
            NSColor.controlAccentColor.setStroke()
            edge.stroke()
        }
    }
}

/// A row of a `PaletteListView`: a highlight, a press, and the accessibility
/// element for both. The list tracks the pointer; the row only takes presses.
///
/// The role is the one Chromium gives a list option on macOS: static text with
/// a selected state and a press action. The field keeps keyboard focus and
/// names the selected row as sharing it.
@MainActor
class PaletteListRow: NSView {

    /// Index of this row within the list, for press routing.
    fileprivate(set) var index = 0

    /// Called on a click or an accessibility press.
    var onPress: ((Int) -> Void)?
    /// Called on a secondary click.
    var onSecondaryPress: ((Int) -> Void)?

    private let pill: RowBackgroundView

    init(pill: RowBackgroundView) {
        self.pill = pill
        super.init(frame: .zero)
        pill.autoresizingMask = [.width, .height]
        addSubview(pill)
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    func setHighlight(_ highlight: PaletteSelection.Highlight) {
        pill.highlight = highlight
        setAccessibilitySelected(highlight == .selected)
    }

    override func mouseDown(with event: NSEvent) { onPress?(index) }

    override func rightMouseDown(with event: NSEvent) {
        if let onSecondaryPress { onSecondaryPress(index) } else { super.rightMouseDown(with: event) }
    }

    override func accessibilityPerformPress() -> Bool {
        onPress?(index)
        return onPress != nil
    }
}

/// A vertical list of equal rows, reused from one update to the next: a
/// keystroke changes what the rows say, never which views exist. Rows are
/// placed by frame, so an update costs no constraint solving for the list.
///
/// Reports every pointer move, entry, and exit, and answers which row sits
/// under a point.
@MainActor
final class PaletteListView<Row: PaletteListRow>: NSView {

    var onPointerChange: (() -> Void)?

    /// The rows on show, top to bottom.
    var rows: ArraySlice<Row> { pool.prefix(count) }

    private(set) var contentHeight: CGFloat = 0

    private let rowHeight: CGFloat
    private let makeRow: () -> Row
    private var pool: [Row] = []
    private var count = 0

    /// Rows that begin a group, with a separator above.
    private var groupStarts: Set<Int> = []
    private var separators: [NSBox] = []
    private let separatorHeight: CGFloat = 9

    private var trackingArea: NSTrackingArea?

    init(rowHeight: CGFloat, makeRow: @escaping () -> Row) {
        self.rowHeight = rowHeight
        self.makeRow = makeRow
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.list)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    override var isFlipped: Bool { true }

    /// Show `count` rows; `configure` fills each one.
    func show(_ count: Int, groupStarts: Set<Int> = [], configure: (Row, Int) -> Void) {
        while pool.count < count {
            let row = makeRow()
            row.index = pool.count
            pool.append(row)
            addSubview(row)
        }
        while separators.count < groupStarts.count {
            let line = NSBox()
            line.boxType = .separator
            separators.append(line)
            addSubview(line)
        }
        self.count = count
        self.groupStarts = groupStarts
        for (i, row) in pool.enumerated() {
            row.isHidden = i >= count
            if i < count { configure(row, i) }
        }
        for (i, line) in separators.enumerated() { line.isHidden = i >= groupStarts.count }
        contentHeight = CGFloat(count) * rowHeight + CGFloat(groupStarts.count) * separatorHeight
        setAccessibilityChildren(Array(rows))
        needsLayout = true
    }

    func highlight(_ selection: PaletteSelection) {
        for row in rows { row.setHighlight(selection.highlight(for: row.index)) }
        setAccessibilitySelectedChildren(rows.filter { $0.isAccessibilitySelected() })
    }

    override func layout() {
        super.layout()
        var y: CGFloat = 0
        var lines = separators.makeIterator()
        for row in rows {
            if groupStarts.contains(row.index), let line = lines.next() {
                line.frame = NSRect(x: 14, y: y + (separatorHeight - 1) / 2, width: bounds.width - 28, height: 1)
                y += separatorHeight
            }
            row.frame = NSRect(x: 0, y: y, width: bounds.width, height: rowHeight)
            y += rowHeight
        }
    }

    // MARK: - Pointer

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(rect: bounds,
                                  options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseEntered(with event: NSEvent) { onPointerChange?() }
    override func mouseMoved(with event: NSEvent) { onPointerChange?() }
    override func mouseExited(with event: NSEvent) { onPointerChange?() }

    /// The index of the row a click at `windowPoint` (window coordinates)
    /// would hit, or nil. Uses the window's own hit test, as a click does, so
    /// shared row edges and the list's bottom edge resolve the same way.
    /// Lays out first so freshly changed rows answer with their real frames.
    func rowIndex(atWindowPoint windowPoint: NSPoint) -> Int? {
        guard let root = window?.contentView else { return nil }
        root.layoutSubtreeIfNeeded()
        // hitTest takes the point in the receiver's superview's coordinates.
        var view = root.hitTest(root.superview?.convert(windowPoint, from: nil) ?? windowPoint)
        while let v = view, v.superview !== self { view = v.superview }
        return (view as? Row)?.index
    }
}

extension NSTextField {
    /// A single-line label that truncates rather than widening its container.
    static func paletteLabel(size: CGFloat, weight: NSFont.Weight = .regular, color: NSColor,
                             truncating mode: NSLineBreakMode = .byTruncatingTail) -> NSTextField {
        let label = NSTextField(labelWithString: "")
        label.translatesAutoresizingMaskIntoConstraints = false
        label.font = .systemFont(ofSize: size, weight: weight)
        label.textColor = color
        label.lineBreakMode = mode
        label.maximumNumberOfLines = 1
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return label
    }

    /// Sets the text only when it differs, so an unchanged label costs no
    /// layout.
    func show(_ text: String) {
        if stringValue != text { stringValue = text }
    }
}
