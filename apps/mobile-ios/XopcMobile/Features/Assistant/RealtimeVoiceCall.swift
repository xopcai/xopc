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
    private(set) var connectedDuration: TimeInterval = 0
    private(set) var connectedAt: Date?
    private(set) var muted = false
    private(set) var held = false
    private(set) var speaker = false
    private(set) var hardwareAecEnabled = false
    private(set) var usingQuicVoiceMedia = false
    private(set) var callKitActive = false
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
    private(set) var mediaQuality: RealtimeVoiceMediaQuality?
    private(set) var route = "system"
    private(set) var bargeInConfig: RealtimeVoiceSession.BargeInConfig?
    private(set) var clarification: ClarificationRequest?
    private var clarificationAttempt: (id: String, command: ClarificationResponseCommand)?
    private(set) var pendingApprovals: [RealtimeVoiceApprovalRequest] = []
    private(set) var resolvingApprovalIDs: Set<String> = []
    private(set) var artifacts: [RealtimeVoiceArtifact] = []
    private(set) var transcriptItems: [RealtimeVoiceTranscriptItem] = []
    private(set) var unreadWorkspaceCount = 0
    private(set) var respondingToIntervention = false
    private(set) var sendingAttachment = false

    var approval: RealtimeVoiceApprovalRequest? {
        pendingApprovals.first
    }

    var workspaceBadgeCount: Int {
        max(pendingApprovals.count, unreadWorkspaceCount)
    }

    func isResolvingApproval(_ requestId: String) -> Bool {
        resolvingApprovalIDs.contains(requestId)
    }

    typealias ControlSender = @Sendable (String, RealtimeVoiceControlPayload) async throws -> Void

    private let audio = RealtimeVoiceAudio()
    private let transport = RealtimeVoiceTransport()
    private let callKit: CallKitCoordinator
    private let sendControlOverride: ControlSender?
    private var gateway: GatewayClient?
    private var conversationID: String?
    private var session: RealtimeVoiceSession?
    private var captureTask: Task<Void, Never>?
    private var receiveTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var connectTimeoutTask: Task<Void, Never>?
    private var limitTask: Task<Void, Never>?
    private var playbackStallTask: Task<Void, Never>?
    private var quicDrainTask: Task<Void, Never>?
    private var generation = 0
    private var appliedSpeaker = false
    private var speakerTask: Task<Void, Never>?
    private var muteTask: Task<Void, Never>?
    private var reconnectAttempt = 0
    private var responseDone = false
    private var supportedTimingMetrics: Set<String> = []
    private var firstAudioTiming = RealtimeVoiceFirstAudioTiming()
    private var speakingUtteranceIDs: Set<String> = []
    private var receivedMilliseconds = 0
    private var playedMilliseconds = 0
    private var lastReportedPlayedMilliseconds = 0
    private var lastQuicAudioActivity: TimeInterval?
    private var deferredReplies = RealtimeVoiceDeferredReplies<DeferredItem>()
    private var isReplayingDeferred = false
    private var replayGeneration = 0
    private var replayIncomingBuffer: [DeferredItem] = []
    private var congested = false
    private var disconnectReason: String?
    private var releaseInProgress = false
    private var workspaceDrawerOpen = false

    private enum DeferredItem: Sendable {
        case event(RealtimeVoiceEvent)
        case audio(RealtimeVoiceDownlinkFrame)
    }

    private static let playbackStallTimeoutSeconds = 15
    private static let quicDrainQuietWindowSeconds: TimeInterval = 0.25
    private static let quicActivityWindowSeconds: TimeInterval = 0.5
    private static let maxArtifacts = 32
    private static let maxTranscriptItems = 100

    init(sendControl: ControlSender? = nil, callKit: CallKitCoordinator = CallKitCoordinator()) {
        sendControlOverride = sendControl
        self.callKit = callKit
        bindCallKitCallbacks()
    }

    func elapsedDuration(at date: Date = Date()) -> TimeInterval {
        if phase == .connected, let connectedAt {
            return connectedDuration + max(0, date.timeIntervalSince(connectedAt))
        }
        return connectedDuration
    }

    func start(conversationID: String, mode: RealtimeVoiceMode, name: String, gateway: GatewayClient) async {
        guard phase == .idle else { expanded = true; return }
        self.conversationID = conversationID
        self.mode = mode
        self.name = name
        self.gateway = gateway
        startedAt = Date()
        connectedDuration = 0
        connectedAt = nil
        expanded = true
        muted = false
        held = false
        speaker = false
        appliedSpeaker = false
        hardwareAecEnabled = false
        usingQuicVoiceMedia = false
        callKitActive = false
        reconnectAttempt = 0
        userText = ""
        assistantText = ""
        mediaQuality = nil
        bargeInConfig = nil
        pendingApprovals = []
        resolvingApprovalIDs = []
        artifacts = []
        transcriptItems = []
        unreadWorkspaceCount = 0
        await open(recovering: false)
    }

    func minimize() {
        expanded = false
    }

    func expand() {
        expanded = true
    }

    func setWorkspaceDrawerOpen(_ isOpen: Bool) {
        workspaceDrawerOpen = isOpen
        if isOpen {
            unreadWorkspaceCount = 0
        }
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
        applyMuteChange(value, syncToCallKit: true)
    }

    func setHeld(_ value: Bool) {
        guard phase == .connected || phase == .recovering, held != value else { return }
        applyHoldChange(value, syncToCallKit: true)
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
        let fadeMs = UInt16(clamping: bargeInConfig?.localFadeMs ?? Int(RealtimeVoiceAudio.defaultBargeInFadeMs))
        let playedFromAudio = audio.bargeInFadeOut(responseID: id, fadeMs: fadeMs)
        let playedMs = max(playedMilliseconds, playedFromAudio)
        clearActiveReplyState()
        try? await sendControl(
            "barge_in.local",
            payload: .init(
                responseId: id,
                playedDurationMs: playedMs,
                detectedAtMs: Int(Date().timeIntervalSince1970 * 1000)
            )
        )
    }

    func cancelTask() async {
        guard !taskID.isEmpty, !taskCancelling else { return }
        taskCancelling = true
        do { try await sendControl("task.cancel", payload: .init(taskId: taskID)) }
        catch { taskCancelling = false; errorCode = "NETWORK" }
    }

    func end() async {
        guard phase != .idle else { return }
        freezeConnectedDuration()
        phase = .ending
        generation += 1
        reconnectTask?.cancel()
        reconnectTask = nil
        try? await sendControl("session.stop", payload: .init(reason: "user_finished"))
        await callKit.endCall(reason: .localHangup)
        callKitActive = false
        held = false
        await release()
        conversationID = nil
        gateway = nil
        phase = .idle
        connectedDuration = 0
        connectedAt = nil
        errorCode = nil
        responseID = ""
        taskID = ""
        taskCancelling = false
        clarification = nil
        pendingApprovals = []
        resolvingApprovalIDs = []
        artifacts = []
        transcriptItems = []
        unreadWorkspaceCount = 0
        mediaQuality = nil
        bargeInConfig = nil
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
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
            let preferQuicOpus = XopcVoiceMediaBridge.isNativeAvailable
                && gateway.configuration.localIdentity.flatMap { GatewayPairingService.shared.p2pLink(profileID: $0) } != nil
            let session = try await gateway.createRealtimeVoiceSession(
                conversationID: conversationID,
                hardwareAec: true,
                preferQuicOpus: preferQuicOpus
            )
            guard generation == current else {
                try? await gateway.cancelRealtimeVoiceSession(session)
                return
            }
            self.session = session
            bargeInConfig = session.bargeIn
            supportedTimingMetrics = Set(session.timingMetrics ?? [])
            if callKit.isEffectivelyEnabled {
                if !callKit.isActive {
                    audio.configureAudioSessionForCall()
                    callKitActive = await callKit.startOutgoingCall(
                        handle: conversationID,
                        displayName: name.isEmpty ? "xopc" : name
                    )
                } else {
                    callKitActive = true
                }
            } else {
                callKitActive = false
            }
            guard generation == current else {
                if callKitActive {
                    await callKit.endCall(reason: .failed)
                    callKitActive = false
                }
                return
            }
            let input = try audio.start(
                manageAudioSessionActivation: !callKitActive,
                callKitAudioSessionActivated: callKit.isAudioSessionActive,
                onPlayed: { [weak self] id, milliseconds in self?.played(id: id, milliseconds: milliseconds) },
                onInterrupted: { [weak self] in Task { await self?.pause(reason: "AUDIO_INTERRUPTED") } },
                onRoute: { [weak self] route in self?.route = route },
                onRouteFailure: { [weak self] in
                    Task { await self?.pause(reason: "route_lost", reconnect: true) }
                }
            )
            hardwareAecEnabled = audio.hardwareAecEnabled
            if held {
                audio.setHeld(true)
            }
            let stream = try await transport.connect(
                origin: gateway.configuration.baseURL,
                session: session,
                networkSession: gateway.session,
                preferProxy: recovering && reconnectAttempt % 2 == 1,
                authorizationToken: gateway.configuration.isCloud ? gateway.configuration.token : nil,
                isCloud: gateway.configuration.isCloud,
                clientCapabilities: audio.clientCapabilities
            )
            guard generation == current else {
                await transport.close(sessionID: session.sessionId)
                return
            }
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
        if let gatewayError = error as? GatewayClientError {
            switch gatewayError {
            case .voiceSessionConflict:
                if recovering {
                    await pause(reason: "NETWORK", reconnect: true)
                } else {
                    await pause(reason: "SESSION_CONFLICT", reconnect: false)
                }
                return
            case let .voiceError(code, _):
                if recovering, code == "SESSION_CONFLICT" || code == "SESSION_PREPARING" {
                    await pause(reason: "NETWORK", reconnect: true)
                } else {
                    await pause(reason: code, reconnect: VoiceRecoveryPolicy.shouldReconnect(code))
                }
                return
            case .transport:
                await pause(reason: "NETWORK", reconnect: true)
                return
            default:
                break
            }
        }
        let reason = (error as? RealtimeVoiceAudioError)?.code
            ?? (error is URLError ? "NETWORK" : error.localizedDescription)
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
                try? await sendControl("input.mute", payload: .init(muted: isInputEffectivelyMuted))
            }
            guard phase == .connected, !muted, !held, clarification == nil else { continue }
            if usingQuicVoiceMedia, let pushResult = audio.pushCaptureToVoiceMedia(bytes) {
                if case .failed = pushResult {
                    await fallbackFromQuicVoiceMedia(reason: "uplink_push_failed")
                } else {
                    continue
                }
            }
            do {
                // A burst from the audio tap measures buffered audio, not time spent waiting to send.
                try await transport.sendAudio(bytes)
            } catch RealtimeVoiceTransportError.inputBackpressure {
                congested = true
                clearSpeakingStateForBlockedInput()
                networkQuality = "critical"
                try? await sendControl("input.mute", payload: .init(muted: true))
            } catch RealtimeVoiceTransportError.disconnected {
                // Transport may be performing seamless v4 session.resume; drop capture until ready.
                continue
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
                case let .event(event):
                    if isReplayingDeferred {
                        replayIncomingBuffer.append(.event(event))
                    } else {
                        await handle(event)
                    }
                case let .audio(frame):
                    if isReplayingDeferred {
                        replayIncomingBuffer.append(.audio(frame))
                    } else {
                        await handle(frame)
                    }
                case let .latency(milliseconds):
                    if !congested, mediaQuality == nil {
                        networkQuality = milliseconds > 800 ? "degraded" : "good"
                    }
                case .reconnecting:
                    if phase == .connected {
                        phase = .recovering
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
        freezeConnectedDuration()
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
            if callKitActive {
                await callKit.endCall(reason: .failed)
                callKitActive = false
            }
            held = false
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
        let tasks = [connectTimeoutTask, limitTask, playbackStallTask, quicDrainTask, captureTask, receiveTask]
        defer { for task in tasks {
            task?.cancel()
        } }
        connectTimeoutTask = nil
        limitTask = nil
        playbackStallTask = nil
        quicDrainTask = nil
        captureTask = nil
        receiveTask = nil
        muteTask?.cancel()
        muteTask = nil
        await transport.close()
        await speakerTask?.value
        audio.stop()
        usingQuicVoiceMedia = false
        hardwareAecEnabled = false
        congested = false
        receivedMilliseconds = 0
        playedMilliseconds = 0
        lastReportedPlayedMilliseconds = 0
        lastQuicAudioActivity = nil
        responseDone = false
        replayGeneration += 1
        isReplayingDeferred = false
        replayIncomingBuffer.removeAll()
        deferredReplies.reset()
        firstAudioTiming.reset()
        supportedTimingMetrics.removeAll()
        speakingUtteranceIDs.removeAll()
        responseID = ""
        responseStage = ""
        taskID = ""
        taskCancelling = false
        activity = ""
        clarification = nil
        pendingApprovals = []
        resolvingApprovalIDs = []
        if waitForSessionCancellation {
            await cancellation?.value
        }
    }

    private func clearActiveReplyState() {
        playbackStallTask?.cancel()
        playbackStallTask = nil
        quicDrainTask?.cancel()
        quicDrainTask = nil
        replayGeneration += 1
        isReplayingDeferred = false
        replayIncomingBuffer.removeAll()
        deferredReplies.reset()
        responseID = ""
        responseStage = ""
        responseDone = false
        receivedMilliseconds = 0
        playedMilliseconds = 0
        lastReportedPlayedMilliseconds = 0
        lastQuicAudioActivity = nil
        audio.setDucking(false)
    }

    private func freezeConnectedDuration(at now: Date = Date()) {
        if let connectedAt {
            connectedDuration += max(0, now.timeIntervalSince(connectedAt))
            self.connectedAt = nil
        }
    }
}

