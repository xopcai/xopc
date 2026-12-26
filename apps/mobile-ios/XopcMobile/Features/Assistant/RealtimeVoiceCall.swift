// swiftlint:disable file_length
import Foundation
import Observation

@MainActor
@Observable
// swiftlint:disable:next type_body_length
final class RealtimeVoiceCall {
    enum Phase: Equatable { case idle, connecting, connected, recovering, paused, ending }

    private(set) var phase: Phase = .idle
    private(set) var mode: RealtimeVoiceMode = .automatic
    private(set) var name = ""
    private(set) var startedAt = Date()
    private(set) var muted = false
    private(set) var speaker = false
    private(set) var expanded = true
    private(set) var userText = ""
    private(set) var assistantText = ""
    private(set) var activity = ""
    private(set) var errorCode: String?
    private(set) var responseID = ""
    private(set) var responseStage = ""
    private(set) var taskID = ""
    private(set) var taskCancelling = false
    private(set) var networkQuality = "good"
    private(set) var route = "system"
    private(set) var clarification: ClarificationRequest?
    private var clarificationAttempt: (id: String, command: ClarificationResponseCommand)?
    private(set) var approval: RealtimeVoiceApproval?
    private(set) var respondingToIntervention = false

    private let audio = RealtimeVoiceAudio()
    private let transport = RealtimeVoiceTransport()
    private var gateway: GatewayClient?
    private var conversationID: String?
    private var session: RealtimeVoiceSession?
    private var captureTask: Task<Void, Never>?
    private var receiveTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var connectTimeoutTask: Task<Void, Never>?
    private var approvalTask: Task<Void, Never>?
    private var limitTask: Task<Void, Never>?
    private var generation = 0
    private var appliedSpeaker = false
    private var speakerTask: Task<Void, Never>?
    private var muteTask: Task<Void, Never>?
    private var reconnectAttempt = 0
    private var connectedAt: Date?
    private var responseDone = false
    private var supportedTimingMetrics: Set<String> = []
    private var firstAudioTiming = RealtimeVoiceFirstAudioTiming()
    private var speakingUtteranceIDs: Set<String> = []
    private var receivedMilliseconds = 0
    private var playedMilliseconds = 0
    private var congested = false
    private var disconnectReason: String?
    private var releaseInProgress = false

    private var logicalCallID = UUID().uuidString

    func start(conversationID: String, mode: RealtimeVoiceMode, name: String, gateway: GatewayClient) async {
        guard phase == .idle else { expanded = true; return }
        self.conversationID = conversationID
        self.mode = mode
        self.name = name
        self.gateway = gateway
        logicalCallID = UUID().uuidString
        startedAt = Date()
        expanded = true
        muted = false
        speaker = false
        appliedSpeaker = false
        reconnectAttempt = 0
        userText = ""
        assistantText = ""
        await open(recovering: false)
    }

    func minimize() {
        expanded = false
    }

    func expand() {
        expanded = true
    }

    func resume() async {
        while releaseInProgress {
            try? await Task.sleep(for: .milliseconds(50))
            guard !Task.isCancelled else { return }
        }
        guard phase == .paused || phase == .recovering else { return }
        reconnectTask?.cancel()
        reconnectTask = nil
        await open(recovering: true)
    }

    func resumeAfterInterruption() async {
        guard phase == .paused, errorCode == "AUDIO_INTERRUPTED" else { return }
        await resume()
    }

    func setMuted(_ value: Bool) {
        guard phase == .connected, muted != value else { return }
        muted = value
        audio.setMuted(value)
        let previous = muteTask
        let current = generation
        muteTask = Task {
            await previous?.value
            guard current == generation, !Task.isCancelled else { return }
            try? await transport.send("input.mute", payload: .init(
                muted: value || congested || clarification != nil || approval != nil
            ))
        }
    }

