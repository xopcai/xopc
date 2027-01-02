import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

@MainActor
struct ChatCapsuleLayoutTests {
    @Test func fitsNarrowWidthsWithLongTextAndAccessibilityFonts() {
        for width in [160.0, 240.0, 320.0] {
            for size in [DynamicTypeSize.large, .accessibility3, .accessibility5] {
                let controller = UIHostingController(rootView:
                    ChatResultCapsuleLabel(
                        title: String(repeating: "LongUnbrokenFilename", count: 12) + ".pdf",
                        systemImage: "doc",
                        status: String(repeating: "正在核对结果", count: 8)
                    ).environment(\.dynamicTypeSize, size))
                let fitted = controller.sizeThatFits(in: CGSize(width: width, height: 10000))
                #expect(fitted.width <= width + 1)
                #expect(fitted.height >= 44)
            }
        }
    }

    @Test func taskStripFitsNarrowWidthsAndResolvesSemanticTones() {
        let running = ChatTaskStripPresentation.resolve(status: nil, operation: "created")
        #expect(running.tone == .accent)
        let done = ChatTaskStripPresentation.resolve(status: "completed", operation: "updated")
        #expect(done.tone == .success)
        let review = ChatTaskStripPresentation.resolve(status: "waiting_user", operation: "updated")
        #expect(review.tone == .warning)
        let failed = ChatTaskStripPresentation.resolve(status: "failed", operation: "failed")
        #expect(failed.tone == .danger)

        for width in [160.0, 240.0, 320.0] {
            for size in [DynamicTypeSize.large, .accessibility3, .accessibility5] {
                let controller = UIHostingController(rootView:
                    ChatTaskStripLabel(
                        title: "端侧模型最新进展｜调研与对比笔记",
                        statusText: running.statusText,
                        statusIcon: running.statusIcon,
                        detailText: "深度调研",
                        tone: running.tone
                    ).environment(\.dynamicTypeSize, size))
                let fitted = controller.sizeThatFits(in: CGSize(width: width, height: 10000))
                #expect(fitted.width <= width + 1)
                #expect(fitted.height >= 44)
                #expect(fitted.height < 400)
            }
        }
    }

    @Test func userBubbleMeasuresMixedCjkLatinTextWithoutPrematureWrap() {
        let bodyFont = UIFont.systemFont(ofSize: MobileTextStyle.body.size)
        let quoteFont = UIFont.preferredFont(forTextStyle: .caption1)
        let sample = "从p0到p1分阶段推进"
        let renderedWidth = (sample as NSString).size(withAttributes: [.font: bodyFont]).width

        let bubbleWidth = ChatAppearance.measuredUserBubbleWidth(
            text: sample,
            replySummary: nil,
            maxBubbleWidth: 320,
            measureBodyLine: { line in
                (line as NSString).size(withAttributes: [.font: bodyFont]).width
            },
            measureQuoteLine: { line in
                (line as NSString).size(withAttributes: [.font: quoteFont]).width
            }
        )
        let innerTextWidth = bubbleWidth - ChatAppearance.bubbleHorizontalPadding * 2
        #expect(innerTextWidth >= renderedWidth + ChatAppearance.bubbleTextHorizontalSlack)
        #expect(bubbleWidth < 320)
    }

    @Test func userBubbleMeasuresWidestLineAndWidensStructuredMarkdown() {
        let measureBody: (String) -> CGFloat = { line in
            line.reduce(0) { $0 + ($1.isASCII ? 9.8 : 16.4) }
        }
        let measureQuote: (String) -> CGFloat = { line in
            line.reduce(0) { $0 + ($1.isASCII ? 7.6 : 12.6) }
        }

        let multilineWidth = ChatAppearance.measuredUserBubbleWidth(
            text: "短行\n从p0到p1分阶段推进\nok",
            replySummary: nil,
            maxBubbleWidth: 320,
            measureBodyLine: measureBody,
            measureQuoteLine: measureQuote
        )
        // 7 * 16.4 + 4 * 9.8 = 154.00000000000003 -> ceil + 36 = 191
        #expect(multilineWidth == 191)

        #expect(ChatAppearance.hasWideUserMarkdown("# 标题"))
        #expect(ChatAppearance.hasWideUserMarkdown("- 列表项"))
        #expect(ChatAppearance.hasWideUserMarkdown("1. 第一步"))
        #expect(ChatAppearance.hasWideUserMarkdown("> 引用"))
        #expect(ChatAppearance.hasWideUserMarkdown("```swift\nlet a = 1\n```"))
        #expect(ChatAppearance.hasWideUserMarkdown("| a | b |"))
        #expect(ChatAppearance.hasWideUserMarkdown("$$x^2$$"))
        #expect(!ChatAppearance.hasWideUserMarkdown("从p0到p1分阶段推进"))
        #expect(!ChatAppearance.hasWideUserMarkdown("p0 -> p1 用 $100"))

        let markdownWidth = ChatAppearance.measuredUserBubbleWidth(
            text: "- 列表项",
            replySummary: nil,
            maxBubbleWidth: 320,
            measureBodyLine: { _ in 48 },
            measureQuoteLine: measureQuote
        )
        #expect(markdownWidth == 320)

        let inlineCodeWidth = ChatAppearance.measuredUserBubbleWidth(
            text: "看下 `RouteDirector`",
            replySummary: nil,
            maxBubbleWidth: 320,
            measureBodyLine: { _ in 140 },
            measureQuoteLine: measureQuote
        )
        // 140 * 1.2 = 168 -> ceil(168) + 36 = 204
        #expect(inlineCodeWidth == 204)

        let quotedWidth = ChatAppearance.measuredUserBubbleWidth(
            text: "好",
            replySummary: "这份修正后的方案\n在降低公网压力方面更平衡",
            maxBubbleWidth: 320,
            measureBodyLine: measureBody,
            measureQuoteLine: measureQuote
        )
        #expect(quotedWidth > 220 && quotedWidth <= 320)
    }
}