extension RealtimeVoiceCall {
    func submitClarification(action: String, submission: ClarificationSubmission? = nil) async {
        guard let clarification, let gateway, !respondingToIntervention, !clarification.isExpired else { return }
        let previous = clarificationAttempt
        let candidate = ClarificationResponseCommand(
            action: action,
            response: submission?.response,
            decision: submission?.decision,
            expectedVersion: clarification.version,
            idempotencyKey: previous?.command.idempotencyKey ?? UUID().uuidString.lowercased()
        )
        let command = previous?.id == clarification.id && previous?.command == candidate ? candidate
            : ClarificationResponseCommand(
                action: action,
                response: submission?.response,
                decision: submission?.decision,
                expectedVersion: clarification.version,
                idempotencyKey: UUID().uuidString.lowercased()
            )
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
            try? await sendControl("input.mute", payload: .init(muted: isInputEffectivelyMuted))
        } catch {
            errorCode = error.localizedDescription
        }
    }

    func respondToApproval(requestId: String? = nil, approved: Bool) async {
        let target: RealtimeVoiceApprovalRequest? = if let requestId {
            pendingApprovals.first(where: { $0.requestId == requestId })
        } else {
            pendingApprovals.first
        }
        guard let target, !resolvingApprovalIDs.contains(target.requestId) else { return }
        let current = generation
        resolvingApprovalIDs.insert(target.requestId)
        if errorCode == "APPROVAL_FAILED" || errorCode == "VOICE_CONFIRM_NOT_ALLOWED" {
            errorCode = nil
        }
        do {
            try await sendControl(
                "approval.decision",
                payload: .init(
                    requestId: target.requestId,
                    decision: approved ? "approve" : "reject",
                    source: "tap"
                )
            )
        } catch {
            guard generation == current else { return }
            resolvingApprovalIDs.remove(target.requestId)
            errorCode = error.localizedDescription
        }
    }

    /// Compresses and sends a photo as `input.multimodal_attachment` over the active v4 session
    /// without interrupting ongoing audio capture or playback.
    @discardableResult
    func sendImageAttachment(_ rawImageData: Data, caption: String? = nil) async -> Bool {
        guard phase == .connected, !sendingAttachment else { return false }
        sendingAttachment = true
        defer { sendingAttachment = false }
        let current = generation
        guard let encoded = RealtimeVoiceImageEncoder.encodeJPEGDataURL(from: rawImageData) else {
            errorCode = "ATTACHMENT_FAILED"
            return false
        }
        let attachmentID = UUID().uuidString.lowercased()
        let trimmedCaption = caption?.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await sendControl(
                "input.multimodal_attachment",
                payload: .init(
                    attachmentId: attachmentID,
                    mimeType: encoded.mimeType,
                    kind: "image",
                    urlOrBase64Ref: encoded.dataURL,
                    caption: trimmedCaption?.isEmpty == false ? trimmedCaption : nil
                )
            )
            guard generation == current else { return false }
            if errorCode == "ATTACHMENT_FAILED" {
                errorCode = nil
            }
            let summary = (trimmedCaption?.isEmpty == false ? trimmedCaption : nil) ?? "已发送图片"
            appendTranscriptItem(id: "img:\(attachmentID)", role: .attachment, text: summary, isFinal: true)
            return true
        } catch {
            if generation == current {
                errorCode = "ATTACHMENT_FAILED"
            }
            return false
        }
    }
}

