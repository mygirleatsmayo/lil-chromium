import AppKit
import Darwin

// perf-probe: lightweight macOS window/focus/rusage/AX instrumentation daemon.
// JSON-lines on stdin -> JSON-lines on stdout.

typealias PSN = ProcessSerialNumber
let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
let selfH = UnsafeMutableRawPointer(bitPattern: -2)
func sym<T>(_ n: String, _ t: T.Type, _ h: UnsafeMutableRawPointer? = sky) -> T? {
    dlsym(h, n).map { unsafeBitCast($0, to: t) }
}
let getFront = sym("_SLPSGetFrontProcess", (@convention(c) (UnsafeMutablePointer<PSN>) -> Int32).self)!
let pidForPsn = sym("GetProcessPID", (@convention(c) (UnsafeMutablePointer<PSN>, UnsafeMutablePointer<pid_t>) -> Int32).self, selfH)!

func frontPid() -> pid_t {
    var p = PSN()
    _ = getFront(&p)
    var pid: pid_t = 0
    _ = pidForPsn(&p, &pid)
    return pid
}

func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }
func epochMs() -> Double { Date().timeIntervalSince1970 * 1000.0 }

struct WinInfo {
    let id: UInt32
    let pid: pid_t
    let owner: String
    let layer: Int
    let b: CGRect
}

func windows(allLayersFor pidFilter: Set<pid_t>? = nil) -> [WinInfo] {
    let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return l.compactMap { d in
        let layer = d[kCGWindowLayer as String] as? Int ?? -1
        let alpha = d[kCGWindowAlpha as String] as? Double ?? 1
        let pid = d[kCGWindowOwnerPID as String] as? pid_t ?? 0
        guard alpha > 0 else { return nil }
        if let pf = pidFilter {
            guard pf.contains(pid) else { return nil }
        } else {
            guard layer == 0 else { return nil }
        }
        guard let bDict = d[kCGWindowBounds as String],
              let b = CGRect(dictionaryRepresentation: bDict as! CFDictionary) else { return nil }
        return WinInfo(
            id: d[kCGWindowNumber as String] as? UInt32 ?? 0,
            pid: pid,
            owner: d[kCGWindowOwnerName as String] as? String ?? "",
            layer: layer,
            b: b
        )
    }
}

func rusageDict(pid: pid_t) -> [String: Any]? {
    var r = rusage_info_v4()
    let rc = withUnsafeMutablePointer(to: &r) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
            proc_pid_rusage(pid, RUSAGE_INFO_V4, $0)
        }
    }
    guard rc == 0 else { return nil }
    return [
        "pid": Int(pid),
        "phys": Int64(r.ri_phys_footprint),
        "maxPhys": Int64(r.ri_lifetime_max_phys_footprint),
        "res": Int64(r.ri_resident_size),
        "userNs": Int64(r.ri_user_time),
        "sysNs": Int64(r.ri_system_time),
        "idleWkups": Int64(r.ri_pkg_idle_wkups),
        "intrWkups": Int64(r.ri_interrupt_wkups),
        "diskRead": Int64(r.ri_diskio_bytesread),
        "diskWrite": Int64(r.ri_diskio_byteswritten),
    ]
}

func axVal(_ e: AXUIElement, _ a: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, a as CFString, &v) == .success ? v : nil
}

func axFrame(_ e: AXUIElement) -> [Double]? {
    var p = CGPoint.zero, s = CGSize.zero
    guard let a = axVal(e, "AXPosition"), let b = axVal(e, "AXSize") else { return nil }
    AXValueGetValue(a as! AXValue, .cgPoint, &p)
    AXValueGetValue(b as! AXValue, .cgSize, &s)
    return [p.x, p.y, s.width, s.height]
}

func axNode(_ e: AXUIElement, depth: Int) -> [String: Any] {
    var o: [String: Any] = [:]
    for (k, a) in [("role", "AXRole"), ("sub", "AXSubrole"), ("title", "AXTitle"), ("desc", "AXDescription"), ("id", "AXIdentifier")] {
        if let v = axVal(e, a) as? String, !v.isEmpty { o[k] = v }
    }
    if let v = axVal(e, "AXValue") { o["value"] = "\(v)" }
    if let f = axFrame(e) { o["f"] = f }
    if axVal(e, "AXFocused") as? Bool == true { o["focused"] = true }
    if depth > 0, let c = axVal(e, "AXChildren") as? [AXUIElement], !c.isEmpty {
        o["c"] = c.map { axNode($0, depth: depth - 1) }
    }
    return o
}

func out(_ o: Any) {
    let d = try! JSONSerialization.data(withJSONObject: o) + Data([10])
    d.withUnsafeBytes { b in
        var i = 0
        while i < b.count {
            let n = write(1, b.baseAddress! + i, b.count - i)
            if n <= 0 { return }
            i += n
        }
    }
}

var recording = false
var log: [[String: Any]] = []
let q = DispatchQueue(label: "rec", qos: .userInteractive)
let done = DispatchSemaphore(value: 0)

func startRec(_ only: Set<pid_t>, allLayers: Bool) {
    recording = true
    log = []
    q.async {
        var last = ""
        while recording {
            let f = frontPid()
            let ws = allLayers ? windows(allLayersFor: only) : windows().filter { only.isEmpty || only.contains($0.pid) }
            let k = "\(f)|" + ws.map { "\($0.id)" }.joined(separator: ",")
            if k != last {
                last = k
                log.append(["t": nowMs(), "epoch": epochMs(), "front": Int(f), "order": ws.map { Int($0.id) }])
            }
            usleep(700)
        }
        done.signal()
    }
}

