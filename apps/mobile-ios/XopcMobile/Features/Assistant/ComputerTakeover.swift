import Foundation
import Observation
import SwiftUI

enum ComputerTakeoverSocketEvent: Sendable {
    case frame(Data)
    case disconnected
}

@MainActor
@Observable
final class ComputerTakeoverController {
    enum Phase: Equatable {
        case hidden, requesting, connecting, active, returning, ended
    }

    private(set) var phase: Phase = .hidden
    private(set) var available = false
    private(set) var reason = ""
    private(set) var clickRefused = false
    let bridge = BrowserLiveWebBridge()

    private let clock = ContinuousClock()
    @ObservationIgnored private var host: DeviceEndpointHost?
    @ObservationIgnored private var watcherID: UUID?
    @ObservationIgnored private var conversationID: String?
    @ObservationIgnored private var inspectionID = ""
    @ObservationIgnored private var requestID = ""
    @ObservationIgnored private var firstFrame = false
    @ObservationIgnored private var channelOpen = false
    @ObservationIgnored private var readySent = false
    @ObservationIgnored private var deadline: ContinuousClock.Instant?
    @ObservationIgnored private var lastHealth: ContinuousClock.Instant?
    @ObservationIgnored private var pendingCommand: Task<Void, Never>?

    init() {
        bridge.onEvent = { [weak self] event in self?.receivePlayer(event) }
    }

    func watch(configuration: GatewayConfiguration, conversationID: String?) async {
        stopWatching()
        guard let conversationID, UUID(uuidString: conversationID) != nil, configuration.isUsableForNetwork else { return }
        let id = UUID()
        watcherID = id
        self.conversationID = conversationID
        let host = await DeviceEndpointPool.shared.host(for: GatewayClient(configuration: configuration))
        guard watcherID == id, !Task.isCancelled else { return }
        self.host = host
        let stream = await host.computerTakeoverFrames()
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.listen(stream, watcher: id) }
            group.addTask { await self.poll(host: host, conversationID: conversationID, watcher: id) }
            _ = await group.next()
            group.cancelAll()
        }
        if watcherID == id {
            stopWatching()
        }
    }

    private func listen(_ stream: AsyncStream<ComputerTakeoverSocketEvent>, watcher: UUID) async {
        for await event in stream {
            guard !Task.isCancelled, watcherID == watcher else { return }
            switch event {
            case let .frame(data): receive(data)
            case .disconnected:
                available = false
                if !requestID.isEmpty {
                    fail("ended", notify: false)
                }
            }
        }
    }

    private func poll(host: DeviceEndpointHost, conversationID: String, watcher: UUID) async {
        while !Task.isCancelled, watcherID == watcher {
            await inspect(host: host, conversationID: conversationID, watcher: watcher)
            guard !Task.isCancelled, watcherID == watcher else { return }
            tick()
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
        }
    }

    func stopWatching() {
        close()
        available = false
        host = nil
        watcherID = nil
        conversationID = nil
        inspectionID = ""
    }

    func open() {
        guard available, phase == .hidden, let conversationID else { return }
        requestID = UUID().uuidString.lowercased()
        deadline = clock.now.advanced(by: .seconds(65))
        phase = .requesting
        send("request", fields: ["conversationId": conversationID])
    }

    func returnToAgent() {
        guard phase == .active else { return }
        phase = .returning
        deadline = clock.now.advanced(by: .seconds(12))
        bridge.acceptsTouches = false
        bridge.sendRawJSON("{\"type\":\"disable_input\"}")
        send("return")
    }

    func close() {
        if !requestID.isEmpty {
            notifyClosed()
        }
        reset(.hidden)
    }

    private func inspect(host: DeviceEndpointHost, conversationID: String, watcher: UUID) async {
        let request = UUID().uuidString.lowercased()
        inspectionID = request
        guard let data = try? JSONSerialization.data(withJSONObject: [
            "type": "inspect", "requestId": request, "conversationId": conversationID
        ]) else { return }
        if await !host.sendComputerTakeover(data), watcherID == watcher {
            available = false
        }
    }

    private func receive(_ data: Data) {
        guard let envelope = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let frame = envelope["payload"] as? [String: Any],
              let type = frame["type"] as? String, let id = frame["requestId"] as? String
        else { return }
        if type == "availability" {
            if id == inspectionID, frame["conversationId"] as? String == conversationID {
                available = frame["available"] as? Bool == true
            }
            return
        }
        guard !requestID.isEmpty, id == requestID else { return }
        switch type {
        case "accepted" where phase == .requesting:
            guard let ice = frame["ice"] as? [String: Any] else { return fail("unavailable") }
            deadline = clock.now.advanced(by: .seconds(45))
            phase = .connecting
            sendPlayer(["type": "accepted", "ice": ice, "dataChannel": true, "takeoverId": id])
        case "signal" where phase == .connecting || phase == .active:
            sendPlayer(frame)
        case "closed":
            fail(frame["reason"] as? String ?? "ended", notify: false)
        case "resumed" where phase == .returning:
            reset(.hidden)
        default:
            break
        }
    }

    private func receivePlayer(_ event: BrowserWebBridgeEvent) {
        guard phase == .connecting || phase == .active else { return }
        switch event {
        case let .signal(data):
            if let signal = try? JSONSerialization.jsonObject(with: data) {
                send("signal", fields: ["signal": signal])
            }
        case .presented:
            firstFrame = true
        case .dataChannelOpen:
            channelOpen = true
        case .health:
            lastHealth = clock.now
        case .dataChannelClose, .failed, .processTerminated:
            return fail("ended")
        case let .dataChannelMessage(data):
            receiveControl(data)
        default:
            break
        }
        if !readySent, firstFrame, channelOpen {
            readySent = true
            send("ready")
        }
    }

    private func receiveControl(_ data: Data) {
        guard let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        switch message["type"] as? String {
        case "active" where phase == .connecting && readySent && message["requestId"] as? String == requestID:
            phase = .active
            lastHealth = clock.now
            bridge.acceptsTouches = true
        case "ack" where phase == .active:
            clickRefused = message["ok"] as? Bool != true
        default:
            break
        }
    }

    private func tick() {
        guard !requestID.isEmpty else { return }
        if phase == .active {
            guard let lastHealth, lastHealth.duration(to: clock.now) <= .seconds(5) else { return fail("ended") }
            send("renew")
        } else if let deadline, clock.now >= deadline {
            fail("expired")
        }
    }

    private func send(_ type: String, fields: [String: Any] = [:]) {
        guard let host, !requestID.isEmpty else { return }
        let id = requestID
        var payload = fields
        payload["type"] = type
        payload["requestId"] = id
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload) else { return fail("ended") }
        let previous = pendingCommand
        pendingCommand = Task { [weak self] in
            await previous?.value
            guard !Task.isCancelled, self?.requestID == id else { return }
            if await !host.sendComputerTakeover(data), self?.requestID == id {
                self?.fail("ended", notify: false)
            }
        }
    }

    func sendText(_ text: String) {
        guard phase == .active, !text.isEmpty else { return }
        sendPlayer(["type": "takeover_input", "input": ["type": "type", "text": String(text.prefix(512))]])
    }

    func sendKey(_ key: String) {
        guard phase == .active, !key.isEmpty else { return }
        sendPlayer(["type": "takeover_input", "input": ["type": "key", "key": key]])
    }

    private func sendPlayer(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8)
        else { return fail("ended") }
        bridge.sendRawJSON(text)
    }

    private func notifyClosed() {
        guard let host, let data = try? JSONSerialization.data(withJSONObject: ["type": "close", "requestId": requestID])
        else { return }
        Task { _ = await host.sendComputerTakeover(data) }
    }

    private func fail(_ reason: String, notify: Bool = true) {
        if notify {
            notifyClosed()
        }
        reset(.ended)
        self.reason = reason
    }

    private func reset(_ phase: Phase) {
        requestID = ""
        pendingCommand?.cancel()
        pendingCommand = nil
        firstFrame = false
        channelOpen = false
        readySent = false
        lastHealth = nil
        deadline = nil
        clickRefused = false
        reason = ""
        bridge.acceptsTouches = false
        bridge.tearDown()
        self.phase = phase
    }
}

