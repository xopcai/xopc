import SwiftUI
import UIKit

/// Live inline recording bar shown inside the unified note canvas while capturing a clip.
struct NoteRecordingLiveBanner: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let controller: NoteRecordingCaptureController
    let onTogglePause: () -> Void
    let onFinish: () -> Void
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Circle()
                    .fill(controller.isPaused ? mobileTheme.secondary : mobileTheme.danger)
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(statusHeadline)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    Text(voiceNoteTime(controller.duration))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(controller.isPaused ? mobileTheme.secondary : mobileTheme.danger)
                }

                Spacer(minLength: 8)

                if controller.isFinishing {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text("正在保存并转写…")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                    }
                } else if controller.isRecording {
                    Button(action: onTogglePause) {
                        Label(controller.isPaused ? "继续" : "暂停", systemImage: controller.isPaused ? "play.fill" : "pause.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 36)
                            .background(mobileTheme.grouped, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-recording-toggle-pause")

                    Button(action: onFinish) {
                        Label("完成", systemImage: "stop.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .background(mobileTheme.danger, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-recording-finish")

                    Button(action: onCancel) {
                        Image(systemName: "xmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(width: 36, height: 36)
                            .background(mobileTheme.grouped, in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("取消录音")
                    .accessibilityIdentifier("note-recording-cancel")
                } else if controller.hasPendingRetryUpload {
                    Button(action: onFinish) {
                        Label("重试保存", systemImage: "arrow.clockwise")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .background(mobileTheme.action, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-recording-retry-finish")

                    Button(action: onCancel) {
                        Image(systemName: "xmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(width: 36, height: 36)
                            .background(mobileTheme.grouped, in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("取消录音")
                    .accessibilityIdentifier("note-recording-cancel")
                } else if controller.isStarting {
                    ProgressView().controlSize(.small)
                }
            }

            if let livePreview = livePreviewLine {
                Text(livePreview)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if controller.hasRecoverableInterruption {
                Text("录音被系统中断，已自动暂停。可以继续录音或完成当前片段。")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.warningForeground)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(mobileTheme.warningFill, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusXs)))
            }

            if controller.isMicrophonePermissionDenied {
                HStack(spacing: 10) {
                    Text("未获得麦克风权限，请在系统设置中允许访问。")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.danger)
                    Spacer(minLength: 4)
                    MicrophonePermissionSettingsButton()
                }
            } else if let errorMessage = controller.displayError {
                Text(errorMessage)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
        .accessibilityIdentifier("note-recording-live-banner")
    }

    private var statusHeadline: String {
        let locale = AppLocalization.selectedLocale
        if controller.isFinishing {
            return AppLocalization.string("正在保存录音", locale: locale)
        }
        if let clipIndex = controller.activeRecording?.clipIndex {
            let prefix = controller.isPaused
                ? AppLocalization.string("录音已暂停", locale: locale)
                : AppLocalization.string("正在录音", locale: locale)
            let clipLabel = String(format: AppLocalization.string("录音 %lld", locale: locale), locale: locale, clipIndex)
            return "\(prefix) · \(clipLabel)"
        }
        return AppLocalization.resolve(controller.recorder.statusText, locale: locale)
    }

    private var livePreviewLine: String? {
        let interim = controller.liveInterimText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !interim.isEmpty {
            return interim
        }
        return controller.liveSegments.last?.text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Compact multi-clip audio pill(s) bar rendered on any note that has attached recordings.
struct NoteRecordingsBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let noteID: String
    let recordings: [NoteRecording]
    @Binding var selectedRecordingID: String?
    let playback: NoteRecordingPlaybackController
    let isRecordingActive: Bool
    let onAppendClip: () -> Void
    let onOpenTranscript: (NoteRecording) -> Void
    let onRequestDelete: (NoteRecording) -> Void

    private var activeRecording: NoteRecording? {
        if let selectedRecordingID, let matched = recordings.first(where: { $0.id == selectedRecordingID }) {
            return matched
        }
        return recordings.last ?? recordings.first
    }

    var body: some View {
        if let active = activeRecording {
            VStack(alignment: .leading, spacing: 8) {
                if recordings.count > 1 {
                    clipSwitcherStrip(active: active)
                }
                compactAudioPill(for: active)
            }
            .accessibilityIdentifier("note-recordings-bar")
        }
    }

    private func clipSwitcherStrip(active: NoteRecording) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(recordings) { clip in
                    let isSelected = clip.id == active.id
                    Button {
                        selectedRecordingID = clip.id
                    } label: {
                        HStack(spacing: 5) {
                            if playback.activeRecordingID == clip.id, playback.isPlaying {
                                Image(systemName: "waveform")
                                    .font(.caption2)
                            }
                            Text(clipLabel(clip.clipIndex))
                                .font(.caption.weight(isSelected ? .semibold : .medium))
                            Text(voiceNoteTime(clip.durationSeconds))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(isSelected ? mobileTheme.action : mobileTheme.secondary)
                        }
                        .foregroundStyle(isSelected ? mobileTheme.action : mobileTheme.foreground)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                        .background(isSelected ? mobileTheme.active : mobileTheme.panel, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-recording-clip-\(clip.clipIndex)")
                }

                if !isRecordingActive {
                    Button(action: onAppendClip) {
                        Label("添加片段", systemImage: "mic.badge.plus")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .padding(.horizontal, 10)
                            .frame(minHeight: 32)
                            .background(mobileTheme.panel, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("note-recording-append-clip")
                }
            }
        }
    }

    private func compactAudioPill(for recording: NoteRecording) -> some View {
        let isCurrent = playback.activeRecordingID == recording.id
        let isPlaying = isCurrent && playback.isPlaying
        let isLoading = isCurrent && playback.isLoading
        let totalDuration = isCurrent && playback.duration > 0 ? playback.duration : recording.durationSeconds
        let currentTime = isCurrent ? playback.currentTime : 0
        let progress = totalDuration > 0 ? min(1, max(0, currentTime / totalDuration)) : 0

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Button {
                    playback.toggle(configuration: configuration, noteID: noteID, recording: recording)
                } label: {
                    Group {
                        if isLoading {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.onAction)
                        }
                    }
                    .frame(width: 36, height: 36)
                    .background(mobileTheme.action, in: .circle)
                }
                .buttonStyle(.plain)
                .disabled(isLoading || !recording.isReady)
                .accessibilityLabel(isPlaying ? Text("暂停播放") : Text("播放录音"))
                .accessibilityIdentifier("note-recording-play-toggle")

                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Text(clipLabel(recording.clipIndex))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if recording.status == "recording" {
                            Text("录制中")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.danger)
                        } else if recording.status == "failed" {
                            Text("失败")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.danger)
                        }
                        Spacer(minLength: 4)
                        Text("\(voiceNoteTime(currentTime)) / \(voiceNoteTime(totalDuration))")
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
                        .contentShape(Rectangle())
                        .gesture(
                            DragGesture(minimumDistance: 0)
                                .onEnded { value in
                                    guard proxy.size.width > 0 else { return }
                                    let ratio = max(0, min(1, value.location.x / proxy.size.width))
                                    if isCurrent {
                                        playback.seek(to: ratio)
                                    } else {
                                        playback.seekAndPlay(
                                            configuration: configuration,
                                            noteID: noteID,
                                            recording: recording,
                                            seconds: ratio * totalDuration
                                        )
                                    }
                                }
                        )
                    }
                    .frame(height: 6)
                }

                Button {
                    playback.cyclePlaybackRate()
                } label: {
                    Text(verbatim: playback.formattedRate)
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(mobileTheme.foreground)
                        .padding(.horizontal, 8)
                        .frame(minWidth: 38, minHeight: 30)
                        .background(mobileTheme.grouped, in: .capsule)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("切换倍速")
                .accessibilityIdentifier("note-recording-speed")

                Button {
                    onOpenTranscript(recording)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "text.alignleft")
                            .font(.caption.weight(.semibold))
                        Text("逐字稿")
                            .font(.caption.weight(.medium))
                    }
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(mobileTheme.active, in: .capsule)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("note-recording-open-transcript")

                Menu {
                    Button("查看逐字稿", systemImage: "text.alignleft") {
                        onOpenTranscript(recording)
                    }
                    if !isRecordingActive {
                        Button("添加录音片段", systemImage: "mic.badge.plus") {
                            onAppendClip()
                        }
                    }
                    Divider()
                    Button("删除片段", systemImage: "trash", role: .destructive) {
                        onRequestDelete(recording)
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 30, height: 30)
                }
                .accessibilityLabel("录音更多操作")
                .accessibilityIdentifier("note-recording-more")
            }

            if isCurrent, let playbackError = playback.errorMessage {
                Text(playbackError)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.danger)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
    }

    private func clipLabel(_ clipIndex: Int) -> String {
        let locale = AppLocalization.selectedLocale
        return String(format: AppLocalization.string("录音 %lld", locale: locale), locale: locale, clipIndex)
    }
}

/// Calm post-recording suggestion strip wired into the note's unified AI chat (`openNoteChat`).
struct NoteRecordingSuggestionStrip: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let isOpeningChat: Bool
    let onSelect: (NoteRecordingSuggestionAction) -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "sparkles")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .accessibilityHidden(true)
                Text("结合录音继续处理")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                Spacer(minLength: 4)
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("收起建议")
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(NoteRecordingSuggestionAction.allCases) { action in
                        Button {
                            onSelect(action)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: action.systemImage)
                                    .font(.caption.weight(.medium))
                                Text(action.title)
                                    .font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(mobileTheme.action)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 34)
                            .background(mobileTheme.active, in: .capsule)
                        }
                        .buttonStyle(.plain)
                        .disabled(isOpeningChat)
                        .opacity(isOpeningChat ? MobileDesignTokens.disabledOpacity : 1)
                        .accessibilityIdentifier("note-recording-suggestion-\(action.rawValue)")
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
        .accessibilityIdentifier("note-recording-suggestion-strip")
    }
}

