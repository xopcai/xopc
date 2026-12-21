import Foundation
import OrderedJSON

actor RealtimeRunSocket {
    private let configuration: GatewayConfiguration
    private let session: URLSession
    private let ticket: String
    private let clientID: String
    private let runID: String
    private let conversationID: String?
    private let initialSequence: Int
    let ownerGeneration: Int
    private let onAccept: (@Sendable (RunStreamEvent) async throws -> Bool)?
    private let onBrowserPreviewFrame: (@Sendable (BrowserPreviewFrameMessage) async -> Void)?
    private let onBrowserLiveUpdated: (@Sendable (BrowserLiveUpdatedEvent) async -> Void)?
    private var browserPreviewObservers: [UUID: AsyncStream<BrowserPreviewFrameMessage>.Continuation] = [:]
    private var browserLiveObservers: [UUID: AsyncStream<BrowserLiveUpdatedEvent>.Continuation] = [:]
    private var socket: URLSessionWebSocketTask?
    private(set) var committedSequence: Int
    private(set) var syncState: SubscriptionSyncState = .synchronizing

    init(
        configuration: GatewayConfiguration,
        session: URLSession,
        ticket: String,
        clientID: String,
        runID: String,
        conversationID: String? = nil,
        initialSequence: Int = 0,
        ownerGeneration: Int = 1,
        onAccept: (@Sendable (RunStreamEvent) async throws -> Bool)? = nil,
        onBrowserPreviewFrame: (@Sendable (BrowserPreviewFrameMessage) async -> Void)? = nil,
        onBrowserLiveUpdated: (@Sendable (BrowserLiveUpdatedEvent) async -> Void)? = nil
    ) {
        self.configuration = configuration
        self.session = session
        self.ticket = ticket
        self.clientID = clientID
        self.runID = runID
        self.conversationID = conversationID
        self.initialSequence = initialSequence
        self.ownerGeneration = ownerGeneration
        self.onAccept = onAccept
        self.onBrowserPreviewFrame = onBrowserPreviewFrame
        self.onBrowserLiveUpdated = onBrowserLiveUpdated
        committedSequence = initialSequence
    }

    func browserPreviewFrames() -> AsyncStream<BrowserPreviewFrameMessage> {
        let (stream, continuation) = AsyncStream<BrowserPreviewFrameMessage>.makeStream(bufferingPolicy: .bufferingNewest(64))
        let id = UUID()
        browserPreviewObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeBrowserPreviewObserver(id) }
        }
        return stream
    }

    func browserLiveUpdates() -> AsyncStream<BrowserLiveUpdatedEvent> {
        let (stream, continuation) = AsyncStream<BrowserLiveUpdatedEvent>.makeStream(bufferingPolicy: .bufferingNewest(32))
        let id = UUID()
        browserLiveObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeBrowserLiveObserver(id) }
        }
        return stream
    }

    private func removeBrowserPreviewObserver(_ id: UUID) {
        browserPreviewObservers.removeValue(forKey: id)
    }

    private func removeBrowserLiveObserver(_ id: UUID) {
        browserLiveObservers.removeValue(forKey: id)
    }

    nonisolated func sendBrowserPreview(_ payload: [String: Any]) async throws {
        guard JSONSerialization.isValidJSONObject(payload) else {
            throw GatewayClientError.invalidResponse
        }
        let payloadData = try JSONSerialization.data(withJSONObject: payload, options: [])
        try await sendBrowserPreviewPayloadData(payloadData)
    }

    func sendBrowserPreviewPayloadData(_ payloadData: Data) async throws {
        guard let socket else { throw GatewayClientError.transport }
        guard let payloadObject = try JSONSerialization.jsonObject(with: payloadData) as? [String: Any] else {
            throw GatewayClientError.invalidResponse
        }
        let envelope: [String: Any] = [
            "protocolVersion": 2,
            "messageId": UUID().uuidString.lowercased(),
            "sentAt": Int(Date().timeIntervalSince1970 * 1000),
            "kind": "browser.preview",
            "payload": payloadObject
        ]
        guard JSONSerialization.isValidJSONObject(envelope) else {
            throw GatewayClientError.invalidResponse
        }
        let frameData = try JSONSerialization.data(withJSONObject: envelope, options: [])
        guard let text = String(data: frameData, encoding: .utf8) else {
            throw GatewayClientError.invalidResponse
        }
        try await socket.send(.string(text))
    }

    func consume(into continuation: AsyncThrowingStream<RunStreamEvent, Error>.Continuation) async throws {
        let socket = try await openSocket()
        let heartbeat = startHeartbeat()
        defer {
            heartbeat.cancel()
            socket.cancel(with: .normalClosure, reason: nil)
            self.socket = nil
        }

        var lastSequence = initialSequence
        while !Task.isCancelled {
            let data = try await withTaskCancellationHandler {
                try await socket.receiveFrameData()
            } onCancel: {
                socket.cancel(with: .goingAway, reason: nil)
            }
            if await dispatchBrowserFrame(data) {
                continue
            }
            let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: data)
            try validate(frame)
            if frame.kind == "realtime.subscribed", frame.payload.topic == topic {
                syncState = .live
                if conversationID != nil {
                    continuation.yield(RunStreamEvent(
                        name: frame.kind, sequence: 0, messageId: nil, delta: nil,
                        offset: nil, status: nil, errorMessage: nil, toolName: nil, stage: nil
                    ))
                }
                continue
            }
            guard let event = extractValidEvent(from: frame, lastSequence: lastSequence) else { continue }
            guard !Task.isCancelled else { return }
            if let onAccept, try await !onAccept(event) {
                continue
            }
            guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
            // Atomic cursor commit: advance sequence only after parsing, filtering, acceptance, and enqueue succeed.
            lastSequence = event.sequence
            committedSequence = event.sequence
            if event.isTerminal {
                continuation.finish()
                return
            }
        }
    }

    private func dispatchBrowserFrame(_ data: Data) async -> Bool {
        if let previewMessage = BrowserPreviewFrameMessage.decode(fromFrameData: data) {
            for observer in browserPreviewObservers.values {
                observer.yield(previewMessage)
            }
            if let onBrowserPreviewFrame {
                await onBrowserPreviewFrame(previewMessage)
            }
            return true
        }
        if let liveEvent = BrowserLiveUpdatedEvent.decode(fromFrameData: data) {
            for observer in browserLiveObservers.values {
                observer.yield(liveEvent)
            }
            if let onBrowserLiveUpdated {
                await onBrowserLiveUpdated(liveEvent)
            }
        }
        return false
    }

    private func openSocket() async throws -> URLSessionWebSocketTask {
        let request = try await GatewayPairingService.shared.signedSocketRequest(
            URLRequest(url: configuration.realtimeWebSocketURL()), ticket: ticket
        )
        let socket = session.webSocketTask(with: request)
        self.socket = socket
        socket.resume()
        guard let hello = try String(data: JSONEncoder().encode(helloFrame()), encoding: .utf8) else {
            throw GatewayClientError.invalidResponse
        }
        try await socket.send(.string(hello))
        return socket
    }

    private func startHeartbeat() -> Task<Void, Error> {
        Task { [weak self] in
            while !Task.isCancelled {
                try await Task.sleep(for: .seconds(15))
                try Task.checkCancellation()
                try await self?.sendPing()
            }
        }
    }

    private func extractValidEvent(from frame: RealtimeServerFrame, lastSequence: Int) -> RunStreamEvent? {
        guard frame.kind == "realtime.event",
              frame.payload.topic == topic,
              let sequence = frame.payload.seq,
              sequence > lastSequence,
              let eventName = frame.payload.event
        else {
            return nil
        }
        if let conversationID {
            guard ["run.started", "run.completed", "session.task-result", "session.agent-reaction", "session.agent-reaction.preference",
                   "session.next-turn-suggestion.changed", "session.schedule.updated", "browser.live.updated"].contains(eventName),
                frame.payload.data?.conversationId == conversationID
            else {
                return nil
            }
        }
        return frame.runEvent
    }

    private func validate(_ frame: RealtimeServerFrame) throws {
        if frame.kind == "realtime.error" {
            syncState = committedSequence > 0 ? .cached : .empty
            throw GatewayClientError.server(frame.payload.message ?? "实时连接发生错误")
        }
        if frame.kind == "realtime.gap", frame.payload.topic == topic {
            syncState = committedSequence > 0 ? .cached : .empty
            throw GatewayClientError.server("实时事件中断，正在恢复历史记录")
        }
    }

    private var topic: String {
        conversationID == nil ? "run:\(runID)" : "sessions"
    }

    private func sendPing() async throws {
        guard let socket else { return }
        let frame = RealtimeClientFrame(kind: "realtime.ping", payload: .ping)
        guard let text = try String(data: JSONEncoder().encode(frame), encoding: .utf8) else { throw GatewayClientError.invalidResponse }
        try await socket.send(.string(text))
    }

    private func helloFrame() -> RealtimeClientFrame {
        RealtimeClientFrame(
            kind: "realtime.hello",
            payload: .hello(.init(
                ticket: ticket,
                clientId: clientID,
                clientKind: "mobile",
                subscriptions: [.init(topic: topic, afterSeq: initialSequence, view: "compact")],
                capabilities: ["realtime.capability-negotiation.v1", "browser.preview.v1", "browser.managed.v1"]
            ))
        )
    }
}

