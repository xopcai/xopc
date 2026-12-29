import SwiftUI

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
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("note-recording-suggestion-strip")
    }
}
