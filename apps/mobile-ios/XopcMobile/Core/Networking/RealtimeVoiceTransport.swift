// swiftlint:disable file_length
import Foundation
import Network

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
    case reconnecting(Int)
}

struct RealtimeVoiceLiveness {
    static let maximumProbeIntervalMs = 5000

    enum Probe: Equatable { case ping, wait, disconnected }

    private(set) var lastActivity: TimeInterval = 0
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

    mutating func markPingSent(now: TimeInterval) {
        if pingAt == nil {
            pingAt = now
        }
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
    static let resumeRetryDelaysMs: [Int] = [300, 600, 1200, 2400, 4000, 5000]
    private static let bootstrapControlTypes: Set<String> = ["session.start", "session.resume"]

    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private var readyTimeoutTask: Task<Void, Never>?
    private var pathProbeTask: Task<Void, Never>?
    private var pathUpdateTask: Task<Void, Never>?
    private var pathUpdateContinuation: AsyncStream<(String, Bool)>.Continuation?
    private var pathMonitor: NWPathMonitor?
    private var lastPathSignature: String?
    private var audioQueue: Task<Void, Never>?
    private var continuation: AsyncThrowingStream<RealtimeVoiceIncoming, Error>.Continuation?
    private var session: RealtimeVoiceSession?
    private var currentConnectionEpoch: UInt16 = 1
    private var heartbeatIntervalMs = 15000
    private var eventSequence = 0
    private var audioSequence: UInt32 = 0
    private var uplinkStreamId: UInt32 = 1
    private var uplinkTimestampMs: UInt32 = 0
    private var inputSequence: UInt32 = 0
    private var inputStarted = false
    private var streamToResponse: [UInt32: String] = [:]
    private var streamOrder: [UInt32] = []
    private var cancelledResponses: Set<String> = []
    private var activeResponseId: String?
    private var lastPlayedDurationMs = 0
    private var remainder = Data()
    private var pendingAudioBytes = 0
    private var inputEpoch = 0
    private var inputMuted = false
    private var muteRevision = 0
    private var sessionStartSent = false
    private var hasBeenReady = false
    private var explicitlyStopped = false
    private var ready = false
    private var closed = true
    private var liveness = RealtimeVoiceLiveness(now: 0)
    private var streamEpoch = 0

    struct SocketAuth: Sendable {
        let token: String?
        let isCloud: Bool
        let clientCapabilities: RealtimeVoiceClientCapabilities?
    }

    static func resumeDeadlineOffsetMs(graceMs: Int) -> Int {
        max(5000, graceMs - 1500)
    }

    func connect(
        origin: URL,
        session: RealtimeVoiceSession,
        networkSession: URLSession,
        preferProxy: Bool = false,
        authorizationToken: String? = nil,
        isCloud: Bool = false,
        clientCapabilities: RealtimeVoiceClientCapabilities? = nil
    ) throws -> AsyncThrowingStream<RealtimeVoiceIncoming, Error> {
        guard session.supportsVoiceMedia else { throw RealtimeVoiceTransportError.protocolMismatch }
        let availableRoutes = try Self.webSocketRoutes(origin: origin, session: session)
        let routes = preferProxy ? Array(availableRoutes.reversed()) : availableRoutes
        close()
        streamEpoch += 1
        let currentEpoch = streamEpoch
        self.session = session
        currentConnectionEpoch = session.connectionEpoch
        heartbeatIntervalMs = 15000
        sessionStartSent = false
        hasBeenReady = false
        explicitlyStopped = false
        eventSequence = 0
        audioSequence = 0
        uplinkStreamId = 1
        uplinkTimestampMs = 0
        inputSequence = 0
        inputStarted = false
        streamToResponse.removeAll()
        streamOrder.removeAll()
        cancelledResponses.removeAll()
        activeResponseId = nil
        lastPlayedDurationMs = 0
        remainder.removeAll()
        pendingAudioBytes = 0
        inputEpoch += 1
        inputMuted = false
        closed = false
        let auth = SocketAuth(token: authorizationToken, isCloud: isCloud, clientCapabilities: clientCapabilities)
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
        if !Self.bootstrapControlTypes.contains(type) {
            guard ready else { throw RealtimeVoiceTransportError.disconnected }
        }
        recordOutgoingControl(type: type, payload: payload)
        let message = RealtimeVoiceControlMessage(
            protocolVersion: RealtimeVoiceProtocol.version,
            type: type,
            payload: payload
        )
        let data = try JSONEncoder().encode(message)
        guard let text = String(data: data, encoding: .utf8) else { throw RealtimeVoiceProtocolError.invalidEvent }
        if type == "input.mute", let muted = payload.muted {
            try await sendMuteControl(text: text, muted: muted, socket: socket)
        } else {
            try await socket.send(.string(text))
        }
    }

    private func recordOutgoingControl(type: String, payload: RealtimeVoiceControlPayload) {
        if type == "session.stop" {
            explicitlyStopped = true
        } else if type == "response.audio.played", let responseId = payload.responseId, let playedMs = payload.playedDurationMs {
            if activeResponseId == responseId {
                lastPlayedDurationMs = max(lastPlayedDurationMs, playedMs)
            }
        } else if type == "response.stop_playback" || type == "barge_in.local", let responseId = payload.responseId {
            recordCancelledResponse(responseId)
        }
    }

    private func sendMuteControl(text: String, muted: Bool, socket: URLSessionWebSocketTask) async throws {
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
            advanceUplinkStream()
        }
        do {
            try await socket.send(.string(text))
        } catch {
            if streamEpoch == epoch, !closed {
                triggerSocketDisconnect(socket: socket, epoch: epoch)
            }
            throw error
        }
        if streamEpoch == epoch, muteRevision == revision, !closed {
            inputMuted = muted
        }
    }

