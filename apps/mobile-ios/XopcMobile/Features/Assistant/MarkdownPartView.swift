import SwiftUI
import UIKit

struct MarkdownPartView: View {
    @Environment(\.chatTextSelectionEnabled) private var textSelectable
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.mobileTheme) private var mobileTheme
    let entry: MarkdownRenderEntry
    let configuration: GatewayConfiguration
    let conversationID: String?
    let noteID: String?
    let noteAttachments: [NoteAttachment]
    let streaming: Bool
    let mathEnabled: Bool
    let collapsibleHeadings: Bool
    let isCollapsed: Bool
    let onToggleCollapse: () -> Void
    let onToggleTask: ((Int, Bool) -> Void)?
    let onBlockTap: ((Int) -> Void)?
    let onOpenAttachment: ((NoteAttachment) -> Void)?

    @State private var expanded = false
    @State private var tableViewport: CGFloat = 0
    @ScaledMetric(relativeTo: .subheadline) private var tableFontSize: CGFloat = 14
    private let cellInset: CGFloat = 10

    private static let compactTableNumber = try? NSRegularExpression(
        pattern: #"^[+−-]?(?:\p{Sc}\s?|v)?\p{Nd}+(?:[.,:/\u00a0\u202f-]\p{Nd}+)*(?:\s?(?:[%％‰]|\p{Sc}|ms|s|KB|MB|GB|TB))?$"#,
        options: .caseInsensitive
    )

    var body: some View {
        if let callout = entry.callout {
            calloutView(callout)
                .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
        } else {
            blockBody
        }
    }

    @ViewBuilder
    private var blockBody: some View {
        switch entry.block {
        case let .paragraph(text):
            if let attachment = resolvedInlineAttachment(from: text) {
                inlineAttachmentCapsule(attachment)
            } else {
                inline(text)
                    .mobileTextStyle(.body)
                    .lineSpacing(4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
            }
        case let .heading(level, text):
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if collapsibleHeadings, level <= 3 {
                    Button(action: onToggleCollapse) {
                        Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(width: 24, height: 24)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isCollapsed ? "展开章节" : "折叠章节")
                }
                inline(text, fontSize: headingStyle(level).size)
                    .mobileTextStyle(headingStyle(level))
                    .lineSpacing(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
            }
            .padding(.top, level <= 2 ? 8 : 3)
            .accessibilityAddTraits(.isHeader)
        case let .bullet(level, text):
            let checklistMarker = text.prefix(4).lowercased()
            let isChecklist = checklistMarker == "[ ] " || checklistMarker == "[x] "
            let isChecked = checklistMarker == "[x] "
            let bodyText = isChecklist ? String(text.dropFirst(4)) : text
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if isChecklist {
                    if let taskIndex = entry.taskIndex, let onToggleTask {
                        Button {
                            let generator = UIImpactFeedbackGenerator(style: .light)
                            generator.impactOccurred()
                            onToggleTask(taskIndex, !isChecked)
                        } label: {
                            Image(systemName: isChecked ? "checkmark.circle.fill" : "circle")
                                .font(.body)
                                .foregroundStyle(isChecked ? mobileTheme.action : mobileTheme.secondary)
                                .frame(minWidth: 24, minHeight: 24)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isChecked ? "已完成" : "未完成")
                        .accessibilityIdentifier("note-checklist-\(taskIndex)")
                    } else {
                        Image(systemName: isChecked ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(.tint)
                            .accessibilityLabel(isChecked ? "已完成" : "未完成")
                    }
                } else {
                    Text("•")
                        .foregroundStyle(mobileTheme.secondary)
                }
                inline(bodyText)
                    .strikethrough(isChecklist && isChecked)
                    .foregroundStyle(isChecklist && isChecked ? mobileTheme.secondary : mobileTheme.foreground)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
            }
            .mobileTextStyle(.body)
            .lineSpacing(4)
            .padding(.leading, CGFloat(min(max(level, 0), 3)) * 14)
            .fixedSize(horizontal: false, vertical: true)
        case let .numbered(number, level, text):
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("\(number).")
                    .foregroundStyle(mobileTheme.secondary)
                    .monospacedDigit()
                inline(text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
            }
            .mobileTextStyle(.body)
            .lineSpacing(4)
            .padding(.leading, CGFloat(min(max(level, 0), 3)) * 14)
            .fixedSize(horizontal: false, vertical: true)
        case let .quote(text):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(mobileTheme.action.opacity(0.45))
                    .frame(width: 3)
                inline(text)
                    .mobileTextStyle(.body)
                    .lineSpacing(4)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fixedSize(horizontal: false, vertical: true)
            .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
        case let .math(source):
            MathMarkdownView(markdown: source, streaming: streaming, display: true, enabled: mathEnabled)
        case let .chart(source, closed):
            ChartMarkdownView(source: source, closed: closed)
        case let .code(text):
            codeBlockView(text)
        case let .image(alt, source):
            let compact = alt.hasSuffix("|thumb")
            let displayAlt = compact ? String(alt.dropLast(6)) : alt
            MarkdownImageView(
                alt: displayAlt,
                source: source,
                configuration: configuration,
                conversationID: conversationID,
                compact: compact
            )
        case let .table(rows, alignments):
            table(rows, alignments: alignments)
                .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
        case .divider:
            Rectangle()
                .fill(mobileTheme.border.opacity(0.55))
                .frame(height: 0.5)
                .padding(.vertical, 4)
        }
    }

    private func calloutView(_ callout: MarkdownCalloutContent) -> some View {
        let dark = colorScheme == .dark
        let tint = callout.kind.tintColor(dark: dark)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: callout.kind.systemImage)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tint)
                Text(callout.kind.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tint)
            }
            if !callout.body.isEmpty {
                inline(callout.body)
                    .mobileTextStyle(.body)
                    .lineSpacing(4)
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(callout.kind.backgroundColor(dark: dark), in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
    }

    @ViewBuilder
    private func inlineAttachmentCapsule(_ item: ResolvedMarkdownAttachment) -> some View {
        if let attachment = item.attachment, let noteID {
            if attachment.mimeType.hasPrefix("audio/") || attachment.type == "audio" {
                NoteAudioPlayerView(
                    configuration: configuration,
                    noteID: noteID,
                    attachment: attachment,
                    showsFileName: true
                )
            } else {
                Button {
                    onOpenAttachment?(attachment)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "paperclip")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .frame(width: 32, height: 32)
                            .background(mobileTheme.active, in: .rect(cornerRadius: mobileTheme.corner(8)))
                        Text(attachment.fileName)
                            .mobileTextStyle(.rowTitle)
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(12)))
                }
                .buttonStyle(.plain)
            }
        } else {
            HStack(spacing: 8) {
                Image(systemName: "paperclip")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                Text(verbatim: item.label)
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(mobileTheme.panel, in: .capsule)
        }
    }
}

