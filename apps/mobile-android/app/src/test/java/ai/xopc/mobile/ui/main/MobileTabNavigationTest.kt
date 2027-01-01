package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpacesLayout
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileTabNavigationTest {

  @Test
  fun coreTabsContainFiveFixedSlotsInCanonicalOrder() {
    assertEquals(
      listOf(
        MobileTab.Ada,
        MobileTab.Conversations,
        MobileTab.Notes,
        MobileTab.Automations,
        MobileTab.Library,
      ),
      MobileTab.coreTabs,
    )
    val defaults = MobileNavSnapshot.defaultStacks()
    assertEquals(6, defaults.size)
    for (tab in MobileTab.coreTabs) {
      assertTrue("Default stack for ${tab.key} must exist and start empty", defaults[tab]?.isEmpty() == true)
    }
  }

  @Test
  fun coldStartDefaultsToConversationRootWithFiveVisibleTabsAndSwipe() {
    val nav = MobileNavSnapshot()
    assertEquals(MobileTab.Conversations, nav.selectedTab)
    assertEquals(listOf(MobileTab.Conversations, MobileTab.Ada, MobileTab.Notes, MobileTab.Automations, MobileTab.More),
      MobileTab.primaryTabs)
    val defaultLayout = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = SpacesLayout.Empty,
      installedExtensionIds = emptySet(),
      preferFourCoreTabs = true,
    )
    assertEquals(MobileTab.primaryTabs, defaultLayout.visibleBottomTabs)
    assertTrue(nav.isAtRoot)
    assertFalse(nav.sidebarOpen)
    assertTrue(nav.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))
    assertTrue(nav.allowSidebarEdgeSwipe(fullScreenOverlayActive = false))
    assertFalse(nav.shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = false))
  }

  @Test
  fun restoredLegacyOrderUsesFiveTabDefault() {
    val layout = SpacesLayout.Empty.copy(mobileTabOrder = listOf("conversations", "notes", "library"))

    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, emptySet(), preferFourCoreTabs = true)

    assertEquals(
      listOf(MobileTab.Conversations, MobileTab.Ada, MobileTab.Notes, MobileTab.Automations, MobileTab.More),
      resolved.visibleBottomTabs,
    )
    assertEquals(listOf(ReplaceableMobileTab.Library), resolved.relocatedCoreTabs)
  }

  @Test
  fun quickPinReplacesTheShortcutAndKeepsTheFiveTabDock() {
    val tabs = MobileTab.primaryTabs
    val library = ReplaceableMobileTab.Library
    val notes = ReplaceableMobileTab.Notes
    val automations = ReplaceableMobileTab.Automations
    assertEquals(listOf(notes, automations), BottomTabLayoutEditor.shortcutReplacementTargets(tabs, library))
    assertNull(BottomTabLayoutEditor.replaceShortcut(SpacesLayout.Empty, tabs, library, ReplaceableMobileTab.Conversations))
    val layout = requireNotNull(BottomTabLayoutEditor.replaceShortcut(SpacesLayout.Empty, tabs, library, notes))
    assertEquals(listOf("conversations", "library", "automations", "more"), layout.mobileTabOrder)
    val pinned = SpaceScheduleResolver.resolveMobileTabLayout(layout, emptySet(), preferFourCoreTabs = true).visibleBottomTabs
    assertEquals(listOf(MobileTab.Conversations, MobileTab.Ada, MobileTab.Library, MobileTab.Automations, MobileTab.More), pinned)
    val restored = requireNotNull(BottomTabLayoutEditor.replaceShortcut(layout, pinned, notes, library))
    assertEquals(tabs, SpaceScheduleResolver.resolveMobileTabLayout(restored, emptySet(), preferFourCoreTabs = true).visibleBottomTabs)
  }

  @Test
  fun bottomTabBarAndSidebarSwipeFollowIronRules() {
    val root = MobileNavSnapshot(selectedTab = MobileTab.Ada)
    // IME hides bottom tab bar immediately
    assertFalse(root.showBottomTabBar(imeVisible = true, fullScreenOverlayActive = false))
    // Full-screen overlay hides both bottom bar and edge swipe
    assertFalse(root.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = true))
    assertFalse(root.allowSidebarEdgeSwipe(fullScreenOverlayActive = true))

    // Conversations root shows bottom tab bar and allows left-edge sidebar swipe
    val conversationsRoot = root.selectTab(MobileTab.Conversations)
    assertTrue(conversationsRoot.isAtRoot)
    assertTrue(conversationsRoot.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))
    assertTrue(conversationsRoot.allowSidebarEdgeSwipe(fullScreenOverlayActive = false))

    // Entering any L1 screen forces bottom tab bar hidden and disables sidebar edge swipe
    val pushed = conversationsRoot.openOrdinaryChat(conversationId = "chat-1").push(MobileRoute.ConversationSearch())
    assertEquals(MobileTab.Conversations, pushed.selectedTab)
    assertFalse(pushed.isAtRoot)
    assertFalse(pushed.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))
    assertFalse(pushed.allowSidebarEdgeSwipe(fullScreenOverlayActive = false))
  }

  @Test
  fun tabSwitchingPreservesIndependentStacksAcrossAllCoreTabs() {
    var nav = MobileNavSnapshot()
    nav = nav.selectTab(MobileTab.Conversations)
      .openOrdinaryChat(conversationId = "conv-1", title = "Chat 1")

    nav = nav.selectTab(MobileTab.More)
      .push(MobileRoute.ProjectDetail("proj-1"))
      .push(MobileRoute.ProjectChat("proj-1", "conv-p1"))

    nav = nav.selectTab(MobileTab.Notes)
      .push(MobileRoute.NoteDetail("note-1"))

    nav = nav.selectTab(MobileTab.Library)
      .push(MobileRoute.SpaceDetail("space-1"))

    nav = nav.selectTab(MobileTab.Ada)
    assertTrue(nav.activeStack.isEmpty())
    assertTrue(nav.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))

    // Returning to Conversations restores its open SessionChat intact
    nav = nav.selectTab(MobileTab.Conversations)
    assertEquals(1, nav.activeStack.size)
    assertEquals("conv-1", (nav.topRoute as MobileRoute.SessionChat).conversationId)
    assertTrue(nav.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))

    // Returning to More restores its deep stack intact
    nav = nav.selectTab(MobileTab.More)
    assertEquals(
      listOf(MobileRoute.ProjectDetail("proj-1"), MobileRoute.ProjectChat("proj-1", "conv-p1")),
      nav.activeStack,
    )
    assertFalse(nav.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))

    // Notes & Library stacks also remain intact
    assertEquals(listOf(MobileRoute.NoteDetail("note-1")), nav.stackFor(MobileTab.Notes))
    assertEquals(listOf(MobileRoute.SpaceDetail("space-1")), nav.stackFor(MobileTab.Library))
  }

  @Test
  fun activeRetapPopsToRootOrTriggersScrollToTopAtRoot() {
    var nav = MobileNavSnapshot().openOrdinaryChat(conversationId = "chat-1")
    assertEquals(1, nav.activeStack.size)
    assertEquals(0, nav.scrollToTopRevision(MobileTab.Conversations))

    // Active re-tap pops a subpage, keeping the conversation root.
    nav = nav.push(MobileRoute.ConversationSearch()).selectTab(MobileTab.Conversations)
    assertEquals("chat-1", (nav.topRoute as MobileRoute.SessionChat).conversationId)
    assertEquals(0, nav.scrollToTopRevision(MobileTab.Conversations))

    // Active re-tap already at root increments scroll-to-top signal
    nav = nav.selectTab(MobileTab.Conversations)
    assertEquals("chat-1", (nav.topRoute as MobileRoute.SessionChat).conversationId)
    assertEquals(1, nav.scrollToTopRevision(MobileTab.Conversations))
    assertEquals(0, nav.scrollToTopRevision(MobileTab.Ada))
  }

  @Test
  fun ordinaryChatSwitchesToConversationsAndReplacesTopSessionChatWithoutStacking() {
    var nav = MobileNavSnapshot()
      .selectTab(MobileTab.More)
      .push(MobileRoute.ProjectDetail("proj-1"))
      .setSidebarOpen(true)

    // Opening ordinary chat A from More switches to Conversations and protects More & Ada stacks
    nav = nav.openOrdinaryChat(conversationId = "chat-a", title = "Chat A")
    assertEquals(MobileTab.Conversations, nav.selectedTab)
    assertFalse(nav.sidebarOpen)
    assertEquals(1, nav.activeStack.size)
    assertEquals("chat-a", (nav.topRoute as MobileRoute.SessionChat).conversationId)
    assertTrue(nav.stackFor(MobileTab.Ada).isEmpty())
    assertEquals(listOf(MobileRoute.ProjectDetail("proj-1")), nav.stackFor(MobileTab.More))

    // Continuous switch A -> B -> C replaces top SessionChat on Conversations stack (depth stays 1)
    nav = nav.switchOrdinaryChat(conversationId = "chat-b", title = "Chat B")
    nav = nav.openOrdinaryChat(conversationId = "chat-c", title = "Chat C")
    assertEquals(MobileTab.Conversations, nav.selectedTab)
    assertEquals(1, nav.activeStack.size)
    assertEquals("chat-c", (nav.topRoute as MobileRoute.SessionChat).conversationId)

    // Back from the ordinary conversation root follows the system action.
    val back = nav.handleBack(hasTransientUi = false)
    assertEquals(BackAction.SystemBack, back.action)
    assertEquals(MobileTab.Conversations, back.state.selectedTab)
    assertEquals("chat-c", (back.state.topRoute as MobileRoute.SessionChat).conversationId)
    assertTrue(back.state.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))
  }

  @Test
  fun draftPromotionUpdatesTopSessionChatOnConversationsStackInPlace() {
    var nav = MobileNavSnapshot()
      .openOrdinaryChat(conversationId = null, draftId = "draft-123", agentId = "coder")
    assertEquals(MobileTab.Conversations, nav.selectedTab)
    val before = nav.topRoute as MobileRoute.SessionChat
    assertEquals("draft-123", before.effectiveConversationId)
    val originalKey = before.routeKey

    nav = nav.promoteSessionDraftInPlace("draft-123", "server-uuid-999", title = "Hello")
    val after = nav.topRoute as MobileRoute.SessionChat
    assertEquals(MobileTab.Conversations, nav.selectedTab)
    assertEquals(1, nav.activeStack.size)
    assertEquals("server-uuid-999", after.conversationId)
    assertNull(after.draftId)
    assertEquals("Hello", after.title)
    assertEquals("Instance routeKey must remain stable during draft promotion", originalKey, after.routeKey)
  }

  @Test
  fun openFromSearchPreservesSearchPredecessorSupportsInPlaceSwitchAndJumpsToAdaForAssistant() {
    var nav = MobileNavSnapshot()
      .selectTab(MobileTab.Notes)
      .setSidebarOpen(true)
      .openSidebarTool(MobileRoute.ConversationSearch())

    assertEquals(MobileTab.Notes, nav.selectedTab)
    assertEquals(listOf(MobileRoute.ConversationSearch()), nav.activeStack)

    // Selecting ordinary chat from search pushes on top of ConversationSearch
    nav = nav.openFromSearch(conversationId = "chat-hit", isAssistant = false, title = "Hit")
    assertEquals(MobileTab.Notes, nav.selectedTab)
    assertEquals(2, nav.activeStack.size)
    assertTrue(nav.activeStack[0] is MobileRoute.ConversationSearch)
    assertEquals("chat-hit", (nav.activeStack[1] as MobileRoute.SessionChat).conversationId)

    // Switching ordinary chat inside SessionChat opened from search replaces top in-place on Notes stack
    nav = nav.switchOrdinaryChat(conversationId = "chat-alt", title = "Alt")
    assertEquals(MobileTab.Notes, nav.selectedTab)
    assertEquals(2, nav.activeStack.size)
    assertTrue(nav.activeStack[0] is MobileRoute.ConversationSearch)
    assertEquals("chat-alt", (nav.activeStack[1] as MobileRoute.SessionChat).conversationId)

    // Back returns to ConversationSearch first
    val backToSearch = nav.handleBack(hasTransientUi = false).state
    assertEquals(listOf(MobileRoute.ConversationSearch()), backToSearch.activeStack)

    // Selecting Ada from search jumps to Ada root with empty adaStack
    val jumped = backToSearch.openFromSearch(conversationId = "ada-id", isAssistant = true)
    assertEquals(MobileTab.Ada, jumped.selectedTab)
    assertTrue(jumped.activeStack.isEmpty())
  }

  @Test
  fun flattenedSidebarDestinationsPushInPlaceOnActiveTabWithoutReturnToSidebar() {
    val routes = listOf(
      MobileRoute.Capabilities(section = "skills"),
      MobileRoute.Capabilities(section = "connections"),
      MobileRoute.Capabilities(section = "devices"),
      MobileRoute.Capabilities(section = "agents"),
      MobileRoute.Capabilities(section = "channels"),
      MobileRoute.Automations,
      MobileRoute.ShareCenter,
      MobileRoute.AboutYou(),
      MobileRoute.UserGoals,
      MobileRoute.Settings(),
    )

    for (route in routes) {
      val nav = MobileNavSnapshot()
        .selectTab(MobileTab.Library)
        .setSidebarOpen(true)
        .openSidebarTool(route)

      assertEquals(MobileTab.Library, nav.selectedTab)
      assertFalse(nav.sidebarOpen)
      assertEquals(listOf(route), nav.activeStack)
      assertFalse(nav.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))

      val popped = nav.handleBack(hasTransientUi = false).state
      assertEquals(MobileTab.Library, popped.selectedTab)
      assertTrue(popped.activeStack.isEmpty())
      assertFalse(popped.sidebarOpen)
    }

    // Distinct capability sections carry distinct routeKeys so SaveableStateProvider stays isolated
    assertEquals("capabilities:devices", MobileRoute.Capabilities(section = "devices").routeKey)
    assertEquals("capabilities:channels", MobileRoute.Capabilities(section = "channels").routeKey)
  }

  @Test
  fun taskChatPushesInPlaceAcrossTabsIncludingConversationsAndPreventsTaskDetailLoop() {
    // From Conversations tab root (expanding parent conversation -> clicking child task row)
    val fromConversations = MobileNavSnapshot()
      .selectTab(MobileTab.Conversations)
      .openTaskChat("t-conv", conversationId = "cid-tconv")
    assertEquals(MobileTab.Conversations, fromConversations.selectedTab)
    assertEquals(listOf(MobileRoute.TaskChat("t-conv", conversationId = "cid-tconv")), fromConversations.activeStack)
    val backToConversations = fromConversations.handleBack(false).state
    assertEquals(MobileTab.Conversations, backToConversations.selectedTab)
    assertTrue(backToConversations.activeStack.isEmpty())

    // From Ada root
    val fromAda = MobileNavSnapshot(selectedTab = MobileTab.Ada).openTaskChat("t-1")
    assertEquals(MobileTab.Ada, fromAda.selectedTab)
    assertEquals(listOf(MobileRoute.TaskChat("t-1")), fromAda.activeStack)

    // From More -> TaskDetail -> TaskChat
    val fromMore = MobileNavSnapshot()
      .selectTab(MobileTab.More)
      .openTaskDetail("t-2")
      .openTaskChat("t-2")
    assertEquals(listOf(MobileRoute.TaskDetail("t-2"), MobileRoute.TaskChat("t-2")), fromMore.activeStack)

    // From Library
    val fromLibrary = MobileNavSnapshot()
      .selectTab(MobileTab.Library)
      .openTaskChat("t-3")
    assertEquals(MobileTab.Library, fromLibrary.selectedTab)
    assertEquals(listOf(MobileRoute.TaskChat("t-3")), fromLibrary.activeStack)

    // Loop prevention: TaskChat(t-1) -> TaskDetail(t-1) -> openTaskChat(t-1) pops TaskDetail instead of duplicating
    val withDetail = fromAda.openTaskDetail("t-1")
    assertEquals(listOf(MobileRoute.TaskChat("t-1"), MobileRoute.TaskDetail("t-1")), withDetail.activeStack)
    val resumed = withDetail.openTaskChat("t-1")
    assertEquals(listOf(MobileRoute.TaskChat("t-1")), resumed.activeStack)

    // Calling openTaskChat(t-1) while already on TaskChat(t-1) does not duplicate
    val deduped = resumed.openTaskChat("t-1", conversationId = "cid-t1")
    assertEquals(listOf(MobileRoute.TaskChat("t-1", conversationId = "cid-t1")), deduped.activeStack)
  }

  @Test
  fun pushNotificationTargetsConstructSyntheticParentStacks() {
    val taskChat = MobileNavSnapshot().openPushTarget(PushNavTarget.TaskChat("t-9"))
    assertEquals(MobileTab.More, taskChat.selectedTab)
    assertEquals(
      listOf(MobileRoute.TaskDetail("t-9"), MobileRoute.TaskChat("t-9")),
      taskChat.activeStack,
    )
    // Back chain: TaskChat -> TaskDetail -> MoreRoot -> SystemBack
    val s1 = taskChat.handleBack(false).state
    assertEquals(listOf(MobileRoute.TaskDetail("t-9")), s1.activeStack)
    val s2 = s1.handleBack(false).state
    assertTrue(s2.activeStack.isEmpty())
    assertEquals(MobileTab.More, s2.selectedTab)
    val s3 = s2.handleBack(false)
    assertEquals(BackAction.SystemBack, s3.action)
    assertEquals(MobileTab.More, s3.state.selectedTab)

    val autoRun = MobileNavSnapshot().openPushTarget(PushNavTarget.AutomationRun("run-7"))
    assertEquals(MobileTab.Automations, autoRun.selectedTab)
    assertEquals(listOf(MobileRoute.AutomationConversation(runId = "run-7")), autoRun.activeStack)

    val note = MobileNavSnapshot().openPushTarget(PushNavTarget.NoteDetail("note-5"))
    assertEquals(MobileTab.Notes, note.selectedTab)
    assertEquals(listOf(MobileRoute.NoteDetail("note-5")), note.activeStack)

    val chat = MobileNavSnapshot().openPushTarget(PushNavTarget.OrdinaryChat("cid-5"))
    assertEquals(MobileTab.Conversations, chat.selectedTab)
    assertEquals("cid-5", (chat.topRoute as MobileRoute.SessionChat).conversationId)
    val chatBack = chat.handleBack(false)
    assertEquals(BackAction.SystemBack, chatBack.action)
    assertEquals(MobileTab.Conversations, chatBack.state.selectedTab)
    assertEquals("cid-5", (chatBack.state.topRoute as MobileRoute.SessionChat).conversationId)
  }

  @Test
  fun backHandlingFollowsStrictFourLevelPriorityOrder() {
    var nav = MobileNavSnapshot()
      .selectTab(MobileTab.Notes)
      .push(MobileRoute.NoteDetail("n-1"))
      .setSidebarOpen(true)

    // 1. Transient UI wins over sidebar and stack
    val r1 = nav.handleBack(hasTransientUi = true)
    assertEquals(BackAction.DismissTransientUi, r1.action)
    assertTrue(r1.state.sidebarOpen)
    assertEquals(1, r1.state.activeStack.size)

    // 2. Sidebar closes next
    val r2 = r1.state.handleBack(hasTransientUi = false)
    assertEquals(BackAction.ClosedSidebar, r2.action)
    assertFalse(r2.state.sidebarOpen)
    assertEquals(1, r2.state.activeStack.size)

    // 3. Active stack pops next
    val r3 = r2.state.handleBack(hasTransientUi = false)
    assertTrue(r3.action is BackAction.PoppedRoute)
    assertTrue(r3.state.activeStack.isEmpty())
    assertEquals(MobileTab.Notes, r3.state.selectedTab)

    // 4. Every bottom tab root yields SystemBack directly without switching back to Ada
    val r4 = r3.state.handleBack(hasTransientUi = false)
    assertEquals(BackAction.SystemBack, r4.action)
    assertEquals(MobileTab.Notes, r4.state.selectedTab)

    for (tab in MobileTab.coreTabs) {
      val rootBack = MobileNavSnapshot().selectTab(tab).handleBack(hasTransientUi = false)
      assertEquals(BackAction.SystemBack, rootBack.action)
      assertEquals(tab, rootBack.state.selectedTab)
    }
  }

  @Test
  fun deletingOrMissingOrdinaryChatPopsBackToConversationsRoot() {
    val nav = MobileNavSnapshot()
      .openOrdinaryChat(conversationId = "gone-chat")
    assertEquals(MobileTab.Conversations, nav.selectedTab)
    val cleaned = nav.onConversationDeletedOrMissing("gone-chat")
    assertEquals(MobileTab.Conversations, cleaned.selectedTab)
    assertTrue(cleaned.activeStack.isEmpty())
    assertTrue(cleaned.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))
  }

  @Test
  fun assistantUnreadClearsStrictlyAtAdaRootInForeground() {
    val adaRoot = MobileNavSnapshot(selectedTab = MobileTab.Ada)
    assertTrue(adaRoot.shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = false))
    assertFalse(adaRoot.shouldMarkAssistantRead(appInForeground = false, fullScreenOverlayActive = false))
    assertFalse(adaRoot.shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = true))
    assertFalse(adaRoot.setSidebarOpen(true).shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = false))
    assertFalse(adaRoot.openOrdinaryChat("other-chat").shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = false))
    assertFalse(adaRoot.selectTab(MobileTab.Conversations).shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = false))
    assertFalse(adaRoot.selectTab(MobileTab.More).shouldMarkAssistantRead(appInForeground = true, fullScreenOverlayActive = false))
  }

  @Test
  fun gatewaySwitchAtomicallyClearsStacksAndResetsToConversationRoot() {
    val dirty = MobileNavSnapshot()
      .selectTab(MobileTab.More)
      .push(MobileRoute.ProjectDetail("p1"))
      .openOrdinaryChat("c1")
      .setSidebarOpen(true)

    val clean = dirty.resetForGatewaySwitch()
    assertEquals(MobileTab.Conversations, clean.selectedTab)
    assertFalse(clean.sidebarOpen)
    for (tab in MobileTab.coreTabs) {
      assertTrue("Stack for ${tab.key} must be empty after gateway switch", clean.stackFor(tab).isEmpty())
    }
  }

  @Test
  fun gatewaySwitchWithStartupDraftClearsOtherStacksAndPinnedSpaces() {
    val dirty = MobileNavSnapshot(pinnedSpaceIds = setOf("space-alpha"))
      .selectTab(MobileTab.More)
      .push(MobileRoute.ProjectDetail("p1"))
      .selectTab(MobileTab.Library)
      .push(MobileRoute.SpaceDetail("space-beta"))
      .setSidebarOpen(true)

    val switched = dirty.resetForGatewaySwitch(
      initialConversationId = "draft-2",
      initialAgentId = "researcher",
    )
    assertEquals(MobileTab.Conversations, switched.selectedTab)
    assertFalse(switched.sidebarOpen)
    assertTrue(switched.pinnedSpaceIds.isEmpty())
    assertTrue(switched.isAtRoot)
    assertEquals(
      listOf(MobileRoute.SessionChat(conversationId = "draft-2", agentId = "researcher")),
      switched.stackFor(MobileTab.Conversations),
    )
    for (tab in MobileTab.coreTabs.filter { it != MobileTab.Conversations }) {
      assertTrue("Stack for ${tab.key} must be empty after gateway switch", switched.stackFor(tab).isEmpty())
    }
  }

  @Test
  fun gatewaySwitchCanRestoreAdaTabWhilePrebindingLastOrdinaryConversation() {
    val dirty = MobileNavSnapshot(pinnedSpaceIds = setOf("space-alpha"))
      .selectTab(MobileTab.More)
      .push(MobileRoute.ProjectDetail("p1"))
      .setSidebarOpen(true)

    val switched = dirty.resetForGatewaySwitch(
      initialConversationId = "conv-last",
      initialAgentId = "coder",
      initialTab = MobileTab.Ada,
      initialTitle = "Sprint Plan",
    )
    assertEquals(MobileTab.Ada, switched.selectedTab)
    assertFalse(switched.sidebarOpen)
    assertTrue(switched.isAtRoot)
    assertEquals(
      listOf(MobileRoute.SessionChat(conversationId = "conv-last", agentId = "coder", title = "Sprint Plan")),
      switched.stackFor(MobileTab.Conversations),
    )
  }

  @Test
  fun pinnedSpaceArbitrationRoutesToTabWhenPinnedElseLibraryStack() {
    val unpinned = MobileNavSnapshot().openSpace("space-alpha")
    assertEquals(MobileTab.Library, unpinned.selectedTab)
    assertEquals(listOf(MobileRoute.SpaceDetail("space-alpha")), unpinned.activeStack)
    assertFalse(unpinned.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))

    val pinned = MobileNavSnapshot(pinnedSpaceIds = setOf("space-alpha")).openSpace("space-alpha")
    assertEquals(MobileTab.PinnedSpace("space-alpha"), pinned.selectedTab)
    assertTrue(pinned.activeStack.isEmpty())
    assertTrue(pinned.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))
  }

  @Test
  fun adaRootStateIsolationPreservesAdaSnapshotWhileViewingOrdinaryChat() {
    val adaAgent = AssistantRecord(
      agentId = "assistant-1",
      conversationId = "ada-conv-id",
      state = "ready",
      displayName = "Ada",
      appearance = "loopi",
      errorMessage = null,
    )
    val adaMessages = listOf(ConversationMessage("m1", "assistant", "Ada message"))
    val adaSnapshot = ChatSessionSnapshot(
      conversationId = "ada-conv-id",
      messages = adaMessages,
      draftText = "Ada unsent draft",
      activeRunId = "ada-run-1",
    )
    val viewingOrdinary = ConnectionUiState(
      selectedConversationId = "ordinary-conv-id",
      messages = listOf(ConversationMessage("m2", "assistant", "Ordinary message")),
      draftText = "Ordinary draft",
      me = MeUiState(agent = adaAgent),
      assistantChatSnapshot = adaSnapshot,
    )

    val isolatedAda = viewingOrdinary.forAdaRoot()
    assertEquals("ada-conv-id", isolatedAda.selectedConversationId)
    assertEquals(adaMessages, isolatedAda.messages)
    assertEquals("Ada unsent draft", isolatedAda.draftText)
    assertEquals("ada-run-1", isolatedAda.activeRunId)
    assertNotNull(viewingOrdinary.snapshotCurrentChat())
    assertEquals("ordinary-conv-id", viewingOrdinary.snapshotCurrentChat()?.conversationId)
  }

  @Test
  fun flattenedSidebarHasZeroTabDuplicationAndExposesDirectGroupedDestinations() {
    val uiMainDir = listOf(
      File("src/main/java/ai/xopc/mobile/ui/main"),
      File("app/src/main/java/ai/xopc/mobile/ui/main"),
    ).first { it.isDirectory }

    val mainScreen = File(uiMainDir, "MainScreen.kt").readText()
    assertFalse("returnToSidebar must be removed from MainScreen.kt", mainScreen.contains("returnToSidebar"))
    assertFalse("linkedDetails must be removed from MainScreen.kt", mainScreen.contains("linkedDetails"))

    val tabBar = File(uiMainDir, "FloatingTabBar.kt").readText()
    assertTrue("FloatingTabBar must sit flush at bottom navigation inset", tabBar.contains("FLOATING_TAB_BAR_BOTTOM_MARGIN: Dp = 0.dp"))
    assertFalse("FloatingTabBar should use the page backdrop between individual tab highlights", tabBar.contains("Surface("))
    assertTrue("FloatingTabBar must draw a top fade and opaque lower shield in drawBehind", tabBar.contains(".drawBehind {") && tabBar.contains("Brush.verticalGradient(") && tabBar.contains("color = scheme.background"))
    assertFalse("FloatingTabBar must not apply per-screen bottom edge fade modifiers", tabBar.contains("floatingTabBottomEdgeFade"))
    assertFalse("MainScreen must mount non-chat FloatingTabBar in Scaffold bottomBar rather than overlays", mainScreen.contains("if (showBottomTabBar && !showBottomChrome)"))
    for (tabTag in listOf(
      "floating-tab-ada",
      "floating-tab-conversations",
      "floating-tab-notes",
      "floating-tab-automations",
      "floating-tab-library",
      "floating-tab-more",
    )) {
      assertTrue("FloatingTabBar must render $tabTag", tabBar.contains(tabTag))
    }
    assertTrue("FloatingTabBar must use chat_dock_notes for Notes tab", tabBar.contains("R.drawable.chat_dock_notes"))
    assertTrue("FloatingTabBar must use chat_dock_library for Library tab", tabBar.contains("R.drawable.chat_dock_library"))
    assertFalse("FloatingTabBar must not render removed workbench tab", tabBar.contains("floating-tab-workbench"))
    assertFalse("FloatingTabBar must not render a working dot on the Ada tab", tabBar.contains("floating-tab-ada-active-dot"))

    val messageContent = File(uiMainDir, "ChatMessageContent.kt").readText()
    assertFalse("ChatMessageContent must not render a permanent assistant footer bar", messageContent.contains("ChatAssistantFooterBar"))
    assertTrue("ChatMessageContent must present unified floating message action popover", messageContent.contains("XopcFloatingMenuPopup("))
    assertTrue("ChatMessageContent must preserve compact speaking pill while reading aloud", messageContent.contains("ChatMessageSpeakingPill("))
    assertTrue("ChatMessageContent must guard bubble taps against scroll/swipe slop and active selection", messageContent.contains("pointerMovedBeyondSlop") && messageContent.contains("hadInlineSelectionAtDown"))

    val sidebar = File(uiMainDir, "ChatSidebar.kt").readText()
    val sidebarDisplay = File(uiMainDir, "ChatSidebarDisplayOptions.kt").readText()
    val sidebarAll = sidebar + "\n" + sidebarDisplay
    for (removedTag in listOf(
      "chat-sidebar-assistant",
      "chat-sidebar-workbench",
      "chat-sidebar-notes",
      "chat-sidebar-library",
      "chat-sidebar-session-",
      "chat-sidebar-history",
      "chat-sidebar-more",
      "chat-sidebar-close",
    )) {
      assertFalse("Duplicate/removed sidebar entry $removedTag must not exist", sidebarAll.contains(removedTag))
    }
    for (keptTag in listOf("search", "conversation-", "new", "settings", "display-options", "connect-apps", "load-more")) {
      assertTrue("Conversation sidebar must contain $keptTag", sidebarAll.contains("chat-sidebar-$keptTag"))
    }
    val moreScreen = File(uiMainDir, "MobileMoreScreen.kt").readText()
    for (moreTag in listOf("spaces", "projects", "tasks", "automations", "about-you", "share-center", "settings")) {
      assertTrue("More must contain $moreTag", moreScreen.contains("more-$moreTag"))
    }
    for (removedMoreTag in listOf("more-goals", "more-edit-tabs")) {
      assertFalse("Duplicate/relocated More entry $removedMoreTag must not exist", moreScreen.contains(removedMoreTag))
    }
    val settingsScreen = File(uiMainDir, "SettingsScreen.kt").readText()
    for (settingsTag in listOf("settings-gateways", "settings-privacy-memory", "settings-bottom-bar", "settings-storage", "settings-about")) {
      assertTrue("Settings must contain $settingsTag", settingsScreen.contains(settingsTag))
    }
    assertFalse("Duplicate share entry must not exist in Settings", settingsScreen.contains("R.string.share_center"))
    for (capability in listOf("skills", "connections", "devices", "agents", "channels")) {
      assertTrue("More must expose $capability directly", moreScreen.contains("more-capability-$capability"))
    }

    val mainChrome = File(uiMainDir, "MainChromeComponents.kt").readText()
    assertTrue("MainChromeComponents must provide HorizontalSwipeExclusionRegistry", mainChrome.contains("LocalHorizontalSwipeExclusions provides"))
    assertTrue("Sidebar gesture must respect child horizontal swipe exclusions", mainChrome.contains("respectExclusions = true"))
  }

  @Test
  fun sidebarFollowsTheFingerAndCanReverseBeforeSettling() {
    val sidebar = ChatSidebarState()
    assertFalse(sidebar.visible)
    sidebar.prepareDrag()
    assertTrue(sidebar.visible)
    sidebar.cancelPrepare()
    assertFalse(sidebar.visible)
    sidebar.drag(90f, 900f)
    assertEquals(0.1f, sidebar.progress, 0.001f)
    assertFalse(sidebar.release(90f, 0f, 900f, 3f, opening = true))
    assertFalse(sidebar.dragging)
    sidebar.drag(270f, 900f)
    assertEquals(0.4f, sidebar.progress, 0.001f)
    assertFalse(sidebar.release(270f, -2100f, 900f, 3f, opening = true))
    sidebar.drag(900f, 900f)
    assertTrue(sidebar.release(900f, 0f, 900f, 3f, opening = true))
    sidebar.open = true
    sidebar.drag(-150f, 900f)
    assertTrue(sidebar.release(-150f, -1800f, 900f, 3f, opening = false))
  }

  @Test
  fun sidebarMomentumAndSpringPhysicsAreResponsiveWithoutOvershoot() {
    // Micro-nudges stay closed even with high speed.
    assertFalse(shouldSwitchSidebar(12f, 900f, 350f))
    // Short intentional flick opens effortlessly.
    assertTrue(shouldSwitchSidebar(18f, 300f, 350f))
    // Moderate relaxed swipe commits via projected momentum.
    assertTrue(shouldSwitchSidebar(42f, 180f, 350f))
    // Slow deliberate drag needs only ~68dp (capped at 22% of width).
    assertTrue(shouldSwitchSidebar(68f, 0f, 350f))
    assertFalse(shouldSwitchSidebar(35f, 90f, 350f))
    // Pulling back strongly cancels even after dragging past threshold.
    assertFalse(shouldSwitchSidebar(140f, -400f, 350f))

    // Spring specs use critical damping (no bounce) and sub-pixel visibility threshold.
    val openSpec = sidebarSpringSpec(opening = true)
    val closeSpec = sidebarSpringSpec(opening = false)
    assertEquals(1f, openSpec.dampingRatio, 0.001f)
    assertEquals(1f, closeSpec.dampingRatio, 0.001f)
    assertTrue(closeSpec.stiffness > openSpec.stiffness)
    assertEquals(SIDEBAR_VISIBILITY_THRESHOLD, openSpec.visibilityThreshold ?: 0f, 0.0001f)

    // Initial velocity is preserved for normal flicks and bounded to avoid overshoot near edges.
    assertEquals(0f, sidebarSettleInitialVelocity(1f, 1f, 5f, SIDEBAR_OPEN_SPRING_STIFFNESS), 0.001f)
    assertEquals(4.5f, sidebarSettleInitialVelocity(0.2f, 1f, 4.5f, SIDEBAR_OPEN_SPRING_STIFFNESS), 0.001f)
    val nearEdge = sidebarSettleInitialVelocity(0.95f, 1f, 12f, SIDEBAR_OPEN_SPRING_STIFFNESS)
    assertTrue("Near-edge velocity must be capped to critical non-overshoot bound", nearEdge > 0f && nearEdge < 2f)
  }

  @Test
  fun horizontalSwipeArbitratesDirectionDiagonalTapSuppressionAndExclusions() {
    val slop = 24f
    // Clear rightward drag begins sidebar swipe
    assertEquals(
      HorizontalSwipeMoveDecision.StartDrag,
      classifyHorizontalSwipeMove(offsetX = 48f, offsetY = 12f, touchSlop = slop, allowLeft = false, allowRight = true),
    )
    // Vertical scroll yields immediately
    assertEquals(
      HorizontalSwipeMoveDecision.Yield,
      classifyHorizontalSwipeMove(offsetX = 10f, offsetY = 40f, touchSlop = slop, allowLeft = false, allowRight = true),
    )
    // Leftward drag yields when only right swipe is allowed
    assertEquals(
      HorizontalSwipeMoveDecision.Yield,
      classifyHorizontalSwipeMove(offsetX = -48f, offsetY = 4f, touchSlop = slop, allowLeft = false, allowRight = true),
    )
    // Diagonal rightward drag past touchSlop (ratio < 1.75) suppresses accidental card click without starting drag prematurely
    assertEquals(
      HorizontalSwipeMoveDecision.SuppressTapAndContinue,
      classifyHorizontalSwipeMove(offsetX = 28f, offsetY = 23f, touchSlop = slop, allowLeft = false, allowRight = true),
    )
    assertEquals(
      HorizontalSwipeMoveDecision.SuppressTapAndContinue,
      classifyHorizontalSwipeMove(offsetX = 36f, offsetY = 24f, touchSlop = slop, allowLeft = false, allowRight = true),
    )
    // Small tap jitter stays Continue so taps fire normally
    assertEquals(
      HorizontalSwipeMoveDecision.Continue,
      classifyHorizontalSwipeMove(offsetX = 6f, offsetY = 4f, touchSlop = slop, allowLeft = false, allowRight = true),
    )

    val registry = HorizontalSwipeExclusionRegistry()
    val token = Any()
    registry.update(token, androidx.compose.ui.geometry.Rect(10f, 20f, 300f, 80f))
    assertTrue(registry.contains(androidx.compose.ui.geometry.Offset(100f, 50f)))
    assertFalse(registry.contains(androidx.compose.ui.geometry.Offset(100f, 150f)))
    registry.remove(token)
    assertFalse(registry.contains(androidx.compose.ui.geometry.Offset(100f, 50f)))
  }

  @Test
  fun homeScreenSessionChatDisablesBackHandlerSoSystemBackExitsApp() {
    // Conversations home screen with its root SessionChat must NOT intercept system Back.
    val home = MobileNavSnapshot().openOrdinaryChat(conversationId = "chat-home", title = "Home")
    assertTrue(home.isAtRoot)
    assertEquals(1, home.activeStack.size)
    assertFalse(home.canHandleBack(isPaired = true, hasTransientUi = false))
    assertEquals(BackAction.SystemBack, home.handleBack(hasTransientUi = false).action)

    // Sidebar or transient UI on home DOES intercept Back.
    assertTrue(home.canHandleBack(isPaired = true, hasTransientUi = true))
    assertTrue(home.canHandleBack(isPaired = true, hasTransientUi = false, sidebarOpenOverride = true))
    assertTrue(home.setSidebarOpen(true).canHandleBack(isPaired = true, hasTransientUi = false))

    // Pushing an L1 route on top of root SessionChat intercepts Back, and popping returns to exitable root.
    val pushed = home.push(MobileRoute.SessionFiles("chat-home"))
    assertFalse(pushed.isAtRoot)
    assertTrue(pushed.canHandleBack(isPaired = true, hasTransientUi = false))
    val popped = pushed.handleBack(hasTransientUi = false)
    assertEquals(BackAction.PoppedRoute(MobileRoute.SessionFiles("chat-home")), popped.action)
    assertFalse(popped.state.canHandleBack(isPaired = true, hasTransientUi = false))

    // All other tab roots also disable BackHandler so system Back exits.
    for (tab in listOf(MobileTab.Ada, MobileTab.Notes, MobileTab.Automations, MobileTab.Library, MobileTab.More)) {
      val tabRoot = MobileNavSnapshot(selectedTab = tab)
      assertFalse("Root of ${tab.key} must allow system back", tabRoot.canHandleBack(isPaired = true, hasTransientUi = false))
    }

    // Unpaired root allows system Back; pushed Settings("add") intercepts Back.
    val unpairedRoot = MobileNavSnapshot()
    assertFalse(unpairedRoot.canHandleBack(isPaired = false, hasTransientUi = false))
    assertTrue(unpairedRoot.push(MobileRoute.Settings("add")).canHandleBack(isPaired = false, hasTransientUi = false))

    // Architecture guard: MainScreen must delegate BackHandler enabled state to navState.canHandleBack.
    val mainScreenFile = listOf(
      File("src/main/java/ai/xopc/mobile/ui/main/MainScreen.kt"),
      File("app/src/main/java/ai/xopc/mobile/ui/main/MainScreen.kt"),
    ).first { it.isFile }
    val mainScreen = mainScreenFile.readText()
    assertTrue("MainScreen must use navState.canHandleBack", mainScreen.contains("navState.canHandleBack("))
  }

  @Test
  fun chatNavigationSyncsRouteWhenSwitchingAgentOrContextAcrossAllChatHosts() {
    // 1. Root new-session draft: switching agent replaces top SessionChat in-place so route stays ready.
    val rootDraft = MobileNavSnapshot()
      .openOrdinaryChat(conversationId = "draft-old", agentId = "main")
    val switchedRoot = rootDraft.applyChatNavigation(
      conversationId = "draft-new",
      assistantConversationId = "ada-conv",
      taskId = null,
      projectChatOriginId = null,
      agentId = "coder",
    )
    assertEquals(MobileTab.Conversations, switchedRoot.selectedTab)
    assertTrue(switchedRoot.isAtRoot)
    val rootRoute = switchedRoot.topRoute as MobileRoute.SessionChat
    assertEquals("draft-new", rootRoute.effectiveConversationId)
    assertEquals("coder", rootRoute.agentId)
    assertTrue(switchedRoot.showBottomTabBar(imeVisible = false, fullScreenOverlayActive = false))

    // 2. Pending draft placeholder (e.g. Start with Agent from Search/Capabilities) resolves to the created draft.
    val pendingDraft = MobileNavSnapshot()
      .openOrdinaryChat(conversationId = null, draftId = "pending-draft", agentId = "coder")
    val resolvedPending = pendingDraft.applyChatNavigation(
      conversationId = "draft-created",
      assistantConversationId = "ada-conv",
      taskId = null,
      projectChatOriginId = null,
      agentId = "coder",
    )
    assertEquals("draft-created", (resolvedPending.topRoute as MobileRoute.SessionChat).effectiveConversationId)

    // 3. Pushed SessionChat over ConversationSearch preserves search predecessor on in-place agent switch.
    val fromSearch = MobileNavSnapshot()
      .selectTab(MobileTab.Notes)
      .openSidebarTool(MobileRoute.ConversationSearch())
      .openFromSearch(conversationId = "conv-hit", isAssistant = false, agentId = "main", title = "Hit")
    val switchedFromSearch = fromSearch.applyChatNavigation(
      conversationId = "draft-search-switch",
      assistantConversationId = "ada-conv",
      taskId = null,
      projectChatOriginId = null,
      agentId = "writer",
    )
    assertEquals(MobileTab.Notes, switchedFromSearch.selectedTab)
    assertEquals(2, switchedFromSearch.activeStack.size)
    assertTrue(switchedFromSearch.activeStack[0] is MobileRoute.ConversationSearch)
    val searchTop = switchedFromSearch.activeStack[1] as MobileRoute.SessionChat
    assertEquals("draft-search-switch", searchTop.effectiveConversationId)
    assertEquals("writer", searchTop.agentId)

    // 4. Switching agent inside ProjectChat updates conversationId while preserving projectId and returnConversationId.
    val projectChat = MobileNavSnapshot()
      .selectTab(MobileTab.More)
      .push(MobileRoute.ProjectDetail("proj-1"))
      .openProjectChat(projectId = "proj-1", conversationId = "proj-old", title = "Proj", returnConversationId = "ret-1")
    val switchedProject = projectChat.applyChatNavigation(
      conversationId = "proj-new",
      assistantConversationId = "ada-conv",
      taskId = null,
      projectChatOriginId = "proj-1",
      agentId = "coder",
    )
    assertEquals(MobileTab.More, switchedProject.selectedTab)
    assertEquals(2, switchedProject.activeStack.size)
    val updatedProjectRoute = switchedProject.topRoute as MobileRoute.ProjectChat
    assertEquals("proj-1", updatedProjectRoute.projectId)
    assertEquals("proj-new", updatedProjectRoute.conversationId)
    assertEquals("Proj", updatedProjectRoute.title)
    assertEquals("ret-1", updatedProjectRoute.returnConversationId)

    // 5. Navigating from Ada root or non-chat route opens ordinary chat on Conversations root.
    val fromAda = MobileNavSnapshot(selectedTab = MobileTab.Ada).applyChatNavigation(
      conversationId = "draft-from-ada",
      assistantConversationId = "ada-conv",
      taskId = null,
      projectChatOriginId = null,
      agentId = "researcher",
    )
    assertEquals(MobileTab.Conversations, fromAda.selectedTab)
    assertEquals("draft-from-ada", (fromAda.topRoute as MobileRoute.SessionChat).effectiveConversationId)

    // 6. Ada and TaskChat targets still route to AdaHome and TaskChat respectively.
    val toAda = switchedRoot.applyChatNavigation(
      conversationId = "ada-conv",
      assistantConversationId = "ada-conv",
      taskId = null,
      projectChatOriginId = null,
    )
    assertEquals(MobileTab.Ada, toAda.selectedTab)
    assertTrue(toAda.activeStack.isEmpty())

    val toTask = switchedRoot.applyChatNavigation(
      conversationId = "task-conv",
      assistantConversationId = "ada-conv",
      taskId = "task-42",
      projectChatOriginId = null,
      title = "Task 42",
    )
    assertEquals(MobileRoute.TaskChat("task-42", conversationId = "task-conv", title = "Task 42"), toTask.topRoute)

    // Regression guards: createConversationFor must always emit chatNavigationId and register knownLocalDraftIds,
    // and MainScreen must route chatNavigationId through navState.applyChatNavigation.
    val uiMainDir = listOf(
      File("src/main/java/ai/xopc/mobile/ui/main"),
      File("app/src/main/java/ai/xopc/mobile/ui/main"),
    ).first { it.isDirectory }
    val gatewayViewModel = File(uiMainDir, "GatewayViewModel.kt").readText()
    val createConversationForBody = gatewayViewModel
      .substringAfter("internal fun createConversationFor(")
      .substringBefore("internal suspend fun drainOutbox()")
    assertTrue(
      "createConversationFor must register created drafts in knownLocalDraftIds before selection",
      createConversationForBody.contains("knownLocalDraftIds += draft.conversationId"),
    )
    assertTrue(
      "createConversationFor must emit chatNavigationId unconditionally for newly created drafts",
      createConversationForBody.contains("chatNavigationId = draft.conversationId"),
    )
    assertFalse(
      "createConversationFor must not gate chatNavigationId on prompt != null",
      createConversationForBody.contains("if (prompt != null) mutableState.update { it.copy(chatNavigationId = draft.conversationId) }"),
    )
    val mainScreen = File(uiMainDir, "MainScreen.kt").readText()
    assertTrue(
      "MainScreen must delegate chatNavigationId updates to navState.applyChatNavigation",
      mainScreen.contains("navState.applyChatNavigation("),
    )
  }
}