struct ComputerTakeoverView: View {
    let controller: ComputerTakeoverController

    private var status: LocalizedStringKey {
        switch controller.phase {
        case .requesting: "computer_takeover_approve"
        case .connecting: "computer_takeover_connecting"
        case .active: controller.clickRefused ? "computer_takeover_refused" : "computer_takeover_tap"
        case .returning: "computer_takeover_returning"
        default:
            switch controller.reason {
            case "denied": "computer_takeover_denied"
            case "busy": "computer_takeover_busy"
            case "unavailable": "computer_takeover_unavailable"
            default: "computer_takeover_ended"
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("computer_takeover_close", action: controller.close)
                    .accessibilityIdentifier("computer-takeover-close")
                Text("computer_takeover_window").font(.headline)
                Spacer()
                if controller.phase == .active {
                    Button("computer_takeover_return", action: controller.returnToAgent)
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("computer-takeover-return")
                }
            }
            .padding()
            if [.connecting, .active, .returning].contains(controller.phase) {
                BrowserLiveWebView(bridge: controller.bridge, allowsTouches: true)
                    .accessibilityIdentifier("computer-takeover-player")
                if controller.phase == .active {
                    ComputerTakeoverInputBar(
                        onSendText: controller.sendText,
                        onSendKey: controller.sendKey
                    )
                }
                Text(status).font(.footnote).foregroundStyle(.secondary).padding()
            } else {
                Text(status).foregroundStyle(.secondary).padding()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .accessibilityIdentifier("computer-takeover-view")
    }
}

private struct ComputerTakeoverInputBar: View {
    let onSendText: (String) -> Void
    let onSendKey: (String) -> Void
    @Environment(\.mobileTheme) private var mobileTheme
    @State private var draft = ""

    private let quickKeys: [(label: String, key: String)] = [
        ("Enter", "Enter"),
        ("⌫", "Backspace"),
        ("Tab", "Tab"),
        ("Esc", "Escape")
    ]

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                TextField("computer_takeover_input_placeholder", text: $draft)
                    .textFieldStyle(.plain)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(12)))
                    .submitLabel(.send)
                    .onSubmit(submit)
                    .accessibilityIdentifier("computer-takeover-text-input")
                Button("发送", action: submit)
                    .buttonStyle(.borderedProminent)
                    .disabled(draft.isEmpty)
                    .accessibilityIdentifier("computer-takeover-send-text")
            }
            HStack(spacing: 8) {
                ForEach(quickKeys, id: \.key) { item in
                    Button(item.label) {
                        onSendKey(item.key)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                Spacer()
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    private func submit() {
        guard !draft.isEmpty else { return }
        onSendText(draft)
        draft = ""
    }
}
