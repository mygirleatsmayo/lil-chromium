import Foundation
import Testing
@testable import LilShared

/// The read-merge-write contract for `config.json`: every writer (app AND host)
/// preserves fields it does not own, and writes normalized bytes.
/// See docs/PROTOCOL.md, "Config file".
struct ConfigMergeTests {

    @Test func v03SaveAddsPrimaryWithoutDeletingLegacyConfiguration() throws {
        let existing = try Fixture.data("config-v2-complete")
        var cfg = try JSONDecoder().decode(LilConfig.self, from: existing)
        cfg.primaryBrowser = "brave"

        let merged = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        let out = try jsonObject(merged)

        #expect(out["version"] as? Int == 3)
        #expect(out["primaryBrowser"] as? String == "brave")
        #expect(out["defaultBrowser"] as? String == "helium")

        let reloaded = try JSONDecoder().decode(LilConfig.self, from: merged)
        #expect(reloaded.primaryBrowser == "brave", "canonical Primary wins over the preserved legacy key")
    }

    /// Reset writes no shortcut at all, so the stored one has to leave the file;
    /// a merge that only overlays present keys would bring it back.
    @Test func resettingThePaletteShortcutRemovesItFromDisk() throws {
        let existing = try Fixture.data("config-v3-complete")
        var cfg = try JSONDecoder().decode(LilConfig.self, from: existing)

        let kept = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        #expect(try jsonObject(kept)["paletteShortcut"] != nil)

        cfg.paletteShortcut = nil
        let reset = try #require(ConfigMerge.mergedJSONData(existing: kept, applying: cfg))
        #expect(try jsonObject(reset)["paletteShortcut"] == nil)
    }

    /// The Fallback browser setting is gone, but a value a user already saved is
    /// now just another unknown key: the model never emits it, and neither an
    /// app save nor a host whitelist edit deletes or rewrites it.
    @Test(.bug(id: 27)) func savedFallbackBrowserIsIgnoredAndPreserved() throws {
        let existing = try Fixture.data("config-v2-complete")
        let cfg = try JSONDecoder().decode(LilConfig.self, from: existing)

        let saved = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        #expect(try jsonObject(saved)["fallbackBrowser"] as? String == "chrome")

        let edited = try #require(ConfigMerge.applyWhitelistOp(existing: saved, op: "add", domain: "example.com"))
        #expect(try jsonObject(edited)["fallbackBrowser"] as? String == "chrome")

        let fresh = try #require(ConfigMerge.mergedJSONData(existing: nil, applying: cfg))
        #expect(try jsonObject(fresh)["fallbackBrowser"] == nil)
    }

    /// A v0.4 writer may add top-level sections (here: `unknownSectionProbe`)
    /// a v0.3 writer has never heard of. Saving from the older model must not
    /// delete them.
    @Test func savePreservesUnknownTopLevelFields() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        var cfg = try JSONDecoder().decode(LilConfig.self, from: existing)
        cfg.primaryBrowser = "brave"

        let merged = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        let out = try jsonObject(merged)