/// Raw transcript sheet/drawer for any recorded clip on a note.
struct NoteRecordingTranscriptSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let noteID: String
    let recordings: [NoteRecording]
    @State private var selectedID: String
    let playback: NoteRecordingPlaybackController
    @State private var copied = false

    init(
        configuration: GatewayConfiguration,
        noteID: String,
        recordings: [NoteRecording],
        initialRecordingID: String,
        playback: NoteRecordingPlaybackController
    ) {
        self.configuration = configuration
        self.noteID = noteID
        self.recordings = recordings
        _selectedID = State(initialValue: initialRecordingID)
        self.playback = playback
    }

    private var activeRecording: NoteRecording? {
        recordings.first(where: { $0.id == selectedID }) ?? recordings.first
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if recordings.count > 1 {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(recordings) { clip in
                                    let selected = clip.id == activeRecording?.id
                                    Button {
                                        selectedID = clip.id
                                    } label: {
                                        Text(clipLabel(clip.clipIndex))
                                            .font(.caption.weight(selected ? .semibold : .medium))
                                            .foregroundStyle(selected ? mobileTheme.action : mobileTheme.foreground)
                                            .padding(.horizontal, 12)
                                            .frame(minHeight: 32)
                                            .background(selected ? mobileTheme.active : mobileTheme.panel, in: .capsule)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }

                    if let recording = activeRecording {
                        if !recording.segments.isEmpty {
                            ForEach(recording.segments) { segment in
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 8) {
                                        Button {
                                            playback.seekAndPlay(
                                                configuration: configuration,
                                                noteID: noteID,
                                                recording: recording,
                                                seconds: Double(max(0, segment.startedAtMs)) / 1000.0
                                            )
                                        } label: {
                                            HStack(spacing: 4) {
                                                Image(systemName: "play.fill")
                                                    .font(.caption2)
                                                Text(Self.formatTimestamp(segment.startedAtMs))
                                                    .font(.caption.weight(.medium).monospacedDigit())
                                            }
                                            .foregroundStyle(mobileTheme.action)
                                            .padding(.horizontal, 8)
                                            .padding(.vertical, 4)
                                            .background(mobileTheme.active, in: .capsule)
                                        }
                                        .buttonStyle(.plain)

                                        if let speaker = segment.speakerLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
                                           !speaker.isEmpty
                                        {
                                            Text(speaker)
                                                .font(.caption.weight(.medium))
                                                .foregroundStyle(mobileTheme.secondary)
                                        }
                                    }

                                    Text(segment.text)
                                        .foregroundStyle(mobileTheme.foreground)
                                        .textSelection(.enabled)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .padding(14)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
                            }
                        } else if !recording.transcriptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Text(recording.transcriptText)
                                .foregroundStyle(mobileTheme.foreground)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(16)
                                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
                        } else {
                            MobileEmptyState(
                                message: AppLocalization.string("暂无逐字稿内容", locale: AppLocalization.selectedLocale),
                                systemImage: "text.alignleft"
                            )
                        }
                    }
                }
                .padding(MobileDesignTokens.sheetPaddingX)
            }
            .background(mobileTheme.canvas)
            .navigationTitle(sheetTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                if let recording = activeRecording, recording.hasTranscript {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            let fullText = recording.segments.isEmpty
                                ? recording.transcriptText
                                : recording.segments.map(\.text).joined(separator: "\n")
                            UIPasteboard.general.string = fullText
                            copied = true
                        } label: {
                            Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
                        }
                    }
                }
            }
        }
    }

    private var sheetTitle: String {
        let locale = AppLocalization.selectedLocale
        guard let clipIndex = activeRecording?.clipIndex else {
            return AppLocalization.string("逐字稿", locale: locale)
        }
        return "\(clipLabel(clipIndex)) · \(AppLocalization.string("逐字稿", locale: locale))"
    }

    private func clipLabel(_ clipIndex: Int) -> String {
        let locale = AppLocalization.selectedLocale
        return String(format: AppLocalization.string("录音 %lld", locale: locale), locale: locale, clipIndex)
    }

    private static func formatTimestamp(_ milliseconds: Int64) -> String {
        let seconds = max(0, milliseconds / 1000)
        return String(format: "%02lld:%02lld", seconds / 60, seconds % 60)
    }
}
