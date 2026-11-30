import SwiftUI
import UIKit

struct MarkdownBodyView: View {
    let parts: [MarkdownPart]
    let configuration: GatewayConfiguration
    let conversationID: String?
    var markdown: String?
    var streaming = false
    var highlightedPart: UUID?
    var noteID: String?
    var noteAttachments: [NoteAttachment] = []
    var collapsibleHeadings = false
    var onToggleTask: ((Int, Bool) -> Void)?
    var onBlockTap: ((Int) -> Void)?
    var onOpenAttachment: ((NoteAttachment) -> Void)?

    @Environment(\.chatTextSelectionEnabled) private var textSelectable
    @Environment(\.openURL) private var parentOpenURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var projectedParts: [MarkdownPart] = []
    @State private var pendingExternalURL: URL?
    @State private var collapsedHeadings: Set<UUID> = []

    var body: some View {
        let allParts = markdown == nil || projectedParts.isEmpty ? parts : projectedParts
        let displayedParts = allParts.enumerated().filter { index, part in
            index + 1 >= allParts.count || !MarkdownBlock.redundantImageLink(part.block, followedBy: allParts[index + 1].block)
        }.map(\.element)
        let entries = buildRenderEntries(from: displayedParts)
        let mathEnabled = displayedParts.reduce(0) { $0 + MathMarkdownSyntax.candidateCount($1.block) } <= 256

        VStack(alignment: .leading, spacing: 10) {
            ForEach(entries) { entry in
                if !entry.hidden {
                    MarkdownPartView(
                        entry: entry,
                        configuration: configuration,
                        conversationID: conversationID,
                        noteID: noteID,
                        noteAttachments: noteAttachments,
                        streaming: streaming && entry.id == projectedParts.last?.id,
                        mathEnabled: mathEnabled,
                        collapsibleHeadings: collapsibleHeadings,
                        isCollapsed: collapsedHeadings.contains(entry.id),
                        onToggleCollapse: {
                            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                                if collapsedHeadings.contains(entry.id) {
                                    collapsedHeadings.remove(entry.id)
                                } else {
                                    collapsedHeadings.insert(entry.id)
                                }
                            }
                        },
                        onToggleTask: onToggleTask,
                        onBlockTap: onBlockTap,
                        onOpenAttachment: onOpenAttachment
                    )
                    .background(highlightedPart == entry.id ? Color.accentColor.opacity(0.12) : Color.clear,
                                in: .rect(cornerRadius: 6))
                    .id(entry.id)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .chatTextSelection(textSelectable)
        .environment(\.openURL, OpenURLAction { url in
            if ChatMessageLink.resolve(url.absoluteString) != nil {
                parentOpenURL(url)
                return .handled
            }
            guard ChatMessageLink.externalURL(url) else { return .discarded }
            pendingExternalURL = url
            return .handled
        })
        .alert("打开外部链接？", isPresented: Binding(
            get: { pendingExternalURL != nil },
            set: {
                if !$0 {
                    pendingExternalURL = nil
                }
            }
        )) {
            Button("取消", role: .cancel) { pendingExternalURL = nil }
            Button("打开") {
                if let url = pendingExternalURL {
                    pendingExternalURL = nil
                    UIApplication.shared.open(url)
                }
            }
        } message: {
            Text(verbatim: pendingExternalURL?.absoluteString ?? "")
        }
        .task(id: markdown) {
            guard let markdown else { return }
            let previous = projectedParts
            let supplied = parts
            let parse = Task.detached(priority: .userInitiated) {
                MarkdownPart.project(supplied.isEmpty ? MarkdownBlock.parse(markdown) : supplied.map(\.block), previous: previous)
            }
            let projection = await withTaskCancellationHandler { await parse.value } onCancel: { parse.cancel() }
            guard !Task.isCancelled else { return }
            projectedParts = projection
        }
    }

    private func buildRenderEntries(from parts: [MarkdownPart]) -> [MarkdownRenderEntry] {
        var entries: [MarkdownRenderEntry] = []
        var taskCursor = 0
        var hiddenBelowLevel: Int?
        var index = 0

        while index < parts.count {
            let part = parts[index]
            let blockIndex = entries.count

            // Heading collapse tracking
            if case let .heading(level, _) = part.block, collapsibleHeadings {
                if let hiddenLevel = hiddenBelowLevel, level <= hiddenLevel {
                    hiddenBelowLevel = nil
                }
                let isHidden = hiddenBelowLevel != nil
                entries.append(MarkdownRenderEntry(
                    id: part.id,
                    blockIndex: blockIndex,
                    block: part.block,
                    callout: nil,
                    taskIndex: nil,
                    hidden: isHidden
                ))
                if !isHidden, level <= 3, collapsedHeadings.contains(part.id) {
                    hiddenBelowLevel = level
                }
                index += 1
                continue
            }

            // Group consecutive .quote blocks starting with [!NOTE|TIP|IMPORTANT|WARNING|CAUTION] into a Callout
            if case let .quote(firstLine) = part.block,
               let calloutHeader = parseCalloutMarker(firstLine)
            {
                var bodyLines: [String] = []
                if !calloutHeader.trailing.isEmpty {
                    bodyLines.append(calloutHeader.trailing)
                }
                var lookahead = index + 1
                while lookahead < parts.count, case let .quote(nextLine) = parts[lookahead].block,
                      parseCalloutMarker(nextLine) == nil
                {
                    bodyLines.append(nextLine)
                    lookahead += 1
                }
                entries.append(MarkdownRenderEntry(
                    id: part.id,
                    blockIndex: blockIndex,
                    block: part.block,
                    callout: MarkdownCalloutContent(kind: calloutHeader.kind, body: bodyLines.joined(separator: "\n")),
                    taskIndex: nil,
                    hidden: hiddenBelowLevel != nil
                ))
                index = lookahead
                continue
            }

            // Checklist task index tracking (matches NoteMarkdownCodec.toggleMarkdownTask)
            var assignedTaskIndex: Int?
            if case let .bullet(_, text) = part.block {
                let marker = text.prefix(4).lowercased()
                if marker == "[ ] " || marker == "[x] " {
                    assignedTaskIndex = taskCursor
                    taskCursor += 1
                }
            }

            entries.append(MarkdownRenderEntry(
                id: part.id,
                blockIndex: blockIndex,
                block: part.block,
                callout: nil,
                taskIndex: assignedTaskIndex,
                hidden: hiddenBelowLevel != nil
            ))
            index += 1
        }
        return entries
    }

    private func parseCalloutMarker(_ line: String) -> (kind: NoteCalloutKind, trailing: String)? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("[!"), let close = trimmed.firstIndex(of: "]") else { return nil }
        let raw = String(trimmed[trimmed.index(trimmed.startIndex, offsetBy: 2) ..< close]).uppercased()
        guard let kind = NoteCalloutKind(rawValue: raw) else { return nil }
        let trailing = String(trimmed[trimmed.index(after: close)...]).trimmingCharacters(in: .whitespaces)
        return (kind, trailing)
    }
}

private struct MarkdownCalloutContent: Equatable {
    let kind: NoteCalloutKind
    let body: String
}

private struct MarkdownRenderEntry: Identifiable {
    let id: UUID
    let blockIndex: Int
    let block: MarkdownBlock
    let callout: MarkdownCalloutContent?
    let taskIndex: Int?
    let hidden: Bool
}

private struct MarkdownPartView: View {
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
    @ScaledMetric(relativeTo: .body) private var tableFontSize: CGFloat = 17
    private let cellInset: CGFloat = 6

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
            .padding(.leading, CGFloat(min(max(level, 0), 3)) * 14)
            .fixedSize(horizontal: false, vertical: true)
        case let .quote(text):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(mobileTheme.action.opacity(0.45))
                    .frame(width: 3)
                inline(text)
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
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Spacer()
                    Button("复制代码") { UIPasteboard.general.string = text }
                }
                ScrollView(.horizontal) {
                    Text(expanded ? text : codePreview(text))
                        .font(.system(.footnote, design: .monospaced))
                        .chatTextSelection(textSelectable)
                        .padding(12)
                }
                .background(Color.secondary.opacity(0.09), in: .rect(cornerRadius: 10))
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("markdown-code")
                if codePreview(text) != text {
                    Button(expanded ? "收起" : "查看更多") { expanded.toggle() }.frame(minHeight: 44)
                }
            }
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
            Divider().padding(.vertical, 4)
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
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(callout.kind.backgroundColor(dark: dark), in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
    }

    private func resolvedInlineAttachment(from text: String) -> (attachment: NoteAttachment?, label: String, id: String)? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("["), trimmed.hasSuffix(")"),
              let split = trimmed.range(of: "](")
        else { return nil }
        let label = String(trimmed[trimmed.index(after: trimmed.startIndex) ..< split.lowerBound])
        let href = String(trimmed[split.upperBound ..< trimmed.index(before: trimmed.endIndex)])
        guard NoteMarkdownCodec.isNoteAttachmentURI(href),
              let attachmentID = NoteMarkdownCodec.noteAttachmentID(from: href)
        else { return nil }
        let match = noteAttachments.first(where: { $0.id == attachmentID })
        return (match, label, attachmentID)
    }

    @ViewBuilder
    private func inlineAttachmentCapsule(_ item: (attachment: NoteAttachment?, label: String, id: String)) -> some View {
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

    private func table(_ rows: [MarkdownTableRow], alignments: [MarkdownTableAlignment]) -> some View {
        let visibleRows = rows.prefix(expanded ? rows.count : 40)
        let widths = tableColumnWidths(visibleRows)
        return VStack(alignment: .leading, spacing: 4) {
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(visibleRows.enumerated()), id: \.element.id) { rowIndex, row in
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(Array(row.cells.enumerated()), id: \.element.id) { columnIndex, cell in
                                let alignment = columnIndex < alignments.count ? alignments[columnIndex] : .leading
                                inline(cell.text, fontSize: tableFontSize)
                                    .font(.system(size: tableFontSize))
                                    .fontWeight(row.isHeader ? .semibold : .regular)
                                    .multilineTextAlignment(textAlignment(alignment))
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(width: widths[columnIndex] - 2 * cellInset, alignment: frameAlignment(alignment))
                                    .padding(.horizontal, cellInset)
                                    .padding(.vertical, 8)
                            }
                        }
                        .background(row.isHeader ? Color.secondary.opacity(0.12) : Color.secondary.opacity(0.06))
                        .clipShape(.rect(cornerRadius: 6))
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("markdown-table-row-\(rowIndex)")
                    }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { tableViewport = $0 }
            .accessibilityIdentifier("markdown-table")
            if rows.count > 40 {
                Button(expanded ? "收起" : "查看更多") { expanded.toggle() }.frame(minHeight: 44)
            }
        }
    }

    private func tableColumnWidths(_ rows: ArraySlice<MarkdownTableRow>) -> [CGFloat] {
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
        let fraction = extra > 0 ? min(1, max(0, (tableViewport - minTotal) / extra)) : 0
        return zip(minimum, preferred).map { $0 + floor(($1 - $0) * fraction) }
    }

    @ViewBuilder
    private func inline(_ text: String, fontSize: Double = 16) -> some View {
        if MathMarkdownSyntax.mayContainMath(text) {
            MathMarkdownView(markdown: text, streaming: streaming, fontSize: fontSize, enabled: mathEnabled)
        } else if text.contains("==") {
            Text(NoteMarkdownCodec.renderInlineAttributedString(
                text,
                dark: colorScheme == .dark,
                accentColor: mobileTheme.action,
                codeBackground: mobileTheme.grouped
            ))
        } else {
            StreamingMarkdownText(source: text, streaming: streaming)
        }
    }

    private func codePreview(_ source: String) -> String {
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

    private func headingStyle(_ level: Int) -> MobileTextStyle {
        switch level {
        case 1: .heading
        case 2: .heading2
        case 3: .sectionTitle
        default: .rowTitle
        }
    }

    private func frameAlignment(_ alignment: MarkdownTableAlignment) -> Alignment {
        switch alignment {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    private func textAlignment(_ alignment: MarkdownTableAlignment) -> TextAlignment {
        switch alignment {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }
}

private struct OptionalBlockTapModifier: ViewModifier {
    let index: Int
    let onBlockTap: ((Int) -> Void)?

    func body(content: Content) -> some View {
        if let onBlockTap {
            content
                .contentShape(Rectangle())
                .onTapGesture { onBlockTap(index) }
        } else {
            content
        }
    }
}

extension EnvironmentValues {
    @Entry var chatTextSelectionEnabled: Bool = true
}

extension View {
    @ViewBuilder
    func chatTextSelection(_ enabled: Bool) -> some View {
        if enabled {
            textSelection(.enabled)
        } else {
            textSelection(.disabled)
        }
    }
}
