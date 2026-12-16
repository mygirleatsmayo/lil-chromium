import AppKit

/// A palette window: a borderless, non-activating panel on glass. The palette
/// and its actions panel are both one.
///
/// Dismissal policy (v0.2): the palette closes ONLY on Esc, the ⌘⌥N toggle, the
/// X button, opening a result, or Settings being shown (v0.4: Settings is a
/// normal-level window and must not compete with a floating panel), NEVER on
/// resignKey or app deactivation, so the user can hop to Raycast or a
/// pasteboard manager and come back with the palette still up. So this panel
/// has no windowDidResignKey handler and `hidesOnDeactivate = false`.
///
/// It can become key, so its field takes typing, without activating the app:
/// `.nonactivatingPanel`, `canBecomeKey`, and `orderFrontRegardless`.
@MainActor
final class PalettePanel: NSPanel {

    /// A command key went down. Returns whether it was used.
    var onKeys: ((PaletteKeys) -> Bool)?
    /// Esc, whether the field or the panel itself has focus.
    var onCancel: (() -> Void)?
    var onModifierFlags: ((NSEvent.ModifierFlags) -> Void)?
    /// The pointer moved while a press tracks it.
    var onPressMoved: (() -> Void)?
    /// A press is about to reach the content. Returns whether to swallow it.
    var onPress: (() -> Bool)?

    init(content: NSView, cornerRadius: CGFloat) {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100),
                   styleMask: [.borderless, .nonactivatingPanel, .fullSizeContentView],
                   backing: .buffered, defer: false)
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        isFloatingPanel = true
        becomesKeyOnlyIfNeeded = false
        hidesOnDeactivate = false           // stay up when app deactivates
        isMovableByWindowBackground = false
        hasShadow = true
        backgroundColor = .clear            // REQUIRED for glass to show
        isOpaque = false
        animationBehavior = .none
        contentView = PaletteGlass.makeContainer(content: content, cornerRadius: cornerRadius)
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    // MARK: - Events

    /// ⌘ keys come here before they reach the main menu, whose Edit commands
    /// would otherwise take ⌘C and ⌘Z.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if let keys = PaletteKeys(event), onKeys?(keys) == true { return true }
        return super.performKeyEquivalent(with: event)
    }

    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .keyDown:
            // Keys with no ⌘ (⌃X, ⇧Fn⌫) are not key equivalents.
            if let keys = PaletteKeys(event), onKeys?(keys) == true { return }
        case .flagsChanged:
            onModifierFlags?(event.modifierFlags)
        case .leftMouseDown:
            if onPress?() == true { return }
            trackingPointerDuringPress { super.sendEvent(event) }
            return
        case .rightMouseDown:
            if onPress?() == true { return }
        default:
            break
        }
        super.sendEvent(event)
    }

    /// A press runs its control's own tracking loop inside `sendEvent` (e.g.
    /// the field editor's drag-select), and that loop dequeues the drag events
    /// itself, so no tracking area sees the pointer cross the results (#40).
    /// Poll the pointer on a timer the loop's run-loop mode still services,
    /// only for the press's duration, then sync once more on release.
    private func trackingPointerDuringPress(_ dispatch: () -> Void) {
        let poll = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.onPressMoved?() }
        }
        RunLoop.current.add(poll, forMode: .common)
        defer {
            poll.invalidate()
            onPressMoved?()
        }
        dispatch()
    }

    /// The search field edits through a `PaletteFieldEditor`, so the
    /// palette can tell a paste from typing.
    /// verified: macOS 27.0.1, 2026-11-20 probe — the field's `currentEditor()`
    /// is the editor this returns once the field is first responder.
    private lazy var searchFieldEditor: PaletteFieldEditor = {
        let editor = PaletteFieldEditor()
        editor.isFieldEditor = true
        return editor
    }()

    override func fieldEditor(_ createFlag: Bool, for object: Any?) -> NSText? {
        object is PaletteSearchField ? searchFieldEditor : super.fieldEditor(createFlag, for: object)
    }

    /// Esc at the panel level (also reached from a field's cancelOperation,
    /// which its delegate leaves to the panel).
    override func cancelOperation(_ sender: Any?) { onCancel?() }

    /// Have VoiceOver say `text`. The field keeps the keyboard, so nothing else
    /// tells it that the selection moved.
    func announce(_ text: String, urgently: Bool = true) {
        let priority: NSAccessibilityPriorityLevel = urgently ? .high : .medium
        NSAccessibility.post(element: self, notification: .announcementRequested,
                             userInfo: [.announcement: text, .priority: priority.rawValue])
    }

    // MARK: - Motion

    private static let openDuration: TimeInterval = 0.14
    private static let closeDuration: TimeInterval = 0.1

    /// Counts opens and closes, so a fade that ends after the panel opened
    /// again doesn't hide it.
    private var transition = 0

    private var reducesMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    /// Show the panel and take the keyboard, without activating the app. The
    /// panel is key before its first frame, so typing lands while it fades in.
    func appear() {
        let isUp = isVisible && !ignoresMouseEvents     // neither hidden nor fading out
        transition += 1
        ignoresMouseEvents = false
        if !isVisible { alphaValue = reducesMotion ? 1 : 0 }
        orderFrontRegardless()
        makeKey()
        guard !reducesMotion, !isUp else { return alphaValue = 1 }
        fade(to: 1, in: Self.openDuration)
        guard let layer = contentView?.layer else { return }
        let grow = CABasicAnimation(keyPath: "transform")
        grow.fromValue = Self.scale(0.98, aboutCenterOf: layer)
        grow.toValue = CATransform3DIdentity
        grow.duration = Self.openDuration
        grow.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(grow, forKey: "appear")
    }

    /// Give up the keyboard now, then fade out.
    func disappear() {
        transition += 1
        guard isVisible, !reducesMotion else { return orderOut(nil) }
        let closing = transition
        ignoresMouseEvents = true
        // Only ordering out releases the keyboard, and what opens next needs
        // it. The group makes out and back in one step on screen.
        NSAnimationContext.runAnimationGroup { _ in
            orderOut(nil)
            orderFrontRegardless()
        }
        fade(to: 0, in: Self.closeDuration) { [weak self] in
            guard let self, self.transition == closing else { return }
            self.orderOut(nil)
        }
    }

    private func fade(to alpha: CGFloat, in duration: TimeInterval, then finish: (@MainActor () -> Void)? = nil) {
        NSAnimationContext.runAnimationGroup { context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            animator().alphaValue = alpha
        } completionHandler: {
            MainActor.assumeIsolated { finish?() }
        }
    }

    /// AppKit owns a backing layer's anchor point, so the center is worked out
    /// from wherever it is.
    private static func scale(_ factor: CGFloat, aboutCenterOf layer: CALayer) -> CATransform3D {
        let dx = (0.5 - layer.anchorPoint.x) * layer.bounds.width
        let dy = (0.5 - layer.anchorPoint.y) * layer.bounds.height
        let scaled = CATransform3DMakeScale(factor, factor, 1)
        return CATransform3DConcat(CATransform3DConcat(CATransform3DMakeTranslation(-dx, -dy, 0), scaled),
                                   CATransform3DMakeTranslation(dx, dy, 0))
    }
}
