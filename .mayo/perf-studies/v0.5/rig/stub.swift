import AppKit

// Dummy regular external app for measuring open/close focus restoration and
// exact keystroke receipt latency.
// Usage: stub NAME x,y,w,h [x,y,w,h ...]

func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }
func epochMs() -> Double { Date().timeIntervalSince1970 * 1000.0 }
func say(_ s: String) {
    print("\(String(format: "%.3f", nowMs())) \(String(format: "%.3f", epochMs())) \(s)")
    fflush(stdout)
}

final class KeyView: NSView {
    override var acceptsFirstResponder: Bool { true }
    override func keyDown(with event: NSEvent) {
        let chars = event.charactersIgnoringModifiers ?? ""
        say("keydown \(event.keyCode) \(chars)")
    }
}

final class D: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var ws: [NSWindow] = []
    func applicationDidFinishLaunching(_ n: Notification) {
        for (i, a) in CommandLine.arguments.dropFirst(2).enumerated() {
            let v = a.split(separator: ",").map { Double($0)! }
            let w = NSWindow(
                contentRect: NSRect(x: v[0], y: v[1], width: v[2], height: v[3]),
                styleMask: [.titled, .closable, .resizable],
                backing: .buffered,
                defer: false
            )
            w.title = "\(CommandLine.arguments[1])-\(i)"
            w.delegate = self
            w.isReleasedWhenClosed = false
            let kv = KeyView(frame: NSRect(x: 0, y: 0, width: v[2], height: v[3]))
            w.contentView = kv
            w.makeFirstResponder(kv)
            w.orderFront(nil)
            ws.append(w)
        }
        ws.first?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        say("ready " + ws.map { "\($0.windowNumber)" }.joined(separator: ","))
    }
    func applicationDidBecomeActive(_ n: Notification) { say("active") }
    func applicationDidResignActive(_ n: Notification) { say("inactive") }
    func windowDidBecomeKey(_ n: Notification) { say("key \((n.object as! NSWindow).windowNumber)") }
    func windowDidResignKey(_ n: Notification) { say("unkey \((n.object as! NSWindow).windowNumber)") }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let d = D()
app.delegate = d
app.run()
