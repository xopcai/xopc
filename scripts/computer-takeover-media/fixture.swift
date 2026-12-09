import AppKit

final class ProbeView: NSView {
    private var red = false
    private var position = 0

    override func draw(_ dirtyRect: NSRect) {
        (red ? NSColor.red : NSColor.blue).setFill()
        bounds.fill()
        NSColor.white.setFill()
        NSRect(x: CGFloat(position), y: bounds.height - 85, width: 80, height: 80).fill()
    }

    override func mouseDown(with event: NSEvent) {
        click()
    }

    func click() {
        red.toggle()
        needsDisplay = true
    }

    func animate() {
        position = (position + 12) % 320
        needsDisplay = true
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 360),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = CommandLine.arguments[1]
let view = ProbeView(frame: window.contentView!.bounds)
window.contentView = view
window.center()
window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
window.makeKeyAndOrderFront(nil)
window.orderFrontRegardless()
app.activate(ignoringOtherApps: true)
let timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
    MainActor.assumeIsolated { view.animate() }
}
DispatchQueue.global().async {
    while let line = readLine(), line == "click" {
        DispatchQueue.main.async { view.click() }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
timer.invalidate()