    func setSpeaker(_ value: Bool) {
        guard phase == .connected, speaker != value else { return }
        speaker = value
        if errorCode == "ROUTE_CHANGE_FAILED" {
            errorCode = nil
        }
        guard speakerTask == nil else { return }
        let current = generation
        speakerTask = Task {
            defer { speakerTask = nil }
            while current == generation, speaker != appliedSpeaker {
                let requested = speaker
                do {
                    try await audio.setSpeaker(requested)
                    guard current == generation else { return }
                    appliedSpeaker = requested
                } catch {
                    guard current == generation else { return }
                    if speaker == requested {
                        speaker = appliedSpeaker
                        errorCode = "ROUTE_CHANGE_FAILED"
                    }
                }
            }
        }
    }

    func stopReply() async {
        guard !responseID.isEmpty else { return }
        let id = responseID
        responseID = ""
        responseStage = ""
        audio.flush()
        try? await transport.send("response.stop_playback", payload: .init(responseId: id))
    }

    func cancelTask() async {
        guard !taskID.isEmpty, !taskCancelling else { return }
        taskCancelling = true
        do { try await transport.send("task.cancel", payload: .init(taskId: taskID)) }
        catch { taskCancelling = false; errorCode = "NETWORK" }
    }

    func end() async {
        guard phase != .idle else { return }
        phase = .ending
        generation += 1
        reconnectTask?.cancel()
        reconnectTask = nil
        try? await transport.send("session.stop", payload: .init(reason: "user_finished"))
        await release()
        conversationID = nil
        gateway = nil
        phase = .idle
        errorCode = nil
        responseID = ""
        taskID = ""
        taskCancelling = false
        clarification = nil
        approval = nil
    }

    // swiftlint:disable:next function_body_length
    private func open(recovering: Bool) async {
        guard let gateway, let conversationID else { return }
        generation += 1
        let current = generation
        phase = recovering ? .recovering : .connecting
        connectedAt = nil
        errorCode = nil
        disconnectReason = nil
        do {
            try await audio.requestMicrophonePermission()
            guard generation == current else { return }
            scheduleConnectTimeout(for: current)
            let greeting: RealtimeVoiceSessionRequest.OpeningGreetingRequest? = mode != .natural
                ? .init(logicalCallId: logicalCallID, initiation: recovering ? "recovery" : "user") : nil
            let session = try await gateway.createRealtimeVoiceSession(conversationID: conversationID, mode: mode, openingGreeting: greeting)
            guard generation == current else {
                try? await gateway.cancelRealtimeVoiceSession(session)
                return
            }
            self.session = session
            supportedTimingMetrics = Set(session.timingMetrics ?? [])
            let stream = try await transport.connect(
                origin: gateway.configuration.baseURL,
                session: session,
                networkSession: gateway.session,
                preferProxy: recovering && reconnectAttempt % 2 == 1,
                authorizationToken: gateway.configuration.isCloud ? gateway.configuration.token : nil,
                isCloud: gateway.configuration.isCloud
            )
            guard generation == current else {
                await transport.close(sessionID: session.sessionId)
                return
            }
            let input = try audio.start(
                onPlayed: { [weak self] id, milliseconds in self?.played(id: id, milliseconds: milliseconds) },
                onInterrupted: { [weak self] in Task { await self?.pause(reason: "AUDIO_INTERRUPTED") } },
                onRoute: { [weak self] route in self?.route = route },
                onRouteFailure: { [weak self] in
                    Task { await self?.pause(reason: "route_lost", reconnect: true) }
                }
            )
            appliedSpeaker = false
            if speaker {
                do {
                    try await audio.setSpeaker(true)
                    guard generation == current else { return }
                    appliedSpeaker = true
                } catch {
                    guard generation == current else { return }
                    speaker = false
                }
            }
            captureTask = Task { await capture(input, generation: current) }
            receiveTask = Task { await consume(stream, generation: current) }
        } catch {
            guard generation == current else { return }
            await handleOpenFailure(error, recovering: recovering)
        }
    }