signal(SIGPIPE, SIG_IGN)
while let line = readLine() {
    guard let o = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
          let c = o["c"] as? String else { continue }
    switch c {
    case "now":
        out(["t": nowMs(), "epoch": epochMs()])
    case "idle":
        let secs = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
        out(["idleSec": secs])
    case "snap":
        let pids = (o["pids"] as? [Int]).map { Set($0.map { pid_t($0) }) }
        let ws = (o["allLayers"] as? Bool == true) ? windows(allLayersFor: pids) : windows()
        out([
            "t": nowMs(),
            "epoch": epochMs(),
            "front": Int(frontPid()),
            "w": ws.map { ["id": Int($0.id), "pid": Int($0.pid), "owner": $0.owner, "layer": $0.layer, "b": [$0.b.minX, $0.b.minY, $0.b.width, $0.b.height]] as [String: Any] }
        ])
    case "rec":
        let only = Set((o["pids"] as? [Int] ?? []).map { pid_t($0) })
        let allLayers = o["allLayers"] as? Bool ?? false
        startRec(only, allLayers: allLayers)
        out(["t": nowMs(), "epoch": epochMs()])
    case "stop":
        recording = false
        done.wait()
        out(["log": log])
    case "rusage":
        let pids = (o["pids"] as? [Int] ?? []).map { pid_t($0) }
        out(["t": nowMs(), "stats": pids.compactMap { rusageDict(pid: $0) }])
    case "midup":
        let e = CGEvent(mouseEventSource: nil, mouseType: .otherMouseUp, mouseCursorPosition: CGEvent(source: nil)!.location, mouseButton: .center)!
        e.post(tap: .cghidEventTap)
        usleep(20000)
        out(["t": nowMs(), "age": CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .otherMouseUp)])
    case "key":
        let code = CGKeyCode(o["code"] as! Int)
        let flags = CGEventFlags(rawValue: (o["flags"] as? NSNumber)?.uint64Value ?? 0)
        let pid = pid_t(o["pid"] as? Int ?? 0)
        let t0 = nowMs()
        let e0 = epochMs()
        let src = CGEventSource(stateID: .hidSystemState)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down)!
            e.flags = flags
            if pid > 0 { e.postToPid(pid) } else { e.post(tap: .cghidEventTap) }
            usleep(6000)
        }
        out(["t": t0, "epoch": e0])
    case "wait-window":
        // Poll until a window for pid with min width/height appears (or timeoutMs)
        let pid = pid_t(o["pid"] as! Int)
        let timeoutMs = o["timeoutMs"] as? Double ?? 2000
        let allLayers = o["allLayers"] as? Bool ?? true
        let excludeIds = Set(o["excludeIds"] as? [Int] ?? [])
        let start = nowMs()
        var found: WinInfo? = nil
        while nowMs() - start < timeoutMs {
            let ws = allLayers ? windows(allLayersFor: [pid]) : windows().filter { $0.pid == pid }
            if let w = ws.first(where: { !excludeIds.contains(Int($0.id)) && $0.b.width >= 100 && $0.b.height >= 40 }) {
                found = w
                break
            }
            usleep(500)
        }
        if let w = found {
            out(["found": true, "t": nowMs(), "epoch": epochMs(), "dt": nowMs() - start, "id": Int(w.id), "layer": w.layer, "b": [w.b.minX, w.b.minY, w.b.width, w.b.height]])
        } else {
            out(["found": false, "t": nowMs(), "dt": nowMs() - start])
        }
    case "mouse-move":
        let pt = CGPoint(x: (o["x"] as! NSNumber).doubleValue, y: (o["y"] as! NSNumber).doubleValue)
        let t0 = nowMs()
        let e0 = epochMs()
        let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)!
        ev.post(tap: .cghidEventTap)
        out(["t": t0, "epoch": e0])
    case "mouse-press-release":
        let pt = CGPoint(x: (o["x"] as! NSNumber).doubleValue, y: (o["y"] as! NSNumber).doubleValue)
        let holdMs = o["holdMs"] as? Int ?? 85
        let mv = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)!
        mv.post(tap: .cghidEventTap)
        usleep(12000)
        let tDown = nowMs()
        let eDown = epochMs()
        let dn = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: pt, mouseButton: .left)!
        dn.setIntegerValueField(.mouseEventClickState, value: 1)
        dn.post(tap: .cghidEventTap)
        usleep(UInt32(holdMs * 1000))
        let tUp = nowMs()
        let eUp = epochMs()
        let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: pt, mouseButton: .left)!
        up.setIntegerValueField(.mouseEventClickState, value: 1)
        up.post(tap: .cghidEventTap)
        out(["tDown": tDown, "epochDown": eDown, "tUp": tUp, "epochUp": eUp])
    case "open-url":
        let bundleId = o["bundleId"] as! String
        let urlStr = o["url"] as! String
        guard let url = URL(string: urlStr),
              let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
            out(["ok": false, "err": "app_not_found"])
            break
        }
        let t0 = nowMs()
        let e0 = epochMs()
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = false
        NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: cfg) { _, _ in }
        out(["ok": true, "t": t0, "epoch": e0])
    case "ax-tree":
        let pid = pid_t(o["pid"] as! Int)
        let depth = o["depth"] as? Int ?? 5
        out(axNode(AXUIElementCreateApplication(pid), depth: depth))
    default:
        out(["err": c])
    }
}