private extension MarkdownPartView {
    func codeBlockView(_ text: String) -> some View {
        let radius = mobileTheme.corner(MobileDesignTokens.radiusSm)
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Spacer()
                Button {
                    UIPasteboard.general.string = text
                } label: {
                    Label("复制代码", systemImage: "doc.on.doc")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            .background(Color.primary.opacity(0.04))
            ScrollView(.horizontal) {
                Text(expanded ? text : codePreview(text))
                    .font(.system(.footnote, design: .monospaced))
                    .lineSpacing(3)
                    .chatTextSelection(textSelectable)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("markdown-code")
            if codePreview(text) != text {
                Button(expanded ? "收起" : "查看更多") { expanded.toggle() }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 38)
            }
        }
        .background(Color.primary.opacity(0.035), in: .rect(cornerRadius: radius))
        .clipShape(.rect(cornerRadius: radius))
    }

    func resolvedInlineAttachment(from text: String) -> ResolvedMarkdownAttachment? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("["), trimmed.hasSuffix(")"),
              let split = trimmed.range(of: "](")
        else { return nil }
        let labelStart = trimmed.index(after: trimmed.startIndex)
        let hrefEnd = trimmed.index(before: trimmed.endIndex)
        guard labelStart <= split.lowerBound, split.upperBound <= hrefEnd else { return nil }
        let label = String(trimmed[labelStart ..< split.lowerBound])
        let href = String(trimmed[split.upperBound ..< hrefEnd])
        guard NoteMarkdownCodec.isNoteAttachmentURI(href),
              let attachmentID = NoteMarkdownCodec.noteAttachmentID(from: href)
        else { return nil }
        let match = noteAttachments.first(where: { $0.id == attachmentID })
        return ResolvedMarkdownAttachment(attachment: match, label: label, id: attachmentID)
    }

    func table(_ rows: [MarkdownTableRow], alignments: [MarkdownTableAlignment]) -> some View {
        let visibleRows = rows.prefix(expanded ? rows.count : 40)
        let widths = tableColumnWidths(visibleRows)
        let radius = mobileTheme.corner(MobileDesignTokens.radiusSm)
        let totalWidth = widths.reduce(0, +)
        let safeViewport = tableViewport.isFinite ? max(0, tableViewport) : 0
        let tableWidth = max(safeViewport, totalWidth)
        return VStack(alignment: .leading, spacing: 4) {
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(visibleRows.enumerated()), id: \.element.id) { rowIndex, row in
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(Array(row.cells.enumerated()), id: \.element.id) { columnIndex, cell in
                                let alignment = columnIndex < alignments.count ? alignments[columnIndex] : .leading
                                let cellWidth: CGFloat? = widths.indices.contains(columnIndex)
                                    ? max(16, widths[columnIndex] - 2 * cellInset) : nil
                                inline(cell.text, fontSize: tableFontSize, animated: false)
                                    .font(.system(size: tableFontSize))
                                    .fontWeight(row.isHeader ? .semibold : .regular)
                                    .foregroundStyle(row.isHeader ? mobileTheme.foreground : mobileTheme.foreground.opacity(0.92))
                                    .multilineTextAlignment(textAlignment(alignment))
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(width: cellWidth, alignment: frameAlignment(alignment))
                                    .padding(.horizontal, cellInset)
                                    .padding(.vertical, 9)
                            }
                        }
                        .frame(minWidth: tableWidth, alignment: .leading)
                        .background(row.isHeader ? Color.primary.opacity(0.055) : Color.clear)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("markdown-table-row-\(rowIndex)")
                        if rowIndex < visibleRows.count - 1 {
                            Rectangle()
                                .fill(mobileTheme.border.opacity(0.5))
                                .frame(height: 0.5)
                                .frame(minWidth: tableWidth)
                        }
                    }
                }
            }
            .background(Color.primary.opacity(0.035), in: .rect(cornerRadius: radius))
            .clipShape(.rect(cornerRadius: radius))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { tableViewport = $0 }
            .accessibilityIdentifier("markdown-table")
            if rows.count > 40 {
                Button(expanded ? "收起" : "查看更多") { expanded.toggle() }.frame(minHeight: 44)
            }
        }
    }

    func tableColumnWidths(_ rows: ArraySlice<MarkdownTableRow>) -> [CGFloat] {
        let count = rows.map(\.cells.count).max() ?? 0
        var minimum = [CGFloat](repeating: 0, count: count)
        var preferred = minimum
        for row in rows {
            for (column, cell) in row.cells.enumerated() {
                let source = String(cell.text.prefix(256))
                let spans = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                    ?? AttributedString(source)
                let text = String(spans.characters)
                let bold = spans.runs.contains { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true }
                let font = UIFont.systemFont(ofSize: tableFontSize, weight: bold ? .bold : row.isHeader ? .semibold : .regular)
                let sample = String(text.prefix(64)) as NSString
                let width = max(28, ceil(sample.size(withAttributes: [.font: font]).width) + 2 * cellInset + 1)
                let compact = !row.isHeader && text.utf16.count <= 16 && Self.compactTableNumber?.firstMatch(
                    in: text, range: NSRange(text.startIndex ..< text.endIndex, in: text)
                ) != nil
                minimum[column] = max(minimum[column], compact ? width : min(width, 64))
                preferred[column] = max(preferred[column], compact ? width : min(width, 320))
            }
        }
        let minTotal = minimum.reduce(0, +)
        let extra = preferred.reduce(0, +) - minTotal
        let safeViewport = tableViewport.isFinite ? max(0, tableViewport) : 0
        let fraction = extra > 0 ? min(1, max(0, (safeViewport - minTotal) / extra)) : 0
        return zip(minimum, preferred).map { $0 + floor(($1 - $0) * fraction) }
    }

    @ViewBuilder
    func inline(_ text: String, fontSize: Double = 16, animated: Bool = true) -> some View {
        if MathMarkdownSyntax.mayContainMath(text) {
            MathMarkdownView(markdown: text, streaming: animated && streaming, fontSize: fontSize, enabled: mathEnabled)
        } else if text.contains("==") {
            Text(NoteMarkdownCodec.renderInlineAttributedString(
                text,
                dark: colorScheme == .dark,
                accentColor: mobileTheme.action,
                codeBackground: mobileTheme.grouped
            ))
        } else if !animated {
            Text(StreamingMarkdownText.parseInlineAttributedString(text))
        } else {
            StreamingMarkdownText(source: text, streaming: streaming)
        }
    }

    func codePreview(_ source: String) -> String {
        var cursor = source.startIndex
        for line in 0 ..< 40 {
            guard let end = source[cursor...].firstIndex(of: "\n") else { return source }
            if line == 39 {
                return String(source[..<end])
            }
            cursor = source.index(after: end)
        }
        return source
    }

    func headingStyle(_ level: Int) -> MobileTextStyle {
        switch level {
        case 1: .heading
        case 2: .heading2
        case 3: .sectionTitle
        default: .rowTitle
        }
    }

    func frameAlignment(_ alignment: MarkdownTableAlignment) -> Alignment {
        switch alignment {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    func textAlignment(_ alignment: MarkdownTableAlignment) -> TextAlignment {
        switch alignment {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }
}

private struct ResolvedMarkdownAttachment {
    let attachment: NoteAttachment?
    let label: String
    let id: String
}