    private func handleOpenFailure(_ error: any Error, recovering: Bool) async {
        if recovering, case .voiceSessionConflict = error as? GatewayClientError {
            await pause(reason: "NETWORK", reconnect: true)
            return
        }
        let reason = (error as? RealtimeVoiceAudioError)?.code
            ?? (error is URLError || error as? GatewayClientError == .transport ? "NETWORK" : error.localizedDescription)
        await pause(reason: reason, reconnect: VoiceRecoveryPolicy.shouldReconnect(reason))
    }

    private func scheduleConnectTimeout(for current: Int) {
        connectTimeoutTask?.cancel()
        connectTimeoutTask = Task {
            try? await Task.sleep(for: .seconds(65))
            guard !Task.isCancelled, generation == current,
                  phase == .connecting || phase == .recovering else { return }
            await pause(reason: "CONNECT_TIMEOUT", reconnect: true)
        }
    }

    private func capture(_ stream: AsyncStream<Data>, generation: Int) async {
        for await bytes in stream {
            guard !Task.isCancelled, generation == self.generation else { return }
            if congested {
                guard await transport.inputQueueDurationMs() < 80 else { continue }
                congested = false
                networkQuality = "good"
                try? await transport.send("input.mute", payload: .init(muted: muted || clarification != nil || approval != nil))
            }
            guard phase == .connected, !muted, clarification == nil, approval == nil else { continue }
            do {
                // A burst from the audio tap measures buffered audio, not time spent waiting to send.
                try await transport.sendAudio(bytes)
            } catch RealtimeVoiceTransportError.inputBackpressure {
                congested = true
                networkQuality = "critical"
                try? await transport.send("input.mute", payload: .init(muted: true))
            } catch {
                await pause(reason: "NETWORK", reconnect: true)
                return
            }
        }
    }

    // swiftlint:disable:next cyclomatic_complexity
    private func consume(_ stream: AsyncThrowingStream<RealtimeVoiceIncoming, Error>, generation: Int) async {
        do {
            for try await incoming in stream {
                guard generation == self.generation else { return }
                switch incoming {
                case let .event(event): await handle(event)
                case let .audio(frame): await handle(frame)
                case let .latency(milliseconds):
                    if !congested {
                        networkQuality = milliseconds > 800 ? "degraded" : "good"
                    }
                }
            }
            if generation == self.generation, phase != .idle, phase != .ending {
                let reason = disconnectReason ?? "NETWORK"
                await pause(reason: reason, reconnect: VoiceRecoveryPolicy.shouldReconnect(reason))
            }
        } catch {
            if generation == self.generation, phase != .idle, phase != .ending {
                let reason: String = switch error as? RealtimeVoiceTransportError {
                case .inputBackpressure: "INPUT_DROPPED"
                case .protocolMismatch: "PROTOCOL_ERROR"
                default: error is RealtimeVoiceProtocolError ? "PROTOCOL_ERROR" : "NETWORK"
                }
                await pause(reason: reason, reconnect: VoiceRecoveryPolicy.shouldReconnect(reason))
            }
        }
    }

    private func pause(reason: String, reconnect: Bool = false) async {
        guard phase != .idle, phase != .ending else { return }
        if releaseInProgress {
            return
        }
        if let connectedAt, Date().timeIntervalSince(connectedAt) >= 30 {
            reconnectAttempt = 0
        }
        generation += 1
        let pausedGeneration = generation
        errorCode = reason
        phase = reconnect ? .recovering : .paused
        releaseInProgress = true
        await release(waitForSessionCancellation: !reconnect)
        releaseInProgress = false
        guard generation == pausedGeneration, phase != .idle, phase != .ending else { return }
        guard reconnect, reconnectAttempt < 5 else {
            phase = .paused
            return
        }
        let delay = [500, 1000, 2000, 4000, 8000][reconnectAttempt]
        reconnectAttempt += 1
        reconnectTask = Task {
            try? await Task.sleep(for: .milliseconds(delay))
            guard !Task.isCancelled, phase == .recovering else { return }
            await open(recovering: true)
        }
    }

