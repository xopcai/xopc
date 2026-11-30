import AVFAudio
import SwiftUI

@MainActor
@Observable
final class NoteVoicePlaybackController {
    var activeAttachmentID: String?
    var activeFileName: String = ""
    var isPlaying = false
    var isLoading = false
    var currentTime: TimeInterval = 0
    var duration: TimeInterval = 0
    var errorMessage: String?

    private var player: AVAudioPlayer?
    private var progressTask: Task<Void, Never>?
    private var loadTask: Task<Void, Never>?

    var isSessionActive: Bool {
        activeAttachmentID != nil && (isPlaying || isLoading || currentTime > 0 || player != nil)
    }

    func toggle(configuration: GatewayConfiguration, noteID: String, attachment: NoteAttachment) {
        if activeAttachmentID == attachment.id, let player {
            if player.isPlaying {
                player.pause()
                isPlaying = false
                progressTask?.cancel()
            } else {
                start(player)
            }
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, attachment: attachment, seekTo: nil)
    }

    func seekAndPlay(configuration: GatewayConfiguration, noteID: String, attachment: NoteAttachment, seconds: TimeInterval) {
        if activeAttachmentID == attachment.id, let player {
            let clamped = max(0, min(seconds, player.duration))
            player.currentTime = clamped
            currentTime = clamped
            if !player.isPlaying {
                start(player)
            }
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, attachment: attachment, seekTo: seconds)
    }

    func seek(to seconds: TimeInterval) {
        guard let player else { return }
        let clamped = max(0, min(seconds, player.duration))
        player.currentTime = clamped
        currentTime = clamped
    }

    func stop() {
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil
        activeAttachmentID = nil
        activeFileName = ""
        isPlaying = false
        isLoading = false
        currentTime = 0
        duration = 0
        errorMessage = nil
    }

    private func loadAndPlay(
        configuration: GatewayConfiguration,
        noteID: String,
        attachment: NoteAttachment,
        seekTo: TimeInterval?
    ) {
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil

        activeAttachmentID = attachment.id
        activeFileName = attachment.fileName
        duration = attachment.duration ?? 0
        currentTime = seekTo ?? 0
        errorMessage = nil
        isLoading = true

        loadTask = Task { [weak self] in
            guard let self else { return }
            defer { self.isLoading = false }
            do {
                let data = try await GatewayClient(configuration: configuration).fetchNoteAttachment(
                    noteID: noteID,
                    attachmentID: attachment.id
                )
                try Task.checkCancellation()
                let nextPlayer = try AVAudioPlayer(data: data)
                nextPlayer.prepareToPlay()
                self.player = nextPlayer
                self.duration = nextPlayer.duration > 0 ? nextPlayer.duration : (attachment.duration ?? 0)
                if let seekTo {
                    let clamped = max(0, min(seekTo, nextPlayer.duration))
                    nextPlayer.currentTime = clamped
                    self.currentTime = clamped
                }
                self.start(nextPlayer)
            } catch is CancellationError {
            } catch {
                self.errorMessage = error.localizedDescription
            }
        }
    }

    private func start(_ player: AVAudioPlayer) {
        GeneratedMusicPlayback.shared.yieldAudioSession()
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
                guard let self, let player = self.player else { return }
                self.currentTime = player.currentTime
                if !player.isPlaying {
                    self.isPlaying = false
                    return
                }
                do {
                    try await Task.sleep(for: .milliseconds(250))
                } catch {
                    return
                }
            }
        }
    }
}

