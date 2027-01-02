package ai.xopc.mobile.ui.main

import androidx.compose.ui.graphics.luminance
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Architecture guard tests for the unified three-platform mobile design system on Android.
 * Mirrors HarmonyOS uiInteractionConsistency.test.ts and iOS UIArchitectureGuardTests.swift.
 */
class UiArchitectureGuardTest {

  private fun mainSourceDir(): File {
    val candidates = listOf(
      File("src/main"),
      File("app/src/main"),
    )
    return candidates.firstOrNull { it.resolve("java/ai/xopc/mobile/ui/main").isDirectory }
      ?: error("Could not locate Android ui/main source directory from ${File(".").absolutePath}")
  }

  private fun uiMainDir(): File = mainSourceDir().resolve("java/ai/xopc/mobile/ui/main")

  private fun uiMainKotlinFiles(): List<File> =
    uiMainDir().listFiles { f -> f.isFile && f.extension == "kt" }?.sortedBy { it.name }.orEmpty()

  @Test
  fun designTokensMatchThreePlatformSpec() {
    assertEquals(16f, XopcDesignTokens.PagePaddingX.value)
    assertEquals(20f, XopcDesignTokens.SheetPaddingX.value)
    assertEquals(8, XopcDesignTokens.RadiusXs)
    assertEquals(12, XopcDesignTokens.RadiusSm)
    assertEquals(16, XopcDesignTokens.RadiusMd)
    assertEquals(20, XopcDesignTokens.RadiusLg)
    assertEquals(24, XopcDesignTokens.RadiusComposer)
    assertEquals(36f, XopcDesignTokens.ButtonHeightSm.value)
    assertEquals(44f, XopcDesignTokens.ButtonHeightMd.value)
    assertEquals(48f, XopcDesignTokens.ButtonHeightLg.value)
  }

  @Test
  fun motionTokensMatchThreePlatformSpec() {
    assertEquals(140, XopcMotionTokens.MicroMs)
    assertEquals(180, XopcMotionTokens.ExitMs)
    assertEquals(220, XopcMotionTokens.StandardMs)
    assertEquals(230, XopcMotionTokens.PagerMs)
    assertEquals(280, XopcMotionTokens.EmphasisMs)
    assertEquals(1200, XopcMotionTokens.SkeletonMs)
  }

