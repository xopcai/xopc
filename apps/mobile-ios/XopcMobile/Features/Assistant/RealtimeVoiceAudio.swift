// swiftlint:disable file_length
import AVFAudio
import Foundation
import os

@MainActor
// swiftlint:disable:next type_body_length
final class RealtimeVoiceAudio {
    nonisolated static let defaultBargeInFadeMs: UInt16 = 15
    nonisolated static let outputSampleRate: Double = 24000
    nonisolated static let outputFrameSamples = 480
    nonisolated static let inputFrameBytes = 640

    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var playbackFormat: AVAudioFormat?
    private var inputContinuation: AsyncStream<Data>.Continuation?
    private var interruptionObserver: NSObjectProtocol?
    private var routeObserver: NSObjectProtocol?
    private var engineObserver: NSObjectProtocol?
    private var playbackGeneration = 0
    private var voiceMediaGeneration = 0
    private var voiceProcessingEnabled = false
    private let playedTracker = OSAllocatedUnfairLock(initialState: PlayedProgressState())
    private let heldState = OSAllocatedUnfairLock(initialState: false)
    private var prerollResponseID: String?
    private var prerollBuffers: [(responseID: String, buffer: AVAudioPCMBuffer)] = []
    private var prerolling = true
    private var prerollTask: Task<Void, Never>?
    private var isDucked = false
    private var duckTask: Task<Void, Never>?
    private var lastScheduledTail: [Int16] = []
    private var callKitManagedAudioSession = false
    private var callKitAudioSessionActive = false
    private var needsEngineReconfigure = false
    private var voiceMediaSession: (any XopcVoiceMediaSession)?
    private var voiceMediaPollTask: Task<Void, Never>?
    private var onVoiceMediaDownlinkPlayed: ((UInt32, UInt32) -> Void)?
    private var voiceMediaUplinkRemainder = Data()
    private var voiceMediaUplinkTimestampMs: UInt32 = 0
    private var voiceMediaUplinkStreamId: UInt32 = 1
    private var voiceMediaUplinkStarted = false
    private var onPlayed: ((String, Int) -> Void)?
    private var onInterrupted: (() -> Void)?
    private var onRoute: ((String) -> Void)?
    private var onRouteFailure: (() -> Void)?
    private(set) var isMuted = false
    private(set) var isHeld = false
    #if DEBUG
        var allowHeadlessVoiceMediaForTesting = false
    #endif

    var hardwareAecEnabled: Bool {
        voiceProcessingEnabled
    }

    var hasVoiceMediaSession: Bool {
        voiceMediaSession != nil
    }

    var clientCapabilities: RealtimeVoiceClientCapabilities {
        RealtimeVoiceClientCapabilities(
            hardwareAec: voiceProcessingEnabled,
            localBargeInFade: true,
            richCards: true,
            multimodalInput: "snapshot",
            platform: "ios"
        )
    }

    private static let prerollFrameThreshold = 3
    private static let prerollDeadlineMs = 60
    private nonisolated static let playedReportIntervalSeconds: TimeInterval = 0.25

    nonisolated static func fadeSampleCount(fadeMs: UInt16, sampleRate: Double = outputSampleRate) -> Int {
        guard fadeMs > 0, sampleRate > 0 else { return 0 }
        return max(1, Int((sampleRate * Double(fadeMs) / 1000.0).rounded()))
    }

    /// Applies a pop-free half-cosine fade-out ramp (`0.5 * (1 + cos(pi * t))`) across `fadeSampleCount` samples
    /// and zeroes any trailing samples so barge-in stops cleanly without clicks.
    nonisolated static func applyCosineFadeOut(to samples: inout [Int16], fadeSampleCount: Int) {
        guard !samples.isEmpty else { return }
        let count = min(samples.count, max(0, fadeSampleCount))
        if count > 0 {
            for sampleIndex in 0 ..< count {
                let progress = Double(sampleIndex + 1) / Double(count)
                let gain = 0.5 * (1.0 + cos(.pi * progress))
                let scaled = (Double(samples[sampleIndex]) * gain).rounded()
                samples[sampleIndex] = Int16(clamping: Int(scaled))
            }
        }
        if count < samples.count {
            for sampleIndex in count ..< samples.count {
                samples[sampleIndex] = 0
            }
        }
    }

