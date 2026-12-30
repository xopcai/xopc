import Foundation
import Testing
@testable import XopcMobile

extension ProductStateTests {
    @Test func conversationHistorySkipsEmptyDraftPagesAndPreservesChildren() async {
        func row(_ id: String, count: Int) -> ConversationSummary {
            ConversationSummary(key: id, agentId: "main", name: id, status: "active",
                                updatedAt: "2026-10-09T00:00:00Z", messageCount: count, projectId: nil, transcriptId: nil)
        }
        let group = SidebarTaskGroup(total: 1, activeCount: 1,
                                     items: [SidebarTask(taskId: "task-1", title: "Research", status: "running",
                                                         runStatus: "running", activeConversationId: "child-1")])
        var gateway = GatewayStub()
        gateway.conversationPages = [
            ConversationPage(items: [row("draft-1", count: 0)], total: 5, hasMore: true),
            ConversationPage(items: [row("assistant", count: 4)], total: 5, hasMore: true),
            ConversationPage(items: [row("parent", count: 2)], total: 5, hasMore: true,
                             childrenByConversationId: ["parent": group]),
            ConversationPage(items: [row("draft-2", count: 0)], total: 5, hasMore: true),
            ConversationPage(items: [row("history", count: 1)], total: 5, hasMore: false)
        ]
        let state = ConversationsState()
        state.assistantConversationID = "assistant"
        await state.load(using: gateway)
        #expect(state.visibleConversations.map(\.id) == ["parent"])
        #expect(state.childrenByConversationID["parent"] == group)
        await state.loadMore(using: gateway)
        #expect(state.visibleConversations.map(\.id) == ["parent", "history"])
        #expect(!state.hasMore)
        #expect(state.childrenByConversationID["parent"] == group)
    }