extension GatewayConfiguration {
    func realtimeWebSocketURL() throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw GatewayClientError.invalidURL
        }
        switch components.scheme {
        case "http": components.scheme = "ws"
        case "https": components.scheme = "wss"
        default: throw GatewayClientError.invalidURL
        }
        components.path = "/api/realtime/v1/ws"
        components.query = nil
        components.fragment = nil
        guard let url = components.url else { throw GatewayClientError.invalidURL }
        return url
    }
}

extension URLSessionWebSocketTask {
    func receiveFrameData() async throws -> Data {
        switch try await receive() {
        case let .data(data): data
        case let .string(text): Data(text.utf8)
        @unknown default: throw GatewayClientError.invalidResponse
        }
    }
}

private struct RealtimeClientFrame: Encodable {
    let protocolVersion = 2
    let messageId = UUID().uuidString.lowercased()
    let sentAt = Int(Date().timeIntervalSince1970 * 1000)
    let kind: String
    let payload: RealtimeClientPayload
}

private enum RealtimeClientPayload: Encodable {
    case hello(RealtimeHelloPayload)
    case ping

    func encode(to encoder: Encoder) throws {
        switch self {
        case let .hello(payload): try payload.encode(to: encoder)
        case .ping: _ = encoder.container(keyedBy: EmptyCodingKeys.self)
        }
    }