    func requestMicrophonePermission() async throws {
        guard await AVAudioApplication.requestRecordPermission() else {
            throw RealtimeVoiceAudioError.microphonePermissionDenied
        }
    }

    /// Configures the shared audio session category/mode ahead of a CallKit outgoing call transaction
    /// without prematurely activating the session.
    func configureAudioSessionForCall() {
        let session = AVAudioSession.sharedInstance()
        GeneratedMusicPlayback.shared.yieldAudioSession()
        try? session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        try? session.setPreferredIOBufferDuration(0.01)
    }

    // swiftlint:disable:next function_body_length
    func start(
        manageAudioSessionActivation: Bool = true,
        callKitAudioSessionActivated: Bool = false,
        onPlayed: @escaping (String, Int) -> Void,
        onInterrupted: @escaping () -> Void,
        onRoute: @escaping (String) -> Void,
        onRouteFailure: @escaping () -> Void
    ) throws -> AsyncStream<Data> {
        stop()
        callKitManagedAudioSession = !manageAudioSessionActivation
        callKitAudioSessionActive = !manageAudioSessionActivation && callKitAudioSessionActivated
        needsEngineReconfigure = false
        let session = AVAudioSession.sharedInstance()
        GeneratedMusicPlayback.shared.yieldAudioSession()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        // A preference: Bluetooth and other routes can select a larger hardware buffer.
        try? session.setPreferredIOBufferDuration(0.01)
        if manageAudioSessionActivation {
            try session.setActive(true)
        }

        let (stream, continuation) = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingNewest(32))
        let shouldStartImmediately = manageAudioSessionActivation || callKitAudioSessionActive
        if shouldStartImmediately {
            let started: StartedEngine
            do {
                started = try buildEngineWithFallback(continuation: continuation, startImmediately: true)
            } catch {
                continuation.finish()
                if manageAudioSessionActivation {
                    try? session.setActive(false, options: .notifyOthersOnDeactivation)
                }
                callKitManagedAudioSession = false
                callKitAudioSessionActive = false
                throw error
            }
            engine = started.engine
            player = started.player
            playbackFormat = started.outputFormat
            voiceProcessingEnabled = started.voiceProcessingEnabled
        } else {
            // CallKit owns AVAudioSession activation; never call setActive(true) and defer engine.start()/player.play()
            // until provider(_:didActivate:) invokes handleCallKitAudioSessionActivated().
            if let prepared = try? buildEngineWithFallback(continuation: continuation, startImmediately: false) {
                engine = prepared.engine
                player = prepared.player
                playbackFormat = prepared.outputFormat
                voiceProcessingEnabled = prepared.voiceProcessingEnabled
            } else {
                playbackFormat = try? Self.pcmFormat(sampleRate: Self.outputSampleRate)
                needsEngineReconfigure = true
            }
        }

