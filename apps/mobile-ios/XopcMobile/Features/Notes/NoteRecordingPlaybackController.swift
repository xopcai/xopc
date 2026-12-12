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
    private var cachedAudio: [String: Data] = [:]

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
        if activeRecordingID == recording.id, let player {
            let clamped = max(0, min(seconds, player.duration))
            player.currentTime = clamped
            currentTime = clamped
            if !player.isPlaying {
                start(player)
            }
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, recording: recording, seekTo: seconds)
    }

    func seek(to fraction: Double) {
        guard let player, player.duration > 0 else { return }
        let clampedFraction = max(0, min(1, fraction))
        let target = clampedFraction * player.duration
        player.currentTime = target
        currentTime = target
    }

    func invalidateCache(recordingID: String) {
        cachedAudio.removeValue(forKey: recordingID)
        if activeRecordingID == recordingID {
            stop()
        }
    }

    func stop() {
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil
        activeRecordingID = nil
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
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil

        activeRecordingID = recording.id
        duration = recording.durationSeconds
        currentTime = seekTo ?? 0
        errorMessage = nil
        isLoading = true

        loadTask = Task { [weak self] in
            guard let self else { return }
            defer { self.isLoading = false }
            do {
                let data: Data
                if let cached = cachedAudio[recording.id] {
                    data = cached
                } else {
                    data = try await GatewayClient(configuration: configuration).fetchNoteRecordingAudio(
                        noteID: noteID,
                        recordingID: recording.id
                    )
                    try Task.checkCancellation()
                    cachedAudio[recording.id] = data
                }
                let session = AVAudioSession.sharedInstance()
                try? session.setCategory(.playback, mode: .default)
                try? session.setActive(true)
                let nextPlayer = try AVAudioPlayer(data: data)
                nextPlayer.enableRate = true
                nextPlayer.rate = playbackRate
                nextPlayer.prepareToPlay()
                player = nextPlayer
                duration = nextPlayer.duration > 0 ? nextPlayer.duration : recording.durationSeconds
                if let seekTo {
                    let clamped = max(0, min(seekTo, nextPlayer.duration))
                    nextPlayer.currentTime = clamped
                    currentTime = clamped
                }
                start(nextPlayer)
            } catch is CancellationError {
            } catch {
                errorMessage = error.localizedDescription
            }
        }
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
}
