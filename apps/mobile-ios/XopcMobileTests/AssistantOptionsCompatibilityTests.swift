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
}