    private func release(waitForSessionCancellation: Bool = true) async {
        let cancellation: Task<Void, Never>? = if let session, let gateway {
            // Gateway cancellation is scoped to this ticket even if a new session connects first.
            Task { _ = try? await gateway.cancelRealtimeVoiceSession(session) }
        } else {
            nil
        }
        session = nil
        let tasks = [connectTimeoutTask, approvalTask, limitTask, captureTask, receiveTask]
        defer { for task in tasks {
            task?.cancel()
        } }
        connectTimeoutTask = nil
        approvalTask = nil
        limitTask = nil
        captureTask = nil
        receiveTask = nil
        muteTask?.cancel()
        muteTask = nil
        await transport.close()
        await speakerTask?.value
        audio.stop()
        congested = false
        receivedMilliseconds = 0
        playedMilliseconds = 0
        responseDone = false
        firstAudioTiming.reset()
        supportedTimingMetrics.removeAll()
        speakingUtteranceIDs.removeAll()
        responseID = ""
        responseStage = ""
        taskID = ""
        taskCancelling = false
        activity = ""
        clarification = nil
        approval = nil
        if waitForSessionCancellation {
            await cancellation?.value
        }
    }
}

extension RealtimeVoiceCall {
    func submitClarification(action: String, submission: ClarificationSubmission? = nil) async {
        guard let clarification, let gateway, !respondingToIntervention, !clarification.isExpired else { return }
        let previous = clarificationAttempt
        let candidate = ClarificationResponseCommand(action: action, response: submission?.response, decision: submission?.decision,
                                                     expectedVersion: clarification.version, idempotencyKey: previous?.command.idempotencyKey ?? UUID().uuidString.lowercased())
        let command = previous?.id == clarification.id && previous?.command == candidate ? candidate
            : ClarificationResponseCommand(action: action, response: submission?.response, decision: submission?.decision,
                                           expectedVersion: clarification.version, idempotencyKey: UUID().uuidString.lowercased())
        clarificationAttempt = (clarification.id, command)
        let current = generation
        respondingToIntervention = true
        defer { respondingToIntervention = false }
        do {
            try await gateway.respondToRealtimeVoiceClarification(
                id: clarification.id, command: command
            )
            guard generation == current else { return }
            self.clarification = nil
            try? await transport.send("input.mute", payload: .init(muted: muted || congested || approval != nil))
        } catch {
            errorCode = error.localizedDescription
        }
    }

    func respondToApproval(approved: Bool) async {
        guard let approval, let gateway, !respondingToIntervention else { return }
        let current = generation
        respondingToIntervention = true
        defer { respondingToIntervention = false }
        do {
            try await gateway.respondToRealtimeVoiceApproval(approval, approved: approved)
            guard generation == current else { return }
            self.approval = nil
            try? await transport.send("input.mute", payload: .init(muted: muted || congested || clarification != nil))
        } catch {
            errorCode = error.localizedDescription
        }
    }
}

private extension RealtimeVoiceCall {
    func handle(_ event: RealtimeVoiceEvent) async {
        let payload = event.payload
        if event.type.hasPrefix("session.") {
            await handleSession(event.type, payload: payload)
        } else if event.type.hasPrefix("response.") {
            await handleResponse(event.type, payload: payload)
        } else if event.type.hasPrefix("task.") {
            handleTask(event.type, payload: payload)
        } else if event.type == "input.speech_started", !muted, !congested, clarification == nil, approval == nil {
            if let id = payload.utteranceId {
                speakingUtteranceIDs.insert(id)
            }
            firstAudioTiming.speechStarted()
        } else if event.type == "input.speech_stopped", !muted, !congested, clarification == nil, approval == nil {
            if let id = payload.utteranceId, speakingUtteranceIDs.remove(id) != nil, speakingUtteranceIDs.isEmpty {
                firstAudioTiming.speechStopped(Self.monotonicMilliseconds)
            }
        } else if event.type == "input.transcript.final" {
            userText = payload.text ?? ""
        }
    }

