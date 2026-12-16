import Foundation

/// One keyboard shortcut as `config.json` stores it (`paletteShortcut`).
///
/// `keyCode` is the virtual key code, so it names a physical key: the same
/// shortcut stays on the same key when the user switches keyboard layouts.
public struct KeyShortcut: Codable, Hashable, Sendable {

    /// In the order macOS draws them: ⌃⌥⇧⌘.
    public enum Modifier: String, Codable, CaseIterable, Sendable {
        case control, option, shift, command
    }

    public let keyCode: UInt16
    public let modifiers: Set<Modifier>

    /// Nil without ⌘, ⌥ or ⌃. A global shortcut on a bare key (or ⇧ and a key)
    /// would swallow that key in every app, so no such value can exist, not even
    /// from a hand-edited file.
    public init?(keyCode: UInt16, modifiers: Set<Modifier>) {
        guard !modifiers.isDisjoint(with: [.control, .option, .command]) else { return nil }
        self.keyCode = keyCode
        self.modifiers = modifiers
    }

    private enum CodingKeys: String, CodingKey {
        case keyCode, modifiers
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let shortcut = KeyShortcut(
            keyCode: try c.decode(UInt16.self, forKey: .keyCode),
            modifiers: Set(try c.decode([Modifier].self, forKey: .modifiers))
        ) else {
            throw DecodingError.dataCorruptedError(
                forKey: .modifiers, in: c, debugDescription: "needs control, option or command")
        }
        self = shortcut
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(keyCode, forKey: .keyCode)
        try c.encode(Modifier.allCases.filter(modifiers.contains), forKey: .modifiers)
    }
}

extension LilChannel {
    /// What opens the palette until the user records something else: ⌥⌘N. A
    /// channel build adds ⌃, so it and the stable app each answer their own.
    public var defaultPaletteShortcut: KeyShortcut {
        let nKey: UInt16 = 45 // kVK_ANSI_N
        return KeyShortcut(
            keyCode: nKey,
            modifiers: name == nil ? [.option, .command] : [.control, .option, .command])!
    }
}
