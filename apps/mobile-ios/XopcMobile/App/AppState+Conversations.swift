import Foundation
import SwiftUI

extension AppState {
    func syncAssistant(_ record: AssistantRecord?) {
        guard let record, record.isReady else {
            assistantConversation = nil
            return
        }
        if var existing = assistantConversation, existing.id == record.conversationId {
            existing.title = record.displayName
            assistantConversation = existing
        } else {
            assistantConversation = .existing(id: record.conversationId, title: record.displayName, agentId: record.agentId)
        }
    }

    func updateAssistantConversation(_ conversation: ConversationSelection) {
        guard assistantConversation?.id == conversation.id else { return }
        assistantConversation = conversation
    }

    var currentAccountScope: String {
        ComposerDraftStore.accountScope(gatewayConfiguration)
    }

    func makeInitialRootConversation() -> ConversationSelection {
        let prefs = newSessionPreferences.read(scope: currentAccountScope)
        if let last = prefs.lastConversation {
            return .existing(
                id: last.id,
                title: last.title ?? "",
                agentId: last.agentId ?? prefs.selectedAgentId ?? "main",
                projectId: last.projectId
            )
        }
        return makeInitialRootDraft()
    }

    func initialStartupTab() -> MobileTab {
        let prefs = newSessionPreferences.read(scope: currentAccountScope)
        return prefs.lastChatTab == .ada ? .ada : .conversations
    }

    func makeInitialRootDraft() -> ConversationSelection {
        let prefs = newSessionPreferences.read(scope: currentAccountScope)
        let agentID = prefs.selectedAgentId ?? "main"
        let modelPref = prefs.modelPreference(forAgent: agentID)
        return .draft(
            agentId: agentID,
            model: modelPref?.modelRef,
            thinkingLevel: modelPref?.thinkingLevel,
            projectId: prefs.lastChatScope.projectID
        )
    }

    func rememberLastOpenedConversation(_ conversation: ConversationSelection) {
        guard !conversation.isDraft,
              conversation.id != assistantConversation?.id,
              conversation.taskID == nil,
              conversation.agentSetupLanguage == nil,
              NewSessionPreferences.normalized(conversation.id) != nil
        else { return }
        newSessionPreferences.rememberLastConversation(
            LastConversationReference(
                id: conversation.id,
                title: conversation.title,
                agentId: conversation.agentId,
                projectId: conversation.projectId
            ),
            scope: currentAccountScope
        )
    }

    func rememberLastChatTab(_ tab: LastChatTab) {
        newSessionPreferences.rememberLastChatTab(tab, scope: currentAccountScope)
    }

    func clearRememberedConversation(matchingID id: String) {
        newSessionPreferences.clearLastConversation(matchingID: id, scope: currentAccountScope)
    }

    func makeDraft(
        agentId: String,
        project: ProjectRecord? = nil,
        executionMode: String? = nil,
        projectId: String? = nil,
        agentSetupLanguage: String? = nil
    ) -> ConversationSelection {
        let modelPref = newSessionPreferences.modelPreference(forAgent: agentId, scope: currentAccountScope)
        if let project {
            return .projectDraft(
                project: project,
                executionMode: executionMode,
                agentId: agentId,
                model: modelPref?.modelRef,
                thinkingLevel: modelPref?.thinkingLevel
            )
        }
        return .draft(
            agentId: agentId,
            model: modelPref?.modelRef,
            thinkingLevel: modelPref?.thinkingLevel,
            projectId: projectId,
            executionMode: executionMode,
            agentSetupLanguage: agentSetupLanguage
        )
    }

    func rememberOrdinaryConversation(_ conversation: ConversationSelection, recordProjectScope: Bool) {
        guard conversation.id != assistantConversation?.id,
              conversation.taskID == nil,
              conversation.agentSetupLanguage == nil else { return }
        newSessionPreferences.rememberSelectedAgent(conversation.agentId, scope: currentAccountScope)
        if recordProjectScope {
            newSessionPreferences.rememberLastChatScope(projectID: conversation.projectId, scope: currentAccountScope)
        }
    }

    func resolveNewOrdinaryDraft(
        transportPhase: TransportPhase,
        explicitAgentID: String? = nil,
        defaultAgentID: String,
        availableAgentIDs: Set<String> = [],
        fetchProject: (String) async throws -> ProjectRecord
    ) async -> ConversationSelection {
        let scope = currentAccountScope
        let prefs = newSessionPreferences.read(scope: scope)
        let validSelectedAgent: String? = prefs.selectedAgentId.flatMap { candidate in
            availableAgentIDs.isEmpty || availableAgentIDs.contains(candidate) ? candidate : nil
        }
        if let rememberedProjectID = prefs.lastChatScope.projectID {
            let localAgent = NewSessionPreferences.resolveAgentID(
                intentProject: .rememberLast,
                explicitAgentID: explicitAgentID,
                selectedAgentID: validSelectedAgent,
                defaultAgentID: defaultAgentID
            )
            guard transportPhase == .connected else {
                return makeDraft(agentId: localAgent, projectId: rememberedProjectID)
            }
            do {
                let project = try await fetchProject(rememberedProjectID)
                if project.status != "archived" {
                    let agentID = NewSessionPreferences.resolveAgentID(
                        intentProject: .rememberLast,
                        explicitAgentID: explicitAgentID,
                        projectDefaultAgentID: project.defaultAgentId,
                        selectedAgentID: validSelectedAgent,
                        defaultAgentID: defaultAgentID
                    )
                    return makeDraft(agentId: agentID, project: project)
                }
                newSessionPreferences.rememberLastChatScope(projectID: nil, scope: scope)
            } catch GatewayClientError.http(statusCode: 404, message: _) {
                newSessionPreferences.rememberLastChatScope(projectID: nil, scope: scope)
            } catch {
                return makeDraft(agentId: localAgent, projectId: rememberedProjectID)
            }
        }
        let agentID = NewSessionPreferences.resolveAgentID(
            intentProject: .none,
            explicitAgentID: explicitAgentID,
            selectedAgentID: validSelectedAgent,
            defaultAgentID: defaultAgentID
        )
        return makeDraft(agentId: agentID)
    }

