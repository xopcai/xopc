import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct NewSessionPreferencesTests {
    private struct StoreFixture {
        let store: NewSessionPreferencesStore
        let defaults: UserDefaults
        let suiteName: String
    }

    private func makeStore() throws -> StoreFixture {
        let suiteName = "new-session-prefs-test-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        let store = NewSessionPreferencesStore(defaults: defaults, keyPrefix: "test.new-session.")
        return StoreFixture(store: store, defaults: defaults, suiteName: suiteName)
    }

    private func makeProject(
        id: String = "proj-1",
        status: String = "active",
        defaultAgentID: String? = nil,
        workspaceRoot: String? = nil
    ) throws -> ProjectRecord {
        let agentField = defaultAgentID.map { "\"\($0)\"" } ?? "null"
        let rootField = workspaceRoot.map { "\"\($0)\"" } ?? "null"
        let json = """
        {
          "id": "\(id)",
          "name": "Project \(id)",
          "status": "\(status)",
          "defaultAgentId": \(agentField),
          "workspaceRoot": \(rootField),
          "updatedAt": 1700000000
        }
        """
        return try JSONDecoder().decode(ProjectRecord.self, from: Data(json.utf8))
    }

    @Test func resolutionRulesMatchWebContract() {
        #expect(NewSessionPreferences.resolveProjectScope(
            .project(" proj-a "),
            currentProjectID: "curr",
            lastChatScope: .project("last")
        ) == .project("proj-a"))

        #expect(NewSessionPreferences.resolveProjectScope(
            .none,
            currentProjectID: "curr",
            lastChatScope: .project("last")
        ) == .none)

        #expect(NewSessionPreferences.resolveProjectScope(
            .inheritCurrent,
            currentProjectID: "curr",
            lastChatScope: .project("last")
        ) == .project("curr"))

        #expect(NewSessionPreferences.resolveProjectScope(
            .rememberLast,
            currentProjectID: "curr",
            lastChatScope: .project("last")
        ) == .project("last"))

        #expect(NewSessionPreferences.resolveAgentID(
            intentProject: .inheritCurrent,
            currentAgentID: "Research",
            projectDefaultAgentID: "project-agent",
            selectedAgentID: "selected",
            defaultAgentID: "main"
        ) == "research")

        #expect(NewSessionPreferences.resolveAgentID(
            intentProject: .rememberLast,
            projectDefaultAgentID: "project-agent",
            selectedAgentID: "selected",
            defaultAgentID: "main"
        ) == "project-agent")

        #expect(NewSessionPreferences.resolveAgentID(
            intentProject: .rememberLast,
            explicitAgentID: " Coder ",
            projectDefaultAgentID: "project-agent",
            selectedAgentID: "selected",
            defaultAgentID: "main"
        ) == "coder")
    }

    @Test func storePersistsPerGatewayAndTracksThinkingByModel() throws {
        let fixture = try makeStore()
        let store = fixture.store
        let defaults = fixture.defaults
        defer { defaults.removePersistentDomain(forName: fixture.suiteName) }

        store.rememberSelectedAgent(" Coder ", scope: "gw-a")
        store.rememberLastChatScope(projectID: " proj-1 ", scope: "gw-a")
        store.rememberAgentModel(agentID: "Coder", modelRef: "openai/gpt-5", thinkingLevel: "high", scope: "gw-a")
        store.rememberAgentModel(agentID: "coder", modelRef: "anthropic/claude", thinkingLevel: "low", scope: "gw-a")
        store.rememberSelectedAgent("writer", scope: "gw-b")

        let reloaded = NewSessionPreferencesStore(defaults: defaults, keyPrefix: "test.new-session.")
        let prefsA = reloaded.read(scope: "gw-a")
        #expect(prefsA.selectedAgentId == "coder")
        #expect(prefsA.lastChatScope == .project("proj-1"))
        let coderModel = try #require(prefsA.modelPreference(forAgent: "CODER"))
        #expect(coderModel.modelRef == "anthropic/claude")
        #expect(coderModel.thinkingLevel == "low")
        #expect(coderModel.thinkingLevel(for: "openai/gpt-5") == "high")
        #expect(coderModel.thinkingLevel(for: "anthropic/claude") == "low")

        let prefsB = reloaded.read(scope: "gw-b")
        #expect(prefsB.selectedAgentId == "writer")
        #expect(prefsB.lastChatScope == .none)
        #expect(prefsB.modelByAgent.isEmpty)
    }

    @Test func optionsStateRemembersExplicitChangesWithoutOverwritingOnLoad() async throws {
        let fixture = try makeStore()
        let prefs = fixture.store
        let defaults = fixture.defaults
        defer { defaults.removePersistentDomain(forName: fixture.suiteName) }
        let cache = ChatModelOptionsCache(defaults: defaults, keyPrefix: "test.cache.")
        let scope = "gw-options"

        let modelA = ChatModel(
            id: "openai/gpt-5",
            name: "GPT-5",
            provider: "openai",
            reasoning: true,
            vision: true,
            thinking: ChatModelThinking(mode: "levels", options: ["off", "low", "medium", "high"], initialValue: "medium")
        )
        let modelB = ChatModel(
            id: "anthropic/claude",
            name: "Claude",
            provider: "anthropic",
            reasoning: true,
            vision: true,
            thinking: ChatModelThinking(mode: "levels", options: ["off", "low", "high"], initialValue: "off")
        )
        var gateway = GatewayStub()
        gateway.modelCatalogOverride = ChatModelCatalog(defaultId: "openai/gpt-5", models: [modelA, modelB])
        gateway.agentConfigModel = "openai/gpt-5"

        // Opening an existing conversation must NOT overwrite remembered preferences.
        let existing = ConversationSelection.existing(id: "old-chat", title: "Old", agentId: "coder")
        let options = AssistantOptionsState(cache: cache, preferences: prefs)
        await options.load(existing, using: gateway, cacheScope: scope)
        #expect(prefs.modelPreference(forAgent: "coder", scope: scope) == nil)

        // Explicitly selecting model B + high thinking remembers it.
        options.selectModel("anthropic/claude")
        options.thinkingLevel = "high"
        let savedB = await options.save(existing, using: gateway, cacheScope: scope)
        #expect(savedB != nil)
        #expect(prefs.modelPreference(forAgent: "coder", scope: scope)?.modelRef == "anthropic/claude")
        #expect(prefs.modelPreference(forAgent: "coder", scope: scope)?.thinkingLevel == "high")

        // Explicitly selecting model A + low thinking remembers both models' thinking levels.
        options.selectModel("openai/gpt-5")
        options.thinkingLevel = "low"
        let savedA = await options.save(existing, using: gateway, cacheScope: scope)
        #expect(savedA != nil)

        // Switching back to model B restores its remembered "high" thinking level.
        options.selectModel("anthropic/claude")
        #expect(options.thinkingLevel == "high")

        // New draft for the same agent hydrates and loads the remembered model and thinking level.
        let draft = ConversationSelection.draft(agentId: "coder")
        let freshOptions = AssistantOptionsState(cache: cache, preferences: prefs)
        await freshOptions.load(draft, using: gateway, cacheScope: scope)
        #expect(freshOptions.selectedModelID == "openai/gpt-5")
        #expect(freshOptions.thinkingLevel == "low")
    }

    @Test func disconnectedDraftUsesRememberedProjectAgentAndModelWithoutFetching() async throws {
        let fixture = try makeStore()
        let prefs = fixture.store
        let defaults = fixture.defaults
        defer { defaults.removePersistentDomain(forName: fixture.suiteName) }

        let state = AppState(newSessionPreferences: prefs)
        let scope = state.currentAccountScope
        prefs.rememberSelectedAgent("research", scope: scope)
        prefs.rememberLastChatScope(projectID: "proj-1", scope: scope)
        prefs.rememberAgentModel(agentID: "research", modelRef: "anthropic/claude", thinkingLevel: "low", scope: scope)

        for phase in [TransportPhase.offline, .connecting(stage: .opening)] {
            let draft = await state.resolveNewOrdinaryDraft(
                transportPhase: phase,
                defaultAgentID: "main"
            ) { _ in
                Issue.record("Disconnected drafts must not fetch a project")
                throw URLError(.notConnectedToInternet)
            }
            #expect(draft.isDraft)
            #expect(draft.projectId == "proj-1")
            #expect(draft.agentId == "research")
            #expect(draft.model == "anthropic/claude")
        }
    }

    @Test func appStateResolvesRememberedProjectAgentModelAndClearsArchivedProject() async throws {
        let fixture = try makeStore()
        let prefs = fixture.store
        let defaults = fixture.defaults
        defer { defaults.removePersistentDomain(forName: fixture.suiteName) }

        let state = AppState(newSessionPreferences: prefs)
        let scope = state.currentAccountScope
        prefs.rememberSelectedAgent("research", scope: scope)
        prefs.rememberLastChatScope(projectID: "proj-1", scope: scope)
        prefs.rememberAgentModel(agentID: "coder", modelRef: "openai/gpt-5", thinkingLevel: "high", scope: scope)
        prefs.rememberAgentModel(agentID: "research", modelRef: "anthropic/claude", thinkingLevel: "low", scope: scope)

        // Active project with defaultAgentId + workspaceRoot wins for generic new chat.
        let activeProject = try makeProject(id: "proj-1", status: "active", defaultAgentID: "coder", workspaceRoot: "/repo/app")
        let resolvedProjectDraft = await state.resolveNewOrdinaryDraft(
            transportPhase: .connected,
            defaultAgentID: "main",
            availableAgentIDs: ["main", "coder", "research"]
        ) { _ in activeProject }
        #expect(resolvedProjectDraft.projectId == "proj-1")
        #expect(resolvedProjectDraft.executionMode == "local_checkout")
        #expect(resolvedProjectDraft.agentId == "coder")
        #expect(resolvedProjectDraft.model == "openai/gpt-5")
        #expect(resolvedProjectDraft.thinkingLevel == "high")

        // Explicit agent overrides project defaultAgentId while keeping project & that agent's model.
        let explicitAgentDraft = await state.resolveNewOrdinaryDraft(
            transportPhase: .connected,
            explicitAgentID: "research",
            defaultAgentID: "main",
            availableAgentIDs: ["main", "coder", "research"]
        ) { _ in activeProject }
        #expect(explicitAgentDraft.projectId == "proj-1")
        #expect(explicitAgentDraft.agentId == "research")
        #expect(explicitAgentDraft.model == "anthropic/claude")
        #expect(explicitAgentDraft.thinkingLevel == "low")

        // Archived project falls back to no-project and clears stale lastChatScope.
        let archivedProject = try makeProject(id: "proj-1", status: "archived", defaultAgentID: "coder", workspaceRoot: "/repo/app")
        let fallbackDraft = await state.resolveNewOrdinaryDraft(
            transportPhase: .connected,
            defaultAgentID: "main",
            availableAgentIDs: ["main", "coder", "research"]
        ) { _ in archivedProject }
        #expect(fallbackDraft.projectId == nil)
        #expect(fallbackDraft.executionMode == nil)
        #expect(fallbackDraft.agentId == "research")
        #expect(fallbackDraft.model == "anthropic/claude")
        #expect(prefs.read(scope: scope).lastChatScope == .none)
    }

    @Test func appStateRestoresLastConversationAndAdaTabOnColdLaunch() throws {
        let fixture = try makeStore()
        let prefs = fixture.store
        let defaults = fixture.defaults
        defer { defaults.removePersistentDomain(forName: fixture.suiteName) }

        // First launch with empty preferences falls back to a blank draft on conversations tab.
        let initialState = AppState(newSessionPreferences: prefs)
        #expect(initialState.selectedTab == .conversations)
        #expect(initialState.activeSessionConversation?.isDraft == true)

        // Opening a persisted ordinary conversation remembers it across restarts.
        initialState.openConversation(id: "conv-42", title: "Release Checklist", agentId: "Coder")
        initialState.updateConversationTitle(id: "conv-42", title: "Release Checklist v2")

        // Starting a new unsent draft must NOT overwrite the remembered persisted conversation.
        initialState.startConversation(agentId: "main")
        #expect(initialState.activeSessionConversation?.isDraft == true)

        let relaunched = AppState(newSessionPreferences: prefs)
        #expect(relaunched.selectedTab == .conversations)
        #expect(relaunched.activeSessionConversation?.isDraft == false)
        #expect(relaunched.activeSessionConversation?.id == "conv-42")
        #expect(relaunched.activeSessionConversation?.title == "Release Checklist v2")
        #expect(relaunched.activeSessionConversation?.agentId == "coder")

        // Switching to Ada remembers Ada tab while keeping last ordinary conversation intact.
        relaunched.switchTab(.ada)
        let relaunchedOnAda = AppState(newSessionPreferences: prefs)
        #expect(relaunchedOnAda.selectedTab == .ada)
        #expect(relaunchedOnAda.sessionConversations[relaunchedOnAda.ordinaryRootRoute.slotID]?.id == "conv-42")

        // Marking the remembered conversation unavailable clears it and falls back to a blank draft on next launch.
        relaunchedOnAda.switchTab(.conversations)
        relaunchedOnAda.conversationUnavailable("conv-42")
        let afterUnavailable = AppState(newSessionPreferences: prefs)
        #expect(afterUnavailable.selectedTab == .conversations)
        #expect(afterUnavailable.activeSessionConversation?.isDraft == true)
    }
}