    @Test func conversationHistoryPrependsPinnedAcrossPagesWithoutCorruptingOffset() async {
        func row(_ id: String, status: String = "active") -> ConversationSummary {
            ConversationSummary(key: id, agentId: "main", name: id, status: status,
                                updatedAt: "2026-10-09T00:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil)
        }
        let pinned = row("older-pinned", status: "pinned")
        let pinnedGroup = SidebarTaskGroup(total: 1, activeCount: 1,
                                           items: [SidebarTask(taskId: "task-p", title: "Pinned Task", status: "running",
                                                               runStatus: "running", activeConversationId: "child-p")])
        var gateway = GatewayStub()
        gateway.pinnedConversationPages = [
            ConversationPage(items: [pinned], total: 1, hasMore: false,
                             childrenByConversationId: ["older-pinned": pinnedGroup])
        ]
        gateway.conversationPages = [
            ConversationPage(items: [row("recent-1")], total: 3, hasMore: true),
            ConversationPage(items: [pinned, row("older-2")], total: 3, hasMore: false)
        ]

        let state = ConversationsState()
        await state.load(using: gateway)
        #expect(state.visibleConversations.map(\.id) == ["older-pinned", "recent-1"])
        #expect(state.childrenByConversationID["older-pinned"] == pinnedGroup)
        #expect(state.hasMore)

        await state.loadMore(using: gateway)
        #expect(state.visibleConversations.map(\.id) == ["older-pinned", "recent-1", "older-2"])
        #expect(!state.hasMore)
    }

    @Test func sessionOptionSaveFailurePreservesSelectionAndAllowsRetry() async {
        let summary = ConversationSummary(key: "session", agentId: "main", name: "Options", status: "active",
                                          updatedAt: "", messageCount: 1, projectId: nil, transcriptId: nil)
        let conversation = ConversationSelection(summary: summary)
        let options = AssistantOptionsState()
        await options.load(conversation, using: GatewayStub())
        options.thinkingLevel = "high"
        var failingGateway = GatewayStub()
        failingGateway.modelSaveFails = true
        let failed = await options.save(conversation, using: failingGateway)
        #expect(failed == nil)
        #expect(options.errorMessage != nil)
        #expect(options.failedOperation == .save(refreshingVersion: false))
        #expect(!options.isSaving)
        #expect(options.thinkingLevel == "high")
        let updated = await options.retry(conversation, using: GatewayStub())
        #expect(updated?.thinkingLevel == "high")
        #expect(options.errorMessage == nil)
        #expect(options.failedOperation == nil)
    }

    @Test func sessionOptionConflictRefreshesVersionWithoutDiscardingTheSelection() async {
        let conversation = ConversationSelection.existing(id: "session", title: "Options", agentId: "main")
        let options = AssistantOptionsState()
        var gateway = GatewayStub()
        await options.load(conversation, using: gateway)
        options.thinkingLevel = "high"
        gateway.agentConfigVersion = 2
        let failed = await options.save(conversation, using: gateway)
        #expect(failed == nil)
        #expect(options.failedOperation == .save(refreshingVersion: true))

        let updated = await options.retry(conversation, using: gateway)
        #expect(updated?.thinkingLevel == "high")
        #expect(options.errorMessage == nil)
    }

    @Test func sessionOptionLoadFailureRetriesLoadingTheCatalog() async {
        let conversation = ConversationSelection.existing(id: "session", title: "Options", agentId: "main")
        let options = AssistantOptionsState()
        var gateway = GatewayStub()
        gateway.modelLoadFails = true
        await options.load(conversation, using: gateway)
        #expect(options.failedOperation == .load)
        #expect(options.models.isEmpty)

        gateway.modelLoadFails = false
        let updated = await options.retry(conversation, using: gateway)
        #expect(updated == nil)
        #expect(options.selectedModelID == "model")
        #expect(options.errorMessage == nil)
    }

    @Test func sessionOptionFastModeFailureRetriesTheServiceTierWrite() async {
        let conversation = ConversationSelection.existing(id: "session", title: "Options", agentId: "main")
        let options = AssistantOptionsState()
        var gateway = GatewayStub()
        gateway.modelServiceTiers = [ChatModelServiceTier(id: "fast", label: "Fast", description: nil, isDefault: false)]
        gateway.serviceTierSaveFails = true
        await options.load(conversation, using: gateway)
        let failed = await options.toggleFastMode(true, for: conversation, using: gateway)
        #expect(failed == nil)
        #expect(!options.isFastModeEnabled)
        #expect(options.failedOperation == .serviceTier(true))

        gateway.serviceTierSaveFails = false
        let updated = await options.retry(conversation, using: gateway)
        #expect(updated?.serviceTier == "fast")
        #expect(options.isFastModeEnabled)
        #expect(options.errorMessage == nil)
    }

    @Test func sessionOptionCacheHydratesConversationAndAgentDefaultAcrossInstances() async throws {
        let suiteName = "chat-model-cache-test-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let scope = "gateway-a"
        let conversationA = ConversationSelection.existing(id: "conv-a", title: "A", agentId: "main")
        let conversationB = ConversationSelection.existing(id: "conv-b", title: "B", agentId: "main")

        var gateway = GatewayStub()
        gateway.modelCatalogOverride = ChatModelCatalog(
            defaultId: "openai/gpt-5",
            models: [
                ChatModel(id: "openai/gpt-5", name: "GPT-5", provider: "openai", reasoning: true, vision: true, thinking: nil),
                ChatModel(id: "anthropic/claude-sonnet-4-6", name: "Claude Sonnet 4.6", provider: "anthropic", reasoning: true, vision: true, thinking: nil)
            ]
        )
        gateway.agentConfigModel = "anthropic/claude-sonnet-4-6"

        let firstCache = ChatModelOptionsCache(defaults: defaults, keyPrefix: "test.models.")
        let firstOptions = AssistantOptionsState(cache: firstCache)
        await firstOptions.load(conversationA, using: gateway, cacheScope: scope)

        let reloadedCache = ChatModelOptionsCache(defaults: defaults, keyPrefix: "test.models.")
        let restoredA = AssistantOptionsState(cache: reloadedCache)
        restoredA.hydrate(for: conversationA, scope: scope)
        #expect(restoredA.selectedModelID == "anthropic/claude-sonnet-4-6")
        #expect(restoredA.selectedModel?.name == "Claude Sonnet 4.6")

        let unseenB = AssistantOptionsState(cache: reloadedCache)
        unseenB.hydrate(for: conversationB, scope: scope)
        #expect(unseenB.selectedModelID == "openai/gpt-5")
        #expect(unseenB.selectedModel?.name == "GPT-5")

        let otherScope = AssistantOptionsState(cache: reloadedCache)
        otherScope.hydrate(for: conversationA, scope: "gateway-b")
        #expect(otherScope.selectedModelID.isEmpty)
    }
}