    func handleSession(_ type: String, payload: RealtimeVoiceEvent.Payload) async {
        switch type {
        case "session.ready":
            await handleSessionReady()
        case "session.error":
            let reason = payload.code ?? "SERVICE_UNAVAILABLE"
            if payload.recoverable == true {
                errorCode = reason
            } else {
                disconnectReason = reason
                await pause(reason: reason, reconnect: VoiceRecoveryPolicy.shouldReconnect(reason))
            }
        case "session.closed":
            let reason = disconnectReason ?? payload.reason ?? "NETWORK"
            await pause(reason: reason, reconnect: VoiceRecoveryPolicy.shouldReconnect(reason))
        default: break
        }
    }

    func handleSessionReady() async {
        do { try audio.ensurePlaybackReady() }
        catch {
            await pause(reason: (error as? RealtimeVoiceAudioError)?.code ?? "AUDIO_UNAVAILABLE")
            return
        }
        connectTimeoutTask?.cancel()
        connectTimeoutTask = nil
        phase = .connected
        connectedAt = Date()
        errorCode = nil
        networkQuality = "good"
        if let session, session.openingGreeting?.accepted == true {
            try? await transport.send("session.output_ready", payload: .init(connectionEpoch: session.connectionEpoch))
        }
        try? await transport.send("input.mute", payload: .init(muted: muted))
        if let maximum = session?.limits.maxSessionMs, maximum > 0 {
            let current = generation
            limitTask = Task {
                try? await Task.sleep(for: .milliseconds(maximum))
                guard !Task.isCancelled, generation == current else { return }
                await pause(reason: "TIME_LIMIT")
            }
        }
        if mode == .assistant {
            let current = generation
            approvalTask = Task {
                while !Task.isCancelled, generation == current, phase == .connected {
                    await loadApproval()
                    try? await Task.sleep(for: .seconds(3))
                }
            }
        }
    }

    func loadApproval() async {
        guard let gateway, let conversationID else { return }
        do {
            let next = try await gateway.fetchRealtimeVoiceApprovals(conversationID: conversationID).first
            guard phase == .connected else { return }
            if next?.id != approval?.id {
                approval = next
                try? await transport.send("input.mute", payload: .init(muted: muted || congested || clarification != nil || next != nil))
            }
        } catch {
            // Approval polling is best-effort; a transient fetch failure does not end a call.
        }
    }

    // Protocol dispatch keeps each response event explicit.
    // swiftlint:disable:next cyclomatic_complexity
    func handleResponse(_ type: String, payload: RealtimeVoiceEvent.Payload) async {
        switch type {
        case "response.created":
            if let errorCode, ["INPUT_DROPPED", "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE", "RESPONSE_FAILED", "NO_RESPONSE_AUDIO"].contains(errorCode) {
                self.errorCode = nil
            }
            guard responseID.isEmpty || responseID == payload.responseId else {
                if let id = payload.responseId {
                    try? await transport.send("response.stop_playback", payload: .init(responseId: id))
                }
                return
            }
            responseID = payload.responseId ?? ""
            firstAudioTiming.created(responseID)
            assistantText = ""
            activity = ""
            responseStage = "thinking"
            receivedMilliseconds = 0
            playedMilliseconds = 0
            responseDone = false
        case "response.text.delta" where payload.responseId == responseID:
            assistantText = String((assistantText + (payload.delta ?? "")).suffix(32000))
        case "response.audio.started" where payload.format?.sampleRate != 24000:
            await pause(reason: "UNSUPPORTED_FORMAT")
        case "response.clarification" where payload.responseId == responseID:
            clarification = ClarificationRequest(id: payload.requestId ?? "", conversationId: conversationID ?? "",
                                                 kind: payload.kind ?? "input", status: "open", question: payload.question ?? "",
                                                 choiceDetails: payload.choiceDetails, interactionMode: payload.interactionMode,
                                                 recommendedChoiceId: payload.recommendedChoiceId, approval: payload.approval,
                                                 version: payload.version ?? 1, expiresAt: payload.expiresAt)
            try? await transport.send("input.mute", payload: .init(muted: true))
        case "response.cancelled" where payload.responseId == responseID:
            audio.flush()
            finishResponse()
        case "response.done" where payload.responseId == responseID:
            responseDone = true
            if payload.audio == false, !assistantText.isEmpty, responseID != session?.openingGreeting?.greetingResponseId {
                errorCode = "NO_RESPONSE_AUDIO"
            }
            if playedMilliseconds >= receivedMilliseconds {
                finishResponse()
            }
        default: break
        }
    }