    func sendAudio(_ bytes: Data) throws {
        guard ready, !closed, session != nil else { throw RealtimeVoiceTransportError.disconnected }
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
                connectionEpoch: currentConnectionEpoch,
                streamId: uplinkStreamId,
                sequence: inputSequence,
                timestampMs: uplinkTimestampMs,
                codec: .pcmS16LE,
                start: !inputStarted,
                audio: audio
            )
            uplinkTimestampMs &+= 20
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
        explicitlyStopped = true
        receiveTask?.cancel()
        receiveTask = nil
        stopActiveWatchdogs()
        audioQueue?.cancel()
        audioQueue = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session = nil
        pendingAudioBytes = 0
        remainder.removeAll()
        streamToResponse.removeAll()
        streamOrder.removeAll()
        cancelledResponses.removeAll()
        activeResponseId = nil
        lastPlayedDurationMs = 0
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

    private func stopActiveWatchdogs() {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        pingTask?.cancel()
        pingTask = nil
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        pathProbeTask?.cancel()
        pathProbeTask = nil
        pathUpdateContinuation?.finish()
        pathUpdateContinuation = nil
        pathUpdateTask?.cancel()
        pathUpdateTask = nil
        pathMonitor?.cancel()
        pathMonitor = nil
        lastPathSignature = nil
    }

    private func advanceUplinkStream() {
        uplinkStreamId = uplinkStreamId == UInt32.max ? 1 : uplinkStreamId + 1
        inputSequence = 0
        inputStarted = false
    }

    private func registerStream(streamId: UInt32, responseId: String) {
        if streamToResponse[streamId] == nil {
            if streamOrder.count >= 1024, let oldest = streamOrder.first {
                streamOrder.removeFirst()
                streamToResponse.removeValue(forKey: oldest)
            }
            streamOrder.append(streamId)
        }
        streamToResponse[streamId] = responseId
    }

    private func recordCancelledResponse(_ responseId: String) {
        if cancelledResponses.count >= 2048 {
            cancelledResponses.removeAll()
        }
        cancelledResponses.insert(responseId)
    }

    private func triggerSocketDisconnect(socket: URLSessionWebSocketTask, epoch: Int) {
        guard streamEpoch == epoch, !closed, self.socket === socket else { return }
        socket.cancel(with: .goingAway, reason: nil)
    }

