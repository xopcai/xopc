import Foundation
import SwiftUI

extension AppState {
    func syncPersonalAgent(_ record: PersonalAgentRecord?) {
        guard let record, record.isReady else {
            personalConversation = nil
            return
        }
        if var existing = personalConversation, existing.id == record.conversationId {
            existing.title = record.displayName
            personalConversation = existing
        } else {
            personalConversation = .existing(id: record.conversationId, title: record.displayName, agentId: record.agentId)
        }
    }

    func updatePersonalConversation(_ conversation: ConversationSelection) {
        guard personalConversation?.id == conversation.id else { return }
        personalConversation = conversation
    }

    func open(_ conversation: ConversationSummary) {
        openOrdinaryConversation(ConversationSelection(summary: conversation))
    }

    func openConversation(id: String, title: String, agentId: String) {
        openOrdinaryConversation(.existing(id: id, title: title, agentId: agentId))
    }

    func conversationUnavailable(_ id: String) {
        guard id != personalConversation?.id else { return }
        let draftScope = ComposerDraftStore.scope(gatewayConfiguration, conversationID: id)
        try? ComposerDraftStore().save(SavedComposerDraft(), scope: draftScope)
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

    func startConversation(agentId: String) {
        openOrdinaryConversation(.draft(agentId: agentId))
    }

    func startScopedConversation(project: ProjectRecord?, executionMode: String?, agentId: String) {
        let draft: ConversationSelection = project.map {
            .projectDraft(project: $0, executionMode: executionMode, agentId: agentId)
        } ?? .draft(agentId: agentId)
        openOrdinaryConversation(draft)
    }

    func startLibraryConversation(configuration: GatewayConfiguration, agentID: String, attachment: MessageAttachment,
                                  origin: LibraryOrigin?) async throws
    {
        var draft = ConversationSelection.draft(agentId: agentID)
        if origin?.available == true, let projectID = origin?.projectId {
            let project = try await GatewayClient(configuration: configuration).fetchProject(id: projectID)
            draft = .projectDraft(project: project)
        }
        guard configuration == gatewayConfiguration else { throw CancellationError() }
        try ComposerDraftStore().save(
            SavedComposerDraft(attachments: [attachment]),
            scope: ComposerDraftStore.scope(configuration, conversationID: draft.id)
        )
        openOrdinaryConversation(draft)
    }

    func pruneOrphanedSessionConversations() {
        var liveSlots = Set<UUID>()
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