  @Test
  fun noRawModalBottomSheetOutsideMobileChrome() {
    val offenders = uiMainKotlinFiles()
      .filter { it.name != "MobileChrome.kt" }
      .filter { Regex("""\bModalBottomSheet\s*\(""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use XopcBottomSheet instead of raw ModalBottomSheet in: $offenders", offenders.isEmpty())
  }

  @Test
  fun noRawPullToRefreshBoxOutsideMobileChrome() {
    val offenders = uiMainKotlinFiles()
      .filter { it.name != "MobileChrome.kt" }
      .filter { Regex("""(?<!Xopc)\bPullToRefreshBox\s*\(""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use XopcPullToRefreshBox instead of raw PullToRefreshBox in: $offenders", offenders.isEmpty())
  }

  @Test
  fun noRawPageBackButtonOutsideSharedChrome() {
    val allowed = setOf("MobileChrome.kt", "PageSearch.kt")
    val offenders = uiMainKotlinFiles()
      .filter { it.name !in allowed }
      .filter { Regex("""\bPageBackButton\s*\(""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use XopcPageHeader instead of hand-rolled PageBackButton in: $offenders", offenders.isEmpty())
  }

  @Test
  fun noHardcodedBusinessHexColorsInUiMain() {
    // Allowlist strictly brand mascot and capability icon fallback canvas.
    val allowed = setOf("LoopiIcon.kt", "CapabilityLogo.kt")
    val offenders = uiMainKotlinFiles()
      .filter { it.name !in allowed }
      .filter { Regex("""Color\(0x[0-9A-Fa-f]{6,8}\)""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use semantic MaterialTheme/LocalStatusColors instead of hardcoded Color(0x...) in: $offenders", offenders.isEmpty())
  }

  @Test
  fun noDecorativeBorderStrokeInClarificationCard() {
    val clarification = File(uiMainDir(), "ClarificationCard.kt").readText()
    assertTrue(
      "ClarificationCard must follow borderless Calm Intelligence surface hierarchy",
      !clarification.contains("BorderStroke("),
    )
  }

  @Test
  fun markdownRenderingAvoidsDecorativeBoxBorders() {
    val markdown = File(uiMainDir(), "MarkdownContent.kt").readText()
    val nonCheckboxBorders = Regex("""\.border\(([^)]*)\)""")
      .findAll(markdown)
      .map { it.value }
      .filterNot { it.contains("CircleShape") }
      .toList()
    assertTrue(
      "MarkdownContent must use borderless layered surfaces and hairline row dividers instead of box borders: $nonCheckboxBorders",
      nonCheckboxBorders.isEmpty(),
    )
  }

  @Test
  fun noDecorativeSurfaceBordersOrShadowsInUiMain() {
    val files = uiMainKotlinFiles()
    val borderStrokeOffenders = files.filter { it.readText().contains("BorderStroke(") }.map { it.name }
    assertTrue(
      "Use borderless layered surface colors instead of BorderStroke in: $borderStrokeOffenders",
      borderStrokeOffenders.isEmpty(),
    )
    val shadowOffenders = files.filter {
      val text = it.readText()
      text.contains("shadowElevation") || text.contains("tonalElevation") || text.contains(".shadow(")
    }.map { it.name }
    assertTrue(
      "Use flat layered surface colors instead of shadow/tonal elevation in: $shadowOffenders",
      shadowOffenders.isEmpty(),
    )
    val tabBar = File(uiMainDir(), "FloatingTabBar.kt").readText()
    val assistantComposer = File(uiMainDir(), "AssistantComposer.kt").readText()
    assertTrue(
      "FloatingTabBar must use opaque scheme.surface via floatingPillSurfaceColor",
      tabBar.contains("internal fun floatingPillSurfaceColor(scheme: ColorScheme): Color = scheme.surface"),
    )
    assertTrue(
      "AssistantComposer must share floatingPillSurfaceColor with FloatingTabBar",
      assistantComposer.contains("floatingPillSurfaceColor(composerScheme)"),
    )
  }

  @Test
  fun noRawToastMakeTextOutsideMobileChrome() {
    val offenders = uiMainKotlinFiles()
      .filter { it.name != "MobileChrome.kt" }
      .filter { Regex("""Toast\.makeText\s*\(""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use xopcShowToast instead of raw Toast.makeText in: $offenders", offenders.isEmpty())
  }

  @Test
  fun noUnusedModalBottomSheetImportsOutsideMobileChrome() {
    val offenders = uiMainKotlinFiles()
      .filter { it.name != "MobileChrome.kt" }
      .filter { it.readText().contains("import androidx.compose.material3.ModalBottomSheet") }
      .map { it.name }
    assertTrue("Remove unused ModalBottomSheet imports in: $offenders", offenders.isEmpty())
  }

  @Test
  fun unifiedSearchFieldAndHorizontalPagerAdoptedAcrossCoreScreens() {
    for (file in listOf(
      "NotesScreen.kt", "CapabilitiesScreen.kt", "SpaceLibraryScreen.kt",
      "AboutYouScreen.kt", "MobileMoreScreen.kt",
    )) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must adopt PageBottomSearchBar for bottom-docked search", text.contains("PageBottomSearchBar("))
      assertTrue("$file must not render top-expanded XopcPageSearchField", !text.contains("XopcPageSearchField("))
    }
    val aboutYou = File(uiMainDir(), "AboutYouScreen.kt").readText()
    assertTrue("AboutYouScreen must dock search in PageBottomSearchBar without legacy AboutYouTopSearchHeader",
      aboutYou.contains("PageBottomSearchBar(") &&
        aboutYou.contains("openTag = \"about-you-search-toggle\"") &&
        aboutYou.contains("closeTag = \"about-you-search-close\"") &&
        !aboutYou.contains("AboutYouTopSearchHeader"))
    assertTrue("AboutYouScreen must use XopcBottomSheet and XopcSheetHeader for entry/notebook/raw editors",
      aboutYou.contains("XopcBottomSheet(") && aboutYou.contains("XopcSheetHeader("))
    for (file in listOf(
      "NotesScreen.kt", "ConversationsScreen.kt",
      "ProgressScreen.kt", "SpacesScreens.kt", "CapabilitiesScreen.kt", "ConnectAppsSheet.kt", "AutomationScreens.kt",
    )) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must adopt BottomActionSearchBar", text.contains("BottomActionSearchBar("))
      assertTrue("$file must adopt DockCreateButton", text.contains("DockCreateButton("))
      assertTrue("$file must adopt ActiveSearchChip", text.contains("ActiveSearchChip("))
      assertTrue("$file must not render top-expanded XopcPageSearchField", !text.contains("XopcPageSearchField("))
    }
    for (file in listOf("AutomationScreens.kt", "NotesScreen.kt", "ConversationsScreen.kt", "SpaceLibraryScreen.kt")) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must compute root-tab dock inset via resolveBottomDockInset", text.contains("resolveBottomDockInset("))
    }
    val dockSearchBar = File(uiMainDir(), "DockSearchBar.kt").readText()
    assertTrue(
      "TabDockSearch must exclude MobileTab.Library so SpaceLibraryScreen owns its PageBottomSearchBar",
      dockSearchBar.contains("tab != MobileTab.Library"),
    )
    val bottomActionSearchBar = dockSearchBar.substringAfter("internal fun BottomActionSearchBar(")
    assertTrue(
      "BottomActionSearchBar must center collapsed controls",
      bottomActionSearchBar.contains("Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)"),
    )
    assertTrue(
      "BottomActionSearchBar must not push actions to the trailing edge",
      !bottomActionSearchBar.contains("contentAlignment = Alignment.CenterEnd"),
    )
    for (file in listOf("MainScreen.kt", "ConversationsScreen.kt", "ContextPanelSheet.kt", "SpaceLibraryScreen.kt")) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must not use swipePageSelection", !text.contains("swipePageSelection("))
    }
    val conversationsScreen = File(uiMainDir(), "ConversationsScreen.kt").readText()
    val contextPanel = File(uiMainDir(), "ContextPanelSheet.kt").readText()
    assertTrue("ConversationsScreen sessions pager must disable horizontal swipe switching", conversationsScreen.contains("userScrollEnabled = false"))
    assertTrue("ContextPanelSheet reference picker must support horizontal swipe tab switching", contextPanel.contains("assistant-reference-pager"))
    assertTrue("Conversations top filter must not expose experts", !conversationsScreen.contains("sessions-mode-experts"))
    val spaceLibrary = File(uiMainDir(), "SpaceLibraryScreen.kt").readText()
    assertTrue("SpaceLibraryScreen must switch scopes via header PageTitleMenu without SegmentedTabs or HorizontalPager",
      spaceLibrary.contains("space-scope-menu") && !spaceLibrary.contains("SegmentedTabs(") && !spaceLibrary.contains("HorizontalPager("))
    val progress = File(uiMainDir(), "ProgressScreen.kt").readText()
    assertTrue("ProgressScreen projects must switch filters via header PageTitleMenu without SegmentedTabs",
      progress.contains("progress-project-filter-menu") && !progress.contains("progress-projects-pager"))
    assertTrue("ProgressScreen tasks must switch filters via header PageTitleMenu without SegmentedTabs",
      progress.contains("progress-task-filter-menu") && !progress.contains("progress-tasks-pager"))
    val automations = File(uiMainDir(), "AutomationScreens.kt").readText()
    assertTrue("AutomationScreens must host filter in header and create + search in BottomActionSearchBar without SegmentedTabs or HorizontalPager",
      automations.contains("automation-filter-button") &&
        automations.contains("automation-create") &&
        !automations.contains("automation-header-pill") &&
        !automations.contains("SegmentedTabs(") &&
        !automations.contains("HorizontalPager(") &&
        automations.contains("BottomActionSearchBar(") &&
        automations.contains("DockCreateButton(") &&
        automations.contains("ActiveSearchChip("))
    val automationConv = File(uiMainDir(), "AutomationConversationScreen.kt").readText()
    assertTrue("AutomationConversationScreen must use XopcBottomSheet and XopcSheetHeader",
      automationConv.contains("XopcBottomSheet(") && automationConv.contains("XopcSheetHeader("))
    val schedule = File(uiMainDir(), "ChatScheduleSheet.kt").readText()
    assertTrue("ChatScheduleSheet must support horizontal swipe tab switching", schedule.contains("chat-schedule-pager"))
    assertTrue("ProgressScreen tasks must use bottom search open tag",
      progress.contains("searchButtonTag = \"progress-open-search\""))
    assertTrue("ProgressScreen tasks must use unified BottomActionSearchBar input tag",
      progress.contains("inputTag = \"progress-task-search\""))
    assertTrue("ProgressScreen projects must use unified BottomActionSearchBar input tag",
      progress.contains("inputTag = \"progress-project-search\""))
    val notes = File(uiMainDir(), "NotesScreen.kt").readText()
    assertTrue("NotesScreen must switch filters via header PageTitleMenu without SegmentedTabs or HorizontalPager",
      notes.contains("PageTitleMenu(noteStatusOptions") &&
        !notes.contains("SegmentedTabs(") &&
        !notes.contains("HorizontalPager(") &&
        !notes.contains("swipePageSelection("))
    val capabilities = File(uiMainDir(), "CapabilitiesScreen.kt").readText()
    assertTrue("CapabilitiesScreen must dock search below list content",
      capabilities.indexOf("XopcPullToRefreshBox(") in 0 until capabilities.indexOf("PageBottomSearchBar("))
    assertTrue("CapabilitiesScreen must not show PageTitleMenu switcher", !capabilities.contains("PageTitleMenu("))
    assertTrue("CapabilitiesScreen must not use HorizontalPager", !capabilities.contains("HorizontalPager("))
    assertTrue("CapabilitiesScreen skill market button must use action_capabilities icon",
      capabilities.contains("R.drawable.action_capabilities"))
    val skillLibrary = capabilities.substringAfter("private fun SkillLibrary(").substringBefore("@Composable\ninternal fun CapabilityListSkeleton")
    assertTrue("SkillLibrary must not render top SegmentedTabs or skill-mine tab",
      !skillLibrary.contains("SegmentedTabs(") && !skillLibrary.contains("\"skill-mine\""))
    assertTrue("SkillLibrary must auto-load next pages on scroll instead of prev/next buttons",
      skillLibrary.contains("snapshotFlow {") &&
        !skillLibrary.contains("R.string.skill_prev") &&
        !skillLibrary.contains("R.string.skill_next"))
    assertTrue("SkillLibrary must dock skill store action in BottomActionSearchBar",
      skillLibrary.substringAfter("BottomActionSearchBar(").contains("\"capability-add-skills\""))

    val moreScreen = File(uiMainDir(), "MobileMoreScreen.kt").readText()
    assertTrue("More screen must not collapse capabilities into a single card",
      !moreScreen.contains("more-capabilities") && !moreScreen.contains("more_capabilities"))
    val drawableDir = mainSourceDir().resolve("res/drawable")
    for ((entryId, drawable) in listOf(
      "more-capability-skills" to "more_skills",
      "more-capability-connections" to "more_connections",
      "more-capability-devices" to "more_devices",
      "more-capability-agents" to "more_agents",
      "more-capability-channels" to "more_channels",
    )) {
      assertTrue("More screen must flatten $entryId", moreScreen.contains(entryId))
      assertTrue("More screen must reference R.drawable.$drawable", moreScreen.contains("R.drawable.$drawable"))
      assertTrue("Drawable $drawable.xml must exist", File(drawableDir, "$drawable.xml").isFile)
    }
  }

  @Test
  fun auxiliarySemanticColorsMatchThreePlatformSpec() {
    val generatedTokensFile = File(uiMainDir().parentFile.parentFile, "theme/GeneratedTokens.kt")
    val source = generatedTokensFile.readText()
    val requiredHex = listOf(
      "0x61000000", "0x7A000000",
      "0xFFFFF2D2", "0xFF734600", "0xFF352C22", "0xFFFFBC63",
      "0xFFFDECEC", "0xFF382124",
      "0xFF176141", "0xFFE6F5EC", "0xFF66D89A", "0xFF1A2F24",
    )
    for (hex in requiredHex) {
      assertTrue("GeneratedTokens.kt must define canonical cross-platform semantic color $hex", source.contains(hex))
    }
  }

  @Test
  fun listSkeletonsSheetHeadersHapticsAndExpandMotionAdopted() {
    val segmentedTabs = File(uiMainDir(), "SegmentedTabs.kt").readText()
    assertTrue("SegmentedTabs must stay haptic-free on routine tab switches", !segmentedTabs.contains("LocalHapticFeedback"))

    for (file in listOf("NotesScreen.kt", "ConversationsScreen.kt", "AboutYouScreen.kt", "AutomationScreens.kt", "ProgressScreen.kt")) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must adopt XopcListSkeleton for list loading", text.contains("XopcListSkeleton("))
    }

    for (file in listOf("ChatOptionsPanel.kt", "ConversationShareSheet.kt", "AssistantProfileSheet.kt", "ModelSettingsScreen.kt", "AssistantChatScreen.kt")) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must adopt XopcSheetHeader", text.contains("XopcSheetHeader("))
    }

    for (file in listOf("MainScreen.kt", "NotesScreen.kt")) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must animate expandable search/filter with xopcExpandPanelEnter", text.contains("xopcExpandPanelEnter("))
    }
  }

  @Test
  fun transparentFloatingHeadersAndCapsuleChromeAdoptedAcrossPages() {
    val chrome = File(uiMainDir(), "MobileChrome.kt").readText()
    assertTrue("MobileChrome must provide XopcFloatingHeaderScaffold", chrome.contains("fun XopcFloatingHeaderScaffold("))
    assertTrue("MobileChrome must provide XopcHeaderIconButton", chrome.contains("fun XopcHeaderIconButton("))
    assertTrue("XopcPageHeader must use a capsule by default", chrome.contains("plainTitle: Boolean = false"))
    assertTrue("XopcPageHeader must use the floating CircleShape capsule unless a plain title is requested",
      Regex("""shape = CircleShape,\s*color = if \(plainTitle\) Color\.Transparent else floatingPillSurfaceColor\(""").containsMatchIn(chrome))

    val pageSearch = File(uiMainDir(), "PageSearch.kt").readText()
    assertTrue("PageTitleMenu must render in a CircleShape capsule", pageSearch.contains("shape = CircleShape"))
    assertTrue("PageSearchButton must delegate to XopcHeaderIconButton", pageSearch.contains("XopcHeaderIconButton("))

    for (file in listOf(
      "ConversationsScreen.kt", "NotesScreen.kt", "ProgressScreen.kt", "SpaceLibraryScreen.kt",
      "SpacesScreens.kt", "CapabilitiesScreen.kt", "AboutYouScreen.kt", "SettingsScreen.kt",
      "ShareCenterScreen.kt", "GatewayProfilesScreen.kt", "ModelSettingsScreen.kt", "VoiceNoteScreen.kt",
      "MobileMoreScreen.kt", "PairingScreen.kt",
    )) {
      val text = File(uiMainDir(), file).readText()
      assertTrue("$file must host its header in XopcFloatingHeaderScaffold", text.contains("XopcFloatingHeaderScaffold("))
    }

    val automations = File(uiMainDir(), "AutomationScreens.kt").readText()
    assertFalse("AutomationScreens must render a capsule title pill without plainTitle = true", automations.contains("plainTitle = true"))
    val progress = File(uiMainDir(), "ProgressScreen.kt").readText()
    assertFalse("ProgressScreen must render a capsule title pill for automations", progress.contains("plainTitle = page == \"automations\""))

    val capabilities = File(uiMainDir(), "CapabilitiesScreen.kt").readText()
    assertFalse("CapabilitiesScreen must not hard-clip SkillLibrary with outer top padding",
      capabilities.contains("modifier = Modifier.fillMaxSize().padding(top = headerTopPadding)"))

    val spaces = File(uiMainDir(), "SpacesScreens.kt").readText()
    assertTrue("SpaceContainerScreen must use ChatHeaderBar capsule layout", spaces.contains("ChatHeaderBar("))

    val taskChat = File(uiMainDir(), "TaskChatChrome.kt").readText()
    assertTrue("TaskChatChrome header must use floating capsule pills",
      taskChat.contains("ChatHeaderBar(") &&
        taskChat.contains("floatingPillSurfaceColor(MaterialTheme.colorScheme)") &&
        taskChat.contains("XopcHeaderIconButton(") &&
        taskChat.contains("task-chat-title-pill"))
    assertFalse("TaskChatChrome header must not use an opaque background surface or divider",
      taskChat.contains("color = MaterialTheme.colorScheme.background") ||
        taskChat.contains("HorizontalDivider(thickness = 0.5.dp"))
    val mainScreen = File(uiMainDir(), "MainScreen.kt").readText()
    assertTrue("MainScreen must dock chat context chips above the composer", mainScreen.contains("ChatComposerContextDock("))
    val chatHeaderChrome = File(uiMainDir(), "ChatHeaderChrome.kt").readText()
    assertTrue("ChatHeaderIdentityPill must render in a floating CircleShape capsule",
      chatHeaderChrome.contains("shape = CircleShape,\n    color = floatingPillSurfaceColor(MaterialTheme.colorScheme)"))
  }

  @Test
  fun noRetiredDiscussionApiOrLegacyVoiceNoteSplit() {
    val srcRoot = checkNotNull(uiMainDir().parentFile?.parentFile?.parentFile?.parentFile)
    val kotlinFiles = srcRoot.walkTopDown()
      .filter { it.isFile && it.extension == "kt" && it.name != "UiArchitectureGuardTest.kt" }
      .toList()
    val retiredEndpoints = listOf("/api/" + "discussions", "/api/" + "discussion-capture", "/api/" + "home")
    val apiOffenders = kotlinFiles
      .filter { file ->
        val text = file.readText()
        retiredEndpoints.any { endpoint -> text.contains(endpoint, ignoreCase = true) }
      }
      .map { it.name }
    assertTrue("Retired discussion endpoints must not exist in Android sources: $apiOffenders", apiOffenders.isEmpty())

    val notesScreen = File(uiMainDir(), "NotesScreen.kt").readText()
    assertTrue("NotesScreen must use unified NoteRecordingsSection without legacy VoiceNoteResult split",
      notesScreen.contains("NoteRecordingsSection(") && !notesScreen.contains("VoiceNoteResult("))
    val nav = File(uiMainDir(), "MobileTabNavigation.kt").readText()
    assertTrue("MobileTabNavigation must not declare legacy DiscussionNote route",
      !nav.contains("DiscussionNote"))
  }

  @Test
  fun composerSendAndStopButtonsUseCompactCircleWithoutLiveStatusStop() {
    assertEquals(32f, COMPOSER_ACTION_CIRCLE_SIZE.value)
    assertEquals(40f, COMPOSER_ACTION_TOUCH_WIDTH.value)
    assertEquals(44f, COMPOSER_ACTION_TOUCH_HEIGHT.value)
    assertTrue(
      "Visual circle must leave balanced breathing room inside the compact dock control",
      COMPOSER_ACTION_CIRCLE_SIZE < ROOT_DOCK_CONTROL_HEIGHT,
    )
    val assistantComposer = File(uiMainDir(), "AssistantComposer.kt").readText()
    assertTrue(
      assistantComposer.contains("circleTag = \"assistant-send-circle\"") &&
        assistantComposer.contains("Modifier.testTag(circleTag)"),
    )
    assertTrue(
      "Composer must render the compact circular stop/abort control during active runs",
      assistantComposer.contains("ComposerStopButton(") &&
        assistantComposer.contains("buttonTag: String = \"assistant-composer-stop\""),
    )
    assertTrue(assistantComposer.contains("R.drawable.action_arrow_up"))
    val liveStatus = File(uiMainDir(), "AssistantWaitingBubble.kt").readText()
    assertTrue(
      "LiveExecutionStatusBar must remain display-only without a duplicate stop pill",
      !liveStatus.contains("testTag(\"assistant-live-stop\")"),
    )
    val sideChat = File(uiMainDir(), "SideChatSheet.kt").readText()
    assertTrue(
      "SideChat must share ComposerSendButton and ComposerStopButton from AssistantComposer",
      sideChat.contains("ComposerSendButton(") &&
        sideChat.contains("ComposerStopButton(") &&
        assistantComposer.contains(".size(COMPOSER_ACTION_CIRCLE_SIZE)"),
    )
  }

  @Test
  fun composerActionRowsKeepStableHeightAcrossPlaceholderAndInput() {
    val assistantComposer = File(uiMainDir(), "AssistantComposer.kt").readText()
    assertTrue(
      "VoiceInputToggle and AssistantAddAction must match COMPOSER_ACTION_TOUCH_HEIGHT so toggling voice/send never jumps composer height",
      assistantComposer.contains("Modifier.size(COMPOSER_ACTION_TOUCH_HEIGHT).semantics") &&
        assistantComposer.contains("Modifier.size(COMPOSER_ACTION_TOUCH_HEIGHT).testTag(\"assistant-actions-toggle\")"),
    )
    assertTrue(
      "AssistantComposer expanded bottom row must enforce min height COMPOSER_ACTION_TOUCH_HEIGHT",
      assistantComposer.contains(".heightIn(min = COMPOSER_ACTION_TOUCH_HEIGHT)"),
    )
    assertTrue(
      "AssistantComposer must expand on focus+IME (tracking IME hide animation) for both root and non-root chats",
      assistantComposer.contains("shouldTreatImeAsOccupying(") &&
        assistantComposer.contains("(composerFocused && imeOccupying && !showVoicePad)"),
    )
    assertTrue(
      "AssistantComposer input decorationBox must vertically center placeholder and single-line text",
      assistantComposer.contains("decorationBox = { innerTextField ->\n            Box(contentAlignment = Alignment.CenterStart) {"),
    )
    val sideChat = File(uiMainDir(), "SideChatSheet.kt").readText()
    assertTrue(
      "SideChatComposerBar must expand on focus+IME (tracking IME hide animation) and delegate layout to shared ChatComposerShell",
      sideChat.contains("shouldTreatImeAsOccupying(") &&
        sideChat.contains("(composerFocused && imeOccupying) || draft.isNotEmpty()") &&
        sideChat.contains("ChatComposerShell(") &&
        sideChat.contains("DraftAttachmentStrip("),
    )
    val assistantChat = File(uiMainDir(), "AssistantChatScreen.kt").readText()
    assertTrue(
      "AssistantChatScreen must dismiss keyboard on vertical user scroll and defer bottomChromeInsets out of composition",
      assistantChat.contains("ChatScrollKeyboardDismissGuard(") &&
        !assistantChat.contains("val bottomChromeHeight = bottomChromeInsets.calculateBottomPadding()"),
    )
    val mainScreen = File(uiMainDir(), "MainScreen.kt").readText()
    assertTrue(
      "MainScreen must bridge root dock clearance smoothly during IME animation without per-frame jump",
      mainScreen.contains("shouldTreatImeAsOccupying(") &&
        mainScreen.contains("computeRootDockImeSpacerHeightPx("),
    )
    assertTrue(
      "SideChat must align message rendering, live execution status, and composer actions with main chat",
      sideChat.contains("ChatMessageCard(") &&
        sideChat.contains("LiveExecutionStatusBar(") &&
        sideChat.contains("SideChatAttachAction(") &&
        sideChat.contains("ClarificationCard("),
    )
  }

  @Test
  fun bottomSheetsAndPreviewsAnchorAsBottomDrawers() {
    val chrome = File(uiMainDir(), "MobileChrome.kt").readText()
    assertTrue(
      "XopcBottomSheet must round only the top corners so sheets sit flush at the bottom edge",
      chrome.contains("shape = themedGroupItemCorners(XopcDesignTokens.RadiusLg, isFirst = true, isLast = false)") &&
        !chrome.contains("shape = themedCorners(XopcDesignTokens.RadiusLg)"),
    )
    val musicUi = File(uiMainDir(), "MusicPlaybackUi.kt").readText()
    assertTrue(
      "MobilePreviewSheet must delegate to the full-width bottom drawer XopcBottomSheet",
      musicUi.contains("drawerHeightFraction = heightFraction"),
    )
    val notes = File(uiMainDir(), "NotesScreen.kt").readText()
    val noteAttachmentSection = notes.substringAfter("val attachmentToPreview = previewAttachment")
      .substringBefore("if (attachmentSheetOpen)")
    assertTrue(
      "NotesScreen attachment preview must use MobilePreviewSheet drawer instead of AlertDialog",
      noteAttachmentSection.contains("MobilePreviewSheet(") && !noteAttachmentSection.contains("AlertDialog("),
    )
    val chart = File(uiMainDir(), "ChartMarkdownView.kt").readText()
    assertTrue(
      "ChartMarkdownView expanded preview must use MobilePreviewSheet drawer instead of Dialog",
      chart.contains("MobilePreviewSheet(") && !chart.contains("Dialog("),
    )
  }

  @Test
  fun noRawSwitchOutsideMobileChrome() {
    val offenders = uiMainKotlinFiles()
      .filter { it.name != "MobileChrome.kt" }
      .filter { Regex("""(?<!Xopc)\bSwitch\s*\(""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use XopcSwitch instead of raw Material3 Switch in: $offenders", offenders.isEmpty())
  }

  @Test
  fun unifiedFloatingAndDropdownMenusWithoutLegacyMoreCardMenu() {
    assertTrue(
      "Legacy MoreCardMenu.kt must be removed in favor of XopcFloatingMenu.kt",
      !File(uiMainDir(), "MoreCardMenu.kt").exists(),
    )
    val legacyRefs = uiMainKotlinFiles()
      .filter { it.readText().contains("MoreCardMenu(") }
      .map { it.name }
    assertTrue("Replace legacy MoreCardMenu with XopcFloatingMenuPopup in: $legacyRefs", legacyRefs.isEmpty())

    val rawDropdownOffenders = uiMainKotlinFiles()
      .filter { it.name != "XopcFloatingMenu.kt" }
      .filter { Regex("""(?<!Xopc)\bDropdownMenu\s*\(""").containsMatchIn(it.readText()) }
      .map { it.name }
    assertTrue("Use XopcDropdownMenu instead of raw DropdownMenu in: $rawDropdownOffenders", rawDropdownOffenders.isEmpty())

    val unusedDropdownImports = uiMainKotlinFiles()
      .filter { it.name != "XopcFloatingMenu.kt" }
      .filter { it.readText().contains("import androidx.compose.material3.DropdownMenu\n") }
      .map { it.name }
    assertTrue("Remove unused DropdownMenu imports in: $unusedDropdownImports", unusedDropdownImports.isEmpty())

    val floatingMenu = File(uiMainDir(), "XopcFloatingMenu.kt").readText()
    assertTrue(floatingMenu.contains("internal fun XopcDropdownMenu("))
    assertTrue(floatingMenu.contains("internal fun XopcFloatingMenuPopup("))
    assertTrue(floatingMenu.contains("internal fun XopcMenuDangerSeparator("))
    assertTrue(
      "XopcFloatingMenu.kt must not directly index measurables[...] because AnimatedVisibility removes children after exit",
      !Regex("""measurables\[\d+]""").containsMatchIn(floatingMenu),
    )

    val chatSidebar = File(uiMainDir(), "ChatSidebar.kt").readText()
    assertTrue(
      "ChatSidebar.kt must not directly index measurables[...] because AnimatedVisibility removes children after exit",
      !Regex("""measurables\[\d+]""").containsMatchIn(chatSidebar),
    )
  }

  @Test
  fun xopcSwitchMaintainsWcagContrastAcrossAllPalettes() {
    fun contrastRatio(a: androidx.compose.ui.graphics.Color, b: androidx.compose.ui.graphics.Color): Float {
      val la = a.luminance()
      val lb = b.luminance()
      val lighter = maxOf(la, lb)
      val darker = minOf(la, lb)
      return (lighter + 0.05f) / (darker + 0.05f)
    }

    for (scheme in ai.xopc.mobile.theme.AppearancePreference.schemes) {
      for (dark in listOf(false, true)) {
        val palette = ai.xopc.mobile.theme.GeneratedDesignTokens.palette(scheme, dark)
        val checkedContrast = contrastRatio(palette.onAccent, palette.accent)
        val uncheckedContrast = contrastRatio(palette.secondary, palette.active)
        assertTrue(
          "Checked switch contrast too low for $scheme (dark=$dark): $checkedContrast",
          checkedContrast >= 3.0f,
        )
        assertTrue(
          "Unchecked switch contrast too low for $scheme (dark=$dark): $uncheckedContrast",
          uncheckedContrast >= 3.0f,
        )
      }
    }
  }

  @Test
  fun capabilityPanelUsesStructuredSkeletonAndInlineLoadingWithoutBrandLogo() {
    val capabilities = File(uiMainDir(), "CapabilitiesScreen.kt").readText()
    assertTrue("CapabilitiesScreen must use XopcPanelSkeleton for initial panel loading", capabilities.contains("XopcPanelSkeleton("))
    assertTrue("CapabilitiesScreen must use XopcPanelFooterSkeleton to prevent footer jump", capabilities.contains("XopcPanelFooterSkeleton("))
    assertTrue("CapabilitiesScreen must use XopcPulsingDot for live polling status", capabilities.contains("XopcPulsingDot("))
    assertTrue(
      "CapabilitiesScreen must not render Loopi BrandLoadingIndicator inside third-party connector panels",
      !capabilities.contains("BrandLoadingIndicator("),
    )
  }

  @Test
  fun skillStorePageMergesAndDeduplicatesAcrossPages() {
    val itemA = ai.xopc.mobile.gateway.CapabilityItem("skill-a", "Skill A", group = "available")
    val itemB = ai.xopc.mobile.gateway.CapabilityItem("skill-b", "Skill B", group = "available")
    val itemBDupe = ai.xopc.mobile.gateway.CapabilityItem("skill-b", "Skill B Dup", group = "available")
    val itemC = ai.xopc.mobile.gateway.CapabilityItem("skill-c", "Skill C", group = "installed")

    val page1 = SkillStorePage(listOf(itemA, itemB), listOf("ops" to "Operations"), totalPages = 3, incomplete = false)
    val page2 = SkillStorePage(listOf(itemBDupe, itemC), emptyList(), totalPages = 3, incomplete = true)

    val first = mergeSkillStorePage(null, page1, page = 1)
    assertEquals(listOf("skill-a", "skill-b"), first.items.map { it.id })
    assertTrue(hasMoreSkillStorePages(page1, page = 1))

    val second = mergeSkillStorePage(first, page2, page = 2)
    assertEquals(listOf("skill-a", "skill-b", "skill-c"), second.items.map { it.id })
    assertEquals(listOf("ops" to "Operations"), second.categories)
    assertTrue(second.incomplete)
    assertTrue(hasMoreSkillStorePages(page2, page = 2))
    assertFalse(hasMoreSkillStorePages(page2, page = 3))
    assertFalse(hasMoreSkillStorePages(page2.copy(items = emptyList()), page = 2))

    val reset = mergeSkillStorePage(second, page1.copy(categories = emptyList(), totalPages = 1), page = 1)
    assertEquals(listOf("skill-a", "skill-b"), reset.items.map { it.id })
    assertEquals(listOf("ops" to "Operations"), reset.categories)
    assertFalse(reset.incomplete)
  }

  @Test
  fun floatingChatHeaderIconButtonsUseContainerColorWithoutOverflowingTouchTarget() {
    val chatScreen = File(uiMainDir(), "AssistantChatScreen.kt").readText()
    val readAloud = File(uiMainDir(), "ChatReadAloudChrome.kt").readText()
    val browserPreview = File(uiMainDir(), "BrowserPreview.kt").readText()

    assertFalse(
      "AssistantChatScreen header buttons must use IconButtonDefaults.iconButtonColors instead of .background(..., CircleShape) which bleeds into 48dp minimumInteractiveComponentSize",
      Regex("""\.size\(44\.dp\)\s*\.background\([^)]+,\s*CircleShape\)""").containsMatchIn(chatScreen),
    )
    assertFalse(
      "AssistantChatScreen header action rows must not use cramped 3.dp spacing",
      chatScreen.contains("Arrangement.spacedBy(3.dp)"),
    )
    assertFalse(
      "ChatContinuousReadButton must use IconButtonDefaults.iconButtonColors instead of .background(..., CircleShape) on IconButton modifier",
      readAloud.contains(".background("),
    )
    val previewHeader = browserPreview.substringAfter("internal fun BrowserPreviewHeaderButton(")
      .substringBefore("\n@Composable")
    assertTrue(
      "BrowserPreviewHeaderButton must paint its pill via IconButtonDefaults.iconButtonColors",
      previewHeader.contains("IconButtonDefaults.iconButtonColors("),
    )
  }

  @Test
  fun conversationsListRendersIndividualSpacedRowCards() {
    val conversations = File(uiMainDir(), "ConversationsScreen.kt").readText()
    assertTrue("ConversationsScreen must space conversation rows using XopcDesignTokens.ItemGap",
      conversations.contains("Modifier.padding(bottom = XopcDesignTokens.ItemGap)"))
    assertTrue("ConversationsScreen must start every conversation row as an individual card",
      conversations.contains("isFirst = true,") && conversations.contains("isLast = !showExpandedTasks,"))
    assertFalse("ConversationsScreen must not fuse sibling conversations across a section",
      conversations.contains("isFirst = isFirstInGroup") || conversations.contains("isLast = isLastSessionInGroup && !showExpandedTasks"))
    val cardFn = conversations.substringAfter("internal fun ConversationCard(")
      .substringBefore("@Composable\ninternal fun ConversationTaskRow(")
    assertTrue("ConversationCard must use surface panel color for clean contrast against canvas",
      cardFn.contains("else MaterialTheme.colorScheme.surface)"))
    assertFalse("ConversationCard must not use muted surfaceContainer as its default row fill",
      cardFn.contains("else MaterialTheme.colorScheme.surfaceContainer)"))
  }

  @Test
  fun notesAndSkillFilterStripsScrollInsideListBehindFloatingHeader() {
    val notes = File(uiMainDir(), "NotesScreen.kt").readText()
    val notesListFn = notes.substringAfter("internal fun NotesListContent(")
      .substringBefore("@Composable\nprivate fun NotesFilesContent(")
    assertFalse(
      "NotesListContent must not clip its list with outer modifier.padding(top = headerTopPadding)",
      notesListFn.contains("Column(modifier = modifier.padding(top = headerTopPadding)"),
    )
    assertTrue(
      "NotesListContent must apply headerTopPadding via LazyColumn contentPadding",
      notesListFn.contains("contentPadding = PaddingValues(top = headerTopPadding + 4.dp, bottom = bottomContentPadding)"),
    )
    val lazyIdx = notesListFn.indexOf("LazyColumn(")
    val stripIdx = notesListFn.indexOf("\"notes-tag-filter-strip\"")
    assertTrue(
      "NotesListContent must render notes-tag-filter-strip inside LazyColumn so cards scroll behind the floating header",
      lazyIdx in 0 until stripIdx,
    )

    val capabilities = File(uiMainDir(), "CapabilitiesScreen.kt").readText()
    val skillLibrary = capabilities.substringAfter("private fun SkillLibrary(")
      .substringBefore("@Composable\ninternal fun CapabilityListSkeleton")
    val skillLazyIdx = skillLibrary.indexOf("LazyColumn(")
    val skillCatIdx = skillLibrary.indexOf("skills-market-categories")
    assertTrue(
      "SkillLibrary must render legacy market categories inside LazyColumn and pinned ElevatorCategoryBar for categorized store",
      skillLazyIdx in 0 until skillCatIdx && skillLibrary.contains("ElevatorCategoryBar("),
    )
    assertTrue(
      "SkillLibrary must keep headerTopPadding on LazyColumn contentPadding unconditionally",
      skillLibrary.contains("headerTopPadding + 4.dp") && skillLibrary.contains("headerTopPadding + 46.dp"),
    )

    val chrome = File(uiMainDir(), "MobileChrome.kt").readText()
    val pullToRefresh = chrome.substringAfter("internal fun XopcPullToRefreshBox(")
      .substringBefore("internal fun XopcSheetIconButton(")
    assertTrue(
      "XopcPullToRefreshBox indicator must clear LocalFloatingHeaderTopPadding so it does not hide behind the floating title pill",
      pullToRefresh.contains("LocalFloatingHeaderTopPadding.current"),
    )
  }

  @Test
  fun adaChatUsesThinkingBubbleWithoutAbortControls() {
    val chatScreen = File(uiMainDir(), "AssistantChatScreen.kt").readText()
    assertTrue(
      "Ada chat must render AdaThinkingBubble instead of LiveExecutionStatusBar",
      chatScreen.contains("AdaThinkingBubble(") && !chatScreen.contains("isAssistantChat = isAssistantChat"),
    )
    assertTrue(
      "Ada chat message menu must not expose stop/abort action",
      chatScreen.contains("val canStopThisRun = !isAssistantChat &&"),
    )
    val composer = File(uiMainDir(), "AssistantComposer.kt").readText()
    assertTrue(
      "Ada composer must disable ComposerStopButton while keeping stop for ordinary agents",
      composer.contains("allowStop = assistant == null") && composer.contains("val showStop = allowStop &&"),
    )
  }
}
