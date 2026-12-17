import AppKit
import Foundation
import LilShared

// Headless benchmark driver linked with the exact LilChromiumApp sources
// (excluding main.swift) and placed inside Lil Chromium Perf.app/Contents/MacOS
// so LilChannel.current == "perf" (~/.lilchromium-perf). Never activates, never
// opens windows, never touches the screen.
//
// Reads newline-delimited JSON commands on stdin, prints one JSON reply line per
// command on stdout:
//   {"c":"ready"}
//   {"c":"refresh"}            -> runs PaletteHistory.refresh() and waits for onChange
//   {"c":"rank","queries":[..]}-> runs PaletteModel.results(for:) 21x each on current index
//   {"c":"scan-browsers"}      -> benchmarks BrowserCatalog.scan() 5x
//   {"c":"send-open","url":..} -> benchmarks RelayClient.sendOpen() 20x
//   {"c":"ping"}               -> benchmarks RelayClient.ping() 20x
//   {"c":"pressure-relief"}    -> calls malloc_zone_pressure_relief(nil, 0)
//   {"c":"quit"}

@MainActor
final class Driver {
    let model = PaletteModel()
    let history: PaletteHistory

    init() {
        self.history = PaletteHistory(model: model)
    }

    func runRefresh() async -> [String: Any] {
        let clock = ContinuousClock()
        let start = clock.now
        var changed = false
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            var resumed = false
            self.history.onChange = {
                changed = true
                if !resumed {
                    resumed = true
                    cont.resume()
                }
            }
            self.history.refresh()
            // Safety timeout (15s)
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(15))
                if !resumed {
                    resumed = true
                    cont.resume()
                }
            }
        }
        let elapsedMs = (clock.now - start) / .milliseconds(1)
        let rowCount = model.rows(for: "").count
        let sampleRows = model.rows(for: "gizmo").map(\.actionURL)
        return [
            "ok": changed && model.outage == nil,
            "ms": elapsedMs,
            "source": model.source ?? "",
            "outage": model.outage?.text ?? "",
            "openingRowCount": rowCount,
            "originCount": model.index.origins.count,
            "sampleGizmo": sampleRows,
        ]
    }

    func runRank(queries: [String]) -> [String: Any] {
        let clock = ContinuousClock()
        var queryMs: [String: Double] = [:]
        var counts: [String: Int] = [:]
        for q in queries {
            var times: [Double] = []
            var lastCount = 0
            for _ in 0..<21 {
                let d = clock.measure {
                    lastCount = model.results(for: q).rows.count
                }
                times.append(d / .milliseconds(1))
            }
            times.sort()
            queryMs[q] = times[times.count / 2]
            counts[q] = lastCount
        }
        return ["queryMs": queryMs, "counts": counts]
    }
}

func writeJSON(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       var s = String(data: data, encoding: .utf8) {
        s.append("\n")
        FileHandle.standardOutput.write(Data(s.utf8))
    }
}

@main
struct HeadlessDriverMain {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)

        // Verify we are isolated on the perf channel!
        guard LilChannel.current.name == "perf" else {
            fputs("FATAL: headless-driver must run inside Lil Chromium Perf.app (got channel=\(String(describing: LilChannel.current.name)))\n", stderr)
            exit(2)
        }

        let driver = MainActor.assumeIsolated { Driver() }

        Task.detached {
            writeJSON(["ready": true, "pid": getpid(), "channel": LilChannel.current.name ?? "nil"])
            while let line = readLine(strippingNewline: true) {
                guard let data = line.data(using: .utf8),
                      let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      let cmd = req["c"] as? String else {
                    writeJSON(["error": "bad json"])
                    continue
                }
                switch cmd {
                case "refresh":
                    let res = await driver.runRefresh()
                    writeJSON(res)

                case "rank":
                    let queries = req["queries"] as? [String] ?? []
                    let res = await MainActor.run { driver.runRank(queries: queries) }
                    writeJSON(res)

                case "scan-browsers":
                    let reps = req["reps"] as? Int ?? 5
                    let clock = ContinuousClock()
                    var times: [Double] = []
                    var foundCount = 0
                    for _ in 0..<reps {
                        let d = clock.measure {
                            foundCount = BrowserCatalog.scan().filter(\.installed).count
                        }
                        times.append(d / .milliseconds(1))
                    }
                    times.sort()
                    writeJSON(["medianMs": times[times.count / 2], "times": times, "installedCount": foundCount])

                case "send-open":
                    let url = req["url"] as? String ?? "https://example.com/"
                    let reps = req["reps"] as? Int ?? 20
                    let clock = ContinuousClock()
                    var times: [Double] = []
                    var ok = 0
                    for _ in 0..<reps {
                        let d = clock.measure {
                            if (try? RelayClient.sendOpen(url: url, left: 100, top: 100)) != nil { ok += 1 }
                        }
                        times.append(d / .milliseconds(1))
                    }
                    times.sort()
                    writeJSON(["medianMs": times[times.count / 2], "times": times, "ok": ok])

                case "ping":
                    let reps = req["reps"] as? Int ?? 20
                    let clock = ContinuousClock()
                    var times: [Double] = []
                    var ok = 0
                    for _ in 0..<reps {
                        let d = clock.measure {
                            if (try? RelayClient.ping()) == true { ok += 1 }
                        }
                        times.append(d / .milliseconds(1))
                    }
                    times.sort()
                    writeJSON(["medianMs": times[times.count / 2], "times": times, "ok": ok])

                case "pressure-relief":
                    malloc_zone_pressure_relief(nil, 0)
                    writeJSON(["ok": true])

                case "favicon-warm":
                    let hosts = req["hosts"] as? [String] ?? []
                    await MainActor.run {
                        let cache = FaviconCache.shared
                        for h in hosts {
                            cache.icon(for: h) { _ in }
                        }
                    }
                    writeJSON(["ok": true])

                case "quit":
                    writeJSON(["bye": true])
                    exit(0)

                default:
                    writeJSON(["error": "unknown cmd \(cmd)"])
                }
            }
            exit(0)
        }

        RunLoop.main.run()
    }
}
