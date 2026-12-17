import AppKit
import Foundation
import LilShared

/// Async favicon loader with a two-tier cache (in-memory NSCache + on-disk PNG).
///
/// Source: Google's S2 favicon service
/// `https://www.google.com/s2/favicons?domain=<host>&sz=64` — returns a generic
/// globe for unknown hosts (never 404), so a fetched image is always usable.
/// It's unofficial and rate-limited, hence the disk cache.
///
/// Contract:
///   - `icon(for:completion:)` returns a cached image synchronously via the
///     completion when hot, or fetches async and calls completion on the MAIN
///     thread. Never blocks the main thread. Its result says where the image
///     comes from, so the caller can pick what to show meanwhile.
///   - Callers guard the completion by checking the row still shows that host
///     (see PaletteRowView), so a slow fetch landing after the row was reused
///     is a no-op.
///
/// Threading: this type is main-thread confined by contract. All public/private
/// methods must be called on the main thread (the palette is UI code, so this
/// holds naturally). Background disk and network work hops back to main before
/// touching the in-memory caches.
@MainActor
final class FaviconCache {

    /// Fetches one URL and calls back on any queue. The seam tests replace.
    typealias Fetch = (URL, @escaping @Sendable (Data?, URLResponse?) -> Void) -> Void

    private nonisolated static let directory = LilPaths.stateDir.appendingPathComponent("favicons", isDirectory: true)

    static let shared: FaviconCache = {
        // The PNG files already cache responses across launches.
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForRequest = 8
        let session = URLSession(configuration: config)
        return FaviconCache(
            diskDir: directory,
            fetch: { url, done in
                session.dataTask(with: url) { data, response, _ in done(data, response) }.resume()
            }
        )
    }()

    /// In-memory cache keyed by host. NSCache is thread-safe and self-evicting.
    private let memory = NSCache<NSString, NSImage>()

    /// Disk cache dir: ~/.lilchromium/favicons/. Created lazily.
    private let diskDir: URL

    private let fetchData: Fetch

    /// Callers waiting on each host's in-flight fetch. One request per host;
    /// every waiter gets its result, so a row built mid-fetch still fills in.
    private var waiters: [String: [(NSImage?) -> Void]] = [:]

    /// When each failed fetch can retry. Rows ask again on every redraw, so
    /// without this a dead network would be asked on every keystroke.
    private let retryDates = NSCache<NSString, NSDate>()
    private static let retryAfter: TimeInterval = 60

    enum Source { case memory, disk, network }

    init(diskDir: URL, fetch: @escaping Fetch) {
        self.diskDir = diskDir
        try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
        fetchData = fetch
        memory.countLimit = 250
        memory.totalCostLimit = 8 * 1024 * 1024
        retryDates.countLimit = memory.countLimit
    }

    /// Count the encoded data and estimate four bytes per decoded pixel.
    /// Skip oversized images even if NSCache chooses to defer eviction.
    private func remember(_ image: NSImage, for host: String, data: Data) {
        let cost = image.representations.reduce(Double(data.count)) {
            $0 + Double($1.pixelsWide) * Double($1.pixelsHigh) * 4
        }
        guard cost <= Double(memory.totalCostLimit) else { return }
        memory.setObject(image, forKey: Self.key(host), cost: Int(cost))
    }

