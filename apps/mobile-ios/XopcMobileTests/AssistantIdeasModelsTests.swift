import Foundation
import Testing
@testable import XopcMobile

struct AssistantIdeasModelsTests {
    @Test func floorsIncludeOnboardingOnlyInColdStart() {
        let coldFloors = AssistantIdeasCatalog.floors(isZh: true, isColdStart: true)
        #expect(coldFloors.first?.id == "onboarding")
        #expect(coldFloors.map(\.id) == ["onboarding", "delegate", "follow", "schedule", "daily", "setup"])

        let warmFloors = AssistantIdeasCatalog.floors(isZh: true, isColdStart: false)
        #expect(warmFloors.map(\.id) == ["delegate", "follow", "schedule", "daily", "setup"])

        let enFloors = AssistantIdeasCatalog.floors(isZh: false, isColdStart: false)
        #expect(enFloors.map(\.id) == ["delegate", "follow", "schedule", "daily", "setup"])
        #expect(enFloors.allSatisfy { !$0.items.isEmpty })

        let allColdIDs = coldFloors.flatMap(\.items).map(\.id)
        #expect(Set(allColdIDs).count == allColdIDs.count)
    }

    @Test func initialSlotIndexAlignsWithFirstEmptySlotAndCaret() throws {
        let briefPrompt = "帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。"
        #expect(AssistantIdeasCatalog.initialSlotIndex(for: briefPrompt) == 1)
        let expectedEmpty = try #require(briefPrompt.range(of: "「」")?.lowerBound)
        #expect(AssistantIdeasCatalog.caretOffset(for: briefPrompt) == briefPrompt.index(after: expectedEmpty).utf16Offset(in: briefPrompt))

        let allDefaultPrompt = "帮我设一个自动化：每天「早上 8:30」，整理「AI 动态」。"
        #expect(AssistantIdeasCatalog.initialSlotIndex(for: allDefaultPrompt) == 0)
    }

    @Test func quickCollarItemsAdaptToColdStart() {
        let cold = AssistantIdeasCatalog.quickCollarItems(isZh: true, isColdStart: true)
        #expect(cold.map(\.id) == ["ada-idea-profile", "ada-idea-brief", "ada-idea-follow", "ada-idea-research"])

        let warm = AssistantIdeasCatalog.quickCollarItems(isZh: false, isColdStart: false)
        #expect(warm.map(\.id) == ["ada-idea-research", "ada-idea-follow", "ada-idea-brief", "ada-idea-today"])
    }

    @Test func caretOffsetTargetsEmptyChineseAndEnglishSlots() throws {
        let zhPrompt = "帮我持续跟进「」，重点留意「」，有进展提醒我。"
        let zhCaret = AssistantIdeasCatalog.caretOffset(for: zhPrompt)
        let expectedZh = try #require(zhPrompt.range(of: "「」")?.lowerBound)
        #expect(zhCaret == zhPrompt.index(after: expectedZh).utf16Offset(in: zhPrompt))

        let enPrompt = "Keep following up on \"\", watching for \"\"."
        let enCaret = AssistantIdeasCatalog.caretOffset(for: enPrompt)
        let expectedEn = try #require(enPrompt.range(of: "\"\"")?.lowerBound)
        #expect(enCaret == enPrompt.index(after: expectedEn).utf16Offset(in: enPrompt))
    }

    @Test func replaceSlotAdvancesAcrossMultipleSlotsAndCompletes() {
        let prompt = "帮我持续跟进「」，重点留意「」，有进展提醒我。"
        let first = AssistantIdeasCatalog.replaceSlot(in: prompt, slotIndex: 0, value: "发版验收", totalSlots: 2)
        #expect(first.text == "帮我持续跟进「发版验收」，重点留意「」，有进展提醒我。")
        #expect(first.nextSlotIndex == 1)

        let second = AssistantIdeasCatalog.replaceSlot(in: first.text, slotIndex: 1, value: "阻塞风险", totalSlots: 2)
        #expect(second.text == "帮我持续跟进「发版验收」，重点留意「阻塞风险」，有进展提醒我。")
        #expect(second.nextSlotIndex == nil)
        #expect(second.caretOffset == second.text.utf16.count)
    }

    @Test func parsePromptSegmentsHighlightsSlotsAndEmptyPlaceholders() {
        let segments = AssistantIdeasCatalog.parsePromptSegments("深度调研「」并对比「已填」", emptyPlaceholder: "待填入")
        #expect(segments == [
            .init(text: "深度调研", isSlot: false),
            .init(text: "「待填入」", isSlot: true),
            .init(text: "并对比", isSlot: false),
            .init(text: "「已填」", isSlot: true)
        ])
    }
}
