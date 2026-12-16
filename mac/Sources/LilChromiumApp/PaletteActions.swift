import AppKit

/// The ⌘K panel (issue #58): a row's commands, with a field that filters them.
/// It hangs from the palette's bottom right corner and takes the keyboard from
/// it until it closes.
@MainActor
final class PaletteActions: NSObject, NSTextFieldDelegate {

    /// The panel closed, and the palette has the keyboard again.
    var onClose: (() -> Void)?

    private(set) var isOpen = false
    /// Runs the chosen command, once the panel has closed.
    private var onRun: ((PaletteCommand) -> Void)?

    private static let width: CGFloat = 300
    private static let cornerRadius: CGFloat = 14
    private static let fieldHeight: CGFloat = 40
    private static let margin: CGFloat = 6

    private let field = NSTextField()
    private let list = PaletteListView(rowHeight: PaletteCommandRow.height) {
        PaletteCommandRow(panelRadius: cornerRadius)
    }
    private let empty = NSTextField.paletteLabel(size: 13, color: .secondaryLabelColor)
    private lazy var listHeight = list.heightAnchor.constraint(equalToConstant: 0)
    private lazy var panel = makePanel()

    /// The row's commands, and the submenu that replaced them, if any.
    private var root: [[PaletteCommand]] = []
    private var submenu: [PaletteCommand]?
    private var shown: [PaletteCommand] = []
    private var selection = PaletteSelection()
    /// Top right corner, kept while filtering changes the height.
    private var corner = NSPoint.zero

    func open(_ commands: [[PaletteCommand]], over palette: PalettePanel,
              onRun: @escaping (PaletteCommand) -> Void) {
        root = commands
        self.onRun = onRun
        submenu = nil
        isOpen = true
        reload(clearingFilter: true)
        // Level with the footer's top, and upward as far as the input row,
        // which stays readable.
        let frame = palette.frame
        corner = NSPoint(x: frame.maxX - 8,
                         y: min(frame.maxY - PaletteContentView.rowsTop,
                                frame.minY + PaletteFooterView.height + 4 + height))
        layoutPanel()
        palette.addChildWindow(panel, ordered: .above)
        panel.appear()
        panel.makeFirstResponder(field)
        announceSelection()
    }

    /// Close, and give the keyboard back to the palette unless it closes too.
    func close(returningTo palette: PalettePanel?) {
        guard isOpen else { return }
        isOpen = false
        panel.parent?.removeChildWindow(panel)
        panel.disappear()
        guard let palette else { return }
        palette.makeKey()
        onClose?()
    }

    private var height: CGFloat {
        Self.fieldHeight + (shown.isEmpty ? PaletteCommandRow.height : list.contentHeight) + Self.margin * 2 + 1
    }

    // MARK: - Content

