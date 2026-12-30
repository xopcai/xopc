import AVFAudio
import MediaPlayer
import SwiftUI

// swiftlint:disable:next type_body_length
@MainActor @Observable final class ChatReadAloud: NSObject, AVAudioPlayerDelegate {
    static let shared = ChatReadAloud()

    enum State { case idle, loading, playing, paused }

    private struct Position {
        var chunk = 0
        var offset: TimeInterval = 0
        var autoplay = true
    }

    private final class Reading {
        var queue: [ChatSpeechReply]
        var seen: Set<String>
        var firstRowID: String
        var position: Position?

        init(queue: [ChatSpeechReply], seen: Set<String>, firstRowID: String) {
            self.queue = queue
            self.seen = seen
            self.firstRowID = firstRowID
        }
    }

    private(set) var state: State = .idle
    private(set) var sourceID: String?
    private(set) var errorMessage: String?
    private(set) var chunkIndex = 0
    private(set) var chunkCount = 0
    private(set) var position: TimeInterval = 0
    private(set) var duration: TimeInterval = 0
    private(set) var owner: UUID?
    private(set) var continuousEnabled = false
    private(set) var canEnableContinuous = false

    private var chunks: [String] = []
    private var language = "en-US"
    private var player: AVAudioPlayer?
    private var fetchTask: Task<Void, Never>?
    private var prefetchTask: Task<Data, Error>?
    private var prefetchIndex = -1
    private var generation = 0
    private var activeGateway: GatewayClient?
    private var isAudioSessionActive = false
    private var progressTimer: Timer?
    private var remoteTargets: [(MPRemoteCommand, Any)] = []
    @ObservationIgnored private var readings: [ChatSpeechScope: Reading] = [:]
    @ObservationIgnored private var activeScope: ChatSpeechScope?
    @ObservationIgnored private var activeConfiguration: GatewayConfiguration?
    @ObservationIgnored private var replies: [ChatSpeechReply] = []
    @ObservationIgnored private var firstRowID = ""
    @ObservationIgnored private var fallbackLocale = Locale(identifier: "en-US")
    @ObservationIgnored private var playbackAllowed = true
    @ObservationIgnored private var playbackPosition = Position()
    @ObservationIgnored private let synthesizeChunk: @MainActor (GatewayClient, String, String, Int) async throws -> Data

    convenience init(synthesize: @escaping @MainActor (GatewayClient, String, String) async throws -> Data) {
        self.init(synthesizeChunk: { client, text, language, _ in
            try await synthesize(client, text, language)
        })
    }

    init(synthesizeChunk: @escaping @MainActor (GatewayClient, String, String, Int) async throws -> Data = {
        let isAudioOnly = UIApplication.shared.applicationState != .active
        return try await $0.synthesizeSpeech(
            text: $1,
            language: $2,
            audioOnlyContext: isAudioOnly ? true : nil,
            chunkIndex: isAudioOnly ? $3 : nil
        )
    }) {
        self.synthesizeChunk = synthesizeChunk
        super.init()
    }

    private func normalized(_ scope: ChatSpeechScope) -> ChatSpeechScope {
        let trimmed = scope.transcriptID?.trimmingCharacters(in: .whitespacesAndNewlines)
        return ChatSpeechScope(
            configuration: scope.configuration,
            conversationID: scope.conversationID,
            transcriptID: trimmed?.isEmpty == false ? trimmed : nil
        )
    }

    private func switchScope(to scope: ChatSpeechScope) {
        if let previousOwner = owner {
            leave(owner: previousOwner)
        }
        if let activeConfiguration, activeConfiguration != scope.configuration {
            readings.removeAll()
        }
        if scope.transcriptID != nil {
            let draftScope = ChatSpeechScope(configuration: scope.configuration, conversationID: scope.conversationID, transcriptID: nil)
            if let draft = readings.removeValue(forKey: draftScope) {
                readings[scope] = draft
            }
            readings = readings.filter { key, _ in
                key.configuration == scope.configuration && (key.conversationID != scope.conversationID || key == scope)
            }
        }
        activeConfiguration = scope.configuration
        activeScope = scope
    }

    private func markOlderRowsSeen(in reading: Reading, rowIDs: [String]) {
        if !reading.firstRowID.isEmpty, firstRowID != reading.firstRowID,
           let firstKnown = rowIDs.firstIndex(of: reading.firstRowID), firstKnown > 0
        {
            for rowID in rowIDs.prefix(firstKnown) {
                reading.seen.insert(rowID)
            }
        }
        reading.firstRowID = firstRowID
    }

