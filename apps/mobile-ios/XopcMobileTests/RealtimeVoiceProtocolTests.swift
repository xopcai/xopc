// swiftlint:disable file_length
import Foundation
import Network
import Testing
import UIKit
@testable import XopcMobile

// swiftlint:disable:next type_body_length
struct RealtimeVoiceProtocolTests {
    @Test func silentConnectionExpiresWithOneOutstandingPing() {
        var liveness = RealtimeVoiceLiveness(now: 100)
        #expect(liveness.probe(now: 105) == .ping)
        #expect(liveness.probe(now: 110) == .wait)
        #expect(liveness.probe(now: 115) == .disconnected)
    }

    @Test func inboundAudioKeepsCallAliveWithoutAPong() {
        var liveness = RealtimeVoiceLiveness(now: 100)
        #expect(liveness.probe(now: 105) == .ping)
        #expect(liveness.receive(now: 114) == nil)
        #expect(liveness.probe(now: 115) == .wait)
        #expect(liveness.receive(now: 116, pong: true) == 11000)
        #expect(liveness.receive(now: 117, pong: true) == nil)
        #expect(liveness.probe(now: 120) == .ping)
        #expect(liveness.probe(now: 132) == .disconnected)
    }

    @Test func conversationAndDictationRequestsMatchStrictV4OnlyContract() throws {
        let conversation = RealtimeVoiceSessionRequest(
            conversationId: "assistant",
            language: "zh",
            hardwareAec: true,
            preferQuicOpus: true
        )
        let convObject = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(conversation)) as? [String: Any])
        #expect(convObject["purpose"] as? String == "conversation")
        #expect(convObject["conversationId"] as? String == "assistant")
        #expect(convObject["language"] as? String == "zh")
        #expect(convObject["supportedProtocolVersions"] as? [Int] == [4])
        #expect(convObject["mediaPreferences"] as? [String] == ["quic-opus", "websocket-pcm"])
        let capabilities = try #require(convObject["clientCapabilities"] as? [String: Any])
        #expect(capabilities["hardwareAec"] as? Bool == true)
        #expect(capabilities["localBargeInFade"] as? Bool == true)
        #expect(capabilities["richCards"] as? Bool == true)
        #expect(capabilities["multimodalInput"] as? String == "snapshot")
        #expect(capabilities["platform"] as? String == "ios")
        #expect(convObject["mode"] == nil)
        #expect(convObject["openingGreeting"] == nil)

        let dictation = RealtimeVoiceSessionRequest(
            purpose: "dictation",
            conversationId: nil,
            language: "en",
            hardwareAec: false,
            preferQuicOpus: true
        )
        let dictObject = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(dictation)) as? [String: Any])
        #expect(dictObject["purpose"] as? String == "dictation")
        #expect(dictObject["supportedProtocolVersions"] as? [Int] == [4])
        #expect(dictObject["mediaPreferences"] as? [String] == ["websocket-pcm"])
    }

    @Test func replyDispositionDefersOnlyWhenActiveResponseIsDraining() {
        #expect(RealtimeVoiceReplyDisposition.resolve(activeID: "", activeDone: false, incomingID: "r1") == .start)
        #expect(RealtimeVoiceReplyDisposition.resolve(activeID: "r1", activeDone: false, incomingID: "r1") == .start)
        #expect(RealtimeVoiceReplyDisposition.resolve(activeID: "r1", activeDone: false, incomingID: "r2") == .reject)
        #expect(RealtimeVoiceReplyDisposition.resolve(activeID: "r1", activeDone: true, incomingID: "r2") == .deferReply)
        #expect(RealtimeVoiceReplyDisposition.resolve(activeID: "r1", activeDone: true, incomingID: "r3", pendingID: "r2") == .reject)
    }

    @Test func deferredReplyQueuePreservesOrderAndEnforcesLimits() {
        var queue = RealtimeVoiceDeferredReplies<String>()
        queue.begin("reply-2")
        #expect(queue.responseID == "reply-2")
        let appendedCreated = queue.append("created", byteSize: 64)
        let appendedAudio = queue.append("audio-1", byteSize: 960)
        let appendedOversized = queue.append("oversized", byteSize: RealtimeVoiceDeferredReplies<String>.maxBytes)
        #expect(appendedCreated)
        #expect(appendedAudio)
        #expect(!appendedOversized)
        let drained = queue.takeAll()
        #expect(drained == ["created", "audio-1"])
        #expect(queue.responseID.isEmpty)
        #expect(queue.isEmpty)
    }

    @Test func formattedDurationFormatsMinutesAndSeconds() {
        #expect(RealtimeVoiceCallView.formattedDuration(0) == "0:00")
        #expect(RealtimeVoiceCallView.formattedDuration(-5) == "0:00")
        #expect(RealtimeVoiceCallView.formattedDuration(65) == "1:05")
    }

    @Test func voiceErrorMessagesLocalizeStructuredCodesWithoutLeakingRawEnglish() {
        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en")
        for code in ["VOICE_DISABLED", "PROVIDER_UNAVAILABLE", "SESSION_PREPARING", "SESSION_CONFLICT",
                     "AUDIO_INTERRUPTED", "ATTACHMENT_FAILED", "VOICE_CONFIRM_NOT_ALLOWED"]
        {
            let zhMessage = RealtimeVoiceCallView.localizedErrorMessage(for: code, connected: false, locale: zhLocale)
            let enMessage = RealtimeVoiceCallView.localizedErrorMessage(for: code, connected: false, locale: enLocale)
            #expect(zhMessage != code)
            #expect(enMessage != code)
            #expect(zhMessage != enMessage)
        }
        let leaked = RealtimeVoiceCallView.localizedErrorMessage(
            for: "Realtime voice is disabled on backend",
            connected: false,
            locale: zhLocale
        )
        #expect(leaked == "语音通话失败，请重试")
    }

    @Test func firstAudioTimingSeparatesReceiptAndPlaybackSubmission() {
        var timing = RealtimeVoiceFirstAudioTiming()
        timing.speechStopped(100)
        timing.created("reply")
        #expect(timing.buffered("reply", now: 200) == nil)
        #expect(timing.received("reply", now: 300) == 200)
        #expect(timing.received("reply", now: 320) == nil)
        timing.created("reply")
        #expect(timing.buffered("reply", now: 350) == 250)
        #expect(timing.buffered("reply", now: 370) == nil)
        timing.finish("reply")
        #expect(timing.buffered("reply", now: 400) == nil)
    }

    @Test func timingDoesNotReuseAnEarlierUtteranceOrCall() {
        var timing = RealtimeVoiceFirstAudioTiming()
        timing.speechStopped(100)
        timing.speechStarted()
        timing.created("reply")
        #expect(timing.received("reply", now: 300) == nil)
        timing.speechStopped(400)
        timing.reset()
        timing.created("new-call")
        #expect(timing.received("new-call", now: 500) == nil)
    }

    @Test func encodesV4ControlMessagesWithStrictWireKeys() throws {
        let metricData = try JSONEncoder().encode(RealtimeVoiceControlMessage(
            type: "session.metric",
            payload: .init(responseId: "reply", metric: "speech_end_to_audio_buffered", durationMs: 123.5)
        ))
        let metricMessage = try #require(JSONSerialization.jsonObject(with: metricData) as? [String: Any])
        #expect(metricMessage["protocolVersion"] as? Int == 4)
        let metricPayload = try #require(metricMessage["payload"] as? [String: Any])
        #expect(metricPayload["metric"] as? String == "speech_end_to_audio_buffered")
        #expect(metricPayload["durationMs"] as? Double == 123.5)

        let resumeData = try JSONEncoder().encode(RealtimeVoiceControlMessage(
            type: "session.resume",
            payload: .init(
                sessionId: "s-1",
                resumeToken: String(repeating: "r", count: 32),
                lastServerSeq: 12,
                activeResponseId: "resp-1",
                playedDurationMs: 420
            )
        ))
        let resumeMessage = try #require(JSONSerialization.jsonObject(with: resumeData) as? [String: Any])
        let resumePayload = try #require(resumeMessage["payload"] as? [String: Any])
        #expect(resumePayload["sessionId"] as? String == "s-1")
        #expect(resumePayload["resumeToken"] as? String == String(repeating: "r", count: 32))
        #expect(resumePayload["lastServerSeq"] as? Int == 12)
        #expect(resumePayload["activeResponseId"] as? String == "resp-1")
        #expect(resumePayload["playedDurationMs"] as? Int == 420)

        let approvalData = try JSONEncoder().encode(RealtimeVoiceControlMessage(
            type: "approval.decision",
            payload: .init(requestId: "req-1", decision: "approve", source: "tap")
        ))
        let approvalMessage = try #require(JSONSerialization.jsonObject(with: approvalData) as? [String: Any])
        let approvalPayload = try #require(approvalMessage["payload"] as? [String: Any])
        #expect(Set(approvalPayload.keys) == ["requestId", "decision", "source"])
        #expect(approvalPayload["decision"] as? String == "approve")
        #expect(approvalPayload["source"] as? String == "tap")

        let attachmentData = try JSONEncoder().encode(RealtimeVoiceControlMessage(
            type: "input.multimodal_attachment",
            payload: .init(
                attachmentId: "att-1",
                mimeType: "image/jpeg",
                kind: "image",
                urlOrBase64Ref: "data:image/jpeg;base64,/9j/4AAQ",
                caption: "Whiteboard"
            )
        ))
        let attachmentMessage = try #require(JSONSerialization.jsonObject(with: attachmentData) as? [String: Any])
        let attachmentPayload = try #require(attachmentMessage["payload"] as? [String: Any])
        #expect(Set(attachmentPayload.keys) == ["attachmentId", "mimeType", "kind", "urlOrBase64Ref", "caption"])
        #expect(attachmentPayload["kind"] as? String == "image")
        #expect(attachmentPayload["urlOrBase64Ref"] as? String == "data:image/jpeg;base64,/9j/4AAQ")
    }

    @Test func voiceRecoveryMatchesHarmonyTransientFailures() {
        for reason in ["NETWORK", "network", "CONNECT_TIMEOUT", "route_lost", "CAPTURE_FAILED", "PLAYBACK_FAILED",
                       "PLAYBACK_STALLED", "INPUT_DROPPED", "CAPTURE_INTERRUPTED",
                       "OMNI_CONNECTION_CLOSED", "OMNI_CONNECTION_FAILED"]
        {
            #expect(VoiceRecoveryPolicy.shouldReconnect(reason))
        }
        for reason in ["PROTOCOL_ERROR", "TIME_LIMIT", "MICROPHONE_PERMISSION_DENIED", "VOICE_DISABLED",
                       "PROVIDER_UNAVAILABLE", "SESSION_CONFLICT", "user_finished"]
        {
            #expect(!VoiceRecoveryPolicy.shouldReconnect(reason))
        }
    }

    @Test func voiceDraftMaterializationUsesTheSessionCreationContract() throws {
        let body = MaterializeVoiceCommand(
            commandId: "voice-1",
            creation: SessionCreationCommand(agentId: "main", projectId: nil, execution: nil,
                                             temporary: false, model: "provider/model", thinkingLevel: "off")
        )
        let data = try JSONEncoder().encode(body)
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let creation = try #require(json["creation"] as? [String: Any])
        #expect(json["purpose"] as? String == "voice")
        #expect(creation["projectId"] is NSNull)
        #expect(creation["execution"] is NSNull)
        #expect(creation["model"] as? String == "provider/model")
    }

    @Test func xop4UplinkFrameRoundtripMatchesCanonicalBinaryLayout() throws {
        let pcm = Data(repeating: 0x7F, count: 640)
        let encoded = try RealtimeVoiceProtocol.encodeUplink(
            connectionEpoch: 7, streamId: 42, sequence: 3, timestampMs: 120, codec: .pcmS16LE, start: true, audio: pcm
        )
        let bytes = [UInt8](encoded)
        #expect(encoded.count == RealtimeVoiceProtocol.headerBytes + pcm.count)
        #expect(RealtimeVoiceProtocol.isV4Frame(encoded))
        #expect(bytes[0 ... 7] == [0x58, 0x4F, 0x50, 0x34, 4, 1, 1, 1])
        #expect(bytes[8 ... 11] == [0, 7, 0, 20])
        #expect(bytes[12 ... 15] == [0, 0, 0, 42])
        #expect(bytes[16 ... 19] == [0, 0, 0, 3])
        #expect(bytes[20 ... 23] == [0, 0, 0, 120])

        let decodedUplink = try RealtimeVoiceProtocol.decodeFrame(encoded, expectedKind: .uplink)
        #expect(decodedUplink.kind == .uplink)
        #expect(decodedUplink.codec == .pcmS16LE)
        #expect(decodedUplink.flags == [.start])
        #expect(decodedUplink.connectionEpoch == 7)
        #expect(decodedUplink.durationMs == 20)
        #expect(decodedUplink.streamId == 42)
        #expect(decodedUplink.sequence == 3)
        #expect(decodedUplink.timestampMs == 120)
        #expect(decodedUplink.payload == pcm)
    }

    @Test func xop4DownlinkOpusAndInvalidFrameValidation() throws {
        let opusDtx = RealtimeVoiceV4Frame(
            kind: .downlink, codec: .opus, flags: [.dtx, .hasFec],
            connectionEpoch: 9, durationMs: 20, streamId: 5, sequence: 11, timestampMs: 220, payload: Data()
        )
        let encodedOpus = try RealtimeVoiceProtocol.encodeFrame(opusDtx)
        #expect(try RealtimeVoiceProtocol.decodeDownlink(encodedOpus) == opusDtx)

        let valid = try RealtimeVoiceProtocol.encodeUplink(connectionEpoch: 1, streamId: 1, sequence: 1, audio: Data(repeating: 1, count: 640))
        var badFlags = valid
        badFlags[7] = 0x80
        #expect(throws: RealtimeVoiceProtocolError.invalidFrame) { try RealtimeVoiceProtocol.decodeFrame(badFlags) }
        var v3Magic = valid
        v3Magic[3] = 0x33
        #expect(!RealtimeVoiceProtocol.isV4Frame(v3Magic))
        #expect(throws: RealtimeVoiceProtocolError.invalidFrame) { try RealtimeVoiceProtocol.decodeFrame(v3Magic) }
        #expect(throws: RealtimeVoiceProtocolError.invalidFrame) {
            try RealtimeVoiceProtocol.encodeUplink(connectionEpoch: 1, streamId: 1, sequence: 1, audio: Data([1, 2, 3]))
        }
    }

    @Test func validatesVersionFourOnlyEvents() throws {
        let readyEvent = Data(#"""
        {
          "protocolVersion": 4, "eventId": "event-1", "seq": 1, "type": "session.ready", "sessionId": "session-1",
          "payload": {
            "connectionEpoch": 2, "resumeGraceMs": 30000, "heartbeatIntervalMs": 15000,
            "bargeIn": { "enabled": true, "mode": "acoustic_instant", "localFadeMs": 15 }, "route": { "engine": "omni" }
          }
        }
        """#.utf8)
        let decodedEvent = try RealtimeVoiceProtocol.decodeEvent(readyEvent)
        #expect(decodedEvent.type == "session.ready")
        #expect(decodedEvent.payload.bargeIn?.mode == "acoustic_instant")

        let v3Event = Data(#"""
        {
          "protocolVersion": 3, "eventId": "event-v3", "seq": 1, "type": "session.ready", "sessionId": "session-1",
          "payload": { "connectionEpoch": 2, "heartbeatIntervalMs": 15000, "route": { "engine": "omni" } }
        }
        """#.utf8)
        #expect(throws: RealtimeVoiceProtocolError.invalidEvent) { try RealtimeVoiceProtocol.decodeEvent(v3Event) }
    }

    @Test func validatesVersionFourOnlySessionFormats() throws {
        let v4Session = Data(#"""
        {
          "sessionId": "session-1", "ticket": "secret-ticket-value-0123456789abcdef",
          "resumeToken": "resume-token-value-0123456789abcdef", "resumeGraceMs": 30000,
          "websocketPath": "/api/voice/realtime/v4/ws", "protocolVersion": 4, "connectionEpoch": 2,
          "bargeIn": { "enabled": true, "mode": "acoustic_instant", "localFadeMs": 15 },
          "inputFormat": { "encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1 },
          "media": { "transport": "websocket-pcm", "codec": "pcm_s16le", "frameDurationMs": 20 },
          "limits": { "maxBinaryFrameBytes": 65536, "maxSessionMs": 300000, "idleTimeoutMs": 30000 },
          "route": { "engine": "omni" }
        }
        """#.utf8)
        let decodedV4 = try JSONDecoder().decode(RealtimeVoiceSession.self, from: v4Session)
        #expect(decodedV4.supportsNativePCM)
        #expect(decodedV4.supportsVoiceMedia)
        #expect(decodedV4.bargeIn.localFadeMs == 15)

        let legacyV3Path = Data(#"""
        {
          "sessionId": "session-1", "ticket": "secret-ticket-value-0123456789abcdef",
          "resumeToken": "resume-token-value-0123456789abcdef", "resumeGraceMs": 30000,
          "websocketPath": "/api/voice/realtime/v3/ws", "protocolVersion": 3, "connectionEpoch": 2,
          "bargeIn": { "enabled": true, "mode": "transcript_guarded", "localFadeMs": 15 },
          "inputFormat": { "encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1 },
          "media": { "transport": "websocket-pcm", "codec": "pcm_s16le", "frameDurationMs": 20 },
          "limits": { "maxBinaryFrameBytes": 65536, "maxSessionMs": 300000, "idleTimeoutMs": 30000 },
          "route": { "engine": "omni" }
        }
        """#.utf8)
        let decodedV3 = try JSONDecoder().decode(RealtimeVoiceSession.self, from: legacyV3Path)
        #expect(!decodedV3.supportsVoiceMedia)
    }

    @Test func transportUsesSecureV4RoutesExceptDebugLoopback() throws {
        let sessionData = Data(
            #"""
            {
              "sessionId": "s",
              "ticket": "ticket-0123456789abcdef0123456789abcdef",
              "resumeToken": "resume-0123456789abcdef0123456789abcdef",
              "resumeGraceMs": 30000,
              "websocketPath": "/api/voice/realtime/v4/ws",
              "protocolVersion": 4,
              "connectionEpoch": 1,
              "bargeIn": { "enabled": true, "mode": "acoustic_instant", "localFadeMs": 15 },
              "inputFormat": { "encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1 },
              "media": { "transport": "websocket-pcm", "codec": "pcm_s16le", "frameDurationMs": 20 },
              "limits": { "maxBinaryFrameBytes": 65536, "maxSessionMs": 300000, "idleTimeoutMs": 30000 },
              "route": { "engine": "omni" }
            }
            """#.utf8
        )
        let session = try JSONDecoder().decode(RealtimeVoiceSession.self, from: sessionData)
        let secure = try RealtimeVoiceTransport.webSocketRoutes(
            origin: #require(URL(string: "https://gateway.example.com")), session: session
        )
        #expect(secure.first?.scheme == "wss")
        #expect(secure.first?.path == "/api/voice/realtime/v4/ws")
        #expect(secure.last?.query == "transport=voice-v4")
        #expect(throws: RealtimeVoiceTransportError.self) {
            try RealtimeVoiceTransport.webSocketRoutes(
                origin: #require(URL(string: "http://gateway.example.com")), session: session
            )
        }
        #if DEBUG
            let loopback = try RealtimeVoiceTransport.webSocketRoutes(
                origin: #require(URL(string: "http://127.0.0.1:18790")), session: session
            )
            #expect(loopback.first?.scheme == "ws")
        #endif
    }
}

extension RealtimeVoiceProtocolTests {
    @Test func pathSignaturePreservesInterfacePreferenceOrder() {
        let wifiFirst = RealtimeVoiceTransport.pathSignature(
            status: .satisfied,
            interfaces: [(.wifi, "en0"), (.cellular, "pdp_ip0")]
        )
        let cellularFirst = RealtimeVoiceTransport.pathSignature(
            status: .satisfied,
            interfaces: [(.cellular, "pdp_ip0"), (.wifi, "en0")]
        )
        let unsatisfied = RealtimeVoiceTransport.pathSignature(
            status: .unsatisfied,
            interfaces: [(.wifi, "en0")]
        )
        #expect(wifiFirst != cellularFirst)
        #expect(wifiFirst == "satisfied|wifi:en0,cellular:pdp_ip0")
        #expect(cellularFirst == "satisfied|cellular:pdp_ip0,wifi:en0")
        #expect(unsatisfied == "unsatisfied|wifi:en0")
    }

    @Test func audioPlayedTrackerEmitsFinalFrameWithinThrottleWindow() {
        var tracker = RealtimeVoiceAudio.PlayedProgressState()
        tracker.enqueue(responseID: "r1", generation: 1)
        tracker.enqueue(responseID: "r1", generation: 1)
        tracker.enqueue(responseID: "r1", generation: 1)

        // Frame 1 emits immediately (total == 20).
        #expect(tracker.completeFrame(responseID: "r1", generation: 1, now: 10.00) == 20)
        // Frame 2 is throttled within 0.25s while more frames remain.
        #expect(tracker.completeFrame(responseID: "r1", generation: 1, now: 10.02) == nil)
        // Frame 3 is the final buffered frame (remaining == 0) and must emit immediately even within 0.25s.
        #expect(tracker.completeFrame(responseID: "r1", generation: 1, now: 10.04) == 60)
    }

    @MainActor
    @Test func finalPlayedAckEmitsImmediatelyWithoutResponseDone() async throws {
        let recorded = RecordedVoiceControls()
        let call = RealtimeVoiceCall { type, payload in
            await recorded.append(type: type, payload: payload)
        }
        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 60, responseDone: false)

        // First frame ACK and immediate final frame ACK (0ms apart, responseDone == false) must both send.
        call.reportPlayedForTesting(id: "r1", milliseconds: 20)
        call.reportPlayedForTesting(id: "r1", milliseconds: 60)
        // Duplicate and out-of-order smaller reports must be deduplicated.
        call.reportPlayedForTesting(id: "r1", milliseconds: 60)
        call.reportPlayedForTesting(id: "r1", milliseconds: 40)

        for _ in 0 ..< 50 {
            if await recorded.playedDurations().count >= 2 {
                break
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(await recorded.playedDurations() == [20, 60])
    }

    @MainActor
    @Test func staleFinishResponseTaskDoesNotWipeNewResponse() async throws {
        let call = RealtimeVoiceCall { _, _ in }
        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 20, responseDone: true)

        // Triggers guarded Task { await finishResponse() } for r1.
        call.reportPlayedForTesting(id: "r1", milliseconds: 20)
        // Before that Task runs, a newer response r2 starts.
        call.prepareConnectedResponseForTesting(responseID: "r2", receivedMilliseconds: 40, responseDone: false)

        try await Task.sleep(for: .milliseconds(30))
        #expect(call.responseID == "r2")
    }

    @MainActor
    @Test func blockingInputClearsSpeakingUtterances() async throws {
        let call = RealtimeVoiceCall { _, _ in }
        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 40, responseDone: false)

        let speechStarted = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "e1", "seq": 1,
          "type": "input.speech_started", "sessionId": "s1",
          "payload": { "utteranceId": "u1" }
        }
        """#.utf8))
        await call.handleEventForTesting(speechStarted)
        #expect(call.speakingUtteranceCountForTesting == 1)

        call.setMuted(true)
        #expect(call.speakingUtteranceCountForTesting == 0)

        call.setMuted(false)
        await call.handleEventForTesting(speechStarted)
        #expect(call.speakingUtteranceCountForTesting == 1)

        let clarificationEvent = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "e2", "seq": 2,
          "type": "response.clarification", "sessionId": "s1",
          "payload": { "responseId": "r1", "requestId": "req-1", "question": "Proceed?" }
        }
        """#.utf8))
        await call.handleEventForTesting(clarificationEvent)
        #expect(call.speakingUtteranceCountForTesting == 0)
    }

    @MainActor
    @Test func zeroPollingApprovalsEnforceSafetyGuardAndSubmitOverWebSocket() async throws {
        let recorded = RecordedVoiceControls()
        let call = RealtimeVoiceCall { type, payload in
            await recorded.append(type: type, payload: payload)
        }
        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 40, responseDone: false)

        let highRiskApproval = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "ev-apr-1", "seq": 10, "type": "approval.requested", "sessionId": "s1",
          "payload": {
            "requestId": "req-high", "taskId": "task-1", "kind": "approval",
            "title": "Delete production bucket", "summary": "Will delete 12 files from /prod/archive",
            "operation": "bash.exec", "target": "/prod/archive", "impact": "Irreversible file deletion",
            "riskLevel": "high", "allowVoiceConfirm": false, "version": 1, "createdAt": 1735290000000
          }
        }
        """#.utf8))
        await call.handleEventForTesting(highRiskApproval)

        let pending = try #require(call.approval)
        #expect(pending.requestId == "req-high")
        #expect(pending.riskLevel == .high)
        #expect(pending.requiresExplicitButtonTap)
        #expect(pending.target == "/prod/archive")
        #expect(pending.impact == "Irreversible file deletion")
        #expect(call.workspaceBadgeCount >= 1)

        await call.respondToApproval(requestId: "req-high", approved: true)
        // Optimistic deletion is disabled: pending approval stays visible while resolving until approval.resolved arrives.
        #expect(call.approval?.requestId == "req-high")
        #expect(call.resolvingApprovalIDs.contains("req-high"))
        #expect(call.isResolvingApproval("req-high"))
        // Duplicate tap while resolving is ignored.
        await call.respondToApproval(requestId: "req-high", approved: true)
        let decisions = await recorded.approvalDecisions()
        #expect(decisions.count == 1)
        #expect(decisions.first?.requestId == "req-high")
        #expect(decisions.first?.decision == "approve")
        #expect(decisions.first?.source == "tap")
    }

    @MainActor
    @Test func approvalFailurePreservesPendingApprovalForRetry() async throws {
        let recorded = RecordedVoiceControls()
        let call = RealtimeVoiceCall { type, payload in
            await recorded.append(type: type, payload: payload)
        }
        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 40, responseDone: false)

        let requested = try Self.makeResumeTestEvent(
            sessionId: "s1",
            seq: 10,
            type: "approval.requested",
            payloadJSON: """
            {"requestId":"req-retry","kind":"approval","title":"Run deploy","summary":"Deploy release","operation":"bash.exec","riskLevel":"high","allowVoiceConfirm":false,"version":1}
            """
        )
        await call.handleEventForTesting(requested)
        await call.respondToApproval(requestId: "req-retry", approved: true)
        #expect(call.resolvingApprovalIDs.contains("req-retry"))

        // APPROVAL_FAILED clears resolvingApprovalIDs while preserving pendingApprovals so user can retry.
        let failed = try Self.makeResumeTestEvent(
            sessionId: "s1", seq: 11, type: "session.error",
            payloadJSON: #"{"code":"APPROVAL_FAILED","requestId":"req-retry","recoverable":true}"#
        )
        await call.handleEventForTesting(failed)
        #expect(call.approval?.requestId == "req-retry")
        #expect(!call.resolvingApprovalIDs.contains("req-retry"))
        #expect(call.errorCode == "APPROVAL_FAILED")

        await call.respondToApproval(requestId: "req-retry", approved: true)
        #expect(call.resolvingApprovalIDs.contains("req-retry"))
        #expect(call.errorCode == nil)
        #expect(await recorded.approvalDecisions().count == 2)

        // VOICE_CONFIRM_NOT_ALLOWED (without requestId) also unlocks retry without dropping the pending approval.
        let voiceDenied = try Self.makeResumeTestEvent(
            sessionId: "s1", seq: 12, type: "session.error",
            payloadJSON: #"{"code":"VOICE_CONFIRM_NOT_ALLOWED","recoverable":true}"#
        )
        await call.handleEventForTesting(voiceDenied)
        #expect(call.approval?.requestId == "req-retry")
        #expect(call.resolvingApprovalIDs.isEmpty)

        // Only approval.resolved removes the pending approval.
        let resolved = try Self.makeResumeTestEvent(
            sessionId: "s1", seq: 13, type: "approval.resolved",
            payloadJSON: #"{"requestId":"req-retry","status":"approved"}"#
        )
        await call.handleEventForTesting(resolved)
        #expect(call.approval == nil)
        #expect(call.resolvingApprovalIDs.isEmpty)
    }

    @Test func resumeHandshakeAllowsReplayedSequenceGapsThenReenablesStrictContinuity() async throws {
        let session = try Self.makeResumeTestSession(sessionId: "s-resume")
        let transport = RealtimeVoiceTransport()
        defer { Task { await transport.close() } }

        // Post-disconnect resume handshake: previously ready at seq 12, now !ready awaiting session.resumed.
        await transport.prepareForSequenceTesting(session: session, eventSequence: 12, hasBeenReady: true, ready: false)

        // Non-bootstrap send must be rejected while !ready.
        await #expect(throws: RealtimeVoiceTransportError.disconnected) {
            try await transport.send("media.transport.fallback", payload: .init(reason: "peer_unavailable"))
        }

        // Replayed event with gap (e.g., missed session.pong or >128-event eviction) must succeed.
        let replayed = try Self.makeResumeTestEvent(
            sessionId: "s-resume", seq: 150, type: "response.text.delta",
            payloadJSON: #"{"responseId":"r1","delta":"hello"}"#
        )
        try await transport.receiveEventForTesting(replayed, session: session)
        #expect(await transport.eventSequenceForTesting == 150)
        #expect(await !transport.isReadyForTesting)

        // Duplicate sequence during replay must still fail.
        let duplicate = try Self.makeResumeTestEvent(
            sessionId: "s-resume", seq: 150, type: "response.text.delta",
            payloadJSON: #"{"responseId":"r1","delta":"dup"}"#
        )
        await #expect(throws: RealtimeVoiceTransportError.protocolMismatch) {
            try await transport.receiveEventForTesting(duplicate, session: session)
        }

        // session.resumed completes handshake and re-enables strict +1 continuity.
        let resumed = try Self.makeResumeTestEvent(
            sessionId: "s-resume", seq: 152, type: "session.resumed",
            payloadJSON: #"{"connectionEpoch":2,"replayedEventCount":1}"#
        )
        try await transport.receiveEventForTesting(resumed, session: session)
        #expect(await transport.isReadyForTesting)
        #expect(await transport.eventSequenceForTesting == 152)

        let liveNext = try Self.makeResumeTestEvent(
            sessionId: "s-resume", seq: 153, type: "input.transcript.final",
            payloadJSON: #"{"utteranceId":"u1","text":"ok"}"#
        )
        try await transport.receiveEventForTesting(liveNext, session: session)
        #expect(await transport.eventSequenceForTesting == 153)

        let liveGap = try Self.makeResumeTestEvent(
            sessionId: "s-resume", seq: 155, type: "input.transcript.final",
            payloadJSON: #"{"utteranceId":"u2","text":"gap"}"#
        )
        await #expect(throws: RealtimeVoiceTransportError.protocolMismatch) {
            try await transport.receiveEventForTesting(liveGap, session: session)
        }
        await transport.close()
    }

    private static func makeResumeTestSession(sessionId: String) throws -> RealtimeVoiceSession {
        let json = """
        {
          "sessionId": "\(sessionId)",
          "ticket": "ticket-0123456789abcdef0123456789abcdef",
          "resumeToken": "resume-0123456789abcdef0123456789abcdef",
          "resumeGraceMs": 30000, "websocketPath": "/api/voice/realtime/v4/ws",
          "protocolVersion": 4, "connectionEpoch": 1,
          "bargeIn": { "enabled": true, "mode": "acoustic_instant", "localFadeMs": 15 },
          "inputFormat": { "encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1 },
          "media": { "transport": "websocket-pcm", "codec": "pcm_s16le", "frameDurationMs": 20 },
          "limits": { "maxBinaryFrameBytes": 65536, "maxSessionMs": 300000, "idleTimeoutMs": 30000 },
          "route": { "engine": "omni" }
        }
        """
        return try JSONDecoder().decode(RealtimeVoiceSession.self, from: Data(json.utf8))
    }

    private static func makeResumeTestEvent(
        sessionId: String,
        seq: Int,
        type: String,
        payloadJSON: String
    ) throws -> RealtimeVoiceEvent {
        let json = """
        {"protocolVersion":4,"eventId":"ev-\(seq)","seq":\(seq),"type":"\(type)","sessionId":"\(sessionId)","payload":\(payloadJSON)}
        """
        return try RealtimeVoiceProtocol.decodeEvent(Data(json.utf8))
    }

    @MainActor
    @Test func approvalResolvedAndAgentArtifactUpdateWorkspaceDrawer() async throws {
        let call = RealtimeVoiceCall { _, _ in }
        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 40, responseDone: false)

        let artifactEvent = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "ev-art-1", "seq": 11, "type": "agent.artifact", "sessionId": "s1",
          "payload": {
            "taskId": "task-1", "artifactId": "art-1", "kind": "code",
            "title": "deploy.sh", "preview": "echo 'hello world'", "openUri": "https://example.com/deploy"
          }
        }
        """#.utf8))
        await call.handleEventForTesting(artifactEvent)
        #expect(call.artifacts.count == 1)
        #expect(call.artifacts.first?.kind == .code)
        #expect(call.artifacts.first?.content == "echo 'hello world'")
        #expect(call.artifacts.first?.url == "https://example.com/deploy")

        let lowRiskApproval = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "ev-apr-2", "seq": 12, "type": "approval.requested", "sessionId": "s1",
          "payload": {
            "requestId": "req-low", "kind": "approval", "title": "Create calendar event",
            "summary": "Sync tomorrow 10:00", "operation": "calendar.create",
            "riskLevel": "low", "allowVoiceConfirm": true, "version": 1, "createdAt": 1735290001000
          }
        }
        """#.utf8))
        await call.handleEventForTesting(lowRiskApproval)
        #expect(call.approval?.requiresExplicitButtonTap == false)

        let resolvedEvent = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "ev-apr-3", "seq": 13, "type": "approval.resolved", "sessionId": "s1",
          "payload": { "requestId": "req-low", "status": "approved" }
        }
        """#.utf8))
        await call.handleEventForTesting(resolvedEvent)
        #expect(call.pendingApprovals.isEmpty)
    }

    @MainActor
    @Test func multimodalPhotoInputCompressesAndSendsWithoutInterruptingVoice() async throws {
        let recorded = RecordedVoiceControls()
        let call = RealtimeVoiceCall { type, payload in
            await recorded.append(type: type, payload: payload)
        }
        call.prepareConnectedResponseForTesting(responseID: "r-active", receivedMilliseconds: 80, responseDone: false)

        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 1600, height: 1200))
        let image = renderer.image { context in
            UIColor.systemBlue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 1600, height: 1200))
        }
        let pngData = try #require(image.pngData())
        let sent = await call.sendImageAttachment(pngData, caption: "Architecture sketch")
        #expect(sent)
        // Active reply must remain uninterrupted.
        #expect(call.responseID == "r-active")
        #expect(call.transcriptItems.last?.role == .attachment)

        let attachments = await recorded.attachments()
        #expect(attachments.count == 1)
        let payload = try #require(attachments.first)
        #expect(payload.mimeType == "image/jpeg")
        #expect(payload.kind == "image")
        #expect(payload.caption == "Architecture sketch")
        let dataURL = try #require(payload.urlOrBase64Ref)
        #expect(dataURL.hasPrefix("data:image/jpeg;base64,"))
        #expect(dataURL.utf8.count <= RealtimeVoiceImageEncoder.defaultMaxDataURLBytes)
    }

    @Test func voiceWorkspaceStringsLocalizeInEnglishAndChinese() {
        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en")
        let keys = [
            "实时工作区", "发图", "发送图片", "已发送图片", "审批请求", "助手产物",
            "实时字幕", "低风险", "中风险", "高风险",
            "高风险操作，需要点击屏幕按钮确认", "此操作需要点击屏幕按钮确认"
        ]
        for key in keys {
            let zhText = AppLocalization.string(key, locale: zhLocale)
            let enText = AppLocalization.string(key, locale: enLocale)
            #expect(!zhText.isEmpty)
            #expect(!enText.isEmpty)
            #expect(zhText != enText, "Missing English translation for \(key)")
        }
    }
}

private actor RecordedVoiceControls {
    private var entries: [(type: String, payload: RealtimeVoiceControlPayload)] = []

    func append(type: String, payload: RealtimeVoiceControlPayload) {
        entries.append((type, payload))
    }

    func playedDurations() -> [Int] {
        entries
            .filter { $0.type == "response.audio.played" }
            .compactMap(\.payload.playedDurationMs)
    }

    func approvalDecisions() -> [RealtimeVoiceControlPayload] {
        entries
            .filter { $0.type == "approval.decision" }
            .map(\.payload)
    }

    func attachments() -> [RealtimeVoiceControlPayload] {
        entries
            .filter { $0.type == "input.multimodal_attachment" }
            .map(\.payload)
    }
}
