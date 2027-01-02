import Foundation
import UIKit

enum ChatInlineSelectionCommandKind: Equatable {
    case selectParagraph
    case selectAll
    case clearSelection
}

struct ChatInlineSelectionCommand: Equatable {
    let id: Int
    let targetSegmentID: UUID?
    let kind: ChatInlineSelectionCommandKind
}

struct InlineMarkdownSelectionConfig {
    let activeSegmentID: UUID?
    let command: ChatInlineSelectionCommand?
    let onSelectionChanged: (UUID, String, Bool, Bool) -> Void
    let onCopySelection: (String) -> Void
    let onAskInSideChat: ((String) -> Void)?
    let onReply: (() -> Void)?
    let onShareSelection: (String) -> Void
    let onOpenMoreActions: () -> Void
    var onTapBubble: ((CGPoint) -> Void)?
}

enum MarkdownRenderSegment: Identifiable {
    case proseRun(id: UUID, entries: [MarkdownRenderEntry], topSpacing: CGFloat)
    case richBlock(entry: MarkdownRenderEntry, topSpacing: CGFloat)

    var id: UUID {
        switch self {
        case let .proseRun(id, _, _): id
        case let .richBlock(entry, _): entry.id
        }
    }

    static func isInlineProseEligible(
        _ entry: MarkdownRenderEntry,
        mathEnabled: Bool,
        collapsibleHeadings: Bool
    ) -> Bool {
        guard !entry.hidden, entry.callout == nil, entry.imageGroup == nil, entry.taskIndex == nil else {
            return false
        }
        if mathEnabled, MathMarkdownSyntax.candidateCount(entry.block) > 0 {
            return false
        }
        switch entry.block {
        case let .paragraph(text):
            return !isNoteAttachmentParagraph(text)
        case .heading:
            return !collapsibleHeadings
        case let .bullet(_, text):
            let marker = text.prefix(4).lowercased()
            return marker != "[ ] " && marker != "[x] "
        case .numbered, .quote:
            return true
        case .code, .chart, .math, .image, .table, .divider:
            return false
        }
    }

    static func build(
        from entries: [MarkdownRenderEntry],
        mathEnabled: Bool,
        collapsibleHeadings: Bool,
        spacingAt: (Int) -> CGFloat
    ) -> [MarkdownRenderSegment] {
        var segments: [MarkdownRenderSegment] = []
        var currentProse: [MarkdownRenderEntry] = []
        var currentProseTopSpacing: CGFloat = 0

        func flushProse() {
            guard let first = currentProse.first else { return }
            segments.append(.proseRun(id: first.id, entries: currentProse, topSpacing: currentProseTopSpacing))
            currentProse.removeAll()
        }

        for (index, entry) in entries.enumerated() where !entry.hidden {
            if isInlineProseEligible(entry, mathEnabled: mathEnabled, collapsibleHeadings: collapsibleHeadings) {
                if currentProse.isEmpty {
                    currentProseTopSpacing = spacingAt(index)
                }
                currentProse.append(entry)
            } else {
                flushProse()
                segments.append(.richBlock(entry: entry, topSpacing: spacingAt(index)))
            }
        }
        flushProse()
        return segments
    }

    private static func isNoteAttachmentParagraph(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("["), trimmed.hasSuffix(")"),
              let split = trimmed.range(of: "](")
        else { return false }
        let hrefEnd = trimmed.index(before: trimmed.endIndex)
        guard split.upperBound <= hrefEnd else { return false }
        let href = String(trimmed[split.upperBound ..< hrefEnd])
        return NoteMarkdownCodec.isNoteAttachmentURI(href)
    }
}

enum InlineSelectionRangeHelper {
    static func enclosingBlockRange(for range: NSRange, in blockRanges: [NSRange]) -> NSRange? {
        guard range.length > 0, !blockRanges.isEmpty else { return nil }
        let rangeEnd = range.location + range.length
        var unionRange: NSRange?
        for block in blockRanges {
            let blockEnd = block.location + block.length
            if range.location < blockEnd, rangeEnd > block.location {
                if let existing = unionRange {
                    let start = min(existing.location, block.location)
                    let end = max(existing.location + existing.length, blockEnd)
                    unionRange = NSRange(location: start, length: end - start)
                } else {
                    unionRange = block
                }
            }
        }
        return unionRange
    }

    static func canExpandToParagraph(selectedRange: NSRange, blockRanges: [NSRange]) -> Bool {
        guard let target = enclosingBlockRange(for: selectedRange, in: blockRanges) else { return false }
        return target.location < selectedRange.location
            || (target.location + target.length) > (selectedRange.location + selectedRange.length)
    }
}

struct InlineProseDocument {
    let attributed: NSAttributedString
    let blockRanges: [NSRange]
    let quoteRanges: [NSRange]
}

struct InlineProseTypography {
    let bodySize: CGFloat
    let heading1Size: CGFloat
    let heading2Size: CGFloat
    let heading3Size: CGFloat
    let heading4Size: CGFloat
    let foreground: UIColor
    let secondary: UIColor
    let linkColor: UIColor
    let codeBackground: UIColor

    func headingMetrics(for level: Int) -> (CGFloat, UIFont.Weight) {
        switch level {
        case 1: (heading1Size, .bold)
        case 2: (heading2Size, .bold)
        case 3: (heading3Size, .medium)
        default: (heading4Size, .medium)
        }
    }
}

