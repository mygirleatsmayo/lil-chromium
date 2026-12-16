import Foundation
import Testing
@testable import LilShared

struct KeyShortcutTests {

    /// A bare key as a global shortcut would stop that key working in every app.
    @Test(arguments: [#"[]"#, #"["shift"]"#])
    func aShortcutThatWouldSwallowTypingIsRefusedEvenFromTheFile(_ modifiers: String) {
        let json = Data(#"{"keyCode":45,"modifiers":\#(modifiers)}"#.utf8)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(KeyShortcut.self, from: json) }
    }

    @Test func aChannelBuildAnswersItsOwnShortcut() {
        #expect(LilChannel(name: nil).defaultPaletteShortcut != LilChannel(name: "next").defaultPaletteShortcut)
    }
}
