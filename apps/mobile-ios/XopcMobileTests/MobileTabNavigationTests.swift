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

    private func makeAppState() -> AppState {
        AppState(newSessionPreferences: NewSessionPreferencesStore(defaults: preferencesFixture.defaults))
    }

    private func makeAssistantRecord(conversationID: String = "ada-conv-1", displayName: String = "Ada") throws -> AssistantRecord {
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

extension MobileTabNavigationTests {
    @Test func pushNotificationsSynthesizeExpectedTabStacks() throws {
        let state = makeAppState()
        let ada = try makeAssistantRecord(conversationID: "ada-conv-1")
        state.syncAssistant(ada)

        state.openPushTarget(MobilePushTarget(kind: "task", taskId: "task-7"), assistantConversationID: ada.conversationId)
        #expect(state.selectedTab == .more)
        #expect(state.path(for: .more) == [.taskDetail("task-7")])

        state.openPushTarget(
            MobilePushTarget(kind: "task", taskId: "task-8", conversationId: "task-conversation-8"),
            assistantConversationID: ada.conversationId
        )
        #expect(state.path(for: .more) == [.taskDetail("task-8"), .taskChat("task-8")])
        state.pop()
        #expect(state.activeStack == [.taskDetail("task-8")])

        state.openPushTarget(MobilePushTarget(kind: "task_chat", taskId: "task-9"), assistantConversationID: ada.conversationId)
        #expect(state.activeStack == [.taskDetail("task-9"), .taskChat("task-9")])

        // Automation run synthesizes [libraryAutomationRun] on automations tab.
        state.openPushTarget(MobilePushTarget(kind: "automation_run", runId: "run-9"), assistantConversationID: ada.conversationId)
        #expect(state.selectedTab == .automations)
        #expect(state.path(for: .automations) == [.libraryAutomationRun("run-9")])

        // Ordinary chat push synthesizes [sessionChat] on conversations tab.
        state.openPushTarget(MobilePushTarget(kind: "chat", conversationId: "chat-push-1"), assistantConversationID: ada.conversationId)
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.path(for: .ada).isEmpty)
        #expect(state.activeSessionConversation?.id == "chat-push-1")

        // Assistant push lands directly on Ada root with empty stack.
        state.openPushTarget(MobilePushTarget(kind: "chat", conversationId: "ada-conv-1"), assistantConversationID: ada.conversationId)
        #expect(state.selectedTab == .ada)
        #expect(state.path(for: .ada).isEmpty)
        #expect(state.isShowingAdaRoot)
    }

    @Test func clearAllStacksForGatewaySwitchResetsTabsAndStartsADraft() throws {
        let state = makeAppState()
        try state.syncAssistant(makeAssistantRecord(conversationID: "ada-conv-1"))
        state.openConversation(id: "chat-1", title: "One", agentId: "main")
        state.switchTab(.more)
        state.push(.projectDetail("proj-1"), in: .more)
        state.switchTab(.notes)
        state.push(.noteDetail("note-1"), in: .notes)
        state.switchTab(.library)
        state.push(.shareCenter, in: .library)

        // Switching while the scope has a remembered conversation restores it and clears other stacks.
        state.clearAllStacksForGatewaySwitch()
        #expect(state.selectedTab == .conversations)
        #expect(state.tabPaths.isEmpty)
        #expect(state.sessionConversations.count == 1)
        #expect(state.assistantConversation == nil)
        #expect(state.activeSessionConversation?.id == "chat-1")
        #expect(state.activeSessionConversation?.isDraft == false)

        // Switching to a fresh scope without a remembered conversation falls back to a blank draft.
        state.clearRememberedConversation(matchingID: "chat-1")
        state.clearAllStacksForGatewaySwitch()
        #expect(state.selectedTab == .conversations)
        #expect(state.activeSessionConversation?.isDraft == true)
    }

    @Test func appShellMountsFiveTabStacksAndFlattenedSidebar() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("XopcMobile/App", isDirectory: true)
        let appRoot = try String(contentsOf: root.appendingPathComponent("AppRootView.swift"), encoding: .utf8)
        let tabBar = try String(contentsOf: root.appendingPathComponent("FloatingTabBar.swift"), encoding: .utf8)
        let composer = try String(
            contentsOf: root.deletingLastPathComponent().appendingPathComponent("Features/Assistant/AssistantComposer.swift"),
            encoding: .utf8
        )
        let sidebar = try String(contentsOf: root.appendingPathComponent("ChatSidebarView.swift"), encoding: .utf8)
        #expect(!appRoot.contains("reopenSidebar"))
        #expect(appRoot.contains("FloatingTabBar("))
        #expect(appRoot.contains(".safeAreaInset(edge: .bottom, spacing: 0)"))
        #expect(appRoot.contains("tabStack(for: .conversations)"))
        #expect(appRoot.contains("ShareCenterView("))
        #expect(appRoot.contains("initialCategory: initialCategory"))
        #expect(!tabBar.contains(".background(mobileTheme.panel, in: Capsule())"))
        #expect(tabBar.contains("floatingBackdrop"))
        #expect(tabBar.contains("LinearGradient("))
        #expect(tabBar.contains(".ignoresSafeArea(edges: .bottom)"))
        #expect(!tabBar.contains("mobileBottomEdgeFade"))
        #expect(composer.contains(".mobileDockControlSurface(mobileTheme,"))
        #expect(!tabBar.contains(".regularMaterial"))
        #expect(!composer.contains(".regularMaterial"))
        #expect(tabBar.contains("accessibilityReduceMotion"))
        #expect(tabBar.contains("ChatDockConversations"))
        #expect(tabBar.contains("MoreAutomations"))
        #expect(tabBar.contains("ChatDockLibrary"))
        #expect(tabBar.contains("ChatDockMore"))
        #expect(tabBar.contains(".accessibilityLabel(Text(verbatim: title))"))
        #expect(sidebar.contains("LazyVStack"))
        #expect(sidebar.contains("action: onLoadMore"))
        #expect(sidebar.contains(".onAppear {\n                    if isPresented {\n                        onLoadMore()"))
        #expect(!sidebar.contains("CapabilityCategory.allCases"))
        #expect(appRoot.contains("moreCard(\"分享中心\", icon: \"MoreShare\""))
        #expect(appRoot.contains("moreCard(\"目标\", icon: \"MoreGoals\""))
        #expect(appRoot.contains("moreCard(\"关于我\", icon: \"MoreProfile\""))
    }

    @Test func sidebarFollowsTravelAndRespectsReversalAndReducedMotion() {
        #expect(!ChatSidebarSlide.shouldSwitch(travel: 23, speed: 800, width: 350))
        #expect(ChatSidebarSlide.shouldSwitch(travel: 24, speed: 550, width: 350))
        #expect(ChatSidebarSlide.shouldSwitch(travel: 96, speed: 0, width: 350))
        #expect(!ChatSidebarSlide.shouldSwitch(travel: 140, speed: -700, width: 350))
        let slide = ChatSidebarSlide(from: 0.4, target: 1, velocity: 0, reduceMotion: false, start: 10)
        #expect(slide.duration < MobileMotion.standardDuration)
        #expect(slide.position(at: 10) == 0.4)
        let interrupted = slide.position(at: 10 + slide.duration / 2)
        #expect(interrupted > 0.4 && interrupted < 1)
        #expect(slide.position(at: 11) == 1)
        let reduced = ChatSidebarSlide(from: interrupted, target: 0, velocity: -1, reduceMotion: true, start: 11)
        #expect(reduced.position(at: 11) == 0)
    }

    @Test func horizontalLeftSwipeRequiresLeftwardIntentAndEnoughTravel() {
        func begins(_ horizontal: CGFloat, _ vertical: CGFloat, canScrollRight: Bool = false) -> Bool {
            HorizontalSwipeDecision.shouldBegin(
                offset: CGPoint(x: horizontal, y: vertical), leftOnly: true, rightOnly: false,
                canScrollLeft: false, canScrollRight: canScrollRight
            )
        }

        #expect(begins(-40, 12))
        #expect(!begins(40, 0))
        #expect(!begins(-20, 26))
        #expect(!begins(-40, 0, canScrollRight: true))
        #expect(HorizontalSwipeDecision.shouldCommit(distance: -64, speed: 0))
        #expect(HorizontalSwipeDecision.shouldCommit(distance: -24, speed: -550))
        #expect(!HorizontalSwipeDecision.shouldCommit(distance: -23, speed: -800))
        #expect(!HorizontalSwipeDecision.shouldCommit(distance: -40, speed: 600))
    }

    @Test func horizontalSwipeCaptureArbitratesCleanlyWithoutSimultaneousScrollOrTapLeaks() throws {
        // Right-only sidebar swipe requires predominantly horizontal rightward drag and respects horizontal scroll.
        #expect(HorizontalSwipeDecision.shouldBegin(offset: CGPoint(x: 40, y: 12), leftOnly: false, rightOnly: true, canScrollLeft: false, canScrollRight: false))
        #expect(!HorizontalSwipeDecision.shouldBegin(offset: CGPoint(x: -40, y: 0), leftOnly: false, rightOnly: true, canScrollLeft: false, canScrollRight: false))
        #expect(!HorizontalSwipeDecision.shouldBegin(offset: CGPoint(x: 20, y: 24), leftOnly: false, rightOnly: true, canScrollLeft: false, canScrollRight: false))
        #expect(!HorizontalSwipeDecision.shouldBegin(offset: CGPoint(x: 40, y: 0), leftOnly: false, rightOnly: true, canScrollLeft: true, canScrollRight: false))

        // Horizontal scroll yields to right-only sidebar swipe once scrolled to left edge.
        #expect(HorizontalSwipeDecision.horizontalScrollCanConsumeSwipe(leftOnly: false, rightOnly: true, canScrollLeft: true, canScrollRight: false))
        #expect(!HorizontalSwipeDecision.horizontalScrollCanConsumeSwipe(leftOnly: false, rightOnly: true, canScrollLeft: false, canScrollRight: true))

        let coreViews = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("XopcMobile/Core/Views", isDirectory: true)
        let segmented = try String(contentsOf: coreViews.appendingPathComponent("SegmentedTabs.swift"), encoding: .utf8)
        #expect(segmented.contains("shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer"))
        #expect(segmented.contains("shouldRequireFailureOf other: UIGestureRecognizer"))
        #expect(segmented.contains("isExcludedInteractiveControl"))
    }

    @Test func deletingCurrentConversationSwitchesToFreshDraftAndRenameUpdatesOpenTitle() {
        let state = makeAppState()
        state.openConversation(id: "conv-root", title: "Old Title", agentId: "coder")
        state.updateConversationTitle(id: "conv-root", title: "New Title")
        #expect(state.activeSessionConversation?.title == "New Title")

        state.replaceDeletedConversationWithNewDraft("conv-root", defaultAgentId: "main")
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .conversations).isEmpty)
        #expect(state.activeSessionConversation?.isDraft == true)
        #expect(state.activeSessionConversation?.id != "conv-root")
        #expect(state.activeSessionConversation?.agentId == "coder")

        // Deleting a currently active pushed session on another tab also switches to a fresh ordinary draft.
        state.switchTab(.notes)
        state.pushLinkedConversation(.existing(id: "conv-pushed", title: "Pushed", agentId: "main"))
        #expect(state.activeConversation?.id == "conv-pushed")
        state.replaceDeletedConversationWithNewDraft("conv-pushed", defaultAgentId: "main")
        #expect(state.selectedTab == .conversations)
        #expect(state.path(for: .notes).isEmpty)
        #expect(state.activeSessionConversation?.isDraft == true)
        #expect(state.activeSessionConversation?.id != "conv-pushed")
    }
}