    func show(_ observation: ChatSpeechObservation?, owner: UUID, locale: Locale) {
        guard let observation else { leave(owner: owner); return }
        let scope = normalized(observation.scope)
        if activeScope != scope {
            switchScope(to: scope)
        }
        self.owner = owner
        replies = observation.replies
        firstRowID = observation.rowIDs.first ?? ""
        fallbackLocale = locale
        playbackAllowed = observation.playbackAllowed
        canEnableContinuous = observation.canEnableContinuous
        guard let reading = readings[scope] else {
            continuousEnabled = false
            return
        }
        continuousEnabled = true
        markOlderRowsSeen(in: reading, rowIDs: observation.rowIDs)
        let anchor = replies.lastIndex { reading.seen.contains($0.id) }.map { $0 + 1 } ?? 0
        for reply in replies.dropFirst(anchor) where reading.seen.insert(reply.id).inserted {
            reading.queue.append(reply)
        }
        if !reading.queue.isEmpty, state == .idle, playbackAllowed {
            playNext()
        }
    }

    func toggleContinuous(owner: UUID) {
        guard self.owner == owner, let scope = activeScope else { return }
        if readings[scope] != nil {
            readings.removeValue(forKey: scope)
            continuousEnabled = false
            stopOutput()
        } else {
            guard canEnableContinuous else { return }
            readings[scope] = Reading(queue: [], seen: Set(replies.map(\.id)), firstRowID: firstRowID)
            continuousEnabled = true
        }
    }

    func leave(owner: UUID) {
        guard self.owner == owner else { return }
        if let activeScope, let reading = readings[activeScope], reading.queue.first?.id == sourceID, sourceID != nil {
            reading.position = Position(
                chunk: chunkIndex,
                offset: player?.currentTime ?? playbackPosition.offset,
                autoplay: state == .playing || (state == .loading && playbackPosition.autoplay)
            )
        }
        self.owner = nil
        activeScope = nil
        replies = []
        firstRowID = ""
        continuousEnabled = false
        canEnableContinuous = false
        stopOutput()
    }

    func togglePlayback() {
        switch state {
        case .playing:
            player?.pause()
            state = .paused
            updateNowPlaying()
        case .paused:
            player?.play()
            state = .playing
            updateNowPlaying()
        case .idle, .loading:
            break
        }
    }

    func toggle(id: String, text: String, locale: Locale, gateway: GatewayClient, conversationID: String? = nil) {
        if let scope = activeScope, conversationID != nil, scope.conversationID != conversationID {
            return
        }
        if sourceID == id {
            switch state {
            case .playing, .paused:
                togglePlayback()
                return
            case .loading:
                return
            case .idle:
                break
            }
        }
        if let scope = activeScope, scope.conversationID == conversationID {
            guard playbackAllowed else { return }
            if let reading = readings[scope] {
                reading.seen.insert(id)
                reading.queue.removeAll { $0.id == id }
                reading.queue.insert(ChatSpeechReply(id: id, text: text), at: 0)
                reading.position = nil
                fallbackLocale = locale
                playNext()
            } else {
                start(id: id, text: text, locale: locale, gateway: gateway)
            }
        } else {
            start(id: id, text: text, locale: locale, gateway: gateway)
        }
    }

    private func playNext() {
        guard let scope = activeScope, let reading = readings[scope], playbackAllowed else {
            stopOutput()
            return
        }
        while let reply = reading.queue.first {
            if start(id: reply.id, text: reply.text, locale: fallbackLocale,
                     gateway: GatewayClient(configuration: scope.configuration), at: reading.position ?? Position())
            {
                return
            }
            reading.queue.removeFirst()
            reading.position = nil
        }
        stopOutput()
    }

    @discardableResult
    private func start(id: String, text: String, locale: Locale, gateway: GatewayClient,
                       at saved: Position = Position()) -> Bool
    {
        stopOutput()
        chunks = ChatSpeechText.chunks(from: text)
        guard !chunks.isEmpty else { return false }
        sourceID = id
        chunkIndex = max(0, min(saved.chunk, chunks.count - 1))
        chunkCount = chunks.count
        playbackPosition = saved
        language = ChatSpeechText.language(for: text, fallback: locale)
        activeGateway = gateway
        state = .loading
        let current = generation
        fetchTask = Task { await loadChunk(gateway: gateway, generation: current) }
        return true
    }

    func dismissError() {
        errorMessage = nil
    }

    func stop(preserveError: Bool = false) {
        if let activeScope, let reading = readings[activeScope] {
            reading.queue.removeAll()
            reading.position = nil
        }
        stopOutput(preserveError: preserveError)
    }