private extension RealtimeVoiceCall {
    func handle(_ event: RealtimeVoiceEvent) async {
        let payload = event.payload
        if !deferredReplies.responseID.isEmpty, payload.responseId == deferredReplies.responseID {
            let estimatedSize = (payload.delta?.utf8.count ?? payload.text?.utf8.count ?? 0) + 128
            guard deferredReplies.append(.event(event), byteSize: estimatedSize) else {
                await pause(reason: "PLAYBACK_FAILED", reconnect: true)
                return
            }
            return
        }
        if event.type.hasPrefix("session.") {
            await handleSession(event.type, payload: payload)
        } else if event.type.hasPrefix("response.") {
            await handleResponse(event)
        } else if event.type.hasPrefix("task.") {
            handleTask(event.type, payload: payload)
        } else if event.type.hasPrefix("input.") {
            await handleInput(event.type, payload: payload)
        } else if event.type.hasPrefix("approval.") {
            handleApproval(event.type, payload: payload)
        } else if event.type == "agent.artifact" {
            handleArtifact(payload: payload)
        } else if event.type == "media.quality" {
            handleMediaQuality(payload: payload)
        }
    }

    // swiftlint:disable:next cyclomatic_complexity
    func handleInput(_ type: String, payload: RealtimeVoiceEvent.Payload) async {
        let inputAllowed = !muted && !held && !congested && clarification == nil
        switch type {
        case "input.speech_started" where inputAllowed:
            if let id = payload.utteranceId {
                speakingUtteranceIDs.insert(id)
            }
            firstAudioTiming.speechStarted()
            if !responseID.isEmpty, hasActivePlaybackForCurrentResponse {
                if bargeInConfig?.enabled == true, bargeInConfig?.mode == "acoustic_instant" {
                    await stopReply()
                } else {
                    audio.setDucking(true)
                }
            }
        case "input.speech_stopped" where inputAllowed:
            if let id = payload.utteranceId, speakingUtteranceIDs.remove(id) != nil, speakingUtteranceIDs.isEmpty {
                firstAudioTiming.speechStopped(Self.monotonicMilliseconds)
                audio.setDucking(false)
            }
        case "input.transcript.delta":
            if let text = payload.text, !text.isEmpty {
                userText = text
                let itemID = "u:\(payload.utteranceId ?? "live")"
                upsertTranscriptItem(id: itemID, role: .user, text: text, isFinal: false)
            }
        case "input.transcript.final":
            let text = payload.text ?? ""
            userText = text
            if !text.isEmpty {
                let itemID = "u:\(payload.utteranceId ?? UUID().uuidString.lowercased())"
                upsertTranscriptItem(id: itemID, role: .user, text: text, isFinal: true)
            }
        default: break
        }
    }

