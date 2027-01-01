import Foundation
import SwiftUI

enum MobileTab: Hashable, Sendable {
    case ada
    case conversations
    case notes
    case automations
    case library
    case more
    case pinnedSpace(String)

    static let coreTabs: [MobileTab] = [.ada, .conversations, .notes, .automations, .library]

    static let primaryTabs: [MobileTab] = [.conversations, .ada, .notes, .automations, .more]

    var accessibilityID: String {
        switch self {
        case .ada: "bottom-tab-ada"
        case .conversations: "bottom-tab-conversations"
        case .notes: "bottom-tab-notes"
        case .automations: "bottom-tab-automations"
        case .library: "bottom-tab-library"
        case .more: "bottom-tab-more"
        case let .pinnedSpace(spaceID): "bottom-tab-space-\(spaceID)"
        }
    }
}

struct SessionChatRoute: Hashable, Sendable {
    let slotID: UUID

    init(slotID: UUID = UUID()) {
        self.slotID = slotID
    }
}

enum HomeDestination: Hashable, Sendable {
    case sessionChat(SessionChatRoute)
    case conversations, conversationSearch, moreBrowse
    case tasks, projects, automations, notes, library, shareCenter, settings, files
    case capabilities(initialCategory: String? = nil)
    case aboutYou, userGoals
    case settingsSection(MobileSettingsSection)
    case assistantOverview(allowsConversationSharing: Bool)
    case taskDetail(String), taskChat(String)
    case projectDetail(String), automationDetail(String), automationSettings(String), noteDetail(String)
    case spacesHub, spaceDetail(String)
    case libraryTask(String), libraryAutomationRun(String), notificationTask(String)

    var sessionChatRoute: SessionChatRoute? {
        if case let .sessionChat(route) = self {
            return route
        }
        return nil
    }
}

extension AppState {
    var activeStack: [HomeDestination] {
        get { path(for: selectedTab) }
        set { setPath(newValue, for: selectedTab) }
    }

    var isShowingAdaRoot: Bool {
        selectedTab == .ada && path(for: .ada).isEmpty
    }

    var activeSessionRoute: SessionChatRoute? {
        activeStack.last?.sessionChatRoute ?? (selectedTab == .conversations && activeStack.isEmpty ? ordinaryRootRoute : nil)
    }

    var activeSessionConversation: ConversationSelection? {
        activeSessionRoute.flatMap { sessionConversations[$0.slotID] }
    }

    var activeConversation: ConversationSelection? {
        if let activeSessionConversation {
            return activeSessionConversation
        }
        return assistantConversation
    }

    func path(for tab: MobileTab) -> [HomeDestination] {
        tabPaths[tab] ?? []
    }

    func setPath(_ newPath: [HomeDestination], for tab: MobileTab) {
        if newPath.isEmpty {
            tabPaths.removeValue(forKey: tab)
        } else {
            tabPaths[tab] = newPath
        }
        pruneOrphanedSessionConversations()
    }

    func pathBinding(for tab: MobileTab) -> Binding<[HomeDestination]> {
        Binding(
            get: { self.path(for: tab) },
            set: { self.setPath($0, for: tab) }
        )
    }

    func sessionConversation(for route: SessionChatRoute) -> ConversationSelection? {
        sessionConversations[route.slotID]
    }

    func retapRevision(for tab: MobileTab) -> Int {
        tabRetapRevision[tab] ?? 0
    }

    func push(_ destination: HomeDestination, in tab: MobileTab? = nil) {
        let targetTab = tab ?? selectedTab
        var stack = path(for: targetTab)
        stack.append(destination)
        setPath(stack, for: targetTab)
    }

    @discardableResult
    func pop(in tab: MobileTab? = nil) -> HomeDestination? {
        let targetTab = tab ?? selectedTab
        var stack = path(for: targetTab)
        guard !stack.isEmpty else { return nil }
        let removed = stack.removeLast()
        setPath(stack, for: targetTab)
        return removed
    }

    func popToRoot(in tab: MobileTab? = nil) {
        let targetTab = tab ?? selectedTab
        setPath([], for: targetTab)
    }