        inputContinuation = continuation
        self.onPlayed = onPlayed
        self.onInterrupted = onInterrupted
        self.onRoute = onRoute
        self.onRouteFailure = onRouteFailure
        installSessionObservers(session: session)
        if let engine {
            installEngineObserver(engine: engine)
        }
        onRoute(Self.routeName())
        return stream
    }

    func setMuted(_ muted: Bool) {
        isMuted = muted
    }

    func setHeld(_ held: Bool) {
        guard isHeld != held else { return }
        isHeld = held
        heldState.withLock { $0 = held }
        if held {
            player?.pause()
            engine?.pause()
        } else {
            guard !callKitManagedAudioSession || callKitAudioSessionActive else { return }
            if needsEngineReconfigure || engine == nil {
                guard inputContinuation != nil else { return }
                do {
                    try reconfigureAndStartEngine()
                } catch {
                    onRouteFailure?()
                }
                return
            }
            guard let engine, let player else { return }
            if !engine.isRunning {
                try? engine.start()
            }
            if !player.isPlaying {
                player.play()
            }
        }
    }

    func handleCallKitAudioSessionActivated() {
        callKitAudioSessionActive = true
        guard !isHeld else { return }
        if needsEngineReconfigure || engine == nil {
            guard inputContinuation != nil else { return }
            do {
                try reconfigureAndStartEngine()
            } catch {
                onRouteFailure?()
            }
            return
        }
        do {
            try ensurePlaybackReady()
        } catch {
            guard inputContinuation != nil else { return }
            do {
                try reconfigureAndStartEngine()
            } catch {
                onRouteFailure?()
            }
        }
    }

    func handleCallKitAudioSessionDeactivated() {
        callKitAudioSessionActive = false
        player?.pause()
        engine?.pause()
    }

    func handleAudioEngineConfigurationChange() {
        if isHeld || (callKitManagedAudioSession && !callKitAudioSessionActive) {
            needsEngineReconfigure = true
            return
        }
        guard let engine, !engine.isRunning else { return }
        onRouteFailure?()
    }

    func attachVoiceMediaSession(
        _ session: (any XopcVoiceMediaSession)?,
        onDownlinkPlayed: ((UInt32, UInt32) -> Void)? = nil
    ) {
        voiceMediaGeneration += 1
        voiceMediaPollTask?.cancel()
        voiceMediaPollTask = nil
        voiceMediaSession?.close()
        voiceMediaSession = session
        onVoiceMediaDownlinkPlayed = onDownlinkPlayed
        voiceMediaUplinkRemainder.removeAll(keepingCapacity: true)
        voiceMediaUplinkTimestampMs = 0
        voiceMediaUplinkStreamId = 1
        voiceMediaUplinkStarted = false

        guard let session else { return }
        let expectedMediaGeneration = voiceMediaGeneration
        let heldLock = heldState
        let frameSamples = Self.outputFrameSamples
        voiceMediaPollTask = Task.detached(priority: .userInitiated) { [weak self] in
            var pcmBuffer = [Int16](repeating: 0, count: frameSamples)
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(20))
                guard !Task.isCancelled else { return }
                guard !heldLock.withLock({ $0 }) else { continue }
                let frame: XopcVoicePlaybackFrame? = pcmBuffer.withUnsafeMutableBufferPointer { rawBuffer in
                    session.pollPlaybackPCM(into: rawBuffer)
                }
                guard let frame,
                      frame.samplesWritten > 0,
                      frame.state != .silence
                else { continue }
                let sampleCount = min(frame.samplesWritten, pcmBuffer.count)
                let samples = Array(pcmBuffer.prefix(sampleCount))
                let shouldContinue = await MainActor.run { [weak self] () -> Bool in
                    guard let self,
                          voiceMediaGeneration == expectedMediaGeneration,
                          voiceMediaSession != nil
                    else { return false }
                    guard !isHeld else { return true }
                    scheduleVoiceMediaFrame(samples: samples, frame: frame)
                    return true
                }
                if !shouldContinue {
                    return
                }
            }
        }
    }

    func detachVoiceMediaSession() {
        voiceMediaGeneration += 1
        voiceMediaPollTask?.cancel()
        voiceMediaPollTask = nil
        voiceMediaSession?.close()
        voiceMediaSession = nil
        onVoiceMediaDownlinkPlayed = nil
        voiceMediaUplinkRemainder.removeAll(keepingCapacity: false)
        voiceMediaUplinkTimestampMs = 0
        voiceMediaUplinkStarted = false
    }

    func pushCaptureToVoiceMedia(_ pcmBytes: Data) -> XopcVoicePushResult? {
        guard let voiceMediaSession else { return nil }
        guard !isHeld, !isMuted else { return .dtxSuppressed }
        voiceMediaUplinkRemainder.append(pcmBytes)
        var lastResult: XopcVoicePushResult = .sent
        while voiceMediaUplinkRemainder.count >= Self.inputFrameBytes {
            let chunk = Data(voiceMediaUplinkRemainder.prefix(Self.inputFrameBytes))
            voiceMediaUplinkRemainder.removeFirst(Self.inputFrameBytes)
            let flags: UInt8 = voiceMediaUplinkStarted ? 0 : 1
            voiceMediaUplinkStarted = true
            let result = voiceMediaSession.pushCapturePCM(
                streamId: voiceMediaUplinkStreamId,
                pcmData: chunk,
                flags: flags,
                timestampMs: voiceMediaUplinkTimestampMs
            )
            voiceMediaUplinkTimestampMs &+= 20
            if case .failed = result {
                return result
            }
            lastResult = result
        }
        return lastResult
    }

    func updateVoiceMediaEpoch(_ newEpoch: UInt16) {
        _ = voiceMediaSession?.updateEpoch(newEpoch)
    }

    func voiceMediaStatsSnapshot() -> XopcVoiceMediaStatsSnapshot? {
        voiceMediaSession?.statsSnapshot()
    }

    func ensurePlaybackReady() throws {
        if callKitManagedAudioSession, !callKitAudioSessionActive {
            return
        }
        if needsEngineReconfigure || engine == nil {
            guard inputContinuation != nil else { throw RealtimeVoiceAudioError.notStarted }
            try reconfigureAndStartEngine()
            return
        }
        guard let engine, let player else { throw RealtimeVoiceAudioError.notStarted }
        if !engine.isRunning {
            try engine.start()
        }
        if !player.isPlaying {
            player.play()
        }
        guard engine.isRunning, player.isPlaying else { throw RealtimeVoiceAudioError.notStarted }
    }

    func setSpeaker(_ speaker: Bool) async throws {
        try await Task.detached(priority: .userInitiated) {
            try AVAudioSession.sharedInstance().overrideOutputAudioPort(speaker ? .speaker : .none)
        }.value
        onRoute?(Self.routeName())
    }

    func setDucking(_ ducked: Bool) {
        guard isDucked != ducked else { return }
        isDucked = ducked
        duckTask?.cancel()
        guard let player else { return }
        let target: Float = ducked ? 0.2 : 1.0
        let start = player.volume
        let steps = ducked ? 4 : 6
        let stepDelayMs = 15
        duckTask = Task { @MainActor [weak self] in
            for step in 1 ... steps {
                try? await Task.sleep(for: .milliseconds(stepDelayMs))
                guard !Task.isCancelled, let self, let activePlayer = self.player, isDucked == ducked else { return }
                let progress = Float(step) / Float(steps)
                activePlayer.volume = start + (target - start) * progress
            }
            guard !Task.isCancelled, let self, let activePlayer = self.player, isDucked == ducked else { return }
            activePlayer.volume = target
        }
    }

    func flushPreroll() {
        prerollTask?.cancel()
        prerollTask = nil
        guard !prerollBuffers.isEmpty else {
            prerolling = false
            return
        }
        prerolling = false
        let queued = prerollBuffers
        prerollBuffers.removeAll()
        if let engine, engine.isRunning, let player, !player.isPlaying {
            player.play()
        }
        for item in queued {
            scheduleBuffer(item.buffer, responseID: item.responseID)
        }
    }

    func enqueue(responseID: String, pcm: Data) throws {
        guard player != nil, let format = playbackFormat else { throw RealtimeVoiceAudioError.notStarted }
        guard pcm.count == 960,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 480),
              let samples = buffer.int16ChannelData?[0]
        else { throw RealtimeVoiceAudioError.invalidOutputFrame }
        buffer.frameLength = 480
        pcm.withUnsafeBytes { raw in
            if let source = raw.baseAddress {
                memcpy(samples, source, pcm.count)
            }
        }
        recordTailSamples(from: samples, count: 480)
        if prerollResponseID != responseID {
            if !prerollBuffers.isEmpty {
                flushPreroll()
            }
            prerollResponseID = responseID
            prerolling = true
        }
        if prerolling {
            prerollBuffers.append((responseID: responseID, buffer: buffer))
            if prerollBuffers.count >= Self.prerollFrameThreshold {
                flushPreroll()
            } else if prerollTask == nil {
                let expectedGeneration = playbackGeneration
                prerollTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .milliseconds(Self.prerollDeadlineMs))
                    guard !Task.isCancelled, let self, playbackGeneration == expectedGeneration else { return }
                    flushPreroll()
                }
            }
        } else {
            scheduleBuffer(buffer, responseID: responseID)
        }
    }

    private func scheduleBuffer(_ buffer: AVAudioPCMBuffer, responseID: String) {
        guard let player else { return }
        let current = playbackGeneration
        playedTracker.withLock { state in
            state.enqueue(responseID: responseID, generation: current)
        }
        let tracker = playedTracker
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            let now = ProcessInfo.processInfo.systemUptime
            let reportTotal = tracker.withLock { state in
                state.completeFrame(
                    responseID: responseID,
                    generation: current,
                    now: now,
                    reportInterval: Self.playedReportIntervalSeconds
                )
            }
            guard let reportTotal else { return }
            Task { @MainActor [weak self] in
                guard let self, current == playbackGeneration else { return }
                onPlayed?(responseID, reportTotal)
            }
        }
    }

    /// Immediately applies a pop-free 15ms cosine fade-out on barge-in (delegated to Rust
    /// `XopcVoiceMediaBridge` `.fadingOut` frames when QUIC media is active, or local PCM tail
    /// on WebSocket PCM), flushes queued playback, and returns played milliseconds.
    @discardableResult
    func bargeInFadeOut(
        responseID: String? = nil,
        streamId: UInt32 = 0,
        fadeMs: UInt16 = defaultBargeInFadeMs
    ) -> Int {
        let hasVoiceMedia = voiceMediaSession != nil
        let bridgePlayedMs = Int(voiceMediaSession?.bargeInFade(streamId: streamId, fadeMs: fadeMs) ?? 0)
        let localPlayedMs: Int = if let responseID, !responseID.isEmpty {
            playedTracker.withLock { $0.playedMilliseconds[responseID] ?? 0 }
        } else {
            0
        }

        playbackGeneration += 1
        prerollTask?.cancel()
        prerollTask = nil
        prerollBuffers.removeAll()
        prerollResponseID = nil
        prerolling = true
        duckTask?.cancel()
        duckTask = nil
        isDucked = false
        player?.volume = 1.0
        player?.stop()

        let tail = lastScheduledTail
        lastScheduledTail.removeAll(keepingCapacity: true)
        if !isHeld, let engine, engine.isRunning, let player, player.engine === engine {
            // When QUIC voice media is active, Rust bargeInFade emits the 15ms .fadingOut ramp;
            // skip scheduling a duplicate local cosine fade buffer.
            if !hasVoiceMedia, fadeMs > 0, !tail.isEmpty, let format = playbackFormat {
                let fadeCount = min(tail.count, Self.fadeSampleCount(fadeMs: fadeMs, sampleRate: format.sampleRate))
                var fadeSamples = Array(tail.suffix(fadeCount))
                Self.applyCosineFadeOut(to: &fadeSamples, fadeSampleCount: fadeSamples.count)
                if let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(fadeSamples.count)),
                   let destination = buffer.int16ChannelData?[0]
                {
                    buffer.frameLength = AVAudioFrameCount(fadeSamples.count)
                    fadeSamples.withUnsafeBufferPointer { source in
                        if let base = source.baseAddress {
                            destination.update(from: base, count: fadeSamples.count)
                        }
                    }
                    player.scheduleBuffer(buffer, completionHandler: nil)
                }
            }
            player.play()
        }

        let current = playbackGeneration
        playedTracker.withLock { $0.reset(generation: current) }
        return max(localPlayedMs, bridgePlayedMs)
    }

    func flush() {
        playbackGeneration += 1
        prerollTask?.cancel()
        prerollTask = nil
        prerollBuffers.removeAll()
        prerollResponseID = nil
        prerolling = true
        duckTask?.cancel()
        duckTask = nil
        isDucked = false
        lastScheduledTail.removeAll(keepingCapacity: true)
        player?.volume = 1.0
        player?.stop()
        if !isHeld, let engine, engine.isRunning, let player, player.engine === engine {
            player.play()
        }
        let current = playbackGeneration
        playedTracker.withLock { $0.reset(generation: current) }
    }

    func stop() {
        detachVoiceMediaSession()
        playbackGeneration += 1
        prerollTask?.cancel()
        prerollTask = nil
        prerollBuffers.removeAll()
        prerollResponseID = nil
        prerolling = true
        duckTask?.cancel()
        duckTask = nil
        isDucked = false
        isHeld = false
        heldState.withLock { $0 = false }
        needsEngineReconfigure = false
        callKitAudioSessionActive = false
        lastScheduledTail.removeAll(keepingCapacity: false)
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            if voiceProcessingEnabled {
                try? engine.inputNode.setVoiceProcessingEnabled(false)
                voiceProcessingEnabled = false
            }
        }
        player?.volume = 1.0
        player?.stop()
        engine = nil
        player = nil
        playbackFormat = nil
        inputContinuation?.finish()
        inputContinuation = nil
        removeObservers()
        onPlayed = nil
        onInterrupted = nil
        onRoute = nil
        onRouteFailure = nil
        let current = playbackGeneration
        playedTracker.withLock { $0.reset(generation: current) }
        isMuted = false
        let shouldDeactivate = !callKitManagedAudioSession
        callKitManagedAudioSession = false
        if shouldDeactivate {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }
}

