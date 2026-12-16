import AppKit
import Carbon.HIToolbox
import LilShared

// How a `KeyShortcut` reads: on a button, aloud, in a menu, and to Carbon.

extension KeyShortcut.Modifier {
    var symbol: String {
        switch self {
        case .control: return "⌃"
        case .option: return "⌥"
        case .shift: return "⇧"
        case .command: return "⌘"
        }
    }

    var eventFlag: NSEvent.ModifierFlags {
        switch self {
        case .control: return .control
        case .option: return .option
        case .shift: return .shift
        case .command: return .command
        }
    }

    var carbonFlag: Int {
        switch self {
        case .control: return controlKey
        case .option: return optionKey
        case .shift: return shiftKey
        case .command: return cmdKey
        }
    }
}

extension Set where Element == KeyShortcut.Modifier {
    /// Caps Lock, fn and the keypad flag are not part of a shortcut.
    init(_ flags: NSEvent.ModifierFlags) {
        self.init(KeyShortcut.Modifier.allCases.filter { flags.contains($0.eventFlag) })
    }

    private var inDisplayOrder: [KeyShortcut.Modifier] {
        KeyShortcut.Modifier.allCases.filter(contains)
    }

    var symbols: String { inDisplayOrder.map(\.symbol).joined() }
    var spokenNames: [String] { inDisplayOrder.map(\.rawValue.capitalized) }
    var eventFlags: NSEvent.ModifierFlags { NSEvent.ModifierFlags(map(\.eventFlag)) }
    var carbonFlags: UInt32 { UInt32(reduce(0) { $0 | $1.carbonFlag }) }
}

extension KeyShortcut {
    /// "⌥⌘N", in the order macOS menus use.
    var label: String { modifiers.symbols + KeyName(keyCode).label }

    /// "Option Command N", for VoiceOver, which skips or garbles the symbols.
    var spokenLabel: String {
        (modifiers.spokenNames + [KeyName(keyCode).spoken]).joined(separator: " ")
    }

    /// Show this shortcut on `item`. AppKit draws nothing for a key it has no
    /// character for, so the title still stands alone.
    @MainActor func apply(to item: NSMenuItem) {
        item.keyEquivalent = KeyName(keyCode).menuCharacter
        item.keyEquivalentModifierMask = modifiers.eventFlags
        // The character is already the one on the user's layout.
        item.allowsAutomaticKeyEquivalentLocalization = false
    }
}

/// What one virtual key code is called on the current keyboard layout.
struct KeyName {
    let label: String
    let spoken: String
    /// NSMenuItem `keyEquivalent` for the key.
    let menuCharacter: String

    init(_ keyCode: UInt16) {
        if let named = Self.named[Int(keyCode)] {
            self = named
        } else if let character = Self.character(for: keyCode) {
            self.init(character.uppercased(), character.uppercased(), character.lowercased())
        } else {
            self.init("Key \(keyCode)", "Key \(keyCode)", "")
        }
    }

    private init(_ label: String, _ spoken: String, _ menuCharacter: String) {
        self.label = label
        self.spoken = spoken
        self.menuCharacter = menuCharacter
    }

    private init(_ label: String, _ spoken: String, functionKey: Int) {
        self.init(label, spoken, Unicode.Scalar(functionKey).map(String.init) ?? "")
    }

    /// Keys that type no visible character.
    private static let named: [Int: KeyName] = {
        var keys: [Int: KeyName] = [
            kVK_Space: .init("Space", "Space", " "),
            kVK_Return: .init("↩", "Return", "\r"),
            kVK_ANSI_KeypadEnter: .init("⌤", "Enter", "\u{3}"),
            kVK_Tab: .init("⇥", "Tab", "\t"),
            kVK_Escape: .init("⎋", "Escape", "\u{1B}"),
            kVK_Delete: .init("⌫", "Delete", "\u{8}"),
            kVK_ForwardDelete: .init("⌦", "Forward Delete", "\u{7F}"),
            kVK_LeftArrow: .init("←", "Left Arrow", functionKey: NSLeftArrowFunctionKey),
            kVK_RightArrow: .init("→", "Right Arrow", functionKey: NSRightArrowFunctionKey),
            kVK_UpArrow: .init("↑", "Up Arrow", functionKey: NSUpArrowFunctionKey),
            kVK_DownArrow: .init("↓", "Down Arrow", functionKey: NSDownArrowFunctionKey),
            kVK_Home: .init("↖", "Home", functionKey: NSHomeFunctionKey),
            kVK_End: .init("↘", "End", functionKey: NSEndFunctionKey),
            kVK_PageUp: .init("⇞", "Page Up", functionKey: NSPageUpFunctionKey),
            kVK_PageDown: .init("⇟", "Page Down", functionKey: NSPageDownFunctionKey),
        ]
        let functionKeys = [kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10,
                            kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20]
        for (index, code) in functionKeys.enumerated() {
            keys[code] = .init("F\(index + 1)", "F\(index + 1)", functionKey: NSF1FunctionKey + index)
        }
        return keys
    }()

    /// The character the key types with no modifier. Asks for an ASCII-capable
    /// layout, as menus do, so a Cyrillic or Japanese layout still says "N".
    private static func character(for keyCode: UInt16) -> String? {
        guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else {
            return nil
        }
        let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
        var deadKeys: UInt32 = 0
        var length = 0
        var characters = [UniChar](repeating: 0, count: 4)
        let status = data.withUnsafeBytes { bytes -> OSStatus in
            guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else {
                return OSStatus(paramErr)
            }
            return UCKeyTranslate(layout, keyCode, UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()),
                                  OptionBits(kUCKeyTranslateNoDeadKeysMask), &deadKeys,
                                  characters.count, &length, &characters)
        }
        let text = String(utf16CodeUnits: characters, count: length)
            .trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters))
        return status == noErr && !text.isEmpty ? text : nil
    }
}
