import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct AssistantOptionsCompatibilityTests {
    @Test func conversationRowShowsSecondaryNameOnlyForNonDefaultAgents() {
        let locale = Locale(identifier: "zh-Hans")
        let defaultAgent = AgentSummary(id: "main", name: "Main", description: nil, language: nil, avatar: nil, isDefault: true)
        let expertAgent = AgentSummary(id: "architect", name: "架构专家", description: nil, language: nil, avatar: nil, isDefault: false)

        #expect(ConversationRowPresentation.secondaryAgentName(
            agentID: "main", defaultAgentID: "main", agent: defaultAgent, locale: locale
        ) == nil)
        #expect(ConversationRowPresentation.secondaryAgentName(
            agentID: "architect", defaultAgentID: "architect", agent: expertAgent, locale: locale
        ) == nil)
        #expect(ConversationRowPresentation.secondaryAgentName(
            agentID: "architect", defaultAgentID: "main", agent: expertAgent, locale: locale
        ) == "架构专家")
        #expect(ConversationRowPresentation.secondaryAgentName(
            agentID: "", defaultAgentID: "main", agent: nil, locale: locale
        ) == nil)
    }

    @Test func conversationRowFormatsSemanticTimestamps() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
        let iso = ISO8601DateFormatter()
        let now = try #require(iso.date(from: "2026-12-02T11:00:00Z"))
        let momentsAgo = try #require(iso.date(from: "2026-12-02T10:59:40Z"))
        let tenMinutesAgo = try #require(iso.date(from: "2026-12-02T10:50:00Z"))
        let thisMorning = try #require(iso.date(from: "2026-12-02T08:05:00Z"))
        let yesterdayEvening = try #require(iso.date(from: "2026-12-01T19:30:00Z"))
        let thisMonday = try #require(iso.date(from: "2026-11-30T14:00:00Z"))
        let lastSunday = try #require(iso.date(from: "2026-11-29T14:00:00Z"))
        let lastYear = try #require(iso.date(from: "2025-05-03T09:00:00Z"))
        let zhLocale = Locale(identifier: "zh-Hans")

        #expect(ConversationRowPresentation.formatTimestamp(
            momentsAgo,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "today"
        ) == "刚刚")
        #expect(ConversationRowPresentation.formatTimestamp(
            tenMinutesAgo,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "today"
        ) == "10分钟前")
        #expect(ConversationRowPresentation.formatTimestamp(
            thisMorning,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "today"
        ) == "08:05")
        #expect(ConversationRowPresentation.formatTimestamp(
            yesterdayEvening,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "1764547200"
        ) == "19:30")
        #expect(ConversationRowPresentation.formatTimestamp(
            yesterdayEvening,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "pinned"
        ) == "昨天 19:30")
        #expect(ConversationRowPresentation.formatTimestamp(
            thisMonday,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "week"
        ) == "周一")
        #expect(ConversationRowPresentation.formatTimestamp(
            lastSunday,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "last-week"
        ) == "11/29")
        #expect(ConversationRowPresentation.formatTimestamp(
            lastYear,
            now: now, calendar: calendar, locale: zhLocale, sectionID: "older"
        ) == "2025/5/3")
    }

    @Test func conversationRowFormatsEnglishTimestamps() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
        let iso = ISO8601DateFormatter()
        let now = try #require(iso.date(from: "2026-12-02T11:00:00Z"))
        let tenMinutesAgo = try #require(iso.date(from: "2026-12-02T10:50:00Z"))
        let thisMonday = try #require(iso.date(from: "2026-11-30T14:00:00Z"))
        let lastSunday = try #require(iso.date(from: "2026-11-29T14:00:00Z"))
        let enLocale = Locale(identifier: "en_US")

        #expect(ConversationRowPresentation.formatTimestamp(
            tenMinutesAgo,
            now: now, calendar: calendar, locale: enLocale, sectionID: "today"
        ) == "10m")
        #expect(ConversationRowPresentation.formatTimestamp(
            thisMonday,
            now: now, calendar: calendar, locale: enLocale, sectionID: "week"
        ) == "Mon")
        #expect(ConversationRowPresentation.formatTimestamp(
            lastSunday,
            now: now, calendar: calendar, locale: enLocale, sectionID: "last-week"
        ) == "Nov 29")
    }

    @Test func sessionOptionFallsBackToCatalogDefaultWhenAgentConfigIsBlankOrFails() async {
        let conversation = ConversationSelection.existing(id: "session", title: "Options", agentId: "main")
        let options = AssistantOptionsState()
        var gateway = GatewayStub()
        gateway.modelCatalogOverride = ChatModelCatalog(
            defaultId: "anthropic/claude-sonnet-4-6",
            models: [
                ChatModel(
                    id: "anthropic/claude-sonnet-4-6",
                    name: "Claude Sonnet 4.6",
                    provider: "anthropic",
                    reasoning: true,
                    vision: true,
                    thinking: nil
                )
            ]
        )

        gateway.agentConfigModel = "   "
        await options.load(conversation, using: gateway)
        #expect(options.selectedModelID == "anthropic/claude-sonnet-4-6")
        #expect(options.selectedModel?.name == "Claude Sonnet 4.6")
        #expect(options.failedOperation == nil)

        let optionsOnConfigError = AssistantOptionsState()
        gateway.agentConfigFails = true
        await optionsOnConfigError.load(conversation, using: gateway)
        #expect(optionsOnConfigError.selectedModelID == "anthropic/claude-sonnet-4-6")
        #expect(optionsOnConfigError.failedOperation == .load)

        let optionsBareModelID = AssistantOptionsState()
        gateway.agentConfigFails = false
        gateway.agentConfigModel = "claude-sonnet-4-6"
        await optionsBareModelID.load(conversation, using: gateway)
        #expect(optionsBareModelID.selectedModel?.id == "anthropic/claude-sonnet-4-6")
    }

    @Test func approvalPolicyUpdatesTierPlanModeAndSummary() async {
        let conversation = ConversationSelection.existing(id: "conv-approval", title: "Approval", agentId: "main")
        let options = AssistantOptionsState()
        let gateway = GatewayStub()
        await options.loadInteractionPolicy(for: conversation, using: gateway)
        #expect(options.approvalTier == .auto)
        #expect(!options.isPlanMode)
        #expect(options.approvalSummary(locale: Locale(identifier: "zh-Hans")) == "替我审批")
        #expect(options.approvalSummary(locale: Locale(identifier: "en_US")) == "Approve for me")

        let tierSaved = await options.selectApprovalTier(.full, for: conversation, using: gateway)
        #expect(tierSaved)
        #expect(options.approvalTier == .full)
        #expect(options.approvalSummary(locale: Locale(identifier: "zh-Hans")) == "完全放行")

        let planSaved = await options.setPlanMode(true, for: conversation, using: gateway)
        #expect(planSaved)
        #expect(options.isPlanMode)
        #expect(options.approvalSummary(locale: Locale(identifier: "zh-Hans")) == "只读规划")
    }
}