extension RealtimeVoiceAudio {
    struct PlayedProgressState: Sendable {
        var generation = 0
        var playedMilliseconds: [String: Int] = [:]
        var pendingBuffers: [String: Int] = [:]
        var lastReportedAt: [String: TimeInterval] = [:]

        mutating func enqueue(responseID: String, generation: Int) {
            self.generation = generation
            pendingBuffers[responseID, default: 0] += 1
        }

        mutating func completeFrame(
            responseID: String,
            generation: Int,
            now: TimeInterval,
            reportInterval: TimeInterval = 0.25
        ) -> Int? {
            guard self.generation == generation else { return nil }
            let total = (playedMilliseconds[responseID] ?? 0) + 20
            playedMilliseconds[responseID] = total
            let remaining = max(0, (pendingBuffers[responseID] ?? 1) - 1)
            pendingBuffers[responseID] = remaining
            let lastReport = lastReportedAt[responseID]
            let shouldEmit = total == 20
                || remaining == 0
                || lastReport == nil
                || now - (lastReport ?? 0) >= reportInterval
            if shouldEmit {
                lastReportedAt[responseID] = now
                return total
            }
            return nil
        }

        mutating func reset(generation: Int) {
            self.generation = generation
            playedMilliseconds.removeAll()
            pendingBuffers.removeAll()
            lastReportedAt.removeAll()
        }
    }
}

