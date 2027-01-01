import AVFAudio
import Foundation
import Observation

@MainActor
@Observable
final class NoteRecordingPlaybackController {
    static let supportedRates: [Float] = [1.0, 1.25, 1.5, 2.0]

    var activeRecordingID: String?
    var isPlaying = false
    var isLoading = false
    var currentTime: TimeInterval = 0
    var duration: TimeInterval = 0
    var playbackRate: Float = 1.0
    var errorMessage: String?

    private var player: AVAudioPlayer?
    private var progressTask: Task<Void, Never>?
    private var loadTask: Task<Void, Never>?
    private var loadGeneration = 0
    private var pendingSeekSeconds: TimeInterval?
    private var cachedAudioURLs: [String: URL] = [:]

    var formattedRate: String {
        switch playbackRate {
        case 1.0: "1x"
        case 1.25: "1.25x"
        case 1.5: "1.5x"
        case 2.0: "2x"
        default: String(format: "%.2gx", playbackRate)
        }
    }

    func cyclePlaybackRate() {
        let rates = Self.supportedRates
        if let idx = rates.firstIndex(of: playbackRate) {
            playbackRate = rates[(idx + 1) % rates.count]
        } else {
            playbackRate = 1.0
        }
        player?.rate = playbackRate
    }

    func toggle(configuration: GatewayConfiguration, noteID: String, recording: NoteRecording) {
        if activeRecordingID == recording.id, let player {
            if player.isPlaying {
                player.pause()
                isPlaying = false
                progressTask?.cancel()
            } else {
                start(player)
            }
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, recording: recording, seekTo: nil)
    }

    func seekAndPlay(configuration: GatewayConfiguration, noteID: String, recording: NoteRecording, seconds: TimeInterval) {
        let clampedInput = max(0, seconds)
        if activeRecordingID == recording.id, let player {
            let effectiveDuration = player.duration > 0 ? player.duration : recording.durationSeconds
            let clamped = effectiveDuration > 0 ? min(clampedInput, effectiveDuration) : clampedInput
            pendingSeekSeconds = nil
            player.currentTime = clamped
            currentTime = clamped
            if !player.isPlaying {
                start(player)
            }
            return
        }
        if activeRecordingID == recording.id, isLoading {
            // Update the pending target without restarting the in-flight audio download.
            let clamped = duration > 0 ? min(clampedInput, duration) : clampedInput
            pendingSeekSeconds = clamped
            currentTime = clamped
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, recording: recording, seekTo: clampedInput)
    }

    func seek(to fraction: Double) {
        let clampedFraction = max(0, min(1, fraction))
        if let player, player.duration > 0 {
            let target = clampedFraction * player.duration
            pendingSeekSeconds = nil
            player.currentTime = target
            currentTime = target
        } else if isLoading, duration > 0 {
            let target = clampedFraction * duration
            pendingSeekSeconds = target
            currentTime = target
        }
    }

    func invalidateCache(recordingID: String) {
        if let url = cachedAudioURLs.removeValue(forKey: recordingID) {
            try? FileManager.default.removeItem(at: url)
        }
        if activeRecordingID == recordingID {
            stop()
        }
    }

    func stop() {
        loadGeneration += 1
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil
        activeRecordingID = nil
        pendingSeekSeconds = nil
        isPlaying = false
        isLoading = false
        currentTime = 0
        duration = 0
        errorMessage = nil
    }