    private func stopOutput(preserveError: Bool = false) {
        generation += 1
        fetchTask?.cancel()
        fetchTask = nil
        prefetchTask?.cancel()
        prefetchTask = nil
        prefetchIndex = -1
        player?.stop()
        player = nil
        progressTimer?.invalidate()
        progressTimer = nil
        position = 0
        duration = 0
        let hadRemoteCommands = !remoteTargets.isEmpty
        for (command, target) in remoteTargets {
            command.removeTarget(target)
        }
        remoteTargets.removeAll()
        if hadRemoteCommands {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        }
        if isAudioSessionActive {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            isAudioSessionActive = false
        }
        sourceID = nil
        state = .idle
        if !preserveError {
            errorMessage = nil
        }
        chunks = []
        chunkIndex = 0
        chunkCount = 0
        activeGateway = nil
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func loadChunk(gateway: GatewayClient, generation: Int) async {
        guard generation == self.generation, chunkIndex < chunks.count else { return }
        state = .loading
        do {
            let data: Data
            if prefetchIndex == chunkIndex, let prefetchTask {
                do {
                    data = try await prefetchTask.value
                } catch {
                    guard generation == self.generation, !Task.isCancelled else { return }
                    data = try await synthesizeChunk(gateway, chunks[chunkIndex], language, chunkIndex)
                }
                guard generation == self.generation, !Task.isCancelled else { return }
                self.prefetchTask = nil
                prefetchIndex = -1
            } else {
                prefetchNext(gateway: gateway, generation: generation)
                data = try await synthesizeChunk(gateway, chunks[chunkIndex], language, chunkIndex)
            }
            guard generation == self.generation, !Task.isCancelled else { return }
            prefetchNext(gateway: gateway, generation: generation)
            if !isAudioSessionActive {
                GeneratedMusicPlayback.shared.yieldAudioSession()
                try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
                try AVAudioSession.sharedInstance().setActive(true)
                isAudioSessionActive = true
            }
            let player = try AVAudioPlayer(data: data)
            player.delegate = self
            player.prepareToPlay()
            player.currentTime = min(playbackPosition.offset, max(0, player.duration - 0.001))
            if playbackPosition.autoplay, !player.play() {
                throw GatewayClientError.invalidResponse
            }
            self.player = player
            position = player.currentTime
            duration = player.duration
            state = playbackPosition.autoplay ? .playing : .paused
            installRemoteCommands()
            updateNowPlaying()
            progressTimer?.invalidate()
            progressTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self, let player = self.player else { return }
                    self.position = player.currentTime
                    self.updateNowPlaying()
                }
            }
        } catch {
            guard generation == self.generation, !Task.isCancelled else { return }
            let message = error.localizedDescription
            stop(preserveError: true)
            errorMessage = message
        }
    }

    private func prefetchNext(gateway: GatewayClient, generation: Int) {
        let next = chunkIndex + 1
        guard generation == self.generation, next < chunks.count, prefetchIndex != next else { return }
        prefetchTask?.cancel()
        prefetchIndex = next
        let text = chunks[next]
        let language = language
        let synthesizeChunk = synthesizeChunk
        prefetchTask = Task { try await synthesizeChunk(gateway, text, language, next) }
    }

    func seek(to value: TimeInterval) {
        guard let player else { return }
        player.currentTime = min(max(0, value), player.duration)
        position = player.currentTime
        updateNowPlaying()
    }

    private func installRemoteCommands() {
        guard remoteTargets.isEmpty else { return }
        let center = MPRemoteCommandCenter.shared()
        let play = center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                guard let self, self.state == .paused else { return }
                self.player?.play()
                self.state = .playing
                self.updateNowPlaying()
            }
            return .success
        }
        let pause = center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                guard let self, self.state == .playing else { return }
                self.player?.pause()
                self.state = .paused
                self.updateNowPlaying()
            }
            return .success
        }
        let stop = center.stopCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.stop() }
            return .success
        }
        let seek = center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let position = event.positionTime
            Task { @MainActor in self?.seek(to: position) }
            return .success
        }
        remoteTargets = [(center.playCommand, play), (center.pauseCommand, pause),
                         (center.stopCommand, stop), (center.changePlaybackPositionCommand, seek)]
    }

    private func updateNowPlaying() {
        guard player != nil else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: "xopc",
            MPMediaItemPropertyArtist: AppLocalization.resolve("朗读"),
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: state == .playing ? 1 : 0
        ]
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let playerID = ObjectIdentifier(player)
        Task { @MainActor in
            guard self.player.map(ObjectIdentifier.init) == playerID else { return }
            self.progressTimer?.invalidate()
            self.progressTimer = nil
            self.player = nil
            if flag, self.chunkIndex + 1 < self.chunks.count {
                self.chunkIndex += 1
                self.playbackPosition = Position(chunk: self.chunkIndex)
                let current = self.generation
                if let gateway = self.activeGateway {
                    self.fetchTask = Task { await self.loadChunk(gateway: gateway, generation: current) }
                }
            } else if flag, let scope = self.activeScope, let reading = self.readings[scope],
                      reading.queue.first?.id == self.sourceID
            {
                reading.queue.removeFirst()
                reading.position = nil
                self.playNext()
            } else {
                self.stopOutput()
            }
        }
    }
}
