import Foundation

enum RealtimeVoiceTransportError: Error, Equatable, Sendable {
    case secureRouteRequired
    case protocolMismatch
    case disconnected
    case inputBackpressure
}

enum RealtimeVoiceIncoming: Sendable {
    case event(RealtimeVoiceEvent)
    case audio(RealtimeVoiceDownlinkFrame)
    case latency(Int)
}

struct RealtimeVoiceLiveness {
    static let maximumProbeIntervalMs = 5000

    enum Probe: Equatable { case ping, wait, disconnected }

    private var lastActivity: TimeInterval = 0
    private var pingAt: TimeInterval?

    init(now: TimeInterval) {
        lastActivity = now
    }

    mutating func receive(now: TimeInterval, pong: Bool = false) -> Int? {
        lastActivity = now
        guard pong, let sentAt = pingAt else { return nil }
        pingAt = nil
        return Int((now - sentAt) * 1000)
    }

    mutating func probe(now: TimeInterval) -> Probe {
        if now - lastActivity >= 15 {
            return .disconnected
        }
        guard pingAt == nil else { return .wait }
        pingAt = now
        return .ping
    }
}

// swiftlint:disable:next type_body_length
actor RealtimeVoiceTransport {
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private var readyTimeoutTask: Task<Void, Never>?
    private var audioQueue: Task<Void, Never>?
    private var continuation: AsyncThrowingStream<RealtimeVoiceIncoming, Error>.Continuation?
    private var session: RealtimeVoiceSession?
    private var eventSequence = 0
    private var audioSequence: UInt32 = 0
    private var inputSequence: UInt32 = 0
    private var inputStarted = false
    private var utteranceID = UUID().uuidString.lowercased()
    private var remainder = Data()
    private var pendingAudioBytes = 0
    private var inputEpoch = 0
    private var inputMuted = false
    private var muteRevision = 0
    private var sessionStartSent = false
    private var ready = false
    private var closed = true
    private var liveness = RealtimeVoiceLiveness(now: 0)
    private var streamEpoch = 0

    struct SocketAuth: Sendable {
        let token: String?
        let isCloud: Bool
    }

    func connect(origin: URL, session: RealtimeVoiceSession, networkSession: URLSession,
                 preferProxy: Bool = false, authorizationToken: String? = nil, isCloud: Bool = false) throws -> AsyncThrowingStream<RealtimeVoiceIncoming, Error>
    {
        guard session.supportsNativePCM else { throw RealtimeVoiceTransportError.protocolMismatch }
        let availableRoutes = try Self.webSocketRoutes(origin: origin, session: session)
        let routes = preferProxy ? Array(availableRoutes.reversed()) : availableRoutes
        close()
        streamEpoch += 1
        let currentEpoch = streamEpoch
        self.session = session
        sessionStartSent = false
        eventSequence = 0
        audioSequence = 0
        inputSequence = 0
        inputStarted = false
        utteranceID = UUID().uuidString.lowercased()
        remainder.removeAll()
        pendingAudioBytes = 0
        inputEpoch += 1
        inputMuted = false
        closed = false
        let auth = SocketAuth(token: authorizationToken, isCloud: isCloud)
        return AsyncThrowingStream<RealtimeVoiceIncoming, Error> { continuation in
            self.continuation = continuation
            self.receiveTask = Task {
                await self.run(routes: routes, session: session, networkSession: networkSession, epoch: currentEpoch, auth: auth)
            }
            continuation.onTermination = { @Sendable _ in
                Task { await self.close(ifEpoch: currentEpoch) }
            }
        }
    }

    func send(_ type: String, payload: RealtimeVoiceControlPayload = .init()) async throws {
        guard let socket, !closed else { throw RealtimeVoiceTransportError.disconnected }
        let message = RealtimeVoiceControlMessage(type: type, payload: payload)
        let data = try JSONEncoder().encode(message)
        guard let text = String(data: data, encoding: .utf8) else { throw RealtimeVoiceProtocolError.invalidEvent }
        if type == "input.mute", let muted = payload.muted {
            muteRevision += 1
            let revision = muteRevision
            let epoch = streamEpoch
            if !inputMuted {
                inputEpoch += 1
                pendingAudioBytes = 0
                remainder.removeAll()
            }
            inputMuted = true
            if !muted {
                utteranceID = UUID().uuidString.lowercased()
                inputSequence = 0
                inputStarted = false
            }
            do {
                try await socket.send(.string(text))
            } catch {
                if streamEpoch == epoch, !closed {
                    continuation?.finish(throwing: error)
                    close()
                }
                throw error
            }
            if streamEpoch == epoch, muteRevision == revision, !closed {
                inputMuted = muted
            }
        } else {
            try await socket.send(.string(text))
        }
    }

    func sendAudio(_ bytes: Data) throws {
        guard ready, !closed, let session else { throw RealtimeVoiceTransportError.disconnected }
        guard !inputMuted else { return }
        guard pendingAudioBytes + remainder.count + bytes.count <= 9600 else {
            throw RealtimeVoiceTransportError.inputBackpressure
        }
        let queuedAt = ProcessInfo.processInfo.systemUptime
        remainder.append(bytes)
        while remainder.count >= 640 {
            let audio = Data(remainder.prefix(640))
            remainder.removeFirst(640)
            inputSequence += 1
            let frame = try RealtimeVoiceProtocol.encodeUplink(
                connectionEpoch: session.connectionEpoch,
                utteranceID: utteranceID,
                sequence: inputSequence,
                start: !inputStarted,
                audio: audio
            )
            inputStarted = true
            pendingAudioBytes += audio.count
            let currentEpoch = streamEpoch
            let currentInput = inputEpoch
            let previous = audioQueue
            audioQueue = Task {
                await previous?.value
                await self.transmit(frame, epoch: currentEpoch, input: currentInput, queuedAt: queuedAt)
            }
        }
    }

    func inputQueueDurationMs() -> Int {
        pendingAudioBytes / 32
    }

    func close() {
        guard !closed else { return }
        closed = true
        ready = false
        receiveTask?.cancel()
        receiveTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        pingTask?.cancel()
        pingTask = nil
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        audioQueue?.cancel()
        audioQueue = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session = nil
        pendingAudioBytes = 0
        remainder.removeAll()
        continuation?.finish()
        continuation = nil
    }

    private func close(ifEpoch epoch: Int) {
        guard streamEpoch == epoch else { return }
        close()
    }

    func close(sessionID: String) {
        guard session?.sessionId == sessionID else { return }
        close()
    }

    private func run(
        routes: [URL],
        session: RealtimeVoiceSession,
        networkSession: URLSession,
        epoch: Int,
        auth: SocketAuth
    ) async {
        for route in routes {
            guard !Task.isCancelled, !closed, streamEpoch == epoch else { return }
            do {
                try await receive(route: route, session: session, networkSession: networkSession, epoch: epoch, auth: auth)
                guard streamEpoch == epoch else { return }
                close()
                return
            } catch {
                guard streamEpoch == epoch, !closed else { return }
                readyTimeoutTask?.cancel()
                readyTimeoutTask = nil
                socket?.cancel(with: .goingAway, reason: nil)
                socket = nil
                // Once sent, the single-use ticket cannot authenticate a second socket.
                if sessionStartSent || ready || error as? RealtimeVoiceTransportError == .protocolMismatch || route == routes.last {
                    continuation?.finish(throwing: error)
                    close()
                    return
                }
                eventSequence = 0
                audioSequence = 0
            }
        }
    }

    private func makeSocketRequest(route: URL, ticket: String, auth: SocketAuth) async throws -> URLRequest {
        var request = URLRequest(url: route)
        request.timeoutInterval = 15
        guard auth.isCloud else {
            return try await GatewayPairingService.shared.signedSocketRequest(request, ticket: ticket)
        }
        request.httpShouldHandleCookies = false
        if let token = auth.token, !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        request.setValue(CloudAuthClient.clientKindValue, forHTTPHeaderField: CloudAuthClient.clientKindHeader)
        return request
    }

    private func receive(
        route: URL,
        session: RealtimeVoiceSession,
        networkSession: URLSession,
        epoch: Int,
        auth: SocketAuth
    ) async throws {
        let request = try await makeSocketRequest(route: route, ticket: session.ticket, auth: auth)
        guard streamEpoch == epoch, !closed else { throw CancellationError() }
        let socket = networkSession.webSocketTask(with: request)
        self.socket = socket
        socket.resume()
        readyTimeoutTask = Task {
            try? await Task.sleep(for: .seconds(30))
            guard !Task.isCancelled, !ready, !closed, self.socket === socket else { return }
            socket.cancel(with: .goingAway, reason: nil)
        }
        let start = RealtimeVoiceControlMessage(type: "session.start", payload: .init(sessionId: session.sessionId, ticket: session.ticket))
        let data = try JSONEncoder().encode(start)
        guard let text = String(data: data, encoding: .utf8) else { throw RealtimeVoiceProtocolError.invalidEvent }
        try await socket.send(.string(text))
        guard streamEpoch == epoch, !closed else { throw CancellationError() }
        sessionStartSent = true
        while !Task.isCancelled, !closed {
            let message = try await socket.receive()
            guard streamEpoch == epoch, !closed else { throw CancellationError() }
            switch message {
            case let .string(text):
                let event = try RealtimeVoiceProtocol.decodeEvent(Data(text.utf8))
                try receiveEvent(event, session: session)
            case let .data(data):
                let frame = try RealtimeVoiceProtocol.decodeDownlink(data)
                guard ready, frame.connectionEpoch == session.connectionEpoch,
                      frame.sequence == audioSequence + 1
                else { throw RealtimeVoiceTransportError.protocolMismatch }
                audioSequence = frame.sequence
                _ = liveness.receive(now: ProcessInfo.processInfo.systemUptime)
                continuation?.yield(.audio(frame))
            @unknown default:
                throw RealtimeVoiceTransportError.protocolMismatch
            }
        }
    }

    private func receiveEvent(_ event: RealtimeVoiceEvent, session: RealtimeVoiceSession) throws {
        guard event.sessionId == session.sessionId, event.seq == eventSequence + 1 else {
            throw RealtimeVoiceTransportError.protocolMismatch
        }
        eventSequence = event.seq
        let uptime = ProcessInfo.processInfo.systemUptime
        if event.type == "session.ready" {
            guard !ready, event.payload.connectionEpoch == session.connectionEpoch,
                  event.payload.route?.engine == session.route.engine
            else { throw RealtimeVoiceTransportError.protocolMismatch }
            ready = true
            readyTimeoutTask?.cancel()
            readyTimeoutTask = nil
            liveness = RealtimeVoiceLiveness(now: uptime)
            startHeartbeat(intervalMs: event.payload.heartbeatIntervalMs ?? 15000)
        } else if let latency = liveness.receive(now: uptime, pong: event.type == "session.pong") {
            continuation?.yield(.latency(latency))
        }
        continuation?.yield(.event(event))
        if event.type == "session.closed" || event.type == "session.error" && event.payload.recoverable != true {
            close()
        }
    }

    private func startHeartbeat(intervalMs: Int) {
        heartbeatTask?.cancel()
        let interval = min(RealtimeVoiceLiveness.maximumProbeIntervalMs, max(1000, intervalMs))
        let epoch = streamEpoch
        heartbeatTask = Task {
            while !Task.isCancelled, !closed {
                try? await Task.sleep(for: .milliseconds(interval))
                guard !Task.isCancelled, !closed, epoch == streamEpoch else { return }
                switch liveness.probe(now: ProcessInfo.processInfo.systemUptime) {
                case .disconnected:
                    continuation?.finish(throwing: RealtimeVoiceTransportError.disconnected)
                    close()
                    return
                case .ping:
                    // A stalled socket write must not suspend the watchdog.
                    pingTask = Task { await sendHeartbeat(epoch: epoch) }
                case .wait: break
                }
            }
        }
    }

    private func sendHeartbeat(epoch: Int) async {
        guard !Task.isCancelled, epoch == streamEpoch, !closed else { return }
        do {
            try await send("session.ping")
        } catch {
            guard epoch == streamEpoch, !closed else { return }
            continuation?.finish(throwing: error)
            close()
        }
    }

    private func transmit(_ frame: Data, epoch: Int, input: Int, queuedAt: TimeInterval) async {
        guard streamEpoch == epoch, inputEpoch == input, let socket, !closed else { return }
        defer {
            if streamEpoch == epoch, inputEpoch == input, !closed {
                pendingAudioBytes -= 640
            }
        }
        if ProcessInfo.processInfo.systemUptime - queuedAt >= 0.3 {
            continuation?.finish(throwing: RealtimeVoiceTransportError.inputBackpressure)
            close()
            return
        }
        do {
            try await socket.send(.data(frame))
        } catch {
            guard streamEpoch == epoch else { return }
            continuation?.finish(throwing: error)
            close()
        }
    }
}

extension RealtimeVoiceTransport {
    static func webSocketRoutes(origin: URL, session: RealtimeVoiceSession) throws -> [URL] {
        guard let scheme = origin.scheme?.lowercased(), origin.host != nil else {
            throw RealtimeVoiceTransportError.secureRouteRequired
        }
        #if DEBUG
            let host = origin.host?.lowercased()
            let isLoopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
            guard scheme == "https" || scheme == "http" && isLoopback else {
                throw RealtimeVoiceTransportError.secureRouteRequired
            }
        #else
            guard scheme == "https" || scheme == "http" && XopcLinkLoopback.guardToken(for: origin) != nil else {
                throw RealtimeVoiceTransportError.secureRouteRequired
            }
        #endif
        func route(path: String, query: String? = nil) throws -> URL {
            var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
            components?.scheme = scheme == "https" ? "wss" : "ws"
            components?.path = path
            components?.percentEncodedQuery = query
            guard let url = components?.url else { throw RealtimeVoiceTransportError.secureRouteRequired }
            return url
        }
        return try [
            route(path: session.websocketPath),
            route(path: "/api/realtime/v1/ws", query: "transport=voice-v3")
        ]
    }
}
