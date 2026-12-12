import SwiftUI
import UIKit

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
