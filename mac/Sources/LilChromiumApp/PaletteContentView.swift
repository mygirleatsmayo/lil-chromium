import AppKit

/// Everything inside the palette's glass, top to bottom: the input row, the
/// rows, the status line when there is no history to show, and the footer. It
/// shows what it is given; `PaletteController` decides.
@MainActor
final class PaletteContentView: NSView {

    /// The width never changes, so a long title or URL truncates instead of
    /// widening the panel.
    static let width: CGFloat = 620
    /// The edge the field's text, the rows' icons, the status and the footer
    /// share.
    static let inset: CGFloat = 20

    private static let inputRowHeight: CGFloat = 56
    /// Room between the last row's pill and the footer, as at the pill's sides.
    private static let listBottomMargin: CGFloat = 5

    let field = PaletteSearchField()
    let tabHint = PaletteHintButton()
    let list = PaletteListView(rowHeight: PaletteRowView.height) { PaletteRowView() }
    let status = PaletteStatusView()
    let footer = PaletteFooterView()

    var onSettings: (() -> Void)?
    var onClose: (() -> Void)?

    private lazy var listHeight = list.heightAnchor.constraint(equalToConstant: 0)

    init() {
        super.init(frame: .zero)
        field.configureAsPaletteInput()
        // The hint shares a stack with the field, which detaches it while
        // hidden: then the field spans the row. Shown, the field yields width
        // and scrolls, so the hint never overlaps typed text.
        // verified: macOS 27.0.1, 2026-11-19 probe — hiding the hint returns its width plus
        // the spacing to the field; shown, field.maxX < hint.minX.
        field.setContentHuggingPriority(.defaultLow - 1, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let fieldStack = NSStackView(views: [field, tabHint])
        fieldStack.spacing = 10

        let settings = iconButton("gearshape", label: "Settings", action: #selector(settingsPressed))
        let close = iconButton("xmark.circle.fill", label: "Close", action: #selector(closePressed))
        let inputRow = NSView()
        for view in [fieldStack, settings, close] {
            view.translatesAutoresizingMaskIntoConstraints = false
            inputRow.addSubview(view)
            view.centerYAnchor.constraint(equalTo: inputRow.centerYAnchor).isActive = true
        }

        for view in [inputRow, list, status, footer] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: leadingAnchor),
                view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
        }
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: Self.width),

            // The field keeps its own height: a taller one would draw its text
            // at the top.
            fieldStack.leadingAnchor.constraint(equalTo: inputRow.leadingAnchor, constant: Self.inset),
            fieldStack.trailingAnchor.constraint(equalTo: settings.leadingAnchor, constant: -10),
            settings.trailingAnchor.constraint(equalTo: close.leadingAnchor, constant: -4),
            close.trailingAnchor.constraint(equalTo: inputRow.trailingAnchor, constant: -14),

            inputRow.topAnchor.constraint(equalTo: topAnchor),
            inputRow.heightAnchor.constraint(equalToConstant: Self.inputRowHeight),
            list.topAnchor.constraint(equalTo: inputRow.bottomAnchor),
            listHeight,
            status.topAnchor.constraint(equalTo: list.bottomAnchor),
            footer.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        status.isHidden = true
        footer.isHidden = true
        list.setAccessibilityLabel("Results")
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used from a nib") }

    /// The height everything on show needs.
    var height: CGFloat {
        Self.inputRowHeight + listHeight.constant
            + (status.isHidden ? 0 : PaletteStatusView.height)
            + (footer.isHidden ? 0 : PaletteFooterView.height)
    }

    /// Distance from the top edge to what covers the input row's bottom.
    static var rowsTop: CGFloat { inputRowHeight }

    /// Show `rows`, and `line` under them.
    func show(_ rows: [PaletteRow], status line: PaletteStatus?) {
        list.show(rows.count) { view, i in view.configure(rows[i]) }
        listHeight.constant = rows.isEmpty ? 0 : list.contentHeight + Self.listBottomMargin
        status.show(line, onReturn: rows.isEmpty)
    }

    /// One symbol size and one square hit area, so neither button reads as the
    /// smaller of the pair.
    private func iconButton(_ symbol: String, label: String, action: Selector) -> NSButton {
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)?
            .withSymbolConfiguration(.init(pointSize: 15, weight: .regular))
        let button = NSButton(image: image ?? NSImage(), target: self, action: action)
        button.isBordered = false
        button.imagePosition = .imageOnly
        button.contentTintColor = .secondaryLabelColor
        button.setAccessibilityLabel(label)
        button.toolTip = label
        NSLayoutConstraint.activate([
            button.widthAnchor.constraint(equalToConstant: 28),
            button.heightAnchor.constraint(equalToConstant: 28),
        ])
        return button
    }

    @objc private func settingsPressed() { onSettings?() }
    @objc private func closePressed() { onClose?() }
}