    func handleSession(_ type: String, payload: RealtimeVoiceEvent.Payload) async {
        switch type {
        case "session.ready":
            if let bargeIn = payload.bargeIn {
                bargeInConfig = bargeIn
            }
            await handleSessionReady()
        case "session.resumed":
            if let bargeIn = payload.bargeIn {
                bargeInConfig = bargeIn
            }
            if usingQuicVoiceMedia, let newEpoch = payload.connectionEpoch {
                audio.updateVoiceMediaEpoch(newEpoch)
            }
            phase = .connected
            errorCode = nil
            try? await sendControl("input.mute", payload: .init(muted: isInputEffectivelyMuted))
        case "session.error":
            let reason = payload.code ?? "SERVICE_UNAVAILABLE"
            clearResolvingApprovalsOnError(code: reason, requestId: payload.requestId)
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

    func clearResolvingApprovalsOnError(code: String, requestId: String?) {
        guard code == "APPROVAL_FAILED" || code == "VOICE_CONFIRM_NOT_ALLOWED" else { return }
        if let requestId, !requestId.isEmpty {
            resolvingApprovalIDs.remove(requestId)
        } else {
            resolvingApprovalIDs.removeAll()
        }
    }

    func handleSessionReady() async {
        do { try audio.ensurePlaybackReady() }
        catch {
            await pause(reason: (error as? RealtimeVoiceAudioError)?.code ?? "AUDIO_UNAVAILABLE")
            return
        }
        let current = generation
        if let session, let gateway {
            await attachQuicVoiceMediaIfNegotiated(
                session: session,
                gateway: gateway,
                expectedGeneration: current
            )
            guard generation == current else { return }
        }
        connectTimeoutTask?.cancel()
        connectTimeoutTask = nil
        phase = .connected
        connectedAt = Date()
        errorCode = nil
        networkQuality = "good"
        if callKitActive {
            callKit.reportConnected(at: connectedAt ?? Date())
        }
        if held {
            audio.setHeld(true)
        }
        try? await sendControl("input.mute", payload: .init(muted: isInputEffectivelyMuted))
        if let maximum = session?.limits.maxSessionMs, maximum > 0 {
            limitTask = Task {
                try? await Task.sleep(for: .milliseconds(maximum))
                guard !Task.isCancelled, generation == current else { return }
                await pause(reason: "TIME_LIMIT")
            }
        }
    }

    func handleApproval(_ type: String, payload: RealtimeVoiceEvent.Payload) {
        switch type {
        case "approval.requested":
            guard let requestId = payload.requestId, !requestId.isEmpty else { return }
            let risk = RealtimeVoiceApprovalRequest.RiskLevel(rawValue: payload.riskLevel ?? "") ?? .medium
            let request = RealtimeVoiceApprovalRequest(
                requestId: requestId,
                taskId: payload.taskId,
                responseId: payload.responseId,
                kind: payload.kind ?? "approval",
                title: payload.title ?? payload.operation ?? requestId,
                summary: payload.summary ?? "",
                operation: payload.operation ?? "agent.action",
                target: payload.target,
                impact: payload.impact,
                riskLevel: risk,
                allowVoiceConfirm: payload.allowVoiceConfirm ?? (risk == .low),
                choices: payload.choices,
                recommendedChoiceId: payload.recommendedChoiceId,
                argumentsPreview: payload.argumentsPreview,
                version: payload.version ?? 1,
                createdAt: payload.createdAt,
                expiresAt: payload.expiresAt
            )
            pendingApprovals.removeAll { $0.requestId == requestId }
            resolvingApprovalIDs.remove(requestId)
            pendingApprovals.insert(request, at: 0)
            if !workspaceDrawerOpen {
                unreadWorkspaceCount += 1
            }
        case "approval.resolved":
            guard let requestId = payload.requestId else { return }
            pendingApprovals.removeAll { $0.requestId == requestId }
            resolvingApprovalIDs.remove(requestId)
            if clarification?.id == requestId {
                clarification = nil
            }
        default: break
        }
    }

    func handleArtifact(payload: RealtimeVoiceEvent.Payload) {
        guard let artifactId = payload.artifactId, !artifactId.isEmpty else { return }
        let rawKind = payload.kind ?? "card"
        let artifact = RealtimeVoiceArtifact(
            artifactId: artifactId,
            taskId: payload.taskId,
            kind: RealtimeVoiceArtifact.Kind(rawValue: rawKind) ?? .unknown,
            rawKind: rawKind,
            title: payload.title ?? artifactId,
            content: payload.preview ?? payload.content ?? "",
            mimeType: payload.mimeType,
            url: payload.openUri ?? payload.url,
            receivedAt: Date()
        )
        artifacts.removeAll { $0.artifactId == artifactId }
        artifacts.insert(artifact, at: 0)
        if artifacts.count > Self.maxArtifacts {
            artifacts = Array(artifacts.prefix(Self.maxArtifacts))
        }
        if !workspaceDrawerOpen {
            unreadWorkspaceCount += 1
        }
    }

    func handleMediaQuality(payload: RealtimeVoiceEvent.Payload) {
        guard let level = payload.level else { return }
        mediaQuality = RealtimeVoiceMediaQuality(
            rttMs: payload.rttMs ?? 0,
            jitterMs: payload.jitterMs ?? 0,
            packetLossPct: payload.packetLossPct ?? 0,
            plcRatePct: payload.plcRatePct ?? 0,
            pathKind: payload.pathKind ?? "unknown",
            level: level
        )
        guard !congested else { return }
        switch level {
        case "poor": networkQuality = "critical"
        case "fair": networkQuality = "degraded"
        default: networkQuality = "good"
        }
    }

    func upsertTranscriptItem(id: String, role: RealtimeVoiceTranscriptItem.Role, text: String, isFinal: Bool) {
        if let index = transcriptItems.firstIndex(where: { $0.id == id }) {
            transcriptItems[index].text = text
            transcriptItems[index].isFinal = isFinal
        } else {
            appendTranscriptItem(id: id, role: role, text: text, isFinal: isFinal)
        }
    }

    func appendTranscriptItem(id: String, role: RealtimeVoiceTranscriptItem.Role, text: String, isFinal: Bool) {
        transcriptItems.append(RealtimeVoiceTranscriptItem(
            id: id,
            role: role,
            text: text,
            timestamp: Date(),
            isFinal: isFinal
        ))
        if transcriptItems.count > Self.maxTranscriptItems {
            transcriptItems.removeFirst(transcriptItems.count - Self.maxTranscriptItems)
        }
    }

    // Protocol dispatch keeps each response event explicit.
    // swiftlint:disable:next cyclomatic_complexity function_body_length
    func handleResponse(_ event: RealtimeVoiceEvent) async {
        let type = event.type
        let payload = event.payload
        switch type {
        case "response.created":
            let incomingID = payload.responseId ?? ""
            switch RealtimeVoiceReplyDisposition.resolve(
                activeID: responseID,
                activeDone: responseDone,
                incomingID: incomingID,
                pendingID: deferredReplies.responseID
            ) {
            case .deferReply:
                firstAudioTiming.created(incomingID)
                deferredReplies.begin(incomingID)
                guard deferredReplies.append(.event(event), byteSize: 128) else {
                    await pause(reason: "PLAYBACK_FAILED", reconnect: true)
                    return
                }
                return
            case .reject:
                if !incomingID.isEmpty {
                    try? await sendControl("response.stop_playback", payload: .init(responseId: incomingID))
                }
                return
            case .start:
                break
            }
            if let errorCode, ["INPUT_DROPPED", "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE", "RESPONSE_FAILED", "NO_RESPONSE_AUDIO"].contains(errorCode) {
                self.errorCode = nil
            }
            responseID = incomingID
            firstAudioTiming.created(responseID)
            assistantText = ""
            activity = ""
            responseStage = "thinking"
            receivedMilliseconds = 0
            playedMilliseconds = 0
            lastReportedPlayedMilliseconds = 0
            lastQuicAudioActivity = nil
            responseDone = false
            playbackStallTask?.cancel()
            playbackStallTask = nil
            quicDrainTask?.cancel()
            quicDrainTask = nil
        case "response.text.delta" where payload.responseId == responseID:
            assistantText = String((assistantText + (payload.delta ?? "")).suffix(32000))
            if !assistantText.isEmpty {
                upsertTranscriptItem(id: "a:\(responseID)", role: .assistant, text: assistantText, isFinal: false)
            }
        case "response.text.done" where payload.responseId == responseID:
            if !assistantText.isEmpty {
                upsertTranscriptItem(id: "a:\(responseID)", role: .assistant, text: assistantText, isFinal: true)
            }
        case "response.audio.started":
            let sampleRate = payload.format?.sampleRate ?? (usingQuicVoiceMedia ? Int(payload.opus?.sampleRate ?? 24000) : nil)
            if sampleRate != 24000 {
                await pause(reason: "UNSUPPORTED_FORMAT")
            } else if usingQuicVoiceMedia, payload.responseId == responseID {
                lastQuicAudioActivity = ProcessInfo.processInfo.systemUptime
            }
        case "response.clarification" where payload.responseId == responseID:
            clarification = ClarificationRequest(
                id: payload.requestId ?? "",
                conversationId: conversationID ?? "",
                kind: payload.kind ?? "input",
                status: "open",
                question: payload.question ?? "",
                choiceDetails: payload.choiceDetails,
                interactionMode: payload.interactionMode,
                recommendedChoiceId: payload.recommendedChoiceId,
                approval: payload.approval,
                version: payload.version ?? 1,
                expiresAt: payload.expiresAt
            )
            clearSpeakingStateForBlockedInput()
            try? await sendControl("input.mute", payload: .init(muted: true))
        case "response.cancelled" where payload.responseId == responseID:
            if !assistantText.isEmpty {
                upsertTranscriptItem(id: "a:\(responseID)", role: .assistant, text: assistantText, isFinal: true)
            }
            audio.setDucking(false)
            let fadeMs = UInt16(clamping: bargeInConfig?.localFadeMs ?? Int(RealtimeVoiceAudio.defaultBargeInFadeMs))
            _ = audio.bargeInFadeOut(responseID: responseID, fadeMs: fadeMs)
            await finishResponse()
        case "response.done" where payload.responseId == responseID:
            if !assistantText.isEmpty {
                upsertTranscriptItem(id: "a:\(responseID)", role: .assistant, text: assistantText, isFinal: true)
            }
            responseDone = true
            audio.flushPreroll()
            if payload.audio == false, !assistantText.isEmpty {
                errorCode = "NO_RESPONSE_AUDIO"
            }
            if usingQuicVoiceMedia {
                if payload.audio != false, isQuicAudioStillPlaying {
                    scheduleQuicDrainCheck(for: responseID)
                } else {
                    flushPlayedProgressIfNeeded(id: responseID, milliseconds: playedMilliseconds)
                    await finishResponse()
                }
            } else if playedMilliseconds >= receivedMilliseconds {
                flushPlayedProgressIfNeeded(id: responseID, milliseconds: playedMilliseconds)
                await finishResponse()
            } else {
                armPlaybackStallWatchdog(for: responseID)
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
        if !deferredReplies.responseID.isEmpty, frame.responseID == deferredReplies.responseID {
            let receivedMs = firstAudioTiming.received(frame.responseID, now: Self.monotonicMilliseconds)
            reportFirstAudioMetrics(id: frame.responseID, receivedMs: receivedMs, bufferedMs: nil)
            guard deferredReplies.append(.audio(frame), byteSize: frame.audio.count) else {
                await pause(reason: "PLAYBACK_FAILED", reconnect: true)
                return
            }
            return
        }
        guard !responseID.isEmpty, frame.responseID == responseID, !responseDone else { return }
        let receivedMs = firstAudioTiming.received(frame.responseID, now: Self.monotonicMilliseconds)
        if receivedMilliseconds == 0, !speakingUtteranceIDs.isEmpty {
            audio.setDucking(true)
        }
        receivedMilliseconds += 20
        responseStage = playedMilliseconds > 0 ? "speaking" : "buffering"
        do {
            try audio.enqueue(responseID: frame.responseID, pcm: frame.audio)
            let bufferedMs = firstAudioTiming.buffered(frame.responseID, now: Self.monotonicMilliseconds)
            reportFirstAudioMetrics(id: frame.responseID, receivedMs: receivedMs, bufferedMs: bufferedMs)
        } catch {
            await pause(reason: "PLAYBACK_FAILED", reconnect: true)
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
                try? await sendControl("session.metric", payload: .init(
                    responseId: id, metric: "speech_end_to_audio_received", durationMs: min(600_000, max(0, receivedMs))
                ))
            }
            guard generation == current, phase == .connected else { return }
            if let bufferedMs {
                try? await sendControl("session.metric", payload: .init(
                    responseId: id, metric: "speech_end_to_audio_buffered", durationMs: min(600_000, max(0, bufferedMs))
                ))
            }
        }
    }

    func clearSpeakingStateForBlockedInput() {
        speakingUtteranceIDs.removeAll()
        audio.setDucking(false)
    }

    func sendControl(_ type: String, payload: RealtimeVoiceControlPayload = .init()) async throws {
        if let sendControlOverride {
            try await sendControlOverride(type, payload)
        } else {
            try await transport.send(type, payload: payload)
        }
    }

    var hasActivePlaybackForCurrentResponse: Bool {
        if receivedMilliseconds > 0 {
            return true
        }
        guard usingQuicVoiceMedia else { return false }
        if playedMilliseconds > 0 || responseStage == "speaking" {
            return true
        }
        if let lastQuicAudioActivity,
           ProcessInfo.processInfo.systemUptime - lastQuicAudioActivity <= Self.quicActivityWindowSeconds
        {
            return true
        }
        if let queued = audio.voiceMediaStatsSnapshot()?.stats?.queuedFrames, queued > 0 {
            return true
        }
        return false
    }

    var isQuicAudioStillPlaying: Bool {
        guard usingQuicVoiceMedia else { return false }
        if let queued = audio.voiceMediaStatsSnapshot()?.stats?.queuedFrames, queued > 0 {
            return true
        }
        if let lastQuicAudioActivity,
           ProcessInfo.processInfo.systemUptime - lastQuicAudioActivity < Self.quicDrainQuietWindowSeconds
        {
            return true
        }
        return false
    }

    func handleQuicDownlinkPlayed(streamId _: UInt32, playedMs: Int) {
        guard !responseID.isEmpty else { return }
        lastQuicAudioActivity = ProcessInfo.processInfo.systemUptime
        played(id: responseID, milliseconds: playedMs)
    }

    func played(id: String, milliseconds: Int) {
        guard id == responseID else { return }
        playedMilliseconds = max(playedMilliseconds, milliseconds)
        responseStage = "speaking"
        flushPlayedProgressIfNeeded(id: id, milliseconds: playedMilliseconds)
        if usingQuicVoiceMedia {
            if responseDone {
                scheduleQuicDrainCheck(for: id)
            }
            return
        }
        let isFinal = responseDone && playedMilliseconds >= receivedMilliseconds
        if isFinal {
            let expectedID = id
            let expectedGeneration = generation
            Task {
                guard generation == expectedGeneration,
                      responseID == expectedID,
                      responseDone,
                      playedMilliseconds >= receivedMilliseconds
                else { return }
                await finishResponse()
            }
        } else if responseDone {
            armPlaybackStallWatchdog(for: id)
        }
    }

    func scheduleQuicDrainCheck(for expectedResponseID: String) {
        quicDrainTask?.cancel()
        let current = generation
        let deadline = ProcessInfo.processInfo.systemUptime + TimeInterval(Self.playbackStallTimeoutSeconds)
        quicDrainTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                guard !Task.isCancelled,
                      generation == current,
                      phase == .connected,
                      responseDone,
                      responseID == expectedResponseID
                else { return }
                if !isQuicAudioStillPlaying || ProcessInfo.processInfo.systemUptime >= deadline {
                    flushPlayedProgressIfNeeded(id: expectedResponseID, milliseconds: playedMilliseconds)
                    await finishResponse()
                    return
                }
            }
        }
    }

    func flushPlayedProgressIfNeeded(id: String, milliseconds: Int) {
        guard !id.isEmpty, milliseconds > lastReportedPlayedMilliseconds else { return }
        lastReportedPlayedMilliseconds = milliseconds
        let current = generation
        Task {
            guard generation == current, phase == .connected else { return }
            try? await sendControl(
                "response.audio.played", payload: .init(responseId: id, playedDurationMs: milliseconds)
            )
        }
    }

    func armPlaybackStallWatchdog(for expectedResponseID: String) {
        playbackStallTask?.cancel()
        let current = generation
        playbackStallTask = Task {
            try? await Task.sleep(for: .seconds(Self.playbackStallTimeoutSeconds))
            guard !Task.isCancelled, generation == current, phase == .connected,
                  responseDone, responseID == expectedResponseID,
                  playedMilliseconds < receivedMilliseconds else { return }
            audio.setDucking(false)
            audio.flush()
            await pause(reason: "PLAYBACK_STALLED", reconnect: true)
        }
    }

    func finishResponse() async {
        playbackStallTask?.cancel()
        playbackStallTask = nil
        quicDrainTask?.cancel()
        quicDrainTask = nil
        firstAudioTiming.finish(responseID)
        audio.setDucking(false)
        speakingUtteranceIDs.removeAll()
        responseID = ""
        responseStage = ""
        activity = ""
        responseDone = false
        receivedMilliseconds = 0
        playedMilliseconds = 0
        lastReportedPlayedMilliseconds = 0
        lastQuicAudioActivity = nil
        let queued = deferredReplies.takeAll()
        guard !queued.isEmpty, phase == .connected else { return }
        if isReplayingDeferred {
            replayIncomingBuffer.insert(contentsOf: queued, at: 0)
            return
        }
        await replayDeferred(queued)
    }

    private func replayDeferred(_ queued: [DeferredItem]) async {
        let current = generation
        replayGeneration += 1
        let activeReplay = replayGeneration
        isReplayingDeferred = true
        defer {
            if generation == current, replayGeneration == activeReplay {
                isReplayingDeferred = false
                replayIncomingBuffer.removeAll()
            }
        }
        var pending = queued
        while !pending.isEmpty {
            let batch = pending
            pending.removeAll()
            for item in batch {
                guard generation == current, replayGeneration == activeReplay, phase == .connected else { return }
                switch item {
                case let .event(event): await handle(event)
                case let .audio(frame): await handle(frame)
                }
            }
            guard generation == current, replayGeneration == activeReplay, phase == .connected else { return }
            if !replayIncomingBuffer.isEmpty {
                pending = replayIncomingBuffer
                replayIncomingBuffer.removeAll()
            }
        }
    }
}

private extension RealtimeVoiceCall {
    var isInputEffectivelyMuted: Bool {
        muted || held || congested || clarification != nil
    }

