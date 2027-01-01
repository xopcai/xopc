import SwiftUI

struct NoteRow: View {
    let note: NoteSummary

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    if note.pinned == true {
                        Image(systemName: "pin.fill")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.action)
                            .accessibilityHidden(true)
                    }
                    Text(note.displayTitle)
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
                        VStack(alignment: .leading, spacing: 4) { noteMetadata }
                    } else {
                        HStack(spacing: 6) { noteMetadata }
                    }
                }
                .mobileTextStyle(.caption)
                .foregroundStyle(mobileTheme.secondary)
                if let tags = note.tags, !tags.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(Array(tags.prefix(3)), id: \.self) { tag in
                            Text("#\(tag)")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(mobileTheme.active, in: .capsule)
                        }
                        if tags.count > 3 {
                            Text("+\(tags.count - 3)")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                        }
                    }
                }
            }
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .frame(minHeight: 64)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var noteMetadata: some View {
        Text(NotePresentation.relativeTimestamp(from: note.updatedAt, locale: AppLocalization.selectedLocale))
        if note.status != "inbox" {
            Text(note.status.noteStatusLabel)
                .font(.caption2.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(mobileTheme.grouped, in: .rect(cornerRadius: 5))
        }
        if let duration = note.voiceDurationSec {
            HStack(spacing: 3) {
                Image(systemName: "waveform")
                    .font(.caption2.weight(.semibold))
                Text(voiceNoteTime(duration)).monospacedDigit()
            }
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(mobileTheme.active, in: .capsule)
        }
        if let projects = note.projects, !projects.isEmpty {
            Text("·")
            Text(projects.map(\.name).joined(separator: " · "))
                .lineLimit(1)
        }
    }
}

/// Calm horizontal scrollable tag filter strip rendered above the Notes list when tags exist.
struct NotesTagFilterStrip: View {
    let tags: [String]
    @Binding var selectedTag: String?

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(tags, id: \.self) { tag in
                    let isSelected = selectedTag == tag
                    Button {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            selectedTag = isSelected ? nil : tag
                        }
                    } label: {
                        Text("#\(tag)")
                            .font(.caption.weight(isSelected ? .semibold : .medium))
                            .foregroundStyle(isSelected ? mobileTheme.onAction : mobileTheme.secondary)
                            .padding(.horizontal, 10)
                            .frame(minHeight: 30)
                            .background(isSelected ? mobileTheme.action : mobileTheme.panel, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("notes-tag-filter-\(tag)")
                }
            }
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.vertical, 6)
        }
        .accessibilityIdentifier("notes-tag-filter-strip")
    }
}

struct NotesCaptureActions: View {
    let onRecord: () -> Void
    let onCreate: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: onRecord) {
                Label("录音", systemImage: "mic")
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDockLayout.controlHeight - 8)
                    .contentShape(.capsule)
            }
            .accessibilityIdentifier("notes-create-voice")
            DockCreateButton(title: "新建笔记", systemImage: "square.and.pencil", action: onCreate)
                .accessibilityIdentifier("notes-create-text")
        }
        .buttonStyle(.plain)
        .font(.subheadline.weight(.semibold))
        .padding(4)
        .frame(height: MobileDockLayout.controlHeight)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notes-capture-actions")
    }
}

/// Lightweight wrapping chip layout for tag pickers.
struct NoteTagFlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var rowWidth: CGFloat = 0
        var rowHeight: CGFloat = 0
        var totalHeight: CGFloat = 0
        var maxRowWidth: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if rowWidth > 0, rowWidth + spacing + size.width > maxWidth {
                totalHeight += rowHeight + spacing
                maxRowWidth = max(maxRowWidth, rowWidth)
                rowWidth = size.width
                rowHeight = size.height
            } else {
                rowWidth = rowWidth == 0 ? size.width : rowWidth + spacing + size.width
                rowHeight = max(rowHeight, size.height)
            }
        }
        totalHeight += rowHeight
        maxRowWidth = max(maxRowWidth, rowWidth)
        return CGSize(width: proposal.width ?? maxRowWidth, height: totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        var cursorX = bounds.minX
        var cursorY = bounds.minY
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if cursorX > bounds.minX, cursorX + size.width > bounds.maxX {
                cursorX = bounds.minX
                cursorY += rowHeight + spacing
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: cursorX, y: cursorY), proposal: ProposedViewSize(size))
            cursorX += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
