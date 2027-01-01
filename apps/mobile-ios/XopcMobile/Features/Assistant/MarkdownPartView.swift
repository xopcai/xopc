// swiftlint:disable file_length
import SwiftUI
import UIKit
import UniformTypeIdentifiers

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
    var onSeekRecordingClip: ((Int, TimeInterval) -> Void)?

    @Environment(\.locale) private var locale
    @State private var expanded = false
    @State private var copiedCode = false
    @State private var copiedTable = false
    @State private var showingFullScreenTable = false
    @State private var copyResetTask: Task<Void, Never>?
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
            paragraphBlockBody(text)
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
            if let imageGroup = entry.imageGroup, imageGroup.count > 1 {
                ChatImageStackView(
                    items: imageGroup,
                    availableWidth: 288,
                    compact: false,
                    configuration: configuration,
                    conversationID: conversationID
                )
            } else {
                let compact = alt.hasSuffix("|thumb")
                let displayAlt = compact ? String(alt.dropLast(6)) : alt
                MarkdownImageView(
                    alt: displayAlt,
                    source: source,
                    configuration: configuration,
                    conversationID: conversationID,
                    compact: compact
                )
            }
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
    @ViewBuilder
    func paragraphBlockBody(_ text: String) -> some View {
        if let attachment = resolvedInlineAttachment(from: text) {
            inlineAttachmentCapsule(attachment)
        } else if let onSeekRecordingClip,
                  let standaloneClip = NotePresentation.parseRecordingTimestampRef(text)
        {
            recordingTimestampButton(
                label: text.trimmingCharacters(in: .whitespacesAndNewlines),
                clipIndex: standaloneClip.clipIndex,
                seconds: standaloneClip.seconds,
                onSeek: onSeekRecordingClip
            )
        } else {
            let inlineRefs = onSeekRecordingClip != nil ? NotePresentation.extractRecordingTimestampRefs(in: text) : []
            VStack(alignment: .leading, spacing: 6) {
                inline(text)
                    .mobileTextStyle(.body)
                    .lineSpacing(4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(OptionalBlockTapModifier(index: entry.blockIndex, onBlockTap: onBlockTap))
                if let onSeekRecordingClip, !inlineRefs.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(Array(inlineRefs.enumerated()), id: \.offset) { _, ref in
                                recordingTimestampButton(
                                    label: ref.token,
                                    clipIndex: ref.clipIndex,
                                    seconds: ref.seconds,
                                    onSeek: onSeekRecordingClip
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    func recordingTimestampButton(
        label: String,
        clipIndex: Int,
        seconds: TimeInterval,
        onSeek: @escaping (Int, TimeInterval) -> Void
    ) -> some View {
        Button {
            onSeek(clipIndex, seconds)
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "waveform")
                    .font(.caption2.weight(.semibold))
                Text(verbatim: label)
                    .font(.caption.weight(.medium).monospacedDigit())
            }
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(mobileTheme.active, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("note-timestamp-anchor-\(clipIndex)-\(Int(seconds.rounded()))")
    }

    func codeBlockView(_ text: String) -> some View {
        let radius = mobileTheme.corner(MobileDesignTokens.radiusSm)
        let preview = codePreview(text)
        let displayed = expanded ? text : preview
        let detected = MarkdownCodeSyntax.inferLanguage(displayed)
        let highlighted = streaming
            ? AttributedString(displayed)
            : MarkdownCodeSyntax.highlight(displayed, dark: colorScheme == .dark)
        return VStack(alignment: .leading, spacing: 0) {
            codeBlockHeader(text: text, languageLabel: detected)
            ScrollView(.horizontal) {
                Text(highlighted)
                    .font(.system(.footnote, design: .monospaced))
                    .lineSpacing(3)
                    .chatTextSelection(textSelectable)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("markdown-code")
            if preview != text {
                Button(expanded ? "收起" : "查看更多") { expanded.toggle() }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 38)
            }
        }
        .background(Color.primary.opacity(0.035), in: .rect(cornerRadius: radius))
        .clipShape(.rect(cornerRadius: radius))
        .onDisappear {
            copyResetTask?.cancel()
            copyResetTask = nil
        }
    }

    private func codeBlockHeader(text: String, languageLabel: String) -> some View {
        HStack(spacing: 8) {
            Text(languageLabel)
                .font(.caption.monospaced())
                .foregroundStyle(mobileTheme.secondary)
                .padding(.leading, 12)
            Spacer()
            Button {
                UIPasteboard.general.string = text
                copiedCode = true
                copyResetTask?.cancel()
                copyResetTask = Task {
                    try? await Task.sleep(for: .milliseconds(1500))
                    guard !Task.isCancelled else { return }
                    copiedCode = false
                }
            } label: {
                Label(copiedCode ? "已复制" : "复制代码", systemImage: copiedCode ? "checkmark" : "doc.on.doc")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(copiedCode ? mobileTheme.action : mobileTheme.secondary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .background(Color.primary.opacity(0.04))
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
            if !streaming, !rows.isEmpty {
                tableToolbar(rows: rows, alignments: alignments)
            }
            ScrollView(.horizontal) {
                tableGridContent(rows: Array(visibleRows), alignments: alignments, widths: widths, tableWidth: tableWidth)
            }
            .background(Color.primary.opacity(0.035), in: .rect(cornerRadius: radius))
            .clipShape(.rect(cornerRadius: radius))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { tableViewport = $0 }
            .accessibilityIdentifier("markdown-table")
            if rows.count > 40 {
                Button(expanded ? "收起" : "查看更多") { expanded.toggle() }.frame(minHeight: 44)
            }
        }
        .sheet(isPresented: $showingFullScreenTable) {
            MarkdownTableDetailView(
                rows: rows,
                alignments: alignments,
                tableFontSize: tableFontSize,
                cellInset: cellInset
            )
        }
        .onDisappear {
            copyResetTask?.cancel()
            copyResetTask = nil
        }
    }

    private func tableToolbar(rows: [MarkdownTableRow], alignments: [MarkdownTableAlignment]) -> some View {
        let isZh = locale.language.languageCode?.identifier == "zh"
        let csv = MarkdownTableExport.csv(rows: rows)
        return HStack(spacing: 10) {
            Spacer()
            Button {
                MarkdownTableExport.copyRichTable(rows: rows, alignments: alignments)
                copiedTable = true
                copyResetTask?.cancel()
                copyResetTask = Task {
                    try? await Task.sleep(for: .milliseconds(1500))
                    guard !Task.isCancelled else { return }
                    copiedTable = false
                }
            } label: {
                Label(copiedTable ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"),
                      systemImage: copiedTable ? "checkmark" : "doc.on.doc")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(copiedTable ? mobileTheme.action : mobileTheme.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("markdown-table-copy")
            ShareLink(item: csv, preview: SharePreview("table.csv")) {
                Label("CSV", systemImage: "square.and.arrow.up")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("markdown-table-csv")
            Button {
                showingFullScreenTable = true
            } label: {
                Label(isZh ? "全屏" : "Expand", systemImage: "arrow.up.left.and.arrow.down.right")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("markdown-table-expand")
        }
        .padding(.horizontal, 4)
    }

    private func tableGridContent(
        rows: [MarkdownTableRow],
        alignments: [MarkdownTableAlignment],
        widths: [CGFloat],
        tableWidth: CGFloat
    ) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { rowIndex, row in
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
                if rowIndex < rows.count - 1 {
                    Rectangle()
                        .fill(mobileTheme.border.opacity(0.5))
                        .frame(height: 0.5)
                        .frame(minWidth: tableWidth)
                }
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
        } else if text.contains("==") || NotePresentation.containsRecordingTimestampRef(text) {
            let prepared = NotePresentation.containsRecordingTimestampRef(text)
                ? NotePresentation.linkifyRecordingTimestampRefs(in: text)
                : text
            Text(NoteMarkdownCodec.renderInlineAttributedString(
                prepared,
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

private enum MarkdownCodeSyntax {
    private static let tokenPattern =
        #"(//[^\n]*|/\*[\s\S]*?\*/|#[^\n]*)|"#
            + #"("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|"#
            + #"\b(func|let|var|struct|class|enum|protocol|extension|import|export|from|return|if|else|"#
            + #"switch|case|for|while|guard|try|catch|throw|async|await|const|function|def|fun|val|"#
            + #"public|private|internal|override|true|false|nil|null|none|self|this|super|in|is|as|"#
            + #"type|select|where|order|group|by|join|insert|update|delete|create|table)\b|"#
            + #"\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|"#
            + #"\b([A-Z][A-Za-z0-9_]{1,32})\b"#

    private static let tokenRegex = try? NSRegularExpression(pattern: tokenPattern)

    static func inferLanguage(_ source: String) -> String {
        let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("{") || trimmed.hasPrefix("["), trimmed.contains("\":") {
            return "JSON"
        }
        if trimmed.contains("import SwiftUI") || trimmed.contains("func ") && trimmed.contains("->") {
            return "Swift"
        }
        if trimmed.contains("fun "), trimmed.contains("val ") || trimmed.contains("@Composable") {
            return "Kotlin"
        }
        if trimmed.contains("def "), trimmed.contains(":") {
            return "Python"
        }
        if trimmed.contains("const ") || trimmed.contains("function ") || trimmed.contains("interface ") {
            return "TypeScript"
        }
        if trimmed.uppercased().contains("SELECT "), trimmed.uppercased().contains(" FROM ") {
            return "SQL"
        }
        if trimmed.hasPrefix("#!/") || trimmed.hasPrefix("$ ") || trimmed.hasPrefix("git ") || trimmed.hasPrefix("pnpm ") {
            return "Shell"
        }
        return "Code"
    }

    static func highlight(_ source: String, dark: Bool) -> AttributedString {
        var result = AttributedString(source)
        guard source.utf16.count <= 20000, let regex = tokenRegex else { return result }
        let commentColor = dark ? Color(red: 0.49, green: 0.52, blue: 0.56) : Color(red: 0.42, green: 0.45, blue: 0.49)
        let stringColor = dark ? Color(red: 0.65, green: 0.84, blue: 1.0) : Color(red: 0.04, green: 0.19, blue: 0.41)
        let keywordColor = dark ? Color(red: 1.0, green: 0.48, blue: 0.45) : Color(red: 0.81, green: 0.13, blue: 0.18)
        let numberColor = dark ? Color(red: 0.47, green: 0.75, blue: 1.0) : Color(red: 0.02, green: 0.31, blue: 0.68)
        let typeColor = dark ? Color(red: 0.82, green: 0.66, blue: 1.0) : Color(red: 0.51, green: 0.31, blue: 0.87)
        let fullRange = NSRange(source.startIndex ..< source.endIndex, in: source)
        let matches = regex.matches(in: source, range: fullRange)
        for match in matches.prefix(1200) {
            guard let swiftRange = Range(match.range, in: source),
                  let attrRange = Range(swiftRange, in: result) else { continue }
            if match.range(at: 1).location != NSNotFound {
                result[attrRange].foregroundColor = commentColor
            } else if match.range(at: 2).location != NSNotFound {
                result[attrRange].foregroundColor = stringColor
            } else if match.range(at: 3).location != NSNotFound {
                result[attrRange].foregroundColor = keywordColor
                result[attrRange].font = .system(.footnote, design: .monospaced).weight(.medium)
            } else if match.range(at: 4).location != NSNotFound {
                result[attrRange].foregroundColor = numberColor
            } else if match.range(at: 5).location != NSNotFound {
                result[attrRange].foregroundColor = typeColor
            }
        }
        return result
    }
}

private enum MarkdownTableExport {
    static func plainText(_ raw: String) -> String {
        if let parsed = try? AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            return String(parsed.characters)
        }
        return raw
    }

    static func tsv(rows: [MarkdownTableRow]) -> String {
        rows.map { row in
            row.cells.map { cell in
                plainText(cell.text)
                    .replacingOccurrences(of: "\t", with: " ")
                    .replacingOccurrences(of: "\r\n", with: " ")
                    .replacingOccurrences(of: "\n", with: " ")
            }.joined(separator: "\t")
        }.joined(separator: "\n")
    }

    static func csv(rows: [MarkdownTableRow]) -> String {
        rows.map { row in
            row.cells.map { cell in
                let text = plainText(cell.text)
                if text.contains(",") || text.contains("\"") || text.contains("\n") || text.contains("\r") {
                    return "\"\(text.replacingOccurrences(of: "\"", with: "\"\""))\""
                }
                return text
            }.joined(separator: ",")
        }.joined(separator: "\r\n")
    }

    static func html(rows: [MarkdownTableRow], alignments: [MarkdownTableAlignment]) -> String {
        var out = "<table>"
        for row in rows {
            out += "<tr>"
            for (idx, cell) in row.cells.enumerated() {
                let tag = row.isHeader ? "th" : "td"
                let align = switch idx < alignments.count ? alignments[idx] : .leading {
                case .leading: "left"
                case .center: "center"
                case .trailing: "right"
                }
                let escaped = plainText(cell.text)
                    .replacingOccurrences(of: "&", with: "&amp;")
                    .replacingOccurrences(of: "<", with: "&lt;")
                    .replacingOccurrences(of: ">", with: "&gt;")
                out += "<\(tag) style=\"text-align:\(align)\">\(escaped)</\(tag)>"
            }
            out += "</tr>"
        }
        return out + "</table>"
    }

    @MainActor
    static func copyRichTable(rows: [MarkdownTableRow], alignments: [MarkdownTableAlignment]) {
        let plain = tsv(rows: rows)
        let htmlString = html(rows: rows, alignments: alignments)
        var item: [String: Any] = [UTType.utf8PlainText.identifier: plain]
        if let htmlData = htmlString.data(using: .utf8) {
            item[UTType.html.identifier] = htmlData
        }
        UIPasteboard.general.setItems([item])
    }
}

private struct MarkdownTableDetailView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    let rows: [MarkdownTableRow]
    let alignments: [MarkdownTableAlignment]
    let tableFontSize: CGFloat
    let cellInset: CGFloat
    @State private var rotated = false
    @State private var copied = false
    @State private var copyResetTask: Task<Void, Never>?

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var body: some View {
        NavigationStack {
            GeometryReader { proxy in
                let contentWidth = rotated ? proxy.size.height : proxy.size.width
                let contentHeight = rotated ? proxy.size.width : proxy.size.height
                ScrollView([.horizontal, .vertical]) {
                    tableBody
                        .padding(16)
                }
                .frame(width: contentWidth, height: contentHeight)
                .rotationEffect(rotated ? .degrees(90) : .zero)
                .frame(width: proxy.size.width, height: proxy.size.height)
            }
            .background(mobileTheme.canvas.ignoresSafeArea())
            .navigationTitle(isZh ? "表格视图" : "Table")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { detailToolbar }
            .onDisappear {
                copyResetTask?.cancel()
                copyResetTask = nil
            }
        }
    }

    @ToolbarContentBuilder
    private var detailToolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button {
                rotated.toggle()
            } label: {
                Label(rotated ? (isZh ? "竖排" : "Portrait") : (isZh ? "横看" : "Rotate"),
                      systemImage: "rotate.right")
            }
            .accessibilityIdentifier("markdown-table-rotate")
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button {
                MarkdownTableExport.copyRichTable(rows: rows, alignments: alignments)
                copied = true
                copyResetTask?.cancel()
                copyResetTask = Task {
                    try? await Task.sleep(for: .milliseconds(1500))
                    guard !Task.isCancelled else { return }
                    copied = false
                }
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
            }
            ShareLink(item: MarkdownTableExport.csv(rows: rows), preview: SharePreview("table.csv")) {
                Image(systemName: "square.and.arrow.up")
            }
            Button(isZh ? "关闭" : "Close") { dismiss() }
        }
    }

    private var tableBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { rowIndex, row in
                HStack(alignment: .top, spacing: 0) {
                    ForEach(Array(row.cells.enumerated()), id: \.element.id) { colIndex, cell in
                        let alignment = colIndex < alignments.count ? alignments[colIndex] : .leading
                        Text(StreamingMarkdownText.parseInlineAttributedString(cell.text))
                            .font(.system(size: tableFontSize, weight: row.isHeader ? .semibold : .regular))
                            .foregroundStyle(row.isHeader ? mobileTheme.foreground : mobileTheme.foreground.opacity(0.92))
                            .multilineTextAlignment(alignment == .center ? .center : alignment == .trailing ? .trailing : .leading)
                            .frame(minWidth: 96, maxWidth: 260, alignment: alignment == .center ? .center : alignment == .trailing ? .trailing : .leading)
                            .padding(.horizontal, cellInset)
                            .padding(.vertical, 10)
                    }
                }
                .background(row.isHeader ? Color.primary.opacity(0.06) : Color.clear)
                if rowIndex < rows.count - 1 {
                    Rectangle().fill(mobileTheme.border.opacity(0.5)).frame(height: 0.5)
                }
            }
        }
        .background(Color.primary.opacity(0.035), in: .rect(cornerRadius: mobileTheme.corner(12)))
    }
}