    func bindCallKitCallbacks() {
        callKit.onMuteChanged = { [weak self] isMuted in
            self?.applyMuteChange(isMuted, syncToCallKit: false)
        }
        callKit.onHoldChanged = { [weak self] isOnHold in
            self?.applyHoldChange(isOnHold, syncToCallKit: false)
        }
        callKit.onEndedBySystem = { [weak self] in
            Task { @MainActor [weak self] in
                await self?.end()
            }
        }
        callKit.onAudioSessionActivated = { [weak self] in
            self?.audio.handleCallKitAudioSessionActivated()
        }
        callKit.onAudioSessionDeactivated = { [weak self] in
            self?.audio.handleCallKitAudioSessionDeactivated()
        }
    }

    func applyMuteChange(_ value: Bool, syncToCallKit: Bool) {
        guard muted != value else { return }
        muted = value
        audio.setMuted(value)
        if value {
            clearSpeakingStateForBlockedInput()
        }
        if syncToCallKit, callKitActive {
            Task { await callKit.syncMuted(value) }
        }
        guard phase == .connected else { return }
        enqueueMuteControlSync()
    }

    func applyHoldChange(_ value: Bool, syncToCallKit: Bool) {
        guard held != value else { return }
        held = value
        audio.setHeld(value)
        if value {
            clearSpeakingStateForBlockedInput()
        }
        if syncToCallKit, callKitActive {
            Task { await callKit.syncHeld(value) }
        }
        guard phase == .connected else { return }
        enqueueMuteControlSync()
    }