    func switchTab(_ tab: MobileTab) {
        if selectedTab == tab {
            if !path(for: tab).isEmpty {
                popToRoot(in: tab)
            } else {
                tabRetapRevision[tab, default: 0] += 1
            }
        } else {
            selectedTab = tab
        }
        if tab == .ada {
            rememberLastChatTab(.ada)
        } else if tab == .conversations {
            rememberLastChatTab(.conversations)
        }
    }

    func openAssistant(_ record: AssistantRecord? = nil) {
        if let record {
            syncAssistant(record)
        }
        selectedTab = .ada
        popToRoot(in: .ada)
        rememberLastChatTab(.ada)
    }

    func openSpace(extensionID: String) {
        let pinnedTab = MobileTab.pinnedSpace(extensionID)
        if visibleBottomTabs.contains(pinnedTab) {
            selectedTab = pinnedTab
            popToRoot(in: pinnedTab)
        } else {
            push(.spaceDetail(extensionID))
        }
    }

    func openOrdinaryConversation(_ conversation: ConversationSelection) {
        if let assistantID = assistantConversation?.id, conversation.id == assistantID {
            openAssistant()
            return
        }
        selectedTab = .conversations
        sessionConversations[ordinaryRootRoute.slotID] = conversation
        setPath([], for: .conversations)
        if !conversation.isDraft {
            rememberLastOpenedConversation(conversation)
            rememberLastChatTab(.conversations)
        }
    }

    func pushLinkedConversation(_ conversation: ConversationSelection) {
        if let top = activeStack.last?.sessionChatRoute, sessionConversations[top.slotID]?.id == conversation.id {
            return
        }
        let route = SessionChatRoute()
        sessionConversations[route.slotID] = conversation
        push(.sessionChat(route))
        if !conversation.isDraft {
            rememberLastOpenedConversation(conversation)
        }
    }

    func replaceTopSessionChat(_ conversation: ConversationSelection, in tab: MobileTab? = nil) {
        let targetTab = tab ?? selectedTab
        var stack = path(for: targetTab)
        if targetTab == .conversations, stack.isEmpty {
            sessionConversations[ordinaryRootRoute.slotID] = conversation
            if !conversation.isDraft {
                rememberLastOpenedConversation(conversation)
                rememberLastChatTab(.conversations)
            }
            return
        }
        if let existingRoute = stack.last?.sessionChatRoute {
            sessionConversations[existingRoute.slotID] = conversation
        } else {
            let route = SessionChatRoute()
            sessionConversations[route.slotID] = conversation
            stack.append(.sessionChat(route))
            setPath(stack, for: targetTab)
        }
        if !conversation.isDraft {
            rememberLastOpenedConversation(conversation)
        }
    }

    func promoteSessionDraftInPlace(draftID: String, to updated: ConversationSelection) {
        for (slotID, existing) in sessionConversations where existing.id == draftID {
            sessionConversations[slotID] = updated
        }
        if assistantConversation?.id == draftID {
            assistantConversation = updated
        }
        if !updated.isDraft {
            sessionPromotionRevision += 1
            rememberLastOpenedConversation(updated)
            if selectedTab == .conversations {
                rememberLastChatTab(.conversations)
            }
        }
    }

    func updateSessionConversation(_ updated: ConversationSelection, for route: SessionChatRoute) {
        guard let existing = sessionConversations[route.slotID] else { return }
        let wasDraft = existing.isDraft
        sessionConversations[route.slotID] = updated
        if wasDraft, !updated.isDraft {
            sessionPromotionRevision += 1
            rememberLastOpenedConversation(updated)
            if selectedTab == .conversations {
                rememberLastChatTab(.conversations)
            }
        } else if !updated.isDraft, updated.title != existing.title {
            newSessionPreferences.updateLastConversationTitle(id: updated.id, title: updated.title, scope: currentAccountScope)
        }
    }

    func updateSessionConversationTitle(id: String, title: String) {
        for (slotID, existing) in sessionConversations where existing.id == id {
            var copy = existing
            copy.title = title
            sessionConversations[slotID] = copy
        }
        if var assistant = assistantConversation, assistant.id == id {
            assistant.title = title
            assistantConversation = assistant
        }
        newSessionPreferences.updateLastConversationTitle(id: id, title: title, scope: currentAccountScope)
    }

