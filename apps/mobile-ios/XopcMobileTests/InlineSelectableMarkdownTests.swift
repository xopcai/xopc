import Foundation
import SwiftUI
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

    @Test("positions Telegram-style message popover within chat viewport, centering wide bubbles and anchoring tall ones to tap")
    func computesMessagePopoverPlacementCleanly() {
        let viewport = CGSize(width: 393, height: 852)
        let safeInsets = EdgeInsets(top: 59, leading: 0, bottom: 34, trailing: 0)
        let visibleBounds = CGRect(x: 0, y: 112, width: 393, height: 618) // below header (112), above composer (730)
        let menuSize = CGSize(width: 256, height: 260)

        // Mid-upper narrow assistant bubble places popover below aligned to leading edge.
        let upperBubble = CGRect(x: 16, y: 180, width: 220, height: 90)
        let below = MessageActionPopoverLayout.computePlacement(
            anchor: upperBubble, menuSize: menuSize, viewport: viewport, safeInsets: safeInsets,
            alignTrailing: false, visibleBounds: visibleBounds
        )
        #expect(below.origin.x == 16)
        #expect(below.origin.y == upperBubble.maxY + MessageActionPopoverLayout.verticalGap)
        #expect(below.anchor.y == 0.0)

        // Near-bottom user bubble flips popover above composer and aligns to trailing edge.
        let lowerUserBubble = CGRect(x: 150, y: 650, width: 227, height: 64)
        let above = MessageActionPopoverLayout.computePlacement(
            anchor: lowerUserBubble, menuSize: menuSize, viewport: viewport, safeInsets: safeInsets,
            alignTrailing: true, visibleBounds: visibleBounds
        )
        #expect(above.origin.x == lowerUserBubble.maxX - menuSize.width)
        #expect(above.origin.y == lowerUserBubble.minY - MessageActionPopoverLayout.verticalGap - menuSize.height)
        #expect(above.anchor.y == 1.0)

        // Tall full-screen wide assistant bubble centers horizontally on bubble and anchors to tap without colliding with header or composer.
        let tallBubble = CGRect(x: 16, y: -120, width: 330, height: 1020)
        let tapUpper = MessageActionPopoverLayout.computePlacement(
            anchor: tallBubble, menuSize: CGSize(width: 256, height: 330), viewport: viewport, safeInsets: safeInsets,
            alignTrailing: false, tapPoint: CGPoint(x: 140, y: 260), visibleBounds: visibleBounds
        )
        #expect(tapUpper.origin.x == tallBubble.midX - 128)
        #expect(tapUpper.origin.y == 260 + MessageActionPopoverLayout.verticalGap)
        #expect(tapUpper.origin.y + 330 <= visibleBounds.maxY - MessageActionPopoverLayout.bottomMargin)

        let tapLower = MessageActionPopoverLayout.computePlacement(
            anchor: tallBubble, menuSize: CGSize(width: 256, height: 330), viewport: viewport, safeInsets: safeInsets,
            alignTrailing: false, tapPoint: CGPoint(x: 210, y: 640), visibleBounds: visibleBounds
        )
        #expect(tapLower.origin.x == tallBubble.midX - 128)
        #expect(tapLower.origin.y >= visibleBounds.minY + MessageActionPopoverLayout.topMargin)
        #expect(tapLower.origin.y + 330 <= visibleBounds.maxY - MessageActionPopoverLayout.bottomMargin)
        #expect(tapLower.origin.y == 640 - MessageActionPopoverLayout.verticalGap - 330)
        #expect(tapLower.anchor.y == 1.0)
    }

    @Test("message bubbles use Telegram-style popover on tap/long-press without a permanent assistant footer bar")
    func guardsUnifiedMessageActionPopoverArchitecture() throws {
        let assistantDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("XopcMobile/Features/Assistant", isDirectory: true)
        let bubble = try String(contentsOf: assistantDir.appendingPathComponent("MessageBubble.swift"), encoding: .utf8)
        let inlineText = try String(contentsOf: assistantDir.appendingPathComponent("InlineSelectableMarkdownView.swift"), encoding: .utf8)
        let sidebarOverlay = try String(
            contentsOf: assistantDir.deletingLastPathComponent().deletingLastPathComponent()
                .appendingPathComponent("App/ChatSidebarOverlay.swift"),
            encoding: .utf8
        )
        #expect(!bubble.contains("assistantFooterBar"))
        #expect(!bubble.contains("chat-assistant-footer-"))
        #expect(bubble.contains("MessageActionPopoverPresenter("))
        #expect(bubble.contains("MessageSpeakingPill("))
        #expect(bubble.contains("MessageBubbleTapAndPressModifier("))
        #expect(bubble.contains("BubbleFrameBox"))
        #expect(inlineText.contains("shouldRequireFailureOf"))
        #expect(inlineText.contains("wasScrollDeceleratingAtTouchDown"))
        #expect(sidebarOverlay.contains("textView.isEditable || textView.selectedRange.length > 0"))
    }
}