    func enqueueMuteControlSync() {
        let previous = muteTask
        let current = generation
        let shouldMute = isInputEffectivelyMuted
        muteTask = Task {
            await previous?.value
            guard current == generation, !Task.isCancelled else { return }
            try? await sendControl("input.mute", payload: .init(muted: shouldMute))
        }
    }

    func attachQuicVoiceMediaIfNegotiated(
        session: RealtimeVoiceSession,
        gateway: GatewayClient,
        expectedGeneration: Int
    ) async {
        usingQuicVoiceMedia = false
        guard session.supportsQuicOpus,
              let quicMedia = session.media.quicMedia,
              let profileID = gateway.configuration.localIdentity
        else { return }
        do {
            guard let bridge = try await GatewayPairingService.shared.openVoiceMediaBridge(
                profileID: profileID,
                sessionId: session.sessionId,
                mediaToken: quicMedia.mediaToken,
                connectionEpoch: session.connectionEpoch,
                opus: session.media.opus
            ) else {
                await fallbackFromQuicVoiceMedia(reason: "peer_unavailable")
                return
            }
            guard generation == expectedGeneration else {
                bridge.close()
                return
            }
            audio.attachVoiceMediaSession(bridge) { [weak self] streamId, playedMs in
                self?.handleQuicDownlinkPlayed(streamId: streamId, playedMs: Int(playedMs))
            }
            usingQuicVoiceMedia = true
        } catch {
            guard generation == expectedGeneration else { return }
            await fallbackFromQuicVoiceMedia(reason: "open_failed")
        }
    }

