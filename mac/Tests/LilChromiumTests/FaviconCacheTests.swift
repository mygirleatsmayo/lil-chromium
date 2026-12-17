import AppKit
import Foundation
import Testing
@testable import LilChromiumApp

@MainActor
struct FaviconCacheTests {

    private func png(size: Int) throws -> Data {
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
                                      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                      isPlanar: false, colorSpaceName: .deviceRGB,
                                      bytesPerRow: 0, bitsPerPixel: 0)
        return try #require(bitmap?.representation(using: .png, properties: [:]))
    }

    @Test("A disk hit keeps an old icon through trimming, and only icon files are evicted")
    func trimKeepsRecentlyReadIcons() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = FaviconCache(diskDir: dir) { _, done in
            Issue.record("Unexpected network fetch")
            done(nil, nil)
        }
        defer { withExtendedLifetime(cache) {} }
        let image = try png(size: 64)
        let fm = FileManager.default
        for (i, file) in ["used.png", "unused.png", "notes"].enumerated() {
            let url = dir.appendingPathComponent(file)
            try image.write(to: url)
            try fm.setAttributes([.modificationDate: Date(timeIntervalSince1970: Double(i))], ofItemAtPath: url.path)
        }
        try fm.createDirectory(at: dir.appendingPathComponent("folder.png"), withIntermediateDirectories: false)
        await withCheckedContinuation { continuation in
            cache.icon(for: "used") { icon in
                #expect(icon != nil)
                continuation.resume()
            }
        }
        FaviconCache.trimDiskCache(in: dir, keeping: 1)
        #expect(try fm.contentsOfDirectory(atPath: dir.path).sorted() == ["folder.png", "notes", "used.png"])
    }

    @Test("An icon larger than the decoded memory budget displays without staying in memory")
    func oversizedIcon() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = FaviconCache(diskDir: dir) { _, done in done(nil, nil) }
        let url = dir.appendingPathComponent("large.png")
        try png(size: 1_500).write(to: url)
        await withCheckedContinuation { continuation in
            cache.icon(for: "large") { icon in
                #expect(icon != nil)
                continuation.resume()
            }
        }
        try FileManager.default.removeItem(at: url)
        #expect(cache.icon(for: "large") { _ in } == .network)
    }

    @Test("A caller joining an in-flight fetch gets the image; one fetch runs", .bug(id: 40))
    func joiningAnInFlightFetchGetsTheImage() async throws {
        let diskDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("favicon-tests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: diskDir) }

        var pending: [@Sendable (Data?, URLResponse?) -> Void] = []
        let cache = FaviconCache(diskDir: diskDir) { _, done in pending.append(done) }

        var delivered: [NSImage?] = []
        cache.icon(for: "example.com") { delivered.append($0) }
        cache.icon(for: "example.com") { delivered.append($0) }  // joins in flight
        #expect(pending.count == 1)

        let png = try png(size: 4)
        let ok = HTTPURLResponse(url: URL(string: "https://www.google.com")!,
                                 statusCode: 200, httpVersion: nil, headerFields: nil)
        pending.forEach { $0(png, ok) }

        // The cache delivers on a main-queue hop the fake response just
        // enqueued; the main queue is FIFO, so a block enqueued now runs after
        // it. Resuming there drains delivery without waiting on a callback
        // that a regression might never make.
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }

        #expect(delivered.count == 2)
        #expect(delivered.allSatisfy { $0 != nil })
    }
}