    private enum EmptyCodingKeys: CodingKey {}
}

private struct RealtimeHelloPayload: Encodable {
    let ticket: String
    let clientId: String
    let clientKind: String
    let subscriptions: [RealtimeSubscription]
    let capabilities: [String]
}

private struct RealtimeSubscription: Encodable {
    let topic: String
    let afterSeq: Int
    let view: String
}

extension GatewayClient {
    func streamRun(runID: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followRun(runID, on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func streamTaskResults(conversationID: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followTaskResults(conversationID: conversationID, on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func streamSessionUnreadUpdates() -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followSessionUpdates(on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func gatewayUpdates() -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followGatewayUpdates(on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private static func followRun(_ runID: String, on host: DeviceEndpointHost, into continuation: DeviceRunSubscriptions.Continuation) async throws {
        var sequence = 0
        var failedGeneration: Int?
        let topic = "run:\(runID)"
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                let subscription = try await host.subscribeToRunStream(runID, after: sequence)
                for try await event in subscription.stream {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event), !Task.isCancelled else { return }
                    if await host.commitRunCursor(
                        topic: topic, id: subscription.id,
                        ownerGeneration: subscription.ownerGeneration, sequence: event.sequence
                    ) {
                        sequence = max(sequence, event.sequence)
                    }
                    if event.isTerminal {
                        return
                    }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followTaskResults(
        conversationID: String,
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                for try await event in try await host.subscribeToTaskResults(conversationID: conversationID) {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followSessionUpdates(
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                for try await event in try await host.subscribeToSessionUpdates() {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followGatewayUpdates(
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        var fromLive = false
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                let subscribeLive = fromLive
                fromLive = false
                for try await event in try await host.subscribeToGatewayUpdates(fromLive: subscribeLive) {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            } catch is GatewayClientError {
                fromLive = true
                let syntheticReload = RunStreamEvent(
                    name: "config.reload", sequence: 0, messageId: nil, delta: nil,
                    offset: nil, status: nil, errorMessage: nil, toolName: nil, stage: nil
                )
                guard !Task.isCancelled, case .enqueued = continuation.yield(syntheticReload) else { return }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }
}