enum InlineProseDocumentBuilder {
    private struct InlineSpanSpec {
        let source: String
        let fontSize: CGFloat
        let weight: UIFont.Weight
        let lineSpacing: CGFloat
        let spacingBefore: CGFloat
        let firstLineIndent: CGFloat
        let headIndent: CGFloat
        let prefix: String?
        let textColor: UIColor
    }

    static func build(entries: [MarkdownRenderEntry], typography: InlineProseTypography) -> InlineProseDocument {
        let result = NSMutableAttributedString()
        var blockRanges: [NSRange] = []
        var quoteRanges: [NSRange] = []

        for (index, entry) in entries.enumerated() {
            let spacingBefore = index == 0 ? 0 : internalTopSpacing(entries: entries, at: index)
            guard let spec = spanSpec(for: entry.block, spacingBefore: spacingBefore, isFirst: index == 0, typography: typography) else {
                continue
            }
            let built = renderInline(spec, typography: typography)
            guard built.length > 0 else { continue }
            if result.length > 0 {
                result.append(NSAttributedString(string: "\n"))
            }
            let start = result.length
            result.append(built)
            let range = NSRange(location: start, length: built.length)
            blockRanges.append(range)
            if case .quote = entry.block {
                quoteRanges.append(range)
            }
        }
        return InlineProseDocument(attributed: result, blockRanges: blockRanges, quoteRanges: quoteRanges)
    }

    private static func internalTopSpacing(entries: [MarkdownRenderEntry], at index: Int) -> CGFloat {
        let current = entries[index].block
        let previous = entries[index - 1].block
        if isListBlock(current), isListBlock(previous) {
            return 5
        }
        if case .quote = current, case .quote = previous {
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

    private static func spanSpec(
        for block: MarkdownBlock,
        spacingBefore: CGFloat,
        isFirst: Bool,
        typography: InlineProseTypography
    ) -> InlineSpanSpec? {
        switch block {
        case let .paragraph(text):
            return InlineSpanSpec(
                source: text, fontSize: typography.bodySize, weight: .regular, lineSpacing: 4,
                spacingBefore: spacingBefore, firstLineIndent: 0, headIndent: 0, prefix: nil,
                textColor: typography.foreground
            )
        case let .heading(level, text):
            let extraTop: CGFloat = isFirst ? 0 : (level <= 2 ? 8 : 3)
            let (size, weight) = typography.headingMetrics(for: level)
            return InlineSpanSpec(
                source: text, fontSize: size, weight: weight, lineSpacing: 3,
                spacingBefore: spacingBefore + extraTop, firstLineIndent: 0, headIndent: 0, prefix: nil,
                textColor: typography.foreground
            )
        case let .bullet(level, text):
            let leading = CGFloat(min(max(level, 0), 3)) * 14
            return InlineSpanSpec(
                source: text, fontSize: typography.bodySize, weight: .regular, lineSpacing: 4,
                spacingBefore: spacingBefore, firstLineIndent: leading, headIndent: leading + 14,
                prefix: "• ", textColor: typography.foreground
            )
        case let .numbered(number, level, text):
            let leading = CGFloat(min(max(level, 0), 3)) * 14
            let markerWidth = max(18, CGFloat(number.count + 2) * 8)
            return InlineSpanSpec(
                source: text, fontSize: typography.bodySize, weight: .regular, lineSpacing: 4,
                spacingBefore: spacingBefore, firstLineIndent: leading, headIndent: leading + markerWidth,
                prefix: "\(number). ", textColor: typography.foreground
            )
        case let .quote(text):
            return InlineSpanSpec(
                source: text, fontSize: typography.bodySize, weight: .regular, lineSpacing: 4,
                spacingBefore: spacingBefore, firstLineIndent: 13, headIndent: 13, prefix: nil,
                textColor: typography.secondary
            )
        default:
            return nil
        }
    }

    private static func renderInline(_ spec: InlineSpanSpec, typography: InlineProseTypography) -> NSAttributedString {
        let parsed = (try? AttributedString(markdown: spec.source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(spec.source)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = spec.lineSpacing
        paragraph.paragraphSpacingBefore = spec.spacingBefore
        paragraph.firstLineHeadIndent = spec.firstLineIndent
        paragraph.headIndent = spec.headIndent

        let result = NSMutableAttributedString()
        if let prefix = spec.prefix {
            result.append(NSAttributedString(string: prefix, attributes: [
                .font: UIFont.monospacedDigitSystemFont(ofSize: spec.fontSize, weight: .regular),
                .foregroundColor: typography.secondary,
                .paragraphStyle: paragraph
            ]))
        }

        for run in parsed.runs {
            let intent = run.inlinePresentationIntent ?? []
            let isCode = intent.contains(.code)
            let effectiveWeight: UIFont.Weight = intent.contains(.stronglyEmphasized) ? .semibold : spec.weight
            var font = isCode
                ? UIFont.monospacedSystemFont(ofSize: max(13, spec.fontSize - 1), weight: effectiveWeight)
                : UIFont.systemFont(ofSize: spec.fontSize, weight: effectiveWeight)
            if intent.contains(.emphasized),
               let descriptor = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic))
            {
                font = UIFont(descriptor: descriptor, size: spec.fontSize)
            }
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: run.link != nil ? typography.linkColor : spec.textColor,
                .paragraphStyle: paragraph
            ]
            if isCode {
                attributes[.backgroundColor] = typography.codeBackground
            }
            if let link = run.link {
                attributes[.link] = link
            }
            if intent.contains(.strikethrough) {
                attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            result.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
        }
        return result
    }
}