    func handleTask(_ type: String, payload: RealtimeVoiceEvent.Payload) {
        switch type {
        case "task.created":
            taskID = payload.taskId ?? ""
            taskCancelling = false
        case "task.activity" where payload.taskId == taskID:
            activity = payload.status == "running" ? payload.toolName ?? "" : ""
        case "task.done" where payload.taskId == taskID:
            taskID = ""
            taskCancelling = false
            activity = ""
        default: break
        }
    }

    func handle(_ frame: RealtimeVoiceDownlinkFrame) async {
        guard !responseID.isEmpty, frame.responseID == responseID else { return }
        let receivedMs = firstAudioTiming.received(frame.responseID, now: Self.monotonicMilliseconds)
        receivedMilliseconds += 20
        responseStage = playedMilliseconds > 0 ? "speaking" : "buffering"
        do {
            try audio.enqueue(responseID: frame.responseID, pcm: frame.audio)
            let bufferedMs = firstAudioTiming.buffered(frame.responseID, now: Self.monotonicMilliseconds)
            reportFirstAudioMetrics(id: frame.responseID, receivedMs: receivedMs, bufferedMs: bufferedMs)
        } catch {
            await pause(reason: "PLAYBACK_FAILED")
        }
    }

    static var monotonicMilliseconds: Double {
        ProcessInfo.processInfo.systemUptime * 1000
    }

    func reportFirstAudioMetrics(id: String, receivedMs: Double?, bufferedMs: Double?) {
        guard receivedMs != nil || bufferedMs != nil else { return }
        let current = generation
        let bufferedMs = supportedTimingMetrics.contains("speech_end_to_audio_buffered") ? bufferedMs : nil
        // Scheduling is already complete; telemetry must not hold the next audio frame.
        Task {
            guard generation == current, phase == .connected else { return }
            if let receivedMs {
                try? await transport.send("session.metric", payload: .init(
                    responseId: id, metric: "speech_end_to_audio_received", durationMs: min(600_000, max(0, receivedMs))
                ))
            }
            guard generation == current, phase == .connected else { return }
            if let bufferedMs {
                try? await transport.send("session.metric", payload: .init(
                    responseId: id, metric: "speech_end_to_audio_buffered", durationMs: min(600_000, max(0, bufferedMs))
                ))
            }
        }
    }

    func played(id: String, milliseconds: Int) {
        guard id == responseID else { return }
        playedMilliseconds = milliseconds
        responseStage = "speaking"
        Task {
            try? await transport.send(
                "response.audio.played", payload: .init(responseId: id, playedDurationMs: milliseconds)
            )
        }
        if responseDone, milliseconds >= receivedMilliseconds {
            finishResponse()
        }
    }

    func finishResponse() {
        firstAudioTiming.finish(responseID)
        responseID = ""
        responseStage = ""
        activity = ""
    }
}

enum VoiceRecoveryPolicy {
    static func shouldReconnect(_ reason: String) -> Bool {
        ["NETWORK", "network", "CONNECT_TIMEOUT", "route_lost", "CAPTURE_FAILED", "PLAYBACK_FAILED", "CAPTURE_INTERRUPTED",
         "OMNI_CONNECTION_CLOSED", "OMNI_CONNECTION_FAILED"].contains(reason)
    }
}
