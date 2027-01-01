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
    var onSeekRecordingClip: ((Int, TimeInterval) -> Void)?
    var inlineSelection: InlineMarkdownSelectionConfig?

    private static let syncParseLimitUTF16 = 16384

    @Environment(\.chatTextSelectionEnabled) private var textSelectable
    @Environment(\.openURL) private var parentOpenURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var projectedParts: [MarkdownPart] = []
    @State private var projectedMarkdown: String?
    @State private var pendingMarkdown: String?
    @State private var parseTask: Task<Void, Never>?
    @State private var pendingExternalURL: URL?
    @State private var collapsedHeadings: Set<UUID> = []

    var body: some View {
        let allParts: [MarkdownPart] = if let markdown {
            if !projectedParts.isEmpty {
                projectedParts
            } else if !parts.isEmpty {
                parts
            } else if markdown.utf16.count <= Self.syncParseLimitUTF16 {
                MarkdownPart.project(MarkdownBlock.parse(markdown), previous: [])
            } else {
                []
            }
        } else {
            parts
        }
        let displayedParts = allParts.enumerated().filter { index, part in
            index + 1 >= allParts.count || !MarkdownBlock.redundantImageLink(part.block, followedBy: allParts[index + 1].block)
        }.map(\.element)
        let entries = buildRenderEntries(from: displayedParts)
        let mathEnabled = displayedParts.reduce(0) { $0 + MathMarkdownSyntax.candidateCount($1.block) } <= 256

        let useInlineProseSelection = inlineSelection != nil && !streaming && !collapsibleHeadings && onBlockTap == nil
        let segments = useInlineProseSelection
            ? MarkdownRenderSegment.build(
                from: entries,
                mathEnabled: mathEnabled,
                collapsibleHeadings: collapsibleHeadings,
                spacingAt: { blockTopSpacing(at: $0, in: entries) }
            )
            : []

        VStack(alignment: .leading, spacing: 0) {
            if useInlineProseSelection, let selectionConfig = inlineSelection {
                inlineSegmentedBody(segments: segments, mathEnabled: mathEnabled, selectionConfig: selectionConfig)
            } else {
                standardEntriesBody(entries: entries, allParts: allParts, mathEnabled: mathEnabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .chatTextSelection(textSelectable)
        .environment(\.openURL, OpenURLAction { url in
            if handleMarkdownURLResult(url) {
                return .handled
            }
            return .discarded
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
        .onChange(of: markdown, initial: true) { _, next in
            updateProjection(for: next)
        }
        .onDisappear {
            parseTask?.cancel()
            parseTask = nil
        }
    }

    private func handleMarkdownURL(_ url: URL) {
        _ = handleMarkdownURLResult(url)
    }

    private func handleMarkdownURLResult(_ url: URL) -> Bool {
        if let clipRef = NotePresentation.parseRecordingClipURL(url) {
            onSeekRecordingClip?(clipRef.clipIndex, clipRef.seconds)
            return true
        }
        if ChatMessageLink.resolve(url.absoluteString) != nil {
            parentOpenURL(url)
            return true
        }
        guard ChatMessageLink.externalURL(url) else { return false }
        pendingExternalURL = url
        return true
    }

    private func updateProjection(for target: String?) {
        guard let target else {
            parseTask?.cancel()
            parseTask = nil
            pendingMarkdown = nil
            projectedMarkdown = nil
            projectedParts = []
            return
        }
        guard target != projectedMarkdown || projectedParts.isEmpty else { return }
        if target.utf16.count <= Self.syncParseLimitUTF16 {
            parseTask?.cancel()
            parseTask = nil
            pendingMarkdown = nil
            let blocks = parts.isEmpty ? MarkdownBlock.parse(target) : parts.map(\.block)
            projectedParts = MarkdownPart.project(blocks, previous: projectedParts)
            projectedMarkdown = target
            return
        }
        pendingMarkdown = target
        guard parseTask == nil else { return }
        parseTask = Task { @MainActor in
            defer { parseTask = nil }
            while !Task.isCancelled, let source = pendingMarkdown {
                pendingMarkdown = nil
                let previous = projectedParts
                let supplied = parts
                let projection = await Task.detached(priority: .userInitiated) {
                    MarkdownPart.project(supplied.isEmpty ? MarkdownBlock.parse(source) : supplied.map(\.block), previous: previous)
                }.value
                guard !Task.isCancelled else { return }
                projectedParts = projection
                projectedMarkdown = source
            }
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
                let entry = headingEntry(part, blockIndex: blockIndex, hidden: hiddenBelowLevel != nil)
                entries.append(entry)
                if !entry.hidden, level <= 3, collapsedHeadings.contains(part.id) {
                    hiddenBelowLevel = level
                }
                index += 1
                continue
            }

            if let grouped = groupedQuoteOrCallout(in: parts, at: index, blockIndex: blockIndex, hidden: hiddenBelowLevel != nil) {
                entries.append(grouped.entry)
                index = grouped.nextIndex
                continue
            }

            if let groupedImages = groupedImageStack(in: parts, at: index, blockIndex: blockIndex, hidden: hiddenBelowLevel != nil) {
                entries.append(groupedImages.entry)
                index = groupedImages.nextIndex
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
                imageGroup: nil,
                taskIndex: assignedTaskIndex,
                hidden: hiddenBelowLevel != nil
            ))
            index += 1
        }
        return entries
    }

    private func blockTopSpacing(at index: Int, in entries: [MarkdownRenderEntry]) -> CGFloat {
        guard let previous = entries[..<index].last(where: { !$0.hidden }) else { return 0 }
        if Self.isListBlock(entries[index].block), Self.isListBlock(previous.block) {
            return 5
        }
        if case .quote = entries[index].block, case .quote = previous.block,
           entries[index].callout == nil, previous.callout == nil
        {
            return 4
        }
        return 12
    }

    private static func isListBlock(_ block: MarkdownBlock) -> Bool {
        switch block {
        case .bullet, .numbered: true
        default: false
        }
    }

    private func headingEntry(_ part: MarkdownPart, blockIndex: Int, hidden: Bool) -> MarkdownRenderEntry {
        MarkdownRenderEntry(id: part.id, blockIndex: blockIndex, block: part.block, callout: nil, imageGroup: nil, taskIndex: nil, hidden: hidden)
    }
}

private extension MarkdownBodyView {
    func inlineSegmentedBody(
        segments: [MarkdownRenderSegment],
        mathEnabled: Bool,
        selectionConfig: InlineMarkdownSelectionConfig
    ) -> some View {
        ForEach(segments) { segment in
            switch segment {
            case let .proseRun(segmentID, proseEntries, topSpacing):
                InlineSelectableMarkdownTextView(
                    segmentID: segmentID,
                    entries: proseEntries,
                    config: selectionConfig,
                    onOpenLink: handleMarkdownURL
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, topSpacing)
                .id(segmentID)
            case let .richBlock(entry, topSpacing):
                MarkdownPartView(
                    entry: entry,
                    configuration: configuration,
                    conversationID: conversationID,
                    noteID: noteID,
                    noteAttachments: noteAttachments,
                    streaming: false,
                    mathEnabled: mathEnabled,
                    collapsibleHeadings: false,
                    isCollapsed: false,
                    onToggleCollapse: {},
                    onToggleTask: onToggleTask,
                    onBlockTap: nil,
                    onOpenAttachment: onOpenAttachment,
                    onSeekRecordingClip: onSeekRecordingClip
                )
                .background(highlightedPart == entry.id ? Color.accentColor.opacity(0.12) : Color.clear,
                            in: .rect(cornerRadius: 6))
                .padding(.top, topSpacing)
                .id(entry.id)
            }
        }
    }

    func standardEntriesBody(
        entries: [MarkdownRenderEntry],
        allParts: [MarkdownPart],
        mathEnabled: Bool
    ) -> some View {
        ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
            if !entry.hidden {
                MarkdownPartView(
                    entry: entry,
                    configuration: configuration,
                    conversationID: conversationID,
                    noteID: noteID,
                    noteAttachments: noteAttachments,
                    streaming: streaming && entry.id == allParts.last?.id,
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
                    onOpenAttachment: onOpenAttachment,
                    onSeekRecordingClip: onSeekRecordingClip
                )
                .background(highlightedPart == entry.id ? Color.accentColor.opacity(0.12) : Color.clear,
                            in: .rect(cornerRadius: 6))
                .padding(.top, blockTopSpacing(at: index, in: entries))
                .id(entry.id)
            }
        }
    }

    func groupedImageStack(
        in parts: [MarkdownPart],
        at index: Int,
        blockIndex: Int,
        hidden: Bool
    ) -> (entry: MarkdownRenderEntry, nextIndex: Int)? {
        guard onBlockTap == nil, case let .image(firstAlt, firstSource) = parts[index].block else { return nil }
        var collected: [ChatImageGalleryItem] = [
            ChatImageGalleryItem(
                title: firstAlt.hasSuffix("|thumb") ? String(firstAlt.dropLast(6)) : firstAlt,
                source: firstSource
            )
        ]
        var nextIndex = index + 1
        while nextIndex < parts.count, case let .image(alt, source) = parts[nextIndex].block {
            collected.append(
                ChatImageGalleryItem(
                    title: alt.hasSuffix("|thumb") ? String(alt.dropLast(6)) : alt,
                    source: source
                )
            )
            nextIndex += 1
        }
        guard collected.count > 1 else { return nil }
        return (
            MarkdownRenderEntry(
                id: parts[index].id,
                blockIndex: blockIndex,
                block: parts[index].block,
                callout: nil,
                imageGroup: collected,
                taskIndex: nil,
                hidden: hidden
            ),
            nextIndex
        )
    }

    func groupedQuoteOrCallout(
        in parts: [MarkdownPart],
        at index: Int,
        blockIndex: Int,
        hidden: Bool
    ) -> (entry: MarkdownRenderEntry, nextIndex: Int)? {
        let part = parts[index]
        if let callout = groupedCallout(in: parts, at: index) {
            return (
                MarkdownRenderEntry(id: part.id, blockIndex: blockIndex, block: part.block, callout: callout.content, imageGroup: nil, taskIndex: nil, hidden: hidden),
                callout.nextIndex
            )
        }
        if onBlockTap == nil, let quote = groupedQuote(in: parts, at: index) {
            return (
                MarkdownRenderEntry(id: part.id, blockIndex: blockIndex, block: .quote(quote.text), callout: nil, imageGroup: nil, taskIndex: nil, hidden: hidden),
                quote.nextIndex
            )
        }
        return nil
    }

    func groupedCallout(in parts: [MarkdownPart], at index: Int) -> (content: MarkdownCalloutContent, nextIndex: Int)? {
        guard case let .quote(firstLine) = parts[index].block,
              let header = parseCalloutMarker(firstLine)
        else { return nil }

        var bodyLines = header.trailing.isEmpty ? [] : [header.trailing]
        var nextIndex = index + 1
        while nextIndex < parts.count, case let .quote(nextLine) = parts[nextIndex].block,
              parseCalloutMarker(nextLine) == nil
        {
            bodyLines.append(nextLine)
            nextIndex += 1
        }
        return (MarkdownCalloutContent(kind: header.kind, body: bodyLines.joined(separator: "\n")), nextIndex)
    }

    func groupedQuote(in parts: [MarkdownPart], at index: Int) -> (text: String, nextIndex: Int)? {
        guard case let .quote(firstLine) = parts[index].block,
              parseCalloutMarker(firstLine) == nil
        else { return nil }
        var lines = [firstLine]
        var nextIndex = index + 1
        while nextIndex < parts.count, case let .quote(nextLine) = parts[nextIndex].block,
              parseCalloutMarker(nextLine) == nil
        {
            lines.append(nextLine)
            nextIndex += 1
        }
        return (lines.joined(separator: "\n"), nextIndex)
    }

    func parseCalloutMarker(_ line: String) -> (kind: NoteCalloutKind, trailing: String)? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("[!"), let close = trimmed.firstIndex(of: "]"),
              let start = trimmed.index(trimmed.startIndex, offsetBy: 2, limitedBy: close)
        else { return nil }
        let raw = String(trimmed[start ..< close]).uppercased()
        guard let kind = NoteCalloutKind(rawValue: raw) else { return nil }
        let trailing = String(trimmed[trimmed.index(after: close)...]).trimmingCharacters(in: .whitespaces)
        return (kind, trailing)
    }
}

struct MarkdownCalloutContent: Equatable {
    let kind: NoteCalloutKind
    let body: String
}

struct MarkdownRenderEntry: Identifiable {
    let id: UUID
    let blockIndex: Int
    let block: MarkdownBlock
    let callout: MarkdownCalloutContent?
    let imageGroup: [ChatImageGalleryItem]?
    let taskIndex: Int?
    let hidden: Bool
}

struct OptionalBlockTapModifier: ViewModifier {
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