    func openFromSearch(_ conversation: ConversationSelection) {
        if let assistantID = assistantConversation?.id, conversation.id == assistantID {
            openAssistant()
            return
        }
        if !conversation.isDraft {
            rememberLastOpenedConversation(conversation)
            rememberLastChatTab(.conversations)
        }
        let targetTab = selectedTab
        var stack = path(for: targetTab)
        if targetTab == .conversations, stack.isEmpty {
            sessionConversations[ordinaryRootRoute.slotID] = conversation
            return
        }
        if let existingRoute = stack.last?.sessionChatRoute {
            sessionConversations[existingRoute.slotID] = conversation
        } else {
            let route = SessionChatRoute()
            sessionConversations[route.slotID] = conversation
            stack.append(.sessionChat(route))
            setPath(stack, for: targetTab)
        }
    }

    func openSidebarDestination(_ destination: HomeDestination) {
        switch destination {
        case .notes:
            selectedTab = .notes
            popToRoot(in: .notes)
        case .automations:
            selectedTab = .automations
            popToRoot(in: .automations)
        case .library:
            selectedTab = .library
            popToRoot(in: .library)
        default:
            guard activeStack.last != destination else { return }
            push(destination, in: selectedTab)
        }
    }

    func openTaskChat(taskID: String, in tab: MobileTab? = nil) {
        let targetTab = tab ?? selectedTab
        let stack = path(for: targetTab)
        if stack.last == .taskChat(taskID) {
            return
        }
        if stack.count >= 2, stack[stack.count - 2] == .taskChat(taskID) {
            pop(in: targetTab)
            return
        }
        push(.taskChat(taskID), in: targetTab)
    }

    func openTaskDetail(taskID: String, in tab: MobileTab? = nil) {
        let targetTab = tab ?? selectedTab
        let stack = path(for: targetTab)
        if stack.last == .taskDetail(taskID) {
            return
        }
        if stack.count >= 2, stack[stack.count - 2] == .taskDetail(taskID) {
            pop(in: targetTab)
            return
        }
        push(.taskDetail(taskID), in: targetTab)
    }

    func openPushTarget(_ target: MobilePushTarget, assistantConversationID: String?, defaultAgentID: String = "main") {
        switch target.kind {
        case "task", "task_chat":
            if let id = target.taskId, MobilePushClick.validID(id) {
                selectedTab = .more
                let opensChat = target.kind == "task_chat" || target.conversationId.map(MobilePushClick.validID) == true
                setPath(opensChat ? [.taskDetail(id), .taskChat(id)] : [.taskDetail(id)], for: .more)
            }
        case "automation_run":
            if let id = target.runId, MobilePushClick.validID(id) {
                selectedTab = .automations
                setPath([.libraryAutomationRun(id)], for: .automations)
            }
        case "chat", "browser_takeover":
            if let id = target.conversationId, MobilePushClick.validID(id) {
                if id == assistantConversationID || id == assistantConversation?.id {
                    selectedTab = .ada
                    setPath([], for: .ada)
                    rememberLastChatTab(.ada)
                } else {
                    openOrdinaryConversation(.existing(id: id, title: "", agentId: defaultAgentID))
                }
            }
        default:
            break
        }
    }

    func handoffAssistantDraft(_ text: String) {
        assistantDraftHandoff = AssistantDraftHandoff(
            text: text,
            caretOffset: AssistantOverviewDrafts.caretOffset(for: text)
        )
        selectedTab = .ada
        popToRoot(in: .ada)
    }

    func consumeAssistantDraftHandoff(id: UUID) {
        if assistantDraftHandoff?.id == id {
            assistantDraftHandoff = nil
        }
    }

    func clearAllStacksForGatewaySwitch() {
        tabPaths.removeAll()
        sessionConversations = [ordinaryRootRoute.slotID: makeInitialRootConversation()]
        assistantConversation = nil
        selectedTab = initialStartupTab()
        externalIntake = nil
        externalIntakeError = nil
        assistantDraftHandoff = nil
    }
}
