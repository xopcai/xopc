// swiftlint:disable file_length
import Foundation
import os
import Testing
@testable import XopcMobile

struct CallKitCoordinatorTests {
    @MainActor
    private struct Harness {
        let coordinator: CallKitCoordinator
        let backend: MockCallKitBackend
        let cleanup: () -> Void
    }

    @MainActor
    private func makeHarness(
        enabled: Bool? = nil,
        regionCode: String? = "US",
        buildEnabled: Bool = true
    ) -> Harness {
        let suiteName = "ai.xopc.tests.callkit.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        if let enabled {
            CallKitPreferences.setEnabled(enabled, defaults: defaults)
        }
        let backend = MockCallKitBackend()
        let coordinator = CallKitCoordinator(
            backend: backend,
            defaults: defaults,
            regionCodeProvider: { regionCode },
            buildEnabledProvider: { buildEnabled }
        )
        return Harness(coordinator: coordinator, backend: backend) {
            defaults.removePersistentDomain(forName: suiteName)
        }
    }

    @MainActor
    @Test func disabledPreferenceFallsBackSilentlyWithoutTouchingBackend() async {
        let harness = makeHarness(enabled: false)
        defer { harness.cleanup() }

        #expect(!harness.coordinator.isEffectivelyEnabled)
        let started = await harness.coordinator.startOutgoingCall(handle: "conv-1", displayName: "Ada")
        #expect(!started)
        #expect(!harness.coordinator.isActive)
        #expect(harness.backend.startedCalls.isEmpty)
    }

    @MainActor
    @Test func chinaRegionGuardDisablesCallKitEvenWhenUserPreferenceIsEnabled() async {
        let harness = makeHarness(enabled: true, regionCode: "CN")
        defer { harness.cleanup() }

        #expect(!CallKitPreferences.isRegionAllowed(regionCode: "CN"))
        #expect(!CallKitPreferences.isRegionAllowed(regionCode: "cn"))
        #expect(CallKitPreferences.isRegionAllowed(regionCode: "US"))
        #expect(!harness.coordinator.isEffectivelyEnabled)
        let started = await harness.coordinator.startOutgoingCall(handle: "conv-1", displayName: "Ada")
        #expect(!started)
        #expect(harness.backend.startedCalls.isEmpty)
    }

    @MainActor
    @Test func buildKillSwitchDisablesCallKitSilently() async {
        let harness = makeHarness(buildEnabled: false)
        defer { harness.cleanup() }

        #expect(!harness.coordinator.isEffectivelyEnabled)
        let started = await harness.coordinator.startOutgoingCall(handle: "conv-1", displayName: "Ada")
        #expect(!started)
        #expect(harness.backend.startedCalls.isEmpty)
    }

    @MainActor
    @Test func backendStartFailureFallsBackSilently() async {
        let harness = makeHarness()
        defer { harness.cleanup() }
        harness.backend.shouldFailStart = true

        let started = await harness.coordinator.startOutgoingCall(handle: "conv-1", displayName: "Ada")
        #expect(!started)
        #expect(!harness.coordinator.isActive)
        #expect(harness.coordinator.activeCallUUID == nil)
    }

    @MainActor
    @Test func bidirectionalMuteAndEndSyncWithoutFeedbackLoops() async throws {
        let harness = makeHarness(enabled: true)
        defer { harness.cleanup() }

        var muteEvents: [Bool] = []
        var systemEndCount = 0
        harness.coordinator.onMuteChanged = { muteEvents.append($0) }
        harness.coordinator.onEndedBySystem = { systemEndCount += 1 }

        let started = await harness.coordinator.startOutgoingCall(handle: "conv-1", displayName: "Ada")
        #expect(started)
        let uuid = try #require(harness.coordinator.activeCallUUID)
        #expect(harness.backend.startedCalls.count == 1)
        #expect(harness.backend.connectingUUIDs == [uuid])

        harness.coordinator.reportConnected()
        #expect(harness.backend.connectedUUIDs == [uuid])

        // App -> CallKit mute sync + echoed CXSetMutedCallAction must not loop back.
        await harness.coordinator.syncMuted(true)
        #expect(harness.coordinator.isMuted)
        #expect(harness.backend.mutedCommands == [true])
        harness.backend.emit(.muteChanged(uuid, true))
        #expect(muteEvents.isEmpty)

        // System/Bluetooth -> App unmute updates state and notifies callback.
        harness.backend.emit(.muteChanged(uuid, false))
        #expect(!harness.coordinator.isMuted)
        #expect(muteEvents == [false])

        // App -> CallKit hangup must ignore echoed CXEndCallAction.
        await harness.coordinator.endCall(reason: .localHangup)
        #expect(!harness.coordinator.isActive)
        #expect(harness.backend.endedCalls.count == 1)
        harness.backend.emit(.endedBySystem(uuid))
        #expect(systemEndCount == 0)
    }

    @MainActor
    @Test func holdResumeAndAudioSessionCallbacksSyncCleanly() async throws {
        let harness = makeHarness(enabled: true)
        defer { harness.cleanup() }

        var holdEvents: [Bool] = []
        var audioActivatedCount = 0
        var audioDeactivatedCount = 0
        harness.coordinator.onHoldChanged = { holdEvents.append($0) }
        harness.coordinator.onAudioSessionActivated = { audioActivatedCount += 1 }
        harness.coordinator.onAudioSessionDeactivated = { audioDeactivatedCount += 1 }

        let started = await harness.coordinator.startOutgoingCall(handle: "conv-hold", displayName: "Ada")
        #expect(started)
        let uuid = try #require(harness.coordinator.activeCallUUID)

        harness.backend.emit(.holdChanged(uuid, true))
        #expect(harness.coordinator.isOnHold)
        #expect(holdEvents == [true])
        harness.backend.emit(.audioSessionDeactivated)
        #expect(!harness.coordinator.isAudioSessionActive)
        #expect(audioDeactivatedCount == 1)

        harness.backend.emit(.holdChanged(uuid, false))
        #expect(!harness.coordinator.isOnHold)
        #expect(holdEvents == [true, false])
        harness.backend.emit(.audioSessionActivated)
        #expect(harness.coordinator.isAudioSessionActive)
        #expect(audioActivatedCount == 1)
    }

    @MainActor
    @Test func systemInitiatedEndNotifiesAppToHangUp() async throws {
        let harness = makeHarness()
        defer { harness.cleanup() }

        var systemEnded = false
        harness.coordinator.onEndedBySystem = { systemEnded = true }

        let started = await harness.coordinator.startOutgoingCall(handle: "conv-2", displayName: "Ada")
        #expect(started)
        let uuid = try #require(harness.coordinator.activeCallUUID)

        harness.backend.emit(.endedBySystem(uuid))
        #expect(systemEnded)
        #expect(!harness.coordinator.isActive)
    }

    @MainActor
    @Test func realtimeVoiceCallSyncsMuteHoldAndEndWithCallKit() async throws {
        let harness = makeHarness()
        defer { harness.cleanup() }

        let recorder = RecordedCallControls()
        let call = RealtimeVoiceCall(
            sendControl: { type, payload in
                await recorder.append(type: type, payload: payload)
            },
            callKit: harness.coordinator
        )

        let started = await harness.coordinator.startOutgoingCall(handle: "conv-3", displayName: "Ada")
        #expect(started)
        let uuid = try #require(harness.coordinator.activeCallUUID)

        call.prepareConnectedResponseForTesting(responseID: "r1", receivedMilliseconds: 40)
        call.markCallKitActiveForTesting(true)

        // System mute -> updates call.muted and emits input.mute(true).
        harness.backend.emit(.muteChanged(uuid, true))
        #expect(call.muted)

        // Cellular call hold -> updates call.held.
        harness.backend.emit(.holdChanged(uuid, true))
        #expect(call.held)

        // Cellular call unhold + system unmute -> restores unmuted input.
        harness.backend.emit(.holdChanged(uuid, false))
        #expect(!call.held)
        harness.backend.emit(.muteChanged(uuid, false))
        #expect(!call.muted)

        // App-initiated mute syncs back to CallKit backend.
        call.setMuted(true)
        for _ in 0 ..< 40 {
            if !harness.backend.mutedCommands.isEmpty {
                break
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(harness.backend.mutedCommands.last == true)

        let mutePayloads = await recorder.mutedPayloads()
        #expect(!mutePayloads.isEmpty)
        #expect(mutePayloads.last == true)

        // System end (e.g. AirPods button) terminates the voice call.
        harness.backend.emit(.endedBySystem(uuid))
        for _ in 0 ..< 40 {
            if call.phase == .idle {
                break
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(call.phase == .idle)
    }
}

extension CallKitCoordinatorTests {
    @Test func cosineFadeOutAppliesFifteenMillisecondPopFreeRamp() {
        let expectedFadeSamples = RealtimeVoiceAudio.fadeSampleCount(fadeMs: 15, sampleRate: 24000)
        #expect(expectedFadeSamples == 360)

        var samples = [Int16](repeating: 20000, count: 480)
        RealtimeVoiceAudio.applyCosineFadeOut(to: &samples, fadeSampleCount: expectedFadeSamples)

        #expect(samples[0] > 19900)
        #expect(samples[179] >= 9000 && samples[179] <= 11000)
        #expect(samples[359] == 0)
        for sampleIndex in 1 ..< expectedFadeSamples {
            #expect(samples[sampleIndex] <= samples[sampleIndex - 1])
        }
        for sampleIndex in expectedFadeSamples ..< samples.count {
            #expect(samples[sampleIndex] == 0)
        }
    }

    @Test func voiceMediaConfigEncodesCamelCaseJSONMatchingRustFFI() throws {
        let config = XopcVoiceMediaConfig(
            peerEndpointId: String(repeating: "a", count: 64),
            relayUrl: "https://relay.xopc.ai/",
            directAddrs: ["192.168.1.46:50411"],
            sessionId: "v4_session_1",
            mediaToken: String(repeating: "t", count: 32),
            connectionEpoch: 2,
            sampleRateIn: 16000,
            sampleRateOut: 24000,
            codec: "opus",
            opus: XopcVoiceOpusConfig(
                sampleRate: 24000,
                channels: 1,
                uplinkBitrateBps: 24000,
                downlinkBitrateBps: 32000,
                dtx: true,
                inbandFec: true
            )
        )

        let jsonText = try config.encodeJSON()
        let json = try #require(JSONSerialization.jsonObject(with: Data(jsonText.utf8)) as? [String: Any])
        #expect(json["peerEndpointId"] as? String == String(repeating: "a", count: 64))
        #expect(json["relayUrl"] as? String == "https://relay.xopc.ai/")
        #expect(json["directAddrs"] as? [String] == ["192.168.1.46:50411"])
        #expect(json["sessionId"] as? String == "v4_session_1")
        #expect(json["mediaToken"] as? String == String(repeating: "t", count: 32))
        #expect(json["connectionEpoch"] as? Int == 2)
        #expect(json["sampleRateIn"] as? Int == 16000)
        #expect(json["sampleRateOut"] as? Int == 24000)
        #expect(json["codec"] as? String == "opus")

        let opus = try #require(json["opus"] as? [String: Any])
        #expect(opus["sampleRate"] as? Int == 24000)
        #expect(opus["channels"] as? Int == 1)
        #expect(opus["uplinkBitrateBps"] as? Int == 24000)
        #expect(opus["downlinkBitrateBps"] as? Int == 32000)
        #expect(opus["dtx"] as? Bool == true)
        #expect(opus["inbandFec"] as? Bool == true)
    }

    @Test func voiceMediaStatsDecodesRustFFISuccessAndErrorJSON() throws {
        let successJSON = #"""
        {
          "ok": true,
          "datagram": true,
          "pathKind": "direct_lan",
          "stats": {
            "rttMs": 4.5,
            "jitterMs": 1.25,
            "packetLossPct": 0.5,
            "plcRatePct": 0.2,
            "targetJitterMs": 40,
            "queuedFrames": 2,
            "underrunCount": 0,
            "fecRecoveredCount": 3,
            "plcFrames": 1,
            "framesPlayed": 250,
            "level": "good"
          }
        }
        """#
        let snapshot = try XopcVoiceMediaStatsSnapshot.decodeStatsJSON(successJSON)
        #expect(snapshot.ok)
        #expect(snapshot.datagram == true)
        #expect(snapshot.pathKind == .directLan)
        let stats = try #require(snapshot.stats)
        #expect(stats.rttMs == 4.5)
        #expect(stats.jitterMs == 1.25)
        #expect(stats.packetLossPct == 0.5)
        #expect(stats.plcRatePct == 0.2)
        #expect(stats.targetJitterMs == 40)
        #expect(stats.queuedFrames == 2)
        #expect(stats.underrunCount == 0)
        #expect(stats.fecRecoveredCount == 3)
        #expect(stats.plcFrames == 1)
        #expect(stats.framesPlayed == 250)
        #expect(stats.level == "good")

        let errorJSON = #"{"ok":false,"error":"invalid or closed XopcVoiceHandle"}"#
        let errorSnapshot = try XopcVoiceMediaStatsSnapshot.decodeStatsJSON(errorJSON)
        #expect(!errorSnapshot.ok)
        #expect(errorSnapshot.stats == nil)
        #expect(errorSnapshot.error == "invalid or closed XopcVoiceHandle")
    }

    @Test func v4SessionRequestAndQuicOpusContractDecodeCleanly() throws {
        let request = RealtimeVoiceSessionRequest.v4(conversationId: "conv-1", language: "zh", hardwareAec: true, preferQuicOpus: true)
        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any])
        #expect(object["supportedProtocolVersions"] as? [Int] == [4])
        #expect(object["mediaPreferences"] as? [String] == ["quic-opus", "websocket-pcm"])
        let capabilities = try #require(object["clientCapabilities"] as? [String: Any])
        #expect(capabilities["hardwareAec"] as? Bool == true)
        #expect(capabilities["localBargeInFade"] as? Bool == true)
        #expect(capabilities["platform"] as? String == "ios")

        let sessionJSON = #"""
        {
          "sessionId": "session-v4", "ticket": "secret-ticket-value-12345678901234567890",
          "resumeToken": "resume-token-value-12345678901234567890", "resumeGraceMs": 30000,
          "websocketPath": "/api/voice/realtime/v4/ws", "protocolVersion": 4, "connectionEpoch": 1,
          "bargeIn": { "enabled": true, "mode": "acoustic_instant", "localFadeMs": 15 },
          "inputFormat": { "encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1 },
          "media": {
            "transport": "quic-opus", "codec": "opus", "frameDurationMs": 20,
            "opus": { "sampleRate": 24000, "channels": 1, "uplinkBitrateBps": 24000, "downlinkBitrateBps": 32000, "dtx": true, "inbandFec": true },
            "quicMedia": { "alpn": "xopc/voice/media/4", "mediaToken": "token-0123456789abcdef0123456789abcdef", "maxDatagramBytes": 1100 }
          },
          "limits": { "maxBinaryFrameBytes": 65536, "maxSessionMs": 300000, "idleTimeoutMs": 30000 },
          "route": { "engine": "omni" }
        }
        """#
        let decoded = try JSONDecoder().decode(RealtimeVoiceSession.self, from: Data(sessionJSON.utf8))
        #expect(decoded.supportsQuicOpus)
        #expect(decoded.supportsVoiceMedia)
        #expect(decoded.resumeGraceMs == 30000)
        #expect(decoded.bargeIn.mode == "acoustic_instant")
        #expect(decoded.media.quicMedia?.alpn == "xopc/voice/media/4")
        #expect(decoded.media.opus?.inbandFec == true)
    }

    @Test func unalignedDataSliceDecodesPCM16SamplesSafelyWithoutTrapping() {
        let expectedSamples: [Int16] = (0 ..< 320).map { index in
            Int16(truncatingIfNeeded: (index * 137) - 16000)
        }
        var raw = Data([0xAA])
        expectedSamples.withUnsafeBufferPointer { buffer in
            raw.append(UnsafeBufferPointer(
                start: UnsafeRawPointer(buffer.baseAddress!).assumingMemoryBound(to: UInt8.self),
                count: expectedSamples.count * MemoryLayout<Int16>.size
            ))
        }
        let unalignedSlice = raw[1 ..< raw.count]
        let isAligned = unalignedSlice.withUnsafeBytes { rawBytes -> Bool in
            guard let base = rawBytes.baseAddress else { return true }
            return Int(bitPattern: base).isMultiple(of: MemoryLayout<Int16>.alignment)
        }
        #expect(!isAligned)

        let decoded: [Int16]? = XopcVoiceMediaBridge.withAlignedPCM16Samples(from: unalignedSlice) { samples in
            Array(samples)
        }
        #expect(decoded == expectedSamples)

        // Odd byte count is rejected cleanly.
        let oddData = Data([0x01, 0x02, 0x03])
        let rejected: [Int16]? = XopcVoiceMediaBridge.withAlignedPCM16Samples(from: oddData) { Array($0) }
        #expect(rejected == nil)
    }

    @MainActor
    @Test func quicVoiceMediaSurvivesBargeInAndPollsOffMainActor() async throws {
        let audio = RealtimeVoiceAudio()
        defer { audio.stop() }
        audio.allowHeadlessVoiceMediaForTesting = true

        let mockSession = MockVoiceMediaSession(frames: [
            XopcVoicePlaybackFrame(samplesWritten: 480, streamId: 7, playedMs: 20, state: .audio),
            XopcVoicePlaybackFrame(samplesWritten: 480, streamId: 7, playedMs: 40, state: .audio)
        ])

        var playedEvents: [(streamId: UInt32, playedMs: UInt32)] = []
        audio.attachVoiceMediaSession(mockSession) { streamId, playedMs in
            playedEvents.append((streamId, playedMs))
        }
        let generationBeforeBargeIn = audio.voiceMediaGenerationForTesting

        for _ in 0 ..< 40 where playedEvents.count < 2 {
            try await Task.sleep(for: .milliseconds(15))
        }
        #expect(playedEvents.count >= 2)
        #expect(mockSession.polledOffMainThread)

        // Barge-in increments playbackGeneration, NOT voiceMediaGeneration.
        let bargeInPlayedMs = audio.bargeInFadeOut(responseID: "r1", streamId: 7, fadeMs: 15)
        #expect(bargeInPlayedMs == 40)
        #expect(audio.voiceMediaGenerationForTesting == generationBeforeBargeIn)
        #expect(mockSession.bargeInCalls.count == 1)

        // Subsequent QUIC frames after barge-in must still deliver onDownlinkPlayed.
        mockSession.enqueue(frames: [
            XopcVoicePlaybackFrame(samplesWritten: 480, streamId: 8, playedMs: 20, state: .audio),
            XopcVoicePlaybackFrame(samplesWritten: 480, streamId: 8, playedMs: 60, state: .audio)
        ])
        for _ in 0 ..< 40 where !playedEvents.contains(where: { $0.streamId == 8 && $0.playedMs == 60 }) {
            try await Task.sleep(for: .milliseconds(15))
        }
        let receivedPostBargeIn = playedEvents.contains { $0.streamId == 8 && $0.playedMs == 60 }
        #expect(receivedPostBargeIn)

        // Detaching increments voiceMediaGeneration and closes the session.
        audio.detachVoiceMediaSession()
        #expect(audio.voiceMediaGenerationForTesting == generationBeforeBargeIn + 1)
        #expect(mockSession.closed)
    }

    @MainActor
    @Test func callKitHoldAndDeactivatedSessionIgnoreEngineConfigurationChanges() {
        let audio = RealtimeVoiceAudio()
        defer { audio.stop() }
        var routeFailures = 0

        audio.configureCallKitStateForTesting(managed: true, audioSessionActive: false) {
            routeFailures += 1
        }
        audio.handleAudioEngineConfigurationChange()
        #expect(routeFailures == 0)
        #expect(audio.needsEngineReconfigureForTesting)

        audio.configureCallKitStateForTesting(managed: true, audioSessionActive: true) {
            routeFailures += 1
        }
        audio.setHeld(true)
        audio.handleAudioEngineConfigurationChange()
        #expect(routeFailures == 0)
        #expect(audio.needsEngineReconfigureForTesting)
    }

    @MainActor
    @Test func quicActivityDrivesAcousticBargeInAndPreventsPrematureResponseDone() async throws {
        let recorder = RecordedCallControls()
        let call = RealtimeVoiceCall { type, payload in
            await recorder.append(type: type, payload: payload)
        }
        let bargeIn = RealtimeVoiceSession.BargeInConfig(enabled: true, mode: "acoustic_instant", localFadeMs: 15)

        // 1. Acoustic instant barge-in must fire on QUIC playback even when WebSocket receivedMilliseconds == 0.
        call.prepareConnectedResponseForTesting(responseID: "r-quic-1", receivedMilliseconds: 0, responseDone: false)
        call.configureQuicVoiceMediaForTesting(active: true, bargeIn: bargeIn)
        call.reportQuicDownlinkPlayedForTesting(streamId: 1, playedMs: 60)

        let speechStarted = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "ev-barge-1", "seq": 1,
          "type": "input.speech_started", "sessionId": "s1",
          "payload": { "utteranceId": "u-barge" }
        }
        """#.utf8))
        await call.handleEventForTesting(speechStarted)
        #expect(call.responseID.isEmpty)
        #expect(await recorder.bargeInResponseIDs() == ["r-quic-1"])

        // 2. response.done must NOT prematurely finish while QUIC audio is actively playing.
        call.prepareConnectedResponseForTesting(responseID: "r-quic-2", receivedMilliseconds: 0, responseDone: false)
        call.configureQuicVoiceMediaForTesting(active: true, bargeIn: bargeIn)
        call.reportQuicDownlinkPlayedForTesting(streamId: 2, playedMs: 80)

        let responseDone = try RealtimeVoiceProtocol.decodeEvent(Data(#"""
        {
          "protocolVersion": 4, "eventId": "ev-done-2", "seq": 2,
          "type": "response.done", "sessionId": "s1",
          "payload": { "responseId": "r-quic-2", "audio": true }
        }
        """#.utf8))
        await call.handleEventForTesting(responseDone)
        #expect(call.responseID == "r-quic-2")

        // Once QUIC audio goes quiet past the drain window, finishResponse runs automatically.
        for _ in 0 ..< 25 where !call.responseID.isEmpty {
            try await Task.sleep(for: .milliseconds(30))
        }
        #expect(call.responseID.isEmpty)
    }
}

@MainActor
private final class MockCallKitBackend: CallKitBackend {
    struct MockFailure: Error {}

    struct StartedCall: Equatable {
        let uuid: UUID
        let handle: String
        let displayName: String
    }

    var onEvent: (@MainActor (CallKitBackendEvent) -> Void)?
    var shouldFailStart = false

    private(set) var startedCalls: [StartedCall] = []
    private(set) var connectingUUIDs: [UUID] = []
    private(set) var connectedUUIDs: [UUID] = []
    private(set) var updatedDisplayNames: [String] = []
    private(set) var mutedCommands: [Bool] = []
    private(set) var heldCommands: [Bool] = []
    private(set) var endedCalls: [(uuid: UUID, reason: CallKitEndReason)] = []
    private(set) var invalidated = false

    func startOutgoingCall(uuid: UUID, handle: String, displayName: String) async throws {
        if shouldFailStart {
            throw MockFailure()
        }
        startedCalls.append(StartedCall(uuid: uuid, handle: handle, displayName: displayName))
    }

    func reportOutgoingCallConnecting(uuid: UUID, startedAt _: Date) {
        connectingUUIDs.append(uuid)
    }

    func reportOutgoingCallConnected(uuid: UUID, connectedAt _: Date) {
        connectedUUIDs.append(uuid)
    }

    func reportCallUpdated(uuid _: UUID, displayName: String) {
        updatedDisplayNames.append(displayName)
    }

    func setMuted(uuid _: UUID, muted: Bool) async throws {
        mutedCommands.append(muted)
    }

    func setHeld(uuid _: UUID, onHold: Bool) async throws {
        heldCommands.append(onHold)
    }

    func endCall(uuid: UUID, reason: CallKitEndReason) async throws {
        endedCalls.append((uuid, reason))
    }

    func invalidate() {
        invalidated = true
    }

    func emit(_ event: CallKitBackendEvent) {
        onEvent?(event)
    }
}

private actor RecordedCallControls {
    private var entries: [(type: String, payload: RealtimeVoiceControlPayload)] = []

    func append(type: String, payload: RealtimeVoiceControlPayload) {
        entries.append((type, payload))
    }

    func mutedPayloads() -> [Bool] {
        entries
            .filter { $0.type == "input.mute" }
            .compactMap(\.payload.muted)
    }

    func bargeInResponseIDs() -> [String] {
        entries
            .filter { $0.type == "barge_in.local" }
            .compactMap(\.payload.responseId)
    }
}

private final class MockVoiceMediaSession: XopcVoiceMediaSession, @unchecked Sendable {
    private struct State: Sendable {
        var queue: [XopcVoicePlaybackFrame]
        var lastPlayedMs: UInt32 = 0
        var bargeInCalls: [(streamId: UInt32, fadeMs: UInt16)] = []
        var polledOffMainThread = false
        var closed = false
    }

    let isDatagram = true
    let sessionTag: UInt32 = 42
    private let state: OSAllocatedUnfairLock<State>

    init(frames: [XopcVoicePlaybackFrame]) {
        state = OSAllocatedUnfairLock(initialState: State(queue: frames))
    }

    var polledOffMainThread: Bool {
        state.withLock(\.polledOffMainThread)
    }

    var bargeInCalls: [(streamId: UInt32, fadeMs: UInt16)] {
        state.withLock(\.bargeInCalls)
    }

    var closed: Bool {
        state.withLock(\.closed)
    }

    func enqueue(frames: [XopcVoicePlaybackFrame]) {
        state.withLock { $0.queue.append(contentsOf: frames) }
    }

    func pushCapturePCM(
        streamId _: UInt32,
        samples _: UnsafeBufferPointer<Int16>,
        flags _: UInt8,
        timestampMs _: UInt32
    ) -> XopcVoicePushResult {
        .sent
    }

    func pushCapturePCM(
        streamId _: UInt32,
        pcmData _: Data,
        flags _: UInt8,
        timestampMs _: UInt32
    ) -> XopcVoicePushResult {
        .sent
    }

    func pollPlaybackPCM(into buffer: UnsafeMutableBufferPointer<Int16>) -> XopcVoicePlaybackFrame? {
        let offMain = !Thread.isMainThread
        let next: XopcVoicePlaybackFrame? = state.withLock { current in
            if offMain {
                current.polledOffMainThread = true
            }
            guard !current.queue.isEmpty else { return nil }
            let frame = current.queue.removeFirst()
            current.lastPlayedMs = max(current.lastPlayedMs, frame.playedMs)
            return frame
        }
        guard let next else { return nil }
        let count = min(next.samplesWritten, buffer.count)
        for sampleIndex in 0 ..< count {
            buffer[sampleIndex] = 1000
        }
        return next
    }

    func bargeInFade(streamId: UInt32, fadeMs: UInt16) -> UInt32 {
        state.withLock { current in
            current.bargeInCalls.append((streamId, fadeMs))
            return current.lastPlayedMs
        }
    }

    func updateEpoch(_: UInt16) -> Bool {
        true
    }

    func statsSnapshot() -> XopcVoiceMediaStatsSnapshot? {
        nil
    }

    func close() {
        state.withLock { $0.closed = true }
    }
}
