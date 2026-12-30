import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct MobileTabNavigationTests {
    private final class PreferencesFixture {
        let suiteName = "mobile-tab-navigation-test-\(UUID().uuidString)"
        let defaults: UserDefaults

        init() throws {
            defaults = try #require(UserDefaults(suiteName: suiteName))
        }

        deinit {
            defaults.removePersistentDomain(forName: suiteName)
        }
    }

    private let preferencesFixture: PreferencesFixture

    init() throws {
        preferencesFixture = try PreferencesFixture()
    }

    func makeAppState() -> AppState {
        AppState(newSessionPreferences: NewSessionPreferencesStore(defaults: preferencesFixture.defaults))
    }

    func makeAssistantRecord(conversationID: String = "ada-conv-1", displayName: String = "Ada") throws -> AssistantRecord {
        let json = """
        {"agentId":"assistant-1","conversationId":"\(conversationID)","state":"ready","displayName":"\(displayName)","appearance":"loopi","errorMessage":null}
        """
        return try JSONDecoder().decode(AssistantRecord.self, from: Data(json.utf8))
    }

    @Test func coldStartDefaultsToConversationComposerWithFiveTabsOrdered() {
        let state = makeAppState()
        #expect(state.selectedTab == .conversations)
        #expect(state.tabPaths.isEmpty)
        #expect(state.activeSessionConversation?.isDraft == true)
        #expect(state.visibleBottomTabs == [.conversations, .ada, .notes, .automations, .more])
        #expect(MobileTab.coreTabs == [.ada, .conversations, .notes, .automations, .library])
        #expect(MobileTab.ada.accessibilityID == "bottom-tab-ada")
        #expect(MobileTab.conversations.accessibilityID == "bottom-tab-conversations")
        #expect(MobileTab.notes.accessibilityID == "bottom-tab-notes")
        #expect(MobileTab.automations.accessibilityID == "bottom-tab-automations")
        #expect(MobileTab.library.accessibilityID == "bottom-tab-library")
        #expect(MobileTab.pinnedSpace("space-1").accessibilityID == "bottom-tab-space-space-1")
    }

    @Test func restoredLegacyOrderUsesFiveTabDefault() {
        let state = makeAppState()
        var layout = SpacesLayout.empty
        layout.mobileTabOrder = ["conversations", "notes", "library"]

        state.spacesLayout = layout

        #expect(state.visibleBottomTabs == [.conversations, .ada, .notes, .automations, .more])
        #expect(state.relocatedCoreTabs == [.library])
    }

    @Test func quickPinReplacesTheShortcutAndKeepsTheFiveTabDock() throws {
        let state = makeAppState()
        let tabs = state.visibleBottomTabs
        #expect(BottomTabLayoutEditor.shortcutReplacementTargets(visibleTabs: tabs, incoming: .library) == [.notes, .automations])
        #expect(BottomTabLayoutEditor.replaceShortcut(
            in: .empty, visibleTabs: tabs, incoming: .library, target: .conversations
        ) == nil)
        state.spacesLayout = try #require(BottomTabLayoutEditor.replaceShortcut(
            in: .empty, visibleTabs: tabs, incoming: .library, target: .notes
        ))
        #expect(state.spacesLayout.mobileTabOrder == ["conversations", "library", "automations", "more"])
        let pinned = state.visibleBottomTabs
        #expect(pinned == [.conversations, .ada, .library, .automations, .more])
        state.spacesLayout = try #require(BottomTabLayoutEditor.replaceShortcut(
            in: state.spacesLayout, visibleTabs: pinned, incoming: .notes, target: .library
        ))
        #expect(state.visibleBottomTabs == tabs)
    }

    @Test func linkedConversationReturnsToOriginalConversation() {
        let state = makeAppState()
        state.openConversation(id: "source", title: "Source", agentId: "main")
        let original = state.activeStack
        state.pushLinkedConversation(.existing(id: "target", title: "Target", agentId: "main"))
        #expect(state.activeStack.count == 1)
        #expect(state.activeConversation?.id == "target")
        state.pop()
        #expect(state.activeStack == original)
        #expect(state.activeConversation?.id == "source")
    }

    @Test func switchingTabsPreservesIndependentStacksAndActiveRetapBehavior() {
        let state = makeAppState()
        state.openTaskChat(taskID: "task-child-1", in: .conversations)
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations) == [.taskChat("task-child-1")])

        state.switchTab(.more)
        state.push(.projectDetail("proj-1"), in: .more)
        #expect(state.selectedTab == .more)
        #expect(state.path(for: .more) == [.projectDetail("proj-1")])
        #expect(state.path(for: .conversations) == [.taskChat("task-child-1")])

        state.switchTab(.notes)
        state.push(.noteDetail("note-1"), in: .notes)
        #expect(state.path(for: .more) == [.projectDetail("proj-1")])
        #expect(state.path(for: .notes) == [.noteDetail("note-1")])

        state.switchTab(.conversations)
        #expect(state.path(for: .conversations) == [.taskChat("task-child-1")])
        #expect(state.retapRevision(for: .conversations) == 0)

        // Active tab re-tap when non-empty pops to root.
        state.switchTab(.conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.retapRevision(for: .conversations) == 0)

        // Active tab re-tap at root bumps retap revision for scroll-to-top / section reset.
        state.switchTab(.conversations)
        #expect(state.retapRevision(for: .conversations) == 1)
        #expect(state.retapRevision(for: .more) == 0)
        #expect(state.retapRevision(for: .notes) == 0)
    }

    @Test func ordinarySessionChatLivesAtConversationsRootAndReusesTheSlot() throws {
        let state = makeAppState()
        let ada = try makeAssistantRecord(conversationID: "ada-conv-1")
        state.syncAssistant(ada)
        #expect(state.assistantConversation?.id == "ada-conv-1")

        // Start in more with a deep route; opening an ordinary chat switches to Conversations tab without disturbing Ada or more.
        state.switchTab(.more)
        state.push(.projectDetail("proj-9"), in: .more)

        let chatA = ConversationSelection.existing(id: "chat-a", title: "Chat A", agentId: "main")
        state.openOrdinaryConversation(chatA)
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .more) == [.projectDetail("proj-9")])
        #expect(state.path(for: .ada).isEmpty)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionConversation?.id == "chat-a")
        #expect(state.assistantConversation?.id == "ada-conv-1")
        #expect(!state.isShowingAdaRoot)

        // Switching to ordinary chat B replaces top in-place instead of growing the stack.
        let initialSlot = state.activeSessionRoute
        let chatB = ConversationSelection.existing(id: "chat-b", title: "Chat B", agentId: "coder")
        state.openOrdinaryConversation(chatB)
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionRoute == initialSlot)
        #expect(state.activeSessionConversation?.id == "chat-b")
        #expect(state.assistantConversation?.id == "ada-conv-1")

        // In-chat top-right switcher also replaces top .sessionChat on conversations stack.
        let chatC = ConversationSelection.existing(id: "chat-c", title: "Chat C", agentId: "main")
        state.replaceTopSessionChat(chatC, in: .conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionRoute == initialSlot)
        #expect(state.activeSessionConversation?.id == "chat-c")

        // Popping the root keeps the selected conversation.
        state.pop(in: .conversations)
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionConversation?.id == "chat-c")
        #expect(state.assistantConversation?.id == "ada-conv-1")
        #expect(state.sessionConversations.count == 1)

        // Selecting Ada via openOrdinaryConversation routes directly to Ada root.
        let adaSelection = ConversationSelection.existing(id: "ada-conv-1", title: "Ada", agentId: "assistant-1")
        state.openOrdinaryConversation(adaSelection)
        #expect(state.selectedTab == .ada)
        #expect(state.path(for: .ada).isEmpty)
        #expect(state.isShowingAdaRoot)
    }

    @Test func draftPromotionUpdatesConversationsStackInPlaceWithoutChangingRouteSlot() throws {
        let state = makeAppState()
        state.switchTab(.library)
        state.startConversation(agentId: "main")
        let initialRoute = state.activeSessionRoute
        let initialConversation = state.activeSessionConversation
        #expect(state.selectedTab == .conversations)
        #expect(initialRoute != nil)
        #expect(initialConversation?.isDraft == true)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.path(for: .ada).isEmpty)

        let draftID = initialConversation?.id ?? ""
        let promoted = initialConversation?.materialized(transcriptId: "tr-100")
        let previousPromotionRevision = state.sessionPromotionRevision
        try state.promoteSessionDraftInPlace(draftID: draftID, to: #require(promoted))

        #expect(state.selectedTab == .conversations)
        #expect(state.activeSessionRoute == initialRoute)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionConversation?.isDraft == false)
        #expect(state.activeSessionConversation?.transcriptId == "tr-100")
        #expect(state.sessionPromotionRevision == previousPromotionRevision + 1)
    }

    @Test func openFromSearchPreservesSearchPredecessorAndRoutesAdaToRoot() throws {
        let state = makeAppState()
        try state.syncAssistant(makeAssistantRecord(conversationID: "ada-conv-1"))
        state.switchTab(.notes)
        state.openSidebarDestination(.conversationSearch)
        #expect(state.path(for: .notes) == [.conversationSearch])

        // Opening an ordinary conversation pushes above .conversationSearch on the current tab.
        let ordinary = ConversationSelection.existing(id: "chat-search-1", title: "Search Hit", agentId: "main")
        state.openFromSearch(ordinary)
        #expect(state.selectedTab == .notes)
        #expect(state.path(for: .notes).count == 2)
        #expect(state.path(for: .notes).first == .conversationSearch)
        #expect(state.activeSessionConversation?.id == "chat-search-1")

        // Switching inside that search-opened SessionChat replaces top in-place above .conversationSearch.
        let switched = ConversationSelection.existing(id: "chat-search-2", title: "Switched Hit", agentId: "main")
        state.replaceTopSessionChat(switched, in: .notes)
        #expect(state.path(for: .notes).count == 2)
        #expect(state.path(for: .notes).first == .conversationSearch)
        #expect(state.activeSessionConversation?.id == "chat-search-2")

        // Back returns to ConversationSearch.
        state.pop(in: .notes)
        #expect(state.path(for: .notes) == [.conversationSearch])

        // Clicking Ada from search switches to Ada root with empty Ada stack.
        let adaSelection = ConversationSelection.existing(id: "ada-conv-1", title: "Ada", agentId: "assistant-1")
        state.openFromSearch(adaSelection)
        #expect(state.selectedTab == .ada)
        #expect(state.path(for: .ada).isEmpty)
        #expect(state.isShowingAdaRoot)
    }

    @Test func flattenedSidebarDestinationsPushOntoActiveTabWithCategoryDeepLinks() {
        let state = makeAppState()
        state.switchTab(.library)

        // All 6 flattened capability categories route with exact initialCategory.
        for category in ["plugins", "skills", "connections", "devices", "agents", "channels"] {
            state.popToRoot(in: .library)
            state.openSidebarDestination(.capabilities(initialCategory: category))
            #expect(state.selectedTab == .library)
            #expect(state.path(for: .library) == [.capabilities(initialCategory: category)])
        }

        // Duplicate top capability destination is ignored.
        state.openSidebarDestination(.capabilities(initialCategory: "channels"))
        #expect(state.path(for: .library) == [.capabilities(initialCategory: "channels")])

        // Workspace & Me flattened entries push cleanly onto active tab; automations switches to its root tab.
        state.popToRoot(in: .library)
        state.openSidebarDestination(.automations)
        #expect(state.selectedTab == .automations)
        #expect(state.path(for: .automations).isEmpty)

        state.switchTab(.library)
        state.openSidebarDestination(.shareCenter)
        state.openSidebarDestination(.aboutYou)
        state.openSidebarDestination(.userGoals)
        #expect(state.selectedTab == .library)
        #expect(state.path(for: .library) == [.shareCenter, .aboutYou, .userGoals])

        // All conversations opens history on the active tab without replacing its root.
        state.openSidebarDestination(.conversations)
        #expect(state.selectedTab == .library)
        #expect(state.path(for: .library).last == .conversations)
    }

    @Test func deletingOrUnavailableOrdinaryChatPopsBackToConversationsRootWithoutAffectingAda() throws {
        let state = makeAppState()
        try state.syncAssistant(makeAssistantRecord(conversationID: "ada-conv-1"))
        state.openConversation(id: "chat-delete-me", title: "Temp", agentId: "main")
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations).isEmpty)

        state.conversationUnavailable("chat-delete-me")
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionConversation?.isDraft == true)
        #expect(state.assistantConversation?.id == "ada-conv-1")

        // Ada's assistant conversation is never dropped by conversationUnavailable.
        state.conversationUnavailable("ada-conv-1")
        #expect(state.assistantConversation?.id == "ada-conv-1")
    }

    @Test func conversationsChildTaskPushPopAndTaskLoopPrevention() {
        let state = makeAppState()

        // Child task row in ConversationsView pushes onto .conversations stack and pops cleanly back to root.
        state.switchTab(.conversations)
        state.openTaskChat(taskID: "task-child-42", in: .conversations)
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations) == [.taskChat("task-child-42")])
        state.pop(in: .conversations)
        #expect(state.path(for: .conversations).isEmpty)

        state.switchTab(.more)
        state.openTaskChat(taskID: "task-42")
        state.openTaskDetail(taskID: "task-42")
        #expect(state.path(for: .more) == [.taskChat("task-42"), .taskDetail("task-42")])

        // Tapping "Continue Task" from TaskDetail pops back to existing TaskChat instead of duplicating.
        state.openTaskChat(taskID: "task-42")
        #expect(state.path(for: .more) == [.taskChat("task-42")])

        // Same loop prevention in reverse: TaskDetail -> TaskChat -> TaskDetail pops back to TaskDetail.
        state.popToRoot(in: .more)
        state.openTaskDetail(taskID: "task-99")
        state.openTaskChat(taskID: "task-99")
        state.openTaskDetail(taskID: "task-99")
        #expect(state.path(for: .more) == [.taskDetail("task-99")])
    }
}