    private func loadAndPlay(
        configuration: GatewayConfiguration,
        noteID: String,
        recording: NoteRecording,
        seekTo: TimeInterval?
    ) {
        loadGeneration += 1
        let generation = loadGeneration
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil

        activeRecordingID = recording.id
        duration = recording.durationSeconds
        pendingSeekSeconds = seekTo.map { max(0, $0) }
        currentTime = pendingSeekSeconds ?? 0
        errorMessage = nil
        isLoading = true

        loadTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.loadGeneration == generation {
                    self.isLoading = false
                }
            }
            do {
                let fileURL = try await resolveAudioFileURL(
                    configuration: configuration,
                    noteID: noteID,
                    recording: recording,
                    generation: generation
                )
                guard !Task.isCancelled, self.loadGeneration == generation else { return }
                let (nextPlayer, effectiveDuration) = try preparePlayer(from: fileURL, recording: recording)
                guard !Task.isCancelled, self.loadGeneration == generation else { return }
                player = nextPlayer
                duration = effectiveDuration
                start(nextPlayer)
            } catch is CancellationError {
            } catch {
                guard self.loadGeneration == generation else { return }
                errorMessage = error.localizedDescription
            }
        }
    }

    private func resolveAudioFileURL(
        configuration: GatewayConfiguration,
        noteID: String,
        recording: NoteRecording,
        generation: Int
    ) async throws -> URL {
        if let cached = cachedAudioURLs[recording.id],
           FileManager.default.fileExists(atPath: cached.path)
        {
            return cached
        }
        let destination = Self.cacheFileURL(for: recording)
        try await GatewayClient(configuration: configuration).downloadNoteRecordingAudio(
            noteID: noteID,
            recordingID: recording.id,
            to: destination
        )
        try Task.checkCancellation()
        guard loadGeneration == generation else { throw CancellationError() }
        cachedAudioURLs[recording.id] = destination
        return destination
    }

    private func preparePlayer(from fileURL: URL, recording: NoteRecording) throws -> (AVAudioPlayer, TimeInterval) {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default)
        try? session.setActive(true)
        let nextPlayer = try AVAudioPlayer(contentsOf: fileURL)
        nextPlayer.enableRate = true
        nextPlayer.rate = playbackRate
        let effectiveDuration = nextPlayer.duration > 0 ? nextPlayer.duration : recording.durationSeconds
        let targetSeek = pendingSeekSeconds
        pendingSeekSeconds = nil
        if let targetSeek {
            let clamped = effectiveDuration > 0 ? max(0, min(targetSeek, effectiveDuration)) : max(0, targetSeek)
            nextPlayer.currentTime = clamped
            nextPlayer.prepareToPlay()
            nextPlayer.currentTime = clamped
            currentTime = clamped
        } else {
            nextPlayer.prepareToPlay()
        }
        return (nextPlayer, effectiveDuration)
    }

    private func start(_ player: AVAudioPlayer) {
        GeneratedMusicPlayback.shared.yieldAudioSession()
        player.rate = playbackRate
        isPlaying = player.play()
        errorMessage = isPlaying ? nil : AppLocalization.string("无法播放录音", locale: AppLocalization.selectedLocale)
        if isPlaying {
            startProgressPolling()
        }
    }

    private func startProgressPolling() {
        progressTask?.cancel()
        progressTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let player else { return }
                currentTime = player.currentTime
                if !player.isPlaying {
                    isPlaying = false
                    if duration > 0, currentTime >= duration - 0.15 {
                        currentTime = 0
                    }
                    return
                }
                do {
                    try await Task.sleep(for: .milliseconds(200))
                } catch {
                    return
                }
            }
        }
    }

    private static func cacheFileURL(for recording: NoteRecording) -> URL {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let dir = caches.appending(path: "xopc-note-recordings-playback", directoryHint: .isDirectory)
        let mime = (recording.mimeType ?? "").lowercased()
        let ext = if mime.contains("mp4") || mime.contains("m4a") || mime.contains("aac") {
            "m4a"
        } else if mime.contains("mpeg") || mime.contains("mp3") {
            "mp3"
        } else if mime.contains("ogg") {
            "ogg"
        } else if mime.contains("webm") {
            "webm"
        } else {
            "wav"
        }
        let safeID = recording.id.replacingOccurrences(of: "/", with: "_")
        return dir.appending(path: "\(safeID).\(ext)")
    }
}