    /// Run once at launch. Only regular PNG files belong to this cache.
    nonisolated static func trimDiskCache(in folder: URL = directory, keeping limit: Int = 500) {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles
        ), files.count > limit else { return }
        let icons = files.compactMap { file -> (url: URL, used: Date)? in
            guard file.pathExtension == "png", let values = try? file.resourceValues(forKeys: keys),
                  values.isRegularFile == true, let date = values.contentModificationDate else { return nil }
            return (file, date)
        }
        for icon in icons.sorted(by: { $0.used > $1.used }).dropFirst(limit) {
            try? FileManager.default.removeItem(at: icon.url)
        }
    }

    /// Return an image for `host`. Calls `completion` on the main thread with the
    /// final favicon (or nil if the fetch fails — caller keeps the placeholder).
    /// If a cached image exists it's delivered synchronously before returning.
    @discardableResult
    func icon(for host: String, completion: @escaping (NSImage?) -> Void) -> Source {
        // 1. Memory hit.
        if let img = memory.object(forKey: Self.key(host)) {
            completion(img)
            return .memory
        }

        // 2. Disk hit (read off the main thread, then decode + cache on main).
        let diskURL = diskPath(for: host)
        if FileManager.default.fileExists(atPath: diskURL.path) {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let data = try? Data(contentsOf: diskURL)
                // verified: reading a PNG on macOS 27 can leave its access date
                // unchanged. Record disk hits for the next launch's trim.
                if data != nil {
                    try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: diskURL.path)
                }
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let data = data, let img = NSImage(data: data) {
                        self.remember(img, for: host, data: data)
                        completion(img)
                    } else {
                        // Corrupt cache file → refetch.
                        try? FileManager.default.removeItem(at: diskURL)
                        self.fetch(host: host, completion: completion)
                    }
                }
            }
            return .disk
        }

        // 3. Network fetch.
        if let retry = retryDates.object(forKey: Self.key(host)), retry.timeIntervalSinceNow > 0 {
            completion(nil)
        } else {
            fetch(host: host, completion: completion)
        }
        return .network
    }

    /// Drop a host's icon: a site removed from history leaves no trace here.
    func forget(_ host: String) {
        memory.removeObject(forKey: Self.key(host))
        retryDates.removeObject(forKey: Self.key(host))
        try? FileManager.default.removeItem(at: diskPath(for: host))
    }

    // MARK: - Network

    private func fetch(host: String, completion: @escaping (NSImage?) -> Void) {
        guard !host.isEmpty, let url = faviconURL(for: host) else { completion(nil); return }
        // Coalesce concurrent requests for the same host into one request.
        if waiters[host] != nil {
            waiters[host]?.append(completion)
            return
        }
        waiters[host] = [completion]

        let diskURL = diskPath(for: host)

        fetchData(url) { [weak self] data, response in
            // Runs on a background queue. Hop to main for all state.
            DispatchQueue.main.async {
                guard let self = self else { return }
                let callbacks = self.waiters.removeValue(forKey: host) ?? []

                guard
                    let data = data, !data.isEmpty,
                    let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                    let img = NSImage(data: data)
                else {
                    self.retryDates.setObject(NSDate(timeIntervalSinceNow: Self.retryAfter), forKey: Self.key(host))
                    callbacks.forEach { $0(nil) }
                    return
                }
                self.retryDates.removeObject(forKey: Self.key(host))
                self.remember(img, for: host, data: data)
                // Persist to disk off the main thread (best-effort).
                DispatchQueue.global(qos: .utility).async {
                    try? data.write(to: diskURL, options: .atomic)
                }
                callbacks.forEach { $0(img) }
            }
        }
    }

    // MARK: - Helpers

    /// Memory-cache key. Built where used: NSString can't cross queue hops.
    private static func key(_ host: String) -> NSString {
        host.lowercased() as NSString
    }

    private func faviconURL(for host: String) -> URL? {
        var comps = URLComponents()
        comps.scheme = "https"
        comps.host = "www.google.com"
        comps.path = "/s2/favicons"
        comps.queryItems = [
            URLQueryItem(name: "domain", value: host),
            URLQueryItem(name: "sz", value: "64")
        ]
        return comps.url
    }

    private func diskPath(for host: String) -> URL {
        // Sanitize host into a safe filename (hosts can't legally contain "/",
        // but be defensive against odd input).
        let safe = host.lowercased()
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
        return diskDir.appendingPathComponent("\(safe).png")
    }
}
