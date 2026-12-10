import XCTest
@testable import XopcMobile

final class SideChatModelsTests: XCTestCase {
    private func makeView(
        id: String = "sc-1",
        status: String = "idle",
        preview: String? = nil,
        lastActiveAt: String = "2026-12-10T10:00:00.000Z",
        expiresAt: String? = "2026-12-10T16:00:00.000Z",
        runId: String? = nil,
        selections: [SideChatSelection] = []
    ) -> SideChatView {
        SideChatView(
            id: id,
            parentConversationId: "parent-1",
            parentTitle: "Main",
            preview: preview,
            clientInstanceId: "mobile-ios-1",
            status: status,
            createdAt: lastActiveAt,
            lastActiveAt: lastActiveAt,
            lastSeenAt: lastActiveAt,
            expiresAt: expiresAt,
            serverNow: nil,
            runId: runId,
            clarification: nil,
            messageCount: 0,
            context: SideChatContextSnapshot(
                parentConversationId: "parent-1",
                parentTranscriptId: "t-1",
                parentMessageCount: 3,
                createdAt: lastActiveAt,
                selections: selections,
                contentHash: "hash"
            ),
            config: SideChatConfig(agentId: "main", modelRef: "openai/gpt-5", thinkingLevel: "high", serviceTier: nil)
        )
    }

    func testPillTitleUsesPreviewSelectionOrOrdinal() {
        let chinese = Locale(identifier: "zh-Hans")
        let english = Locale(identifier: "en")
        XCTAssertEqual(
            SideChatPresentation.pillTitle(for: makeView(preview: "对比 WebVoyager 和 Mind2Web"), locale: chinese, maxChars: 10),
            "对比 WebVoy…"
        )
        XCTAssertEqual(SideChatPresentation.pillTitle(for: makeView(), locale: chinese, emptyOrdinal: 1), "侧边对话")
        XCTAssertEqual(SideChatPresentation.pillTitle(for: makeView(), locale: chinese, emptyOrdinal: 2), "侧边对话 2")
        XCTAssertEqual(SideChatPresentation.pillTitle(for: makeView(), locale: english, emptyOrdinal: 2), "Side chat 2")
    }

    func testCollarSortingPrioritizesAttentionThenRunningThenUnread() {
        let idle = makeView(id: "idle", lastActiveAt: "2026-12-10T12:00:00.000Z")
        let unread = makeView(id: "unread", lastActiveAt: "2026-12-10T09:00:00.000Z")
        let running = makeView(id: "running", status: "running", lastActiveAt: "2026-12-10T08:00:00.000Z", runId: "r-1")
        let waiting = makeView(id: "waiting", status: "waiting-approval", lastActiveAt: "2026-12-10T07:00:00.000Z")

        let sorted = SideChatPresentation.sortedForCollar([idle, unread, running, waiting], unreadIDs: ["unread"])
        XCTAssertEqual(sorted.map(\.id), ["waiting", "running", "unread", "idle"])
    }

    func testFormatQuoteForMainChat() {
        XCTAssertEqual(SideChatPresentation.formatQuoteForMainChat("a\nb", existingDraft: ""), "> a\n> b\n\n")
        XCTAssertEqual(SideChatPresentation.formatQuoteForMainChat("ans", existingDraft: "hi"), "hi\n\n> ans\n\n")
    }
}
