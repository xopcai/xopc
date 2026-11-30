import SwiftUI

struct NoteRow: View {
    let note: NoteSummary

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            if note.kind == "voice" {
                Image(systemName: "waveform")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 36, height: 36)
                    .background(mobileTheme.active, in: .rect(cornerRadius: mobileTheme.corner(10)))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    if note.pinned == true {
                        Image(systemName: "pin.fill")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.action)
                            .accessibilityHidden(true)
                    }
                    Text(isDefaultVoiceNoteTitle(note.title, kind: note.kind)
                        ? AppLocalization.string("语音记录", locale: AppLocalization.selectedLocale)
                        : note.displayTitle)
                        .mobileTextStyle(.rowTitle)
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                }
                if let snippet = note.snippet, !snippet.isEmpty {
                    Text(snippet)
                        .mobileTextStyle(.secondary)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
                Group {
                    if dynamicTypeSize.isAccessibilitySize {
                        VStack(alignment: .leading, spacing: 2) { noteMetadata }
                    } else {
                        HStack(spacing: 6) { noteMetadata }
                    }
                }
                .mobileTextStyle(.caption)
                .foregroundStyle(mobileTheme.secondary)
                if let tags = note.tags, !tags.isEmpty {
                    Text(tags.prefix(3).map { "#\($0)" }.joined(separator: "  "))
                        .mobileTextStyle(.caption)
                        .foregroundStyle(mobileTheme.action)
                        .lineLimit(1)
                }
            }
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var noteMetadata: some View {
        Text(note.updatedAt.millisecondsDate, format: .dateTime.month().day().hour().minute())
        if let duration = note.voiceDurationSec {
            Text("·")
            Text(voiceNoteTime(duration)).monospacedDigit()
        }
        Text("·")
        Text(note.status.noteStatusLabel)
        if let projects = note.projects, !projects.isEmpty {
            Text("·")
            Text(projects.map(\.name).joined(separator: " · "))
                .lineLimit(1)
        }
    }
}