    func fallbackFromQuicVoiceMedia(reason: String) async {
        quicDrainTask?.cancel()
        quicDrainTask = nil
        lastQuicAudioActivity = nil
        audio.detachVoiceMediaSession()
        usingQuicVoiceMedia = false
        try? await sendControl("media.transport.fallback", payload: .init(
            reason: reason,
            from: "quic-opus",
            to: "websocket-pcm"
        ))
    }
}

#if DEBUG
    extension RealtimeVoiceCall {
        var speakingUtteranceCountForTesting: Int {
            speakingUtteranceIDs.count
        }

        func prepareConnectedResponseForTesting(
            responseID: String,
            receivedMilliseconds: Int,
            responseDone: Bool = false
        ) {
            phase = .connected
            self.responseID = responseID
            self.receivedMilliseconds = receivedMilliseconds
            self.responseDone = responseDone
            playedMilliseconds = 0
            lastReportedPlayedMilliseconds = 0
        }

        func markCallKitActiveForTesting(_ active: Bool) {
            callKitActive = active
        }

        func configureQuicVoiceMediaForTesting(
            active: Bool,
            bargeIn: RealtimeVoiceSession.BargeInConfig? = nil,
            lastAudioActivityOffset: TimeInterval? = nil
        ) {
            usingQuicVoiceMedia = active
            if let bargeIn {
                bargeInConfig = bargeIn
            }
            if let offset = lastAudioActivityOffset {
                lastQuicAudioActivity = ProcessInfo.processInfo.systemUptime + offset
            } else {
                lastQuicAudioActivity = nil
            }
        }

        func reportQuicDownlinkPlayedForTesting(streamId: UInt32 = 1, playedMs: Int) {
            handleQuicDownlinkPlayed(streamId: streamId, playedMs: playedMs)
        }

        func reportPlayedForTesting(id: String, milliseconds: Int) {
            played(id: id, milliseconds: milliseconds)
        }

        func handleEventForTesting(_ event: RealtimeVoiceEvent) async {
            await handle(event)
        }
    }
#endif

enum VoiceRecoveryPolicy {
    static func shouldReconnect(_ reason: String) -> Bool {
        ["NETWORK", "network", "CONNECT_TIMEOUT", "route_lost", "CAPTURE_FAILED", "PLAYBACK_FAILED",
         "PLAYBACK_STALLED", "INPUT_DROPPED", "CAPTURE_INTERRUPTED",
         "OMNI_CONNECTION_CLOSED", "OMNI_CONNECTION_FAILED"].contains(reason)
    }
}
