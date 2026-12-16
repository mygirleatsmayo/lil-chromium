import AppKit
import Carbon.HIToolbox
import LilShared

/// Why a recorded shortcut cannot be used, in words the recorder shows as is.
enum ShortcutRefusal: Error, Equatable {
    case needsModifier
    case takenByMacOS(String)
    case takenByMenu(String, command: String)
    case takenByApp(String)
    case rejected(String, code: OSStatus)

    var message: String {
        switch self {
        case .needsModifier:
            return "Include ⌘, ⌥ or ⌃."
        case .takenByMacOS(let shortcut):
            return "macOS uses \(shortcut). Try another."
        case .takenByMenu(let shortcut, let command):
            return "\(shortcut) is the shortcut for \(command). Try another."
        case .takenByApp(let shortcut):
            return "Another app uses \(shortcut). Try another."
        case .rejected(let shortcut, let code):
            return "macOS refused \(shortcut) (error \(code)). Try another."
        }
    }
}

/// The one global shortcut, through Carbon's RegisterEventHotKey, which needs no
/// Accessibility permission. Pattern verified against soffes/HotKey (MIT).
///
/// The registration is exclusive. A shared one is always accepted, so two apps
/// would both answer the same keys and neither could say so.
// verified: macOS 27.0.1, 2026-12-15, two processes — with an exclusive holder, a
// second exclusive registration returns eventHotKeyExistsErr (-9878) and a shared
// one returns noErr. A shared holder is never reported, to either kind.
@MainActor
final class GlobalHotKey: ObservableObject {

    static let shared = GlobalHotKey()

    /// The shortcut in use, or wanted: see `problem`.
    @Published private(set) var shortcut = LilChannel.current.defaultPaletteShortcut
    /// Set when `shortcut` does not work, so Settings and the menu can say so.
    @Published private(set) var problem: ShortcutRefusal?

    private var hotKeyRef: EventHotKeyRef?
    private var eventHandlerRef: EventHandlerRef?
    private var onPressed: (() -> Void)?

    private let signature: FourCharCode = 0x6C63_686B // "lchk"
    private let hotKeyID: UInt32 = 1

    /// Register at launch. `onPressed` runs on the main thread.
    func start(_ shortcut: KeyShortcut, onPressed: @escaping () -> Void) {
        self.onPressed = onPressed
        self.shortcut = shortcut
        installEventHandler()
        resume()
    }

    /// Switch to a shortcut the user recorded, or throw why not and leave the
    /// present one as it was.
    func change(to new: KeyShortcut) throws {
        let previous = (shortcut: shortcut, wasRegistered: hotKeyRef != nil)
        if let taken = Self.conflict(for: new) { throw taken }
        suspend()
        do {
            try register(new)
            shortcut = new
            problem = nil
        } catch {
            if previous.wasRegistered { resume() }
            throw error
        }
    }

    /// Let go of the shortcut while one is being recorded, or pressing the
    /// present one would open the palette instead.
    func suspend() {
        guard let ref = hotKeyRef else { return }
        UnregisterEventHotKey(ref)
        hotKeyRef = nil
    }

    func resume() {
        guard hotKeyRef == nil else { return }
        do {
            try register(shortcut)
            problem = nil
        } catch {
            problem = error as? ShortcutRefusal
            NSLog("lil-chromium: the palette shortcut is off: \(error)")
        }
    }

    private func register(_ shortcut: KeyShortcut) throws {
        let status = RegisterEventHotKey(
            UInt32(shortcut.keyCode),
            shortcut.modifiers.carbonFlags,
            EventHotKeyID(signature: signature, id: hotKeyID),
            GetEventDispatcherTarget(),
            OptionBits(kEventHotKeyExclusive),
            &hotKeyRef
        )
        switch status {
        case noErr: return
        case OSStatus(eventHotKeyExistsErr): throw ShortcutRefusal.takenByApp(shortcut.label)
        default: throw ShortcutRefusal.rejected(shortcut.label, code: status)
        }
    }

    // MARK: - Conflicts Carbon accepts without a word

    /// macOS's own shortcuts win over a hot key, and a hot key wins over every
    /// app's menus. Carbon registers both kinds happily, so ⌘Space would never
    /// arrive and ⌘C would stop copying everywhere.
    private static func conflict(for shortcut: KeyShortcut) -> ShortcutRefusal? {
        if isSystemShortcut(shortcut) { return .takenByMacOS(shortcut.label) }
        if let item = NSApp.mainMenu?.item(matching: shortcut) {
            return .takenByMenu(shortcut.label, command: item.title.replacingOccurrences(of: "…", with: ""))
        }
        return nil
    }

    private static func isSystemShortcut(_ shortcut: KeyShortcut) -> Bool {
        var list: Unmanaged<CFArray>?
        guard CopySymbolicHotKeys(&list) == noErr,
              let entries = list?.takeRetainedValue() as? [[String: Any]] else { return false }
        let modifierMask = cmdKey | optionKey | controlKey | shiftKey
        return entries.contains { entry in
            entry[kHISymbolicHotKeyEnabled as String] as? Bool == true
                && entry[kHISymbolicHotKeyCode as String] as? Int == Int(shortcut.keyCode)
                && (entry[kHISymbolicHotKeyModifiers as String] as? Int).map { $0 & modifierMask }
                    == Int(shortcut.modifiers.carbonFlags)
        }
    }

    // MARK: - Carbon events

    private func installEventHandler() {
        guard eventHandlerRef == nil else { return }
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        InstallEventHandler(
            GetEventDispatcherTarget(),
            hotKeyEventHandlerCallback,
            1,
            &eventType,
            Unmanaged.passUnretained(self).toOpaque(),
            &eventHandlerRef
        )
    }

    fileprivate func handlePressed(id: UInt32) {
        guard id == hotKeyID else { return }
        onPressed?()
    }
}

private extension NSMenu {
    /// The first item, at any depth, that answers `shortcut`.
    func item(matching shortcut: KeyShortcut) -> NSMenuItem? {
        let character = KeyName(shortcut.keyCode).menuCharacter
        guard !character.isEmpty else { return nil }
        for item in items {
            if item.keyEquivalent == character,
               item.keyEquivalentModifierMask == shortcut.modifiers.eventFlags { return item }
            if let match = item.submenu?.item(matching: shortcut) { return match }
        }
        return nil
    }
}

/// C-compatible Carbon event handler. Extracts the EventHotKeyID and forwards.
private func hotKeyEventHandlerCallback(
    _ nextHandler: EventHandlerCallRef?,
    _ event: EventRef?,
    _ userData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let event, let userData else { return OSStatus(eventNotHandledErr) }

    var hkID = EventHotKeyID()
    let err = GetEventParameter(
        event,
        UInt32(kEventParamDirectObject),
        UInt32(typeEventHotKeyID),
        nil,
        MemoryLayout<EventHotKeyID>.size,
        nil,
        &hkID
    )
    if err != noErr { return err }

    // Carbon dispatches on the main run loop.
    let id = hkID.id
    let hotKey = Unmanaged<GlobalHotKey>.fromOpaque(userData).takeUnretainedValue()
    MainActor.assumeIsolated { hotKey.handlePressed(id: id) }
    return noErr
}