    private func makePanel() -> PalettePanel {
        let content = NSView()
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.font = .systemFont(ofSize: 13)
        field.usesSingleLineMode = true
        field.cell?.isScrollable = true
        field.delegate = self
        field.setAccessibilityLabel("Search actions")
        list.setAccessibilityLabel("Actions")
        list.onPointerChange = { [weak self] in self?.syncHoverToPointer() }
        empty.show("No matching actions")
        let hairline = NSBox()
        hairline.boxType = .separator
        for view in [field, hairline, list, empty] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        NSLayoutConstraint.activate([
            content.widthAnchor.constraint(equalToConstant: Self.width),
            field.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 16),
            field.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -16),
            field.centerYAnchor.constraint(equalTo: content.topAnchor, constant: Self.fieldHeight / 2),
            hairline.topAnchor.constraint(equalTo: content.topAnchor, constant: Self.fieldHeight),
            hairline.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            hairline.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            list.topAnchor.constraint(equalTo: hairline.bottomAnchor, constant: Self.margin),
            list.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            list.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            listHeight,
            empty.leadingAnchor.constraint(equalTo: field.leadingAnchor),
            empty.centerYAnchor.constraint(equalTo: list.topAnchor, constant: PaletteCommandRow.height / 2),
        ])
        let panel = PalettePanel(content: content, cornerRadius: Self.cornerRadius)
        panel.onKeys = { [weak self] in self?.handle($0) ?? false }
        panel.onCancel = { [weak self] in self?.back() }
        panel.onPressMoved = { [weak self] in self?.syncHoverToPointer() }
        return panel
    }

    /// Show the commands that match the filter, from the top.
    private func reload(clearingFilter: Bool = false) {
        if clearingFilter {
            field.stringValue = ""
            field.placeholderString = submenu == nil ? "Search actions…" : "Search browsers…"
        }
        let groups = PaletteCommand.matching(field.stringValue, in: submenu.map { [$0] } ?? root)
        shown = Array(groups.joined())
        let starts = groups.dropLast().reduce(into: [Int]()) { $0.append(($0.last ?? 0) + $1.count) }
        list.show(shown.count, groupStarts: Set(starts)) { row, i in
            row.configure(shown[i])
            row.onPress = { [weak self] in self?.press($0) }
        }
        listHeight.constant = list.contentHeight
        empty.isHidden = !shown.isEmpty
        selection.rowsChanged(count: shown.count, resetSelection: true)
        refreshHighlights()
    }

    /// The palette changed its frame, which can carry this panel along.
    func paletteMoved() {
        if isOpen { layoutPanel() }
    }

    private func layoutPanel() {
        panel.setFrame(NSRect(x: corner.x - Self.width, y: corner.y - height, width: Self.width, height: height),
                       display: true)
        syncHoverToPointer()
    }

    private func refreshHighlights() {
        list.highlight(selection)
        field.setAccessibilitySharedFocusElements(list.rows.filter { $0.isAccessibilitySelected() })
    }

    private func syncHoverToPointer() {
        guard isOpen else { return }
        selection.hover(list.rowIndex(atWindowPoint: panel.mouseLocationOutsideOfEventStream))
        refreshHighlights()
    }

    private func announceSelection() {
        guard shown.indices.contains(selection.selected) else { return }
        panel.announce(PaletteCommandRow.spokenText(for: shown[selection.selected]))
    }

    // MARK: - Keys

    /// A command's own keys work here too.
    private func handle(_ keys: PaletteKeys) -> Bool {
        if keys == .actions {
            closeForPalette()
            return true
        }
        if keys == .copyURL, let editor = field.currentEditor(), editor.selectedRange.length > 0 { return false }
        guard let command = root.joined().first(where: { $0.keys == keys }) else { return false }
        run(command)
        return true
    }

    /// Esc: from a submenu to the row's commands, from there to the palette.
    private func back() {
        guard submenu != nil else { return closeForPalette() }
        submenu = nil
        reload(clearingFilter: true)
        // Back on the item that opened the submenu.
        if let i = shown.firstIndex(where: { if case .choose = $0.action { true } else { false } }) { selection.click(i) }
        refreshHighlights()
        layoutPanel()
        announceSelection()
    }

    private func closeForPalette() { close(returningTo: panel.parent as? PalettePanel) }

    private func press(_ index: Int) {
        guard shown.indices.contains(index) else { return }
        run(shown[index])
    }

    private func run(_ command: PaletteCommand) {
        if case .choose(let commands) = command.action {
            submenu = commands
            reload(clearingFilter: true)
            layoutPanel()
            announceSelection()
            return
        }
        closeForPalette()
        onRun?(command)
    }

    func controlTextDidChange(_ obj: Notification) {
        reload()
        layoutPanel()
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        switch selector {
        case #selector(NSResponder.moveUp(_:)), #selector(NSResponder.moveDown(_:)):
            selection.move(selector == #selector(NSResponder.moveUp(_:)) ? .up : .down)
            refreshHighlights()
            announceSelection()
        case #selector(NSResponder.insertNewline(_:)):
            let chord = PaletteReturnChord(NSApp.currentEvent?.modifierFlags ?? [])
            if chord == .plain {
                press(selection.selected)
            } else if let command = root.joined().first(where: { $0.keys == .return(chord) }) {
                run(command)
            }
        case #selector(NSResponder.moveRight(_:)):
            // → at the end of the text opens a submenu, and ← at its start
            // leaves one, as in a menu.
            guard textView.selectedRange.location == (textView.string as NSString).length,
                  shown.indices.contains(selection.selected),
                  case .choose = shown[selection.selected].action else { return false }
            press(selection.selected)
        case #selector(NSResponder.moveLeft(_:)):
            guard submenu != nil, textView.selectedRange == NSRange(location: 0, length: 0) else { return false }
            back()
        case #selector(NSResponder.insertTab(_:)), #selector(NSResponder.insertBacktab(_:)):
            break
        default:
            return false
        }
        return true
    }
}

/// A 32pt row of the actions panel: icon, title, and the keys that do it from
/// the palette.
@MainActor
final class PaletteCommandRow: PaletteListRow {

    static let height: CGFloat = 32

    private let iconView = NSImageView()
    private let title = NSTextField.paletteLabel(size: 13, color: .labelColor, truncating: .byTruncatingMiddle)
    private let keycaps = KeycapsView()
    private let chevron = NSImageView()

    init(panelRadius: CGFloat) {
        super.init(pill: RowBackgroundView(inset: NSSize(width: 6, height: 1), panelRadius: panelRadius))
        chevron.image = NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 11, weight: .semibold))
        chevron.contentTintColor = .tertiaryLabelColor
        keycaps.setContentCompressionResistancePriority(.required, for: .horizontal)
        for view in [iconView, title, keycaps, chevron] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
            view.centerYAnchor.constraint(equalTo: centerYAnchor).isActive = true
        }
        NSLayoutConstraint.activate([
            iconView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            iconView.widthAnchor.constraint(equalToConstant: 18),
            iconView.heightAnchor.constraint(equalToConstant: 18),
            title.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 10),
            keycaps.leadingAnchor.constraint(greaterThanOrEqualTo: title.trailingAnchor, constant: 12),
            keycaps.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
            chevron.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18),
        ])
    }

    static func spokenText(for command: PaletteCommand) -> String {
        if case .choose = command.action { return "\(command.title), submenu" }
        return command.keys.map { "\(command.title), \($0.spoken)" } ?? command.title
    }

    func configure(_ command: PaletteCommand) {
        let tint: NSColor = command.isDestructive ? .systemRed : .labelColor
        title.show(command.title)
        title.textColor = tint
        iconView.contentTintColor = command.isDestructive ? .systemRed : .secondaryLabelColor
        iconView.image = switch command.icon {
        case .symbol(let name): PaletteSymbol.image(name)
        case .app(let bundleId): PaletteSymbol.appIcon(bundleId)
        }
        keycaps.caps = command.keys?.caps ?? []
        if case .choose = command.action { chevron.isHidden = false } else { chevron.isHidden = true }
        setAccessibilityLabel(Self.spokenText(for: command))
    }
}

extension PaletteReturnChord {
    /// Lock state and key-origin metadata are intentionally not chord keys.
    init(_ flags: NSEvent.ModifierFlags) {
        self = .plain
        if flags.contains(.shift) { insert(.shift) }
        if flags.contains(.command) { insert(.command) }
        if flags.contains(.option) { insert(.option) }
        if flags.contains(.control) { insert(.control) }
    }
}