    private func run(
        routes: [URL],
        session: RealtimeVoiceSession,
        networkSession: URLSession,
        epoch: Int,
        auth: SocketAuth
    ) async {
        var initialConnected = false
        for route in routes {
            guard !Task.isCancelled, !closed, streamEpoch == epoch else { return }
            do {
                try await receiveInitial(route: route, session: session, networkSession: networkSession, epoch: epoch, auth: auth)
                guard streamEpoch == epoch else { return }
                close()
                return
            } catch {
                guard streamEpoch == epoch, !closed else { return }
                stopActiveWatchdogs()
                socket?.cancel(with: .goingAway, reason: nil)
                socket = nil
                let isProtocolError = error is RealtimeVoiceProtocolError
                    || error as? RealtimeVoiceTransportError == .protocolMismatch
                if hasBeenReady {
                    initialConnected = true
                    if !explicitlyStopped, !isProtocolError, !session.resumeToken.isEmpty {
                        break
                    }
                    continuation?.finish(throwing: error)
                    close()
                    return
                }
                // Once sent, the single-use ticket cannot authenticate a second socket.
                if sessionStartSent || isProtocolError || route == routes.last {
                    continuation?.finish(throwing: error)
                    close()
                    return
                }
                eventSequence = 0
                audioSequence = 0
            }
        }

        guard initialConnected, streamEpoch == epoch, !closed, !explicitlyStopped else { return }
        await runResumeLoop(routes: routes, session: session, networkSession: networkSession, epoch: epoch, auth: auth)
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func runResumeLoop(
        routes: [URL],
        session: RealtimeVoiceSession,
        networkSession: URLSession,
        epoch: Int,
        auth: SocketAuth
    ) async {
        while !Task.isCancelled, streamEpoch == epoch, !closed, !explicitlyStopped {
            ready = false
            stopActiveWatchdogs()
            audioQueue?.cancel()
            audioQueue = nil
            inputEpoch += 1
            pendingAudioBytes = 0
            remainder.removeAll()

            let graceWindowSeconds = Double(Self.resumeDeadlineOffsetMs(graceMs: session.resumeGraceMs)) / 1000.0
            let deadline = ProcessInfo.processInfo.systemUptime + graceWindowSeconds
            var resumedSuccessfully = false
            var resumeRejected = false

            for (attemptIndex, delayMs) in Self.resumeRetryDelaysMs.enumerated() {
                guard !Task.isCancelled, streamEpoch == epoch, !closed, !explicitlyStopped else { return }
                guard ProcessInfo.processInfo.systemUptime < deadline else { break }
                continuation?.yield(.reconnecting(attemptIndex + 1))
                try? await Task.sleep(for: .milliseconds(delayMs))
                guard !Task.isCancelled, streamEpoch == epoch, !closed, !explicitlyStopped else { return }
                guard ProcessInfo.processInfo.systemUptime < deadline else { break }

                let orderedRoutes = attemptIndex.isMultiple(of: 2) ? routes : Array(routes.reversed())
                for route in orderedRoutes {
                    guard !Task.isCancelled, streamEpoch == epoch, !closed, !explicitlyStopped else { return }
                    guard ProcessInfo.processInfo.systemUptime < deadline else { break }
                    do {
                        try await receiveResumed(
                            route: route,
                            session: session,
                            networkSession: networkSession,
                            epoch: epoch,
                            auth: auth
                        )
                        guard streamEpoch == epoch else { return }
                        close()
                        return
                    } catch {
                        guard streamEpoch == epoch, !closed else { return }
                        let closeCode = socket?.closeCode.rawValue ?? 0
                        stopActiveWatchdogs()
                        socket?.cancel(with: .goingAway, reason: nil)
                        socket = nil

                        let isProtocolError = error is RealtimeVoiceProtocolError
                            || error as? RealtimeVoiceTransportError == .protocolMismatch
                        if isProtocolError {
                            continuation?.finish(throwing: error)
                            close()
                            return
                        }
                        if closeCode == 4401 {
                            resumeRejected = true
                            break
                        }
                        if ready {
                            // Connected via session.resumed and later disconnected again; restart outer grace loop.
                            resumedSuccessfully = true
                            break
                        }
                    }
                }
                if resumedSuccessfully || resumeRejected {
                    break
                }
            }

            if !resumedSuccessfully || resumeRejected {
                if streamEpoch == epoch, !closed {
                    continuation?.finish(throwing: RealtimeVoiceTransportError.disconnected)
                    close()
                }
                return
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

    private func receiveInitial(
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
        let startPayload = RealtimeVoiceControlPayload(
            sessionId: session.sessionId,
            ticket: session.ticket,
            clientCapabilities: auth.clientCapabilities
        )
        let start = RealtimeVoiceControlMessage(
            protocolVersion: RealtimeVoiceProtocol.version,
            type: "session.start",
            payload: startPayload
        )
        let data = try JSONEncoder().encode(start)
        guard let text = String(data: data, encoding: .utf8) else { throw RealtimeVoiceProtocolError.invalidEvent }
        try await socket.send(.string(text))
        guard streamEpoch == epoch, !closed else { throw CancellationError() }
        sessionStartSent = true
        try await readLoop(socket: socket, session: session, epoch: epoch)
    }

    private func receiveResumed(
        route: URL,
        session: RealtimeVoiceSession,
        networkSession: URLSession,
        epoch: Int,
        auth: SocketAuth
    ) async throws {
        let request = try await makeSocketRequest(route: route, ticket: session.resumeToken, auth: auth)
        guard streamEpoch == epoch, !closed else { throw CancellationError() }
        let socket = networkSession.webSocketTask(with: request)
        self.socket = socket
        socket.resume()
        readyTimeoutTask = Task {
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, !ready, !closed, self.socket === socket else { return }
            socket.cancel(with: .goingAway, reason: nil)
        }
        let resumePayload = RealtimeVoiceControlPayload(
            sessionId: session.sessionId,
            resumeToken: session.resumeToken,
            lastServerSeq: eventSequence,
            activeResponseId: activeResponseId,
            playedDurationMs: activeResponseId != nil ? lastPlayedDurationMs : nil,
            clientCapabilities: auth.clientCapabilities
        )
        let resumeMessage = RealtimeVoiceControlMessage(
            protocolVersion: RealtimeVoiceProtocol.version,
            type: "session.resume",
            payload: resumePayload
        )
        let data = try JSONEncoder().encode(resumeMessage)
        guard let text = String(data: data, encoding: .utf8) else { throw RealtimeVoiceProtocolError.invalidEvent }
        try await socket.send(.string(text))
        guard streamEpoch == epoch, !closed else { throw CancellationError() }
        try await readLoop(socket: socket, session: session, epoch: epoch)
    }

    private func readLoop(socket: URLSessionWebSocketTask, session: RealtimeVoiceSession, epoch: Int) async throws {
        while !Task.isCancelled, !closed {
            let message = try await socket.receive()
            guard streamEpoch == epoch, !closed else { throw CancellationError() }
            switch message {
            case let .string(text):
                let event = try RealtimeVoiceProtocol.decodeEvent(Data(text.utf8))
                try receiveEvent(event, session: session)
            case let .data(data):
                let frame = try RealtimeVoiceProtocol.decodeDownlink(data)
                guard ready, frame.connectionEpoch == currentConnectionEpoch,
                      frame.sequence == audioSequence + 1
                else { throw RealtimeVoiceTransportError.protocolMismatch }
                audioSequence = frame.sequence
                _ = liveness.receive(now: ProcessInfo.processInfo.systemUptime)
                guard let responseID = streamToResponse[frame.streamId],
                      !cancelledResponses.contains(responseID)
                else { continue }
                continuation?.yield(.audio(RealtimeVoiceDownlinkFrame(
                    connectionEpoch: frame.connectionEpoch,
                    responseID: responseID,
                    streamId: frame.streamId,
                    codec: frame.codec,
                    sequence: frame.sequence,
                    mediaTimestampMs: Double(frame.timestampMs),
                    audio: frame.payload
                )))
            @unknown default:
                throw RealtimeVoiceTransportError.protocolMismatch
            }
        }
    }

    static func isValidEventSequence(
        eventSeq: Int,
        lastSeq: Int,
        eventType: String,
        isResumingHandshake: Bool
    ) -> Bool {
        guard eventSeq > lastSeq else { return false }
        if isResumingHandshake || eventType == "session.resumed" {
            return true
        }
        return eventSeq == lastSeq + 1
    }

    private func receiveEvent(_ event: RealtimeVoiceEvent, session: RealtimeVoiceSession) throws {
        let isResumingHandshake = hasBeenReady && !ready
        guard event.sessionId == session.sessionId,
              Self.isValidEventSequence(
                  eventSeq: event.seq,
                  lastSeq: eventSequence,
                  eventType: event.type,
                  isResumingHandshake: isResumingHandshake
              )
        else {
            throw RealtimeVoiceTransportError.protocolMismatch
        }
        eventSequence = event.seq
        let uptime = ProcessInfo.processInfo.systemUptime
        switch event.type {
        case "session.ready":
            try handleReadyEvent(event, session: session, uptime: uptime)
        case "session.resumed":
            try handleResumedEvent(event, uptime: uptime)
        default:
            trackStreamAndResponseState(event)
            if let latency = liveness.receive(now: uptime, pong: event.type == "session.pong") {
                continuation?.yield(.latency(latency))
            }
        }
        continuation?.yield(.event(event))
        if event.type == "session.closed" || (event.type == "session.error" && event.payload.recoverable != true) {
            explicitlyStopped = true
            close()
        }
    }

    private func handleReadyEvent(_ event: RealtimeVoiceEvent, session: RealtimeVoiceSession, uptime: TimeInterval) throws {
        guard !ready,
              event.payload.connectionEpoch == currentConnectionEpoch,
              event.payload.route?.engine == session.route.engine
        else { throw RealtimeVoiceTransportError.protocolMismatch }
        ready = true
        hasBeenReady = true
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        heartbeatIntervalMs = event.payload.heartbeatIntervalMs ?? 15000
        liveness = RealtimeVoiceLiveness(now: uptime)
        startHeartbeat(intervalMs: heartbeatIntervalMs)
        startPathMonitoring(epoch: streamEpoch)
    }

    private func handleResumedEvent(_ event: RealtimeVoiceEvent, uptime: TimeInterval) throws {
        guard !ready,
              let newEpoch = event.payload.connectionEpoch,
              newEpoch > currentConnectionEpoch
        else { throw RealtimeVoiceTransportError.protocolMismatch }
        currentConnectionEpoch = newEpoch
        audioSequence = 0
        advanceUplinkStream()
        remainder.removeAll()
        ready = true
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        liveness = RealtimeVoiceLiveness(now: uptime)
        startHeartbeat(intervalMs: heartbeatIntervalMs)
        startPathMonitoring(epoch: streamEpoch)
    }

    private func trackStreamAndResponseState(_ event: RealtimeVoiceEvent) {
        if event.type == "response.created" || event.type == "response.audio.started",
           let streamId = event.payload.streamId,
           let responseId = event.payload.responseId
        {
            registerStream(streamId: streamId, responseId: responseId)
        }
        if event.type == "response.created", let responseId = event.payload.responseId {
            activeResponseId = responseId
            lastPlayedDurationMs = 0
        } else if event.type == "response.done" || event.type == "response.cancelled",
                  let responseId = event.payload.responseId
        {
            if event.type == "response.cancelled" {
                recordCancelledResponse(responseId)
            }
            if activeResponseId == responseId {
                activeResponseId = nil
            }
        }
    }

    private func startHeartbeat(intervalMs: Int) {
        heartbeatTask?.cancel()
        let interval = min(RealtimeVoiceLiveness.maximumProbeIntervalMs, max(1000, intervalMs))
        let epoch = streamEpoch
        heartbeatTask = Task {
            while !Task.isCancelled, !closed {
                try? await Task.sleep(for: .milliseconds(interval))
                guard !Task.isCancelled, !closed, epoch == streamEpoch, ready else { return }
                switch liveness.probe(now: ProcessInfo.processInfo.systemUptime) {
                case .disconnected:
                    if let activeSocket = socket {
                        triggerSocketDisconnect(socket: activeSocket, epoch: epoch)
                    } else {
                        continuation?.finish(throwing: RealtimeVoiceTransportError.disconnected)
                        close()
                    }
                    return
                case .ping:
                    // A stalled socket write must not suspend the watchdog.
                    pingTask?.cancel()
                    pingTask = Task { await sendHeartbeat(epoch: epoch) }
                case .wait: break
                }
            }
        }
    }

    private func sendHeartbeat(epoch: Int) async {
        guard !Task.isCancelled, epoch == streamEpoch, !closed, ready else { return }
        let activeSocket = socket
        do {
            try await send("session.ping")
        } catch {
            guard !Task.isCancelled, !(error is CancellationError), epoch == streamEpoch, !closed else { return }
            if let activeSocket {
                triggerSocketDisconnect(socket: activeSocket, epoch: epoch)
            }
        }
    }

    private func startPathMonitoring(epoch: Int) {
        pathMonitor?.cancel()
        pathUpdateContinuation?.finish(); pathUpdateContinuation = nil
        pathUpdateTask?.cancel(); pathUpdateTask = nil
        pathProbeTask?.cancel(); pathProbeTask = nil
        lastPathSignature = nil
        let (stream, pathContinuation) = AsyncStream<(String, Bool)>.makeStream()
        pathUpdateContinuation = pathContinuation
        pathUpdateTask = Task { [weak self] in
            for await (signature, isUnsatisfied) in stream {
                guard !Task.isCancelled else { return }
                await self?.handlePathUpdate(signature: signature, isUnsatisfied: isUnsatisfied, epoch: epoch)
            }
        }
        let monitor = NWPathMonitor()
        pathMonitor = monitor
        monitor.pathUpdateHandler = { path in
            pathContinuation.yield((Self.pathSignature(for: path), path.status == .unsatisfied))
        }
        monitor.start(queue: DispatchQueue(label: "ai.xopc.voice.path-monitor", qos: .utility))
    }

    private func handlePathUpdate(signature: String, isUnsatisfied: Bool, epoch: Int) {
        guard streamEpoch == epoch, !closed, ready else { return }
        guard let previous = lastPathSignature else {
            lastPathSignature = signature
            return
        }
        guard previous != signature else { return }
        lastPathSignature = signature
        let probeStartedAt = ProcessInfo.processInfo.systemUptime
        let baselineActivity = liveness.lastActivity
        liveness.markPingSent(now: probeStartedAt)
        pingTask?.cancel()
        pingTask = Task { await sendHeartbeat(epoch: epoch) }
        pathProbeTask?.cancel()
        let probeGraceMs = isUnsatisfied ? 1500 : 3000
        let activeSocket = socket
        pathProbeTask = Task {
            try? await Task.sleep(for: .milliseconds(probeGraceMs))
            guard !Task.isCancelled, streamEpoch == epoch, !closed, ready, liveness.lastActivity <= baselineActivity else { return }
            if let activeSocket {
                triggerSocketDisconnect(socket: activeSocket, epoch: epoch)
            }
        }
    }

    static func pathSignature(status: NWPath.Status, interfaces: [(type: NWInterface.InterfaceType, name: String)]) -> String {
        let list = interfaces.map { "\($0.type):\($0.name)" }.joined(separator: ",")
        let statusName = switch status {
        case .satisfied: "satisfied"
        case .unsatisfied: "unsatisfied"
        case .requiresConnection: "requiresConnection"
        @unknown default: "unknown"
        }
        return "\(statusName)|\(list)"
    }

    private static func pathSignature(for path: NWPath) -> String {
        pathSignature(status: path.status, interfaces: path.availableInterfaces.map { ($0.type, $0.name) })
    }

    private func transmit(_ frame: Data, epoch: Int, input: Int, queuedAt: TimeInterval) async {
        guard streamEpoch == epoch, inputEpoch == input, let socket, !closed, ready else { return }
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
            guard streamEpoch == epoch, !closed else { return }
            triggerSocketDisconnect(socket: socket, epoch: epoch)
        }
    }
}

extension RealtimeVoiceTransport {
    static func webSocketRoutes(origin: URL, session: RealtimeVoiceSession) throws -> [URL] {
        guard session.protocolVersion == RealtimeVoiceProtocol.version,
              session.websocketPath == RealtimeVoiceProtocol.webSocketPath
        else {
            throw RealtimeVoiceTransportError.protocolMismatch
        }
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
            route(path: RealtimeVoiceProtocol.webSocketPath),
            route(path: "/api/realtime/v1/ws", query: RealtimeVoiceProtocol.proxyTransportQuery)
        ]
    }
}

#if DEBUG
    extension RealtimeVoiceTransport {
        func prepareForSequenceTesting(
            session: RealtimeVoiceSession,
            eventSequence: Int,
            hasBeenReady: Bool,
            ready: Bool
        ) {
            self.session = session
            currentConnectionEpoch = session.connectionEpoch
            self.eventSequence = eventSequence
            self.hasBeenReady = hasBeenReady
            self.ready = ready
            closed = false
        }

        func receiveEventForTesting(_ event: RealtimeVoiceEvent, session: RealtimeVoiceSession) throws {
            try receiveEvent(event, session: session)
        }

        var isReadyForTesting: Bool {
            ready
        }

        var eventSequenceForTesting: Int {
            eventSequence
        }
    }
#endif