private extension RealtimeVoiceAudio {
    struct StartedEngine {
        let engine: AVAudioEngine
        let player: AVAudioPlayerNode
        let outputFormat: AVAudioFormat
        let voiceProcessingEnabled: Bool
    }

    func buildEngineWithFallback(
        continuation: AsyncStream<Data>.Continuation,
        startImmediately: Bool
    ) throws -> StartedEngine {
        do {
            return try buildEngine(
                enableVoiceProcessing: true,
                continuation: continuation,
                startImmediately: startImmediately
            )
        } catch {
            return try buildEngine(
                enableVoiceProcessing: false,
                continuation: continuation,
                startImmediately: startImmediately
            )
        }
    }

    func buildEngine(
        enableVoiceProcessing: Bool,
        continuation: AsyncStream<Data>.Continuation,
        startImmediately: Bool
    ) throws -> StartedEngine {
        let engine = AVAudioEngine()
        var vpEnabled = false
        if enableVoiceProcessing {
            do {
                try engine.inputNode.setVoiceProcessingEnabled(true)
                vpEnabled = true
            } catch {
                vpEnabled = false
            }
        }
        let player = AVAudioPlayerNode()
        let outputFormat = try Self.pcmFormat(sampleRate: 24000)
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: outputFormat)
        let inputFormat = engine.inputNode.outputFormat(forBus: 0)
        let targetFormat = try Self.pcmFormat(sampleRate: 16000)
        guard inputFormat.sampleRate.isFinite,
              inputFormat.sampleRate > 0,
              inputFormat.channelCount > 0,
              let converter = AVAudioConverter(from: inputFormat, to: targetFormat)
        else {
            teardownFailedEngine(engine, voiceProcessingEnabled: vpEnabled, hasTap: false)
            throw RealtimeVoiceAudioError.unsupportedInputFormat
        }
        RealtimeVoiceCapture(converter: converter, continuation: continuation)
            .install(on: engine.inputNode, inputFormat: inputFormat)
        if startImmediately {
            do {
                try engine.start()
                player.play()
            } catch {
                teardownFailedEngine(engine, voiceProcessingEnabled: vpEnabled, hasTap: true)
                throw error
            }
        }
        return StartedEngine(
            engine: engine,
            player: player,
            outputFormat: outputFormat,
            voiceProcessingEnabled: vpEnabled
        )
    }

    func reconfigureAndStartEngine() throws {
        guard let continuation = inputContinuation else {
            throw RealtimeVoiceAudioError.notStarted
        }
        if let engineObserver {
            NotificationCenter.default.removeObserver(engineObserver)
            self.engineObserver = nil
        }
        if let existingEngine = engine {
            existingEngine.inputNode.removeTap(onBus: 0)
            existingEngine.stop()
            if voiceProcessingEnabled {
                try? existingEngine.inputNode.setVoiceProcessingEnabled(false)
                voiceProcessingEnabled = false
            }
        }
        player?.stop()
        engine = nil
        player = nil

        let started = try buildEngineWithFallback(continuation: continuation, startImmediately: true)
        engine = started.engine
        player = started.player
        playbackFormat = started.outputFormat
        voiceProcessingEnabled = started.voiceProcessingEnabled
        needsEngineReconfigure = false
        installEngineObserver(engine: started.engine)
        onRoute?(Self.routeName())
    }

    func scheduleVoiceMediaFrame(samples: [Int16], frame: XopcVoicePlaybackFrame) {
        if let format = playbackFormat,
           let player,
           let engine,
           engine.isRunning,
           let audioBuffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
           let destination = audioBuffer.int16ChannelData?[0]
        {
            audioBuffer.frameLength = AVAudioFrameCount(samples.count)
            samples.withUnsafeBufferPointer { source in
                if let base = source.baseAddress {
                    destination.update(from: base, count: samples.count)
                }
            }
            if !player.isPlaying {
                player.play()
            }
            player.scheduleBuffer(audioBuffer, completionHandler: nil)
            if frame.state != .fadingOut {
                onVoiceMediaDownlinkPlayed?(frame.streamId, frame.playedMs)
            }
            return
        }
        #if DEBUG
            if allowHeadlessVoiceMediaForTesting, frame.state != .fadingOut {
                onVoiceMediaDownlinkPlayed?(frame.streamId, frame.playedMs)
            }
        #endif
    }

    func teardownFailedEngine(
        _ engine: AVAudioEngine,
        voiceProcessingEnabled: Bool,
        hasTap: Bool
    ) {
        if hasTap {
            engine.inputNode.removeTap(onBus: 0)
        }
        engine.stop()
        if voiceProcessingEnabled {
            try? engine.inputNode.setVoiceProcessingEnabled(false)
        }
    }

    func recordTailSamples(from samples: UnsafePointer<Int16>, count: Int) {
        guard count > 0 else { return }
        let maxTail = Self.fadeSampleCount(fadeMs: Self.defaultBargeInFadeMs)
        guard maxTail > 0 else { return }
        let sliceStart = max(0, count - maxTail)
        let sliceCount = count - sliceStart
        let pointer = samples.advanced(by: sliceStart)
        let incoming = Array(UnsafeBufferPointer(start: pointer, count: sliceCount))
        if incoming.count >= maxTail {
            lastScheduledTail = incoming
        } else {
            lastScheduledTail.append(contentsOf: incoming)
            if lastScheduledTail.count > maxTail {
                lastScheduledTail.removeFirst(lastScheduledTail.count - maxTail)
            }
        }
    }

    func removeObservers() {
        if let interruptionObserver {
            NotificationCenter.default.removeObserver(interruptionObserver)
            self.interruptionObserver = nil
        }
        if let routeObserver {
            NotificationCenter.default.removeObserver(routeObserver)
            self.routeObserver = nil
        }
        if let engineObserver {
            NotificationCenter.default.removeObserver(engineObserver)
            self.engineObserver = nil
        }
    }

    func installSessionObservers(session: AVAudioSession) {
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] notification in
            let reason = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if reason == AVAudioSession.InterruptionType.began.rawValue {
                Task { @MainActor [weak self] in
                    guard let self, !self.callKitManagedAudioSession else { return }
                    onInterrupted?()
                }
            }
        }
        routeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                onRoute?(Self.routeName())
            }
        }
    }

    func installEngineObserver(engine: AVAudioEngine) {
        if let engineObserver {
            NotificationCenter.default.removeObserver(engineObserver)
            self.engineObserver = nil
        }
        engineObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAudioEngineConfigurationChange()
            }
        }
    }

    static func pcmFormat(sampleRate: Double) throws -> AVAudioFormat {
        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: false
        ) else { throw RealtimeVoiceAudioError.unsupportedInputFormat }
        return format
    }

    static func routeName() -> String {
        guard let port = AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType else { return "system" }
        switch port {
        case .builtInSpeaker: return "speaker"
        case .builtInReceiver: return "earpiece"
        case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: return "bluetooth"
        case .headphones, .headsetMic, .usbAudio: return "headset"
        default: return "system"
        }
    }
}

