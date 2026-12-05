import Cocoa

// Disposable benchmark; only the optional private oracle file is written.
final class InputBenchmark: NSObject, NSApplicationDelegate {
    let status = NSTextField(labelWithString: "Input count 0")
    var count = 0
    var window: NSWindow!
    let field = NSTextField(frame: NSRect(x: 100, y: 140, width: 440, height: 40))
    let paletteMode = CommandLine.arguments.contains("--palette")
    let dualPalette = CommandLine.arguments.contains("--dual-palette")
    let palette = NSPopUpButton(frame: NSRect(x: 185, y: 180, width: 270, height: 36), pullsDown: false)
    let background = NSPopUpButton(frame: NSRect(x: 185, y: 220, width: 270, height: 36), pullsDown: false)
    let sample = NSTextField(labelWithString: "Sample text")
    var savedColor = "Automatic"
    var savedBackground = "Automatic"
    var saves = 0
    @objc func increment() {
        count += 1
        status.stringValue = "Input count \(count)"
        window.makeFirstResponder(nil)
    }
    @objc func selectColor() {
        window.isDocumentEdited = palette.titleOfSelectedItem != savedColor
            || (dualPalette && background.titleOfSelectedItem != savedBackground)
        sample.textColor = color(palette.titleOfSelectedItem, fallback: .labelColor)
        if dualPalette { sample.backgroundColor = color(background.titleOfSelectedItem, fallback: .textBackgroundColor) }
    }
    func color(_ name: String?, fallback: NSColor) -> NSColor {
        switch name {
        case "Yellow": return .systemYellow
        case "Light Yellow": return NSColor(red: 0.9, green: 0.8, blue: 0.45, alpha: 1)
        case "Dark Yellow": return NSColor(red: 0.55, green: 0.45, blue: 0.01, alpha: 1)
        default: return fallback
        }
    }
    @objc func saveColor() {
        guard let color = palette.titleOfSelectedItem else { return }
        savedColor = color
        if dualPalette { savedBackground = background.titleOfSelectedItem ?? "Automatic" }
        saves += 1
        status.stringValue = dualPalette ? "Saved font: \(color). Saved background: \(savedBackground)." : "Saved color: \(color)"
        window.isDocumentEdited = false
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 150, y: 150, width: 640, height: 400),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "XOPC Native Input Benchmark"
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let button = NSButton(title: "Increment", target: self, action: #selector(increment))
        button.bezelStyle = .rounded
        button.frame = NSRect(x: 220, y: 250, width: 200, height: 50)
        field.setAccessibilityLabel("Benchmark text")
        status.frame = NSRect(x: 200, y: 70, width: 300, height: 40)
        if paletteMode {
            palette.setAccessibilityLabel("Font color")
            palette.addItems(withTitles: ["Automatic", "Light Yellow", "Dark Yellow", "Yellow"])
            palette.target = self
            palette.action = #selector(selectColor)
            sample.frame = NSRect(x: 185, y: 260, width: 280, height: 40)
            sample.font = .systemFont(ofSize: 26)
            status.stringValue = "Saved color: Automatic"
            let save = NSButton(title: "Save", target: self, action: #selector(saveColor))
            save.frame = NSRect(x: 185, y: 120, width: 100, height: 36)
            for view in [sample, palette, save, status] { window.contentView!.addSubview(view) }
            if dualPalette {
                background.setAccessibilityLabel("Background color")
                background.addItems(withTitles: ["Automatic", "Light Yellow", "Dark Yellow", "Yellow"])
                background.target = self
                background.action = #selector(selectColor)
                sample.drawsBackground = true
                status.frame = NSRect(x: 130, y: 70, width: 470, height: 40)
                status.stringValue = "Saved font: Automatic. Saved background: Automatic."
                let fontLabel = NSTextField(labelWithString: "Font color")
                fontLabel.frame = NSRect(x: 65, y: 183, width: 112, height: 24)
                let backgroundLabel = NSTextField(labelWithString: "Background color")
                backgroundLabel.frame = NSRect(x: 65, y: 223, width: 112, height: 24)
                for view in [background, fontLabel, backgroundLabel] { window.contentView!.addSubview(view) }
            }
        } else {
            for view in [button, field, status] { window.contentView!.addSubview(view) }
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window.makeFirstResponder(nil)
        if CommandLine.arguments.count > 1 && !CommandLine.arguments[1].hasPrefix("--") {
            let url = URL(fileURLWithPath: CommandLine.arguments[1])
            var last = ""
            Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
                var state: [String: Any] = ["pid": ProcessInfo.processInfo.processIdentifier,
                    "text": self.field.stringValue, "count": self.count, "windowId": self.window.windowNumber]
                if self.paletteMode {
                    state["selectedColor"] = self.palette.titleOfSelectedItem
                    state["savedColor"] = self.savedColor
                    state["saves"] = self.saves
                    if self.dualPalette {
                        state["selectedBackground"] = self.background.titleOfSelectedItem
                        state["savedBackground"] = self.savedBackground
                    }
                }
                if let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]),
                   let key = String(data: data, encoding: .utf8), key != last {
                    do { try data.write(to: url, options: [.atomic]); last = key } catch {}
                }
            }
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
let delegate = InputBenchmark()
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.delegate = delegate
NSApplication.shared.run()