        // Owned key rewritten.
        #expect(out["primaryBrowser"] as? String == "brave")
        // Unowned section untouched, values and all.
        let probe = try #require(out["unknownSectionProbe"] as? [String: Any])
        #expect(probe["someNumber"] as? Int == 24)
        #expect(probe["someFlag"] as? Bool == true)
    }

    /// PROTOCOL.md promises only that unknown fields survive a rewrite; how an
    /// owned nested object is merged is implementation, not contract, and is
    /// deliberately not pinned here. So: an unchanged save keeps the unknown
    /// top-level section, values intact.
    @Test func unchangedSaveKeepsUnknownFieldsVerbatim() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        let cfg = try JSONDecoder().decode(LilConfig.self, from: existing)

        let merged = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        let probe = try #require(try jsonObject(merged)["unknownSectionProbe"] as? [String: Any])

        #expect(probe["someNumber"] as? Int == 24)
        #expect(probe["someFlag"] as? Bool == true)
    }

    /// A Settings save rewrites every `sleep` field it owns but keeps the
    /// nested keys it doesn't know — the same guarantee the host's
    /// whitelist-op gives (issue #46: a newer guard must survive older saves).
    @Test func savePreservesUnknownNestedSleepFields() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        var cfg = try JSONDecoder().decode(LilConfig.self, from: existing)
        cfg.sleep.localGuard = false

        let merged = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        let sleep = try #require(try jsonObject(merged)["sleep"] as? [String: Any])

        #expect(sleep["unknownNestedProbe"] as? String == "chime")
        #expect(sleep["localGuard"] as? Bool == false)
    }

    /// `history` and `palette` keep nested keys a newer component added
    /// (issue #43: e.g. a later palette setting survives an older save).
    @Test(.bug(id: 43)) func savePreservesUnknownNestedPaletteSettings() throws {
        let existing = Data(#"""
        {"history":{"windowDays":7,"futureHistoryProbe":1},
         "palette":{"maxResults":5,"wordMatch":"phrase","futurePaletteProbe":"x"}}
        """#.utf8)
        var cfg = try JSONDecoder().decode(LilConfig.self, from: existing)
        cfg.palette.maxResults = 9

        let merged = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        let out = try jsonObject(merged)
        let history = try #require(out["history"] as? [String: Any])
        let palette = try #require(out["palette"] as? [String: Any])

        #expect(history["futureHistoryProbe"] as? Int == 1)
        #expect(history["windowDays"] as? Int == 7)
        #expect(palette["futurePaletteProbe"] as? String == "x")
        #expect(palette["maxResults"] as? Int == 9)
        #expect(palette["wordMatch"] as? String == "phrase")
    }

    /// With no file on disk yet, the merge is just the encoded config.
    @Test func saveFromNoExistingFileWritesTheConfig() throws {
        let merged = try #require(ConfigMerge.mergedJSONData(existing: nil, applying: .defaults))
        let out = try jsonObject(merged)

        #expect(out["version"] as? Int == 3)
        #expect(out["primaryBrowser"] as? String == "helium")
        #expect(out["defaultBrowser"] == nil)
        #expect(out["linkBehavior"] as? String == "new-lil")
    }

    /// Corrupt bytes on disk must not block a rewrite (the file is never
    /// load-bearing enough to wedge a writer).
    @Test func saveOverCorruptFileStillWrites() throws {
        let merged = try #require(
            ConfigMerge.mergedJSONData(existing: Data("not json".utf8), applying: .defaults)
        )
        #expect(try jsonObject(merged)["primaryBrowser"] as? String == "helium")
    }

    // MARK: - Normalized encoding

    /// Written bytes are normalized: sorted keys, pretty-printed, and stable
    /// across identical saves so the file does not churn.
    @Test func writtenBytesAreSortedAndStable() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        let cfg = try JSONDecoder().decode(LilConfig.self, from: existing)

        let first = try #require(ConfigMerge.mergedJSONData(existing: existing, applying: cfg))
        let second = try #require(ConfigMerge.mergedJSONData(existing: first, applying: cfg))
        #expect(first == second, "an unchanged save must be byte-identical")

        let text = try #require(String(data: first, encoding: .utf8))
        let keyOrder = ["ephemeralDefault", "history", "hoverBar", "knownBrowsers",
                        "linkBehavior", "palette", "paletteAnchor", "primaryBrowser", "searchEngine",
                        "sleep", "unknownSectionProbe", "version"]
        let offsets = keyOrder.compactMap { text.range(of: "\"\($0)\"")?.lowerBound }
        #expect(offsets.count == keyOrder.count, "every top-level key is present")
        #expect(offsets == offsets.sorted(), "top-level keys are written in sorted order")
        #expect(text.contains("\n"), "config.json is pretty-printed for humans")
    }

    /// An absent optional is absent from the file — never an explicit null.
    @Test func absentHoverBarTintIsOmittedNotNull() throws {
        let merged = try #require(ConfigMerge.mergedJSONData(existing: nil, applying: .defaults))
        let hoverBar = try #require(try jsonObject(merged)["hoverBar"] as? [String: Any])

        #expect(hoverBar["style"] as? String == "glass")
        #expect(hoverBar["tint"] == nil)
        let text = try #require(String(data: merged, encoding: .utf8))
        #expect(text.contains("null") == false, "no field is ever written as an explicit null")
    }

    // MARK: - whitelist-op (host-side edit)

    /// The host's `whitelist-op` is a surgical edit: it touches only
    /// `sleep.whitelist` and preserves unknown keys anywhere else — including
    /// inside `sleep` itself.
    @Test func whitelistAddPreservesEverythingElse() throws {
        let existing = try Fixture.data("config-with-unknown-fields")

        let merged = try #require(
            ConfigMerge.applyWhitelistOp(existing: existing, op: "add", domain: "https://News.YCombinator.com/newest")
        )
        let out = try jsonObject(merged)
        let sleep = try #require(out["sleep"] as? [String: Any])

        // Domains are normalized to a bare lowercased host.
        #expect(sleep["whitelist"] as? [String] == ["mail.google.com", "news.ycombinator.com"])
        // Unknown keys survive — both nested and top-level.
        #expect(sleep["unknownNestedProbe"] as? String == "chime")
        #expect(out["unknownSectionProbe"] != nil)
        #expect(out["version"] as? Int == 4, "a host edit never downgrades the schema version")
    }

    @Test func whitelistAddIsIdempotent() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        let once = try #require(ConfigMerge.applyWhitelistOp(existing: existing, op: "add", domain: "example.com"))
        let twice = try #require(ConfigMerge.applyWhitelistOp(existing: once, op: "add", domain: "EXAMPLE.com"))

        let sleep = try jsonObject(twice)["sleep"] as? [String: Any]
        #expect(sleep?["whitelist"] as? [String] == ["mail.google.com", "example.com"])
    }

    @Test func whitelistRemoveDropsTheDomain() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        let merged = try #require(
            ConfigMerge.applyWhitelistOp(existing: existing, op: "remove", domain: "mail.google.com")
        )
        let sleep = try #require(try jsonObject(merged)["sleep"] as? [String: Any])
        #expect(sleep["whitelist"] as? [String] == [])
    }

    /// A fresh file gets a well-formed `sleep` section seeded from defaults.
    @Test func whitelistOpOnFreshFileSeedsDefaults() throws {
        let merged = try #require(ConfigMerge.applyWhitelistOp(existing: nil, op: "add", domain: "example.com"))
        let out = try jsonObject(merged)
        let sleep = try #require(out["sleep"] as? [String: Any])

        #expect(sleep["whitelist"] as? [String] == ["example.com"])
        #expect(sleep["afterMinutes"] as? Int == 30)
        #expect(out["version"] as? Int == 3)
    }

    /// Garbage in, no write out: the host logs and drops instead of corrupting.
    @Test func whitelistOpRejectsUnknownOpAndEmptyDomain() throws {
        let existing = try Fixture.data("config-with-unknown-fields")
        #expect(ConfigMerge.applyWhitelistOp(existing: existing, op: "toggle", domain: "example.com") == nil)
        #expect(ConfigMerge.applyWhitelistOp(existing: existing, op: "add", domain: "   ") == nil)
    }

    @Test func normalizedDomainReducesInputToABareHost() {
        #expect(ConfigMerge.normalizedDomain("HTTPS://Example.com/foo?a=b#c") == "example.com")
        #expect(ConfigMerge.normalizedDomain("user:pw@Example.com:8443") == "example.com")
        #expect(ConfigMerge.normalizedDomain("  example.com  ") == "example.com")
        #expect(ConfigMerge.normalizedDomain("") == "")
    }
}