private final class RealtimeVoiceCapture: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let continuation: AsyncStream<Data>.Continuation

    init(converter: AVAudioConverter, continuation: AsyncStream<Data>.Continuation) {
        self.converter = converter
        self.continuation = continuation
    }

    func install(on input: AVAudioInputNode, inputFormat: AVAudioFormat) {
        guard inputFormat.sampleRate.isFinite, inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else { return }
        let rawFrames = min(Double(AVAudioFrameCount.max), max(1, inputFormat.sampleRate * 0.02))
        let frameCount = AVAudioFrameCount(rawFrames)
        input.installTap(onBus: 0, bufferSize: frameCount, format: inputFormat) { [self] buffer, _ in
            guard buffer.frameLength > 0, inputFormat.sampleRate.isFinite, inputFormat.sampleRate > 0 else { return }
            let scaled = ceil(Double(buffer.frameLength) * 16000 / inputFormat.sampleRate)
            guard scaled.isFinite, scaled >= 0, scaled < Double(AVAudioFrameCount.max - 8) else { return }
            let capacity = AVAudioFrameCount(scaled) + 8
            guard let target = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else { return }
            var error: NSError?
            let feed = RealtimeVoiceInputFeed(buffer: buffer)
            let status = converter.convert(to: target, error: &error) { _, inputStatus in
                feed.next(status: inputStatus)
            }
            guard status == .haveData, error == nil,
                  target.frameLength > 0, let samples = target.int16ChannelData?[0]
            else { return }
            continuation.yield(Data(bytes: samples, count: Int(target.frameLength) * 2))
        }
    }
}