    func open(_ conversation: ConversationSummary) {
        let selection = ConversationSelection(summary: conversation)
        rememberOrdinaryConversation(selection, recordProjectScope: true)
        openOrdinaryConversation(selection)
    }

    func openConversation(id: String, title: String, agentId: String) {
        let selection = ConversationSelection.existing(id: id, title: title, agentId: agentId)
        rememberOrdinaryConversation(selection, recordProjectScope: false)
        openOrdinaryConversation(selection)
    }

    func updateConversationTitle(id: String, title: String) {
        for (slotID, existing) in sessionConversations where existing.id == id {
            var updated = existing
            updated.title = title
            sessionConversations[slotID] = updated
        }
        if var assistant = assistantConversation, assistant.id == id {
            assistant.title = title
            assistantConversation = assistant
        }
        newSessionPreferences.updateLastConversationTitle(id: id, title: title, scope: currentAccountScope)
    }

    func replaceDeletedConversationWithNewDraft(_ id: String, defaultAgentId: String) {
        guard id != assistantConversation?.id else { return }
        let wasActive = activeConversation?.id == id
        let fallbackAgent = activeConversation?.agentId
            ?? sessionConversations[ordinaryRootRoute.slotID]?.agentId
            ?? defaultAgentId
        conversationUnavailable(id)
        if wasActive,
           selectedTab != .conversations || !path(for: .conversations).isEmpty || activeSessionConversation?.isDraft != true
        {
            openOrdinaryConversation(makeDraft(agentId: fallbackAgent))
        }
    }

    func conversationUnavailable(_ id: String) {
        guard id != assistantConversation?.id else { return }
        newSessionPreferences.clearLastConversation(matchingID: id, scope: currentAccountScope)
        let draftScope = ComposerDraftStore.scope(gatewayConfiguration, conversationID: id)
        try? ComposerDraftStore().save(SavedComposerDraft(), scope: draftScope)
        if let current = sessionConversations[ordinaryRootRoute.slotID], current.id == id {
            sessionConversations[ordinaryRootRoute.slotID] = makeDraft(agentId: current.agentId)
        }
        let tabs = Array(tabPaths.keys)
        for tab in tabs {
            guard var stack = tabPaths[tab] else { continue }
            let previousCount = stack.count
            stack.removeAll { destination in
                guard let route = destination.sessionChatRoute else { return false }
                return sessionConversations[route.slotID]?.id == id
            }
            if stack.count != previousCount {
                if stack.isEmpty {
                    tabPaths.removeValue(forKey: tab)
                } else {
                    tabPaths[tab] = stack
                }
            }
        }
        pruneOrphanedSessionConversations()
    }

    func startConversation(agentId: String, projectId: String? = nil, executionMode: String? = nil) {
        let draft = makeDraft(agentId: agentId, executionMode: executionMode, projectId: projectId)
        rememberOrdinaryConversation(draft, recordProjectScope: projectId != nil)
        openOrdinaryConversation(draft)
    }

    func startScopedConversation(project: ProjectRecord?, executionMode: String?, agentId: String) {
        let draft = makeDraft(agentId: agentId, project: project, executionMode: executionMode)
        rememberOrdinaryConversation(draft, recordProjectScope: true)
        openOrdinaryConversation(draft)
    }

    func startLibraryConversation(configuration: GatewayConfiguration, agentID: String, attachment: MessageAttachment,
                                  origin: LibraryOrigin?) async throws
    {
        var draft = makeDraft(agentId: agentID)
        if origin?.available == true, let projectID = origin?.projectId {
            let project = try await GatewayClient(configuration: configuration).fetchProject(id: projectID)
            let resolvedAgent = NewSessionPreferences.resolveAgentID(
                intentProject: .project(project.id),
                projectDefaultAgentID: project.defaultAgentId,
                selectedAgentID: newSessionPreferences.read(scope: currentAccountScope).selectedAgentId,
                defaultAgentID: agentID
            )
            draft = makeDraft(agentId: resolvedAgent, project: project)
        }
        guard configuration == gatewayConfiguration else { throw CancellationError() }
        try ComposerDraftStore().save(
            SavedComposerDraft(attachments: [attachment]),
            scope: ComposerDraftStore.scope(configuration, conversationID: draft.id)
        )
        rememberOrdinaryConversation(draft, recordProjectScope: true)
        openOrdinaryConversation(draft)
    }

    func pruneOrphanedSessionConversations() {
        var liveSlots: Set<UUID> = [ordinaryRootRoute.slotID]
        for stack in tabPaths.values {
            for destination in stack {
                if let route = destination.sessionChatRoute {
                    liveSlots.insert(route.slotID)
                }
            }
        }
        sessionConversations = sessionConversations.filter { liveSlots.contains($0.key) }
    }
}
