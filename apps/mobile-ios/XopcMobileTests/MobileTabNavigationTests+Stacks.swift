import Foundation
import Testing
@testable import XopcMobile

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
        #expect(appRoot.contains("private var rootChatReservesTabBar: Bool"))
        #expect(appRoot.contains("guard rootChatReservesTabBar else"))
        #expect(appRoot.contains("showsComplianceNotice: !rootChatReservesTabBar"))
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
        #expect(tabBar.contains("ChatDockNotes"))
        #expect(tabBar.contains("MoreAutomations"))
        #expect(tabBar.contains("ChatDockLibrary"))
        #expect(tabBar.contains("ChatDockMore"))
        #expect(!tabBar.contains("dotBadge("))
        #expect(tabBar.contains(".accessibilityLabel(Text(verbatim: title))"))
        #expect(sidebar.contains("LazyVStack"))
        #expect(sidebar.contains("action: onLoadMore"))
        #expect(sidebar.contains(".onAppear {\n                    if isPresented {\n                        onLoadMore()"))
        #expect(!sidebar.contains("CapabilityCategory.allCases"))
        #expect(appRoot.contains("moreCard(\"分享中心\", icon: \"MoreShare\""))
        #expect(!appRoot.contains("moreCard(\"目标\", icon: \"MoreGoals\""))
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