private final class RealtimeVoiceInputFeed: @unchecked Sendable {
    private let buffer: AVAudioPCMBuffer
    private var provided = false

    init(buffer: AVAudioPCMBuffer) {
        self.buffer = buffer
    }

    func next(status: UnsafeMutablePointer<AVAudioConverterInputStatus>) -> AVAudioBuffer? {
        guard !provided else {
            status.pointee = .noDataNow
            return nil
        }
        provided = true
        status.pointee = .haveData
        return buffer
    }
}

enum RealtimeVoiceAudioError: Error {
    case microphonePermissionDenied
    case unsupportedInputFormat
    case invalidOutputFrame
    case notStarted

    var code: String {
        switch self {
        case .microphonePermissionDenied: "MICROPHONE_PERMISSION_DENIED"
        case .unsupportedInputFormat, .invalidOutputFrame, .notStarted: "AUDIO_UNAVAILABLE"
        }
    }
}

#if DEBUG
    extension RealtimeVoiceAudio {
        var voiceMediaGenerationForTesting: Int {
            voiceMediaGeneration
        }

        var needsEngineReconfigureForTesting: Bool {
            needsEngineReconfigure
        }

        func configureCallKitStateForTesting(
            managed: Bool,
            audioSessionActive: Bool,
            onRouteFailure: (() -> Void)? = nil
        ) {
            callKitManagedAudioSession = managed
            callKitAudioSessionActive = audioSessionActive
            needsEngineReconfigure = false
            self.onRouteFailure = onRouteFailure
        }
    }
#endif
