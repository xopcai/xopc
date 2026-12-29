import Foundation
import Testing
@testable import XopcMobile

@Suite("Inline Selectable Markdown")
struct InlineSelectableMarkdownTests {
    private func makeEntries(from blocks: [MarkdownBlock]) -> [MarkdownRenderEntry] {
        blocks.enumerated().map { index, block in
            MarkdownRenderEntry(
                id: UUID(),
                blockIndex: index,
                block: block,
                callout: nil,
                imageGroup: nil,
                taskIndex: nil,
                hidden: false
            )
        }
    }

    @Test("groups consecutive prose blocks into one selectable run while preserving rich blocks")
    func groupsProseAndSplitsAroundRichBlocks() {
        let blocks: [MarkdownBlock] = [
            .heading(level: 2, text: "Summary"),
            .paragraph("First paragraph with **bold** text."),
            .bullet(level: 0, text: "Bullet item"),
            .numbered(number: "1", level: 0, text: "Numbered item"),
            .quote("A quoted thought"),
            .code("let x = 1"),
            .paragraph("Closing paragraph.")
        ]
        let entries = makeEntries(from: blocks)
        let segments = MarkdownRenderSegment.build(
            from: entries,
            mathEnabled: true,
            collapsibleHeadings: false,
            spacingAt: { $0 == 0 ? 0 : 12 }
        )

        #expect(segments.count == 3)
        if case let .proseRun(_, proseEntries, topSpacing) = segments[0] {
            #expect(proseEntries.count == 5)
            #expect(topSpacing == 0)
        } else {
            Issue.record("Expected first segment to be proseRun")
        }
        if case let .richBlock(entry, topSpacing) = segments[1] {
            #expect(entry.block == .code("let x = 1"))
            #expect(topSpacing == 12)
        } else {
            Issue.record("Expected second segment to be richBlock")
        }
        if case let .proseRun(_, proseEntries, topSpacing) = segments[2] {
            #expect(proseEntries.count == 1)
            #expect(topSpacing == 12)
        } else {
            Issue.record("Expected third segment to be proseRun")
        }
    }

    @Test("keeps checklist items, math paragraphs, and tables as rich blocks")
    func keepsInteractiveAndMathBlocksSeparate() {
        let blocks: [MarkdownBlock] = [
            .paragraph("Regular line"),
            .bullet(level: 0, text: "[ ] Checklist item"),
            .paragraph("Formula $E = mc^2$ inline"),
            .table(rows: [MarkdownTableRow(cells: ["A", "B"], isHeader: true)], alignments: [.leading, .leading]),
            .paragraph("After table")
        ]
        let entries = makeEntries(from: blocks)
        let segments = MarkdownRenderSegment.build(
            from: entries,
            mathEnabled: true,
            collapsibleHeadings: false,
            spacingAt: { $0 == 0 ? 0 : 12 }
        )

        #expect(segments.count == 5)
        if case .proseRun = segments[0] {} else {
            Issue.record("Expected segment 0 to be proseRun")
        }
        if case .richBlock = segments[1] {} else {
            Issue.record("Expected segment 1 (checklist) to be richBlock")
        }
        if case .richBlock = segments[2] {} else {
            Issue.record("Expected segment 2 (inline math) to be richBlock")
        }
        if case .richBlock = segments[3] {} else {
            Issue.record("Expected segment 3 (table) to be richBlock")
        }
        if case .proseRun = segments[4] {} else {
            Issue.record("Expected segment 4 to be proseRun")
        }
    }

    @Test("expands partial word selection to enclosing paragraph range")
    func expandsSelectionToEnclosingBlock() {
        let blockRanges = [
            NSRange(location: 0, length: 20),
            NSRange(location: 21, length: 30),
            NSRange(location: 52, length: 15)
        ]
        let wordInSecond = NSRange(location: 25, length: 6)
        #expect(InlineSelectionRangeHelper.canExpandToParagraph(selectedRange: wordInSecond, blockRanges: blockRanges))
        #expect(InlineSelectionRangeHelper.enclosingBlockRange(for: wordInSecond, in: blockRanges) == blockRanges[1])

        // Already full second block cannot expand further within the same paragraph.
        #expect(!InlineSelectionRangeHelper.canExpandToParagraph(selectedRange: blockRanges[1], blockRanges: blockRanges))

        // Cross-block partial selection expands to cover both intersecting blocks.
        let crossPartial = NSRange(location: 15, length: 12)
        #expect(InlineSelectionRangeHelper.canExpandToParagraph(selectedRange: crossPartial, blockRanges: blockRanges))
        #expect(InlineSelectionRangeHelper.enclosingBlockRange(for: crossPartial, in: blockRanges) == NSRange(location: 0, length: 51))
    }
}