/// Floating mini audio playback capsule shown ONLY while a voice note playback session is active.
struct NoteFloatingMiniAudioCapsule: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let controller: NoteVoicePlaybackController
    let onToggle: () -> Void
    let onClose: () -> Void

    var body: some View {
        let progress = controller.duration > 0 ? min(1, max(0, controller.currentTime / controller.duration)) : 0
        HStack(spacing: 12) {
            Button(action: onToggle) {
                Group {
                    if controller.isLoading {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: controller.isPlaying ? "pause.fill" : "play.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                    }
                }
                .frame(width: 34, height: 34)
                .background(mobileTheme.action, in: .circle)
            }
            .buttonStyle(.plain)
            .disabled(controller.isLoading)
            .accessibilityLabel(controller.isPlaying ? "暂停播放" : "继续播放")

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(controller.errorMessage ?? AppLocalization.string("原声录音", locale: AppLocalization.selectedLocale))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(controller.errorMessage == nil ? mobileTheme.foreground : mobileTheme.danger)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text("\(voiceNoteTime(controller.currentTime)) / \(voiceNoteTime(controller.duration))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(mobileTheme.secondary)
                }
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(mobileTheme.grouped)
                        Capsule()
                            .fill(mobileTheme.action)
                            .frame(width: max(4, proxy.size.width * progress))
                    }
                }
                .frame(height: 4)
            }

            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 28, height: 28)
                    .background(mobileTheme.grouped, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭播放器")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: .capsule)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .accessibilityIdentifier("note-floating-mini-audio")
    }
}

struct NoteAudioPlayerView: View {
    let configuration: GatewayConfiguration
    let noteID: String
    let attachment: NoteAttachment
    var showsFileName = true

    @Environment(\.mobileTheme) private var mobileTheme
    @State private var player: AVAudioPlayer?
    @State private var isPlaying = false
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var loadTask: Task<Void, Never>?

    var body: some View {
        Button(action: togglePlayback) {
            HStack(spacing: 10) {
                Group {
                    if isLoading {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                .frame(width: 40, height: 40)
                .background(mobileTheme.active, in: .circle)
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 3) {
                    Text(isPlaying ? LocalizedStringResource("暂停播放") : "播放录音")
                        .mobileTextStyle(.rowTitle)
                    if let errorMessage {
                        Text(errorMessage).font(.caption).foregroundStyle(mobileTheme.danger)
                    } else if showsFileName {
                        Text(displayFileName).font(.caption).foregroundStyle(mobileTheme.secondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let duration = attachment.duration {
                    Text(voiceNoteTime(duration)).font(.caption.monospacedDigit())
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .foregroundStyle(mobileTheme.foreground)
            .padding(14)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isLoading)
        .accessibilityLabel(isPlaying ? Text("暂停播放") : Text("播放录音"))
        .accessibilityIdentifier("voice-note-playback-\(attachment.id)")
        .task(id: isPlaying) {
            guard isPlaying, let player else { return }
            while player.isPlaying {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
            if !Task.isCancelled {
                isPlaying = false
            }
        }
        .onDisappear {
            loadTask?.cancel()
            player?.pause()
            isPlaying = false
        }
    }

    private var displayFileName: String {
        let fallback = AppLocalization.string("语音记录", locale: AppLocalization.selectedLocale)
        if attachment.fileName == "语音消息.wav" {
            return fallback
        }
        let name = URL(fileURLWithPath: attachment.fileName).deletingPathExtension().lastPathComponent
        return name.isEmpty ? fallback : name
    }

    private func togglePlayback() {
        if let player {
            if player.isPlaying {
                player.pause()
                isPlaying = false
            } else {
                start(player)
            }
        } else {
            loadTask = Task { await loadAndPlay() }
        }
    }

    private func start(_ player: AVAudioPlayer) {
        GeneratedMusicPlayback.shared.yieldAudioSession()
        isPlaying = player.play()
        errorMessage = isPlaying ? nil : AppLocalization.string("无法播放录音", locale: AppLocalization.selectedLocale)
    }

    @MainActor
    private func loadAndPlay() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let data = try await GatewayClient(configuration: configuration).fetchNoteAttachment(
                noteID: noteID, attachmentID: attachment.id
            )
            try Task.checkCancellation()
            let player = try AVAudioPlayer(data: data)
            player.prepareToPlay()
            self.player = player
            start(player)
        } catch {
            if !Task.isCancelled {
                errorMessage = error.localizedDescription
            }
        }
    }
}

func voiceNoteTime(_ duration: Double) -> String {
    let seconds = duration.isFinite && duration >= 0 && duration < Double(Int64.max) ? Int64(duration) : 0
    return String(format: "%02lld:%02lld", seconds / 60, seconds % 60)
}

func isDefaultVoiceNoteTitle(_ title: String?, kind: String) -> Bool {
    kind == "voice" && (title?.wholeMatch(of: /Discussion · \d{4}-\d{2}-\d{2} \d{2}:\d{2}/) != nil)
}
