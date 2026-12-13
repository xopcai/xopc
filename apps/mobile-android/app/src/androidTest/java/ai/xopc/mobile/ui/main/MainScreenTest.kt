package ai.xopc.mobile.ui.main

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.content.ContentValues
import android.graphics.Bitmap
import android.net.Uri
import android.graphics.BitmapFactory
import android.content.ContentUris
import android.content.Intent
import android.content.IntentFilter
import android.os.PatternMatcher
import android.provider.MediaStore
import android.view.accessibility.AccessibilityNodeInfo
import ai.xopc.mobile.R
import ai.xopc.mobile.theme.XopcTheme
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationTaskChild
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationShareAttachment
import ai.xopc.mobile.gateway.ConversationSharePreview
import ai.xopc.mobile.gateway.ConversationShare
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.ConnectedDevice
import ai.xopc.mobile.gateway.DeviceConnections
import ai.xopc.mobile.gateway.DeviceCapability
import ai.xopc.mobile.gateway.DeviceConnectionFolder
import ai.xopc.mobile.gateway.NextTurnSuggestion
import ai.xopc.mobile.gateway.PendingInput
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ConversationContext
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationReference
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.ConversationArtifact
import ai.xopc.mobile.gateway.ConversationOutcome
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ExecutionDetail
import ai.xopc.mobile.gateway.ExecutionStep
import ai.xopc.mobile.gateway.ContextWorkItem
import ai.xopc.mobile.gateway.ContextEnvironment
import ai.xopc.mobile.gateway.ContextSource
import ai.xopc.mobile.gateway.ContextDirectoryPage
import ai.xopc.mobile.gateway.ContextDirectory
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.ProgressAction
import ai.xopc.mobile.gateway.ProgressHomeAction
import ai.xopc.mobile.gateway.ProgressItem
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ProgressProject
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.AutomationMetrics
import ai.xopc.mobile.gateway.AutomationMetricsNext
import ai.xopc.mobile.gateway.NoteSummary
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.UserModelSummary
import ai.xopc.mobile.gateway.UserModelCounts
import ai.xopc.mobile.gateway.UserGoal
import ai.xopc.mobile.gateway.UserAssertion
import ai.xopc.mobile.gateway.ConversationContextRef
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.ChatAttachmentStore
import java.util.UUID
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference
import ai.xopc.mobile.gateway.ShareItem
import java.time.Instant
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performMouseInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.click
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.runtime.getValue
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.filters.SdkSuppress
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import org.junit.Rule
import org.junit.Test
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import java.io.File
import java.io.FileOutputStream
import java.io.ByteArrayOutputStream

class MainScreenTest {
  @get:Rule val composeTestRule = createAndroidComposeRule<ComponentActivity>()

  @Test fun voiceToggleRespondsToBothIconAndLabel() {
    val active = mutableStateOf(false)
    composeTestRule.setContent {
      VoiceCallToggle(R.string.voice_mute, R.drawable.action_microphone, active.value, true, "voice-mute") {
        active.value = !active.value
      }
    }
    val control = composeTestRule.onNodeWithTag("voice-mute")
    control.assertIsNotSelected().performTouchInput { click(Offset(center.x, height * 0.3f)) }
    control.assertIsSelected()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.voice_mute), useUnmergedTree = true)
      .performTouchInput { click() }
    control.assertIsNotSelected()
  }

  @Test fun assistantEntryOpensFixedConversationAction() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var opens = 0
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
          connection = ConnectionUiState(profile = profile,
            me = MeUiState(gatewayId = "gateway")),
          onOpenAssistant = { opens++ })
      }
    }
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.onNodeWithTag("assistant-open").performClick()
    composeTestRule.runOnIdle { assertEquals(1, opens) }
  }

  @Test fun sendingTextIsVisibleBeforeAuthoritativeHistoryArrives() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val id = "11111111-2222-3333-4444-555555555555"
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id))
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value)
      }
    }
    composeTestRule.runOnIdle {
      state.value = state.value.copy(optimisticText = "Sending now", sending = true,
        chatSendSequence = 1, chatSendMessageId = "first")
    }
    val question = composeTestRule.onNodeWithText("Sending now", useUnmergedTree = true).assertIsDisplayed()
    val bubble = question.fetchSemanticsNode().boundsInRoot
    val header = composeTestRule.onNodeWithTag("chat-header-sidebar").fetchSemanticsNode().boundsInRoot
    val list = composeTestRule.onNodeWithTag("assistant-message-list").fetchSemanticsNode().boundsInRoot
    assertTrue(bubble.top in header.bottom .. list.top + list.height * 0.36f)
  }

  @Test fun sendingFromHistoryFollowsTheEndThroughAcknowledgementAndStreaming() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val history = (0 until 30).map { ConversationMessage("old-$it", "assistant", "History $it") }
    val state = mutableStateOf(ConnectionUiState(profile = profile,
      selectedConversationId = "11111111-2222-3333-4444-555555555555", messages = history))
    composeTestRule.setContent {
      XopcTheme { MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value) }
    }
    val list = composeTestRule.onNodeWithTag("assistant-message-list")
    composeTestRule.onNodeWithText("History 29").assertIsDisplayed()
    list.performScrollToNode(hasText("History 5"))
    list.performTouchInput { swipeDown() }
    composeTestRule.runOnIdle {
      state.value = state.value.copy(sending = true, optimisticText = "New question", chatSendMessageId = "local-new", chatSendSequence = 1)
    }
    val question = composeTestRule.onNodeWithText("New question", useUnmergedTree = true)
    question.assertIsDisplayed()
    val bubble = question.fetchSemanticsNode().boundsInRoot
    val listBounds = list.fetchSemanticsNode().boundsInRoot
    val composer = composeTestRule.onNodeWithTag("assistant-bottom-surface").fetchSemanticsNode().boundsInRoot
    assertTrue("The new question should be in the bottom half", bubble.top > listBounds.center.y)
    assertTrue("The input should leave space below the new question",
      composer.top - bubble.bottom >= 12f * composeTestRule.density.density)
    composeTestRule.runOnIdle {
      state.value = state.value.copy(sending = false, optimisticText = "", activeRunId = "run",
        messages = history + ConversationMessage("server-new", "user", "New question", renderId = "local-new"),
        liveMessages = listOf(ConversationMessage("reply", "assistant", "Short answer", "run")))
    }
    composeTestRule.onNodeWithText("Short answer").assertIsDisplayed()
    composeTestRule.runOnIdle {
      state.value = state.value.copy(liveMessages = listOf(ConversationMessage("reply", "assistant",
        (1..42).joinToString("\n\n") { "Reply paragraph $it" }, "run")))
    }
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertDoesNotExist()
    composeTestRule.onNodeWithText("Reply paragraph 42").assertIsDisplayed()
  }

  @Test fun meLoadingCentersLoopiInAvailableContent() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
          connection = ConnectionUiState(profile = profile,
            me = MeUiState(gatewayId = "gateway", loading = true)))
      }
    }
    val screen = composeTestRule.onNodeWithTag("me-screen").fetchSemanticsNode().boundsInRoot
    val panel = composeTestRule.onNodeWithTag("me-loading").fetchSemanticsNode().boundsInRoot
    val logo = composeTestRule.onNodeWithTag("brand-loading-logo").fetchSemanticsNode().boundsInRoot
    assertTrue(kotlin.math.abs(logo.center.x - panel.center.x) < 2f)
    assertTrue(panel.center.y > screen.top + screen.height * 0.35f)
    assertTrue(panel.center.y < screen.bottom - screen.height * 0.15f)
  }

  @Test fun assistantComposerSitsAboveTheNavigationInset() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = profile,
            selectedConversationId = "11111111-2222-3333-4444-555555555555",
            messages = (0 until 20).map { index ->
              ConversationMessage("message-$index", "assistant", "Reply $index") }))
      }
    }

    composeTestRule.waitForIdle()

    val composerBounds = composeTestRule.onAllNodesWithTag("assistant-bottom-surface")
      .fetchSemanticsNodes().single().boundsInRoot
    val inputBounds = composeTestRule.onAllNodesWithTag("assistant-input")
      .fetchSemanticsNodes().single().boundsInRoot
    val contentBounds = composeTestRule.onAllNodesWithTag("assistant-content-area")
      .fetchSemanticsNodes().single().boundsInRoot
    val maskBounds = composeTestRule.onAllNodesWithTag("bottom-content-mask")
      .fetchSemanticsNodes().single().boundsInRoot
    val lastMessageBounds = composeTestRule.onNodeWithTag("message-assistant-card-message-19")
      .fetchSemanticsNode().boundsInRoot
    assertTrue(composerBounds.top <= inputBounds.top)
    assertTrue(inputBounds.bottom <= composerBounds.bottom)
    assertTrue(contentBounds.bottom >= composerBounds.bottom)
    assertTrue(maskBounds.top >= composerBounds.bottom)
    assertTrue(lastMessageBounds.bottom <= composerBounds.top)
  }

  @Test fun assistantHistoryOpensAtLatestButDoesNotInterruptReadingOlderMessages() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val id = "11111111-2222-3333-4444-555555555555"
    val messages = (0 until 30).map { index ->
      ConversationMessage("message-$index", "assistant", "Reply $index")
    }
    val state = mutableStateOf(ConnectionUiState(profile = profile,
      selectedConversationId = id, historyLoading = true))
    val tab = mutableStateOf(HomeTab.Assistant)
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = tab.value, onSelectTab = { tab.value = it }, connection = state.value)
      }
    }
    composeTestRule.runOnIdle { state.value = state.value.copy(historyLoading = false, messages = messages) }
    composeTestRule.onNodeWithText("Reply 29").assertIsDisplayed()

    composeTestRule.onNodeWithTag("assistant-message-list").performScrollToNode(hasText("Reply 1"))
    composeTestRule.onNodeWithTag("assistant-message-list").performTouchInput { swipeDown() }
    composeTestRule.onNodeWithText("Reply 0").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertDoesNotExist()
    composeTestRule.runOnIdle {
      state.value = state.value.copy(messages = messages +
        ConversationMessage("message-30", "assistant", "Reply 30"))
    }
    composeTestRule.onNodeWithText("Reply 0").assertIsDisplayed()
    val top = composeTestRule.onNodeWithText("Reply 0").fetchSemanticsNode().boundsInRoot.top
    composeTestRule.runOnIdle { tab.value = HomeTab.Me }
    composeTestRule.waitForIdle()
    composeTestRule.runOnIdle { tab.value = HomeTab.Assistant }
    assertEquals(top, composeTestRule.onNodeWithText("Reply 0").fetchSemanticsNode().boundsInRoot.top, 2f)
  }

  @Test fun assistantFollowsNewMessagesAtBottomAndOffersJumpAfterReadingBack() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val id = "11111111-2222-3333-4444-555555555555"
    val initial = (0 until 117).map { index ->
      ConversationMessage("message-$index", "assistant", "Reply $index")
    }
    val state = mutableStateOf(ConnectionUiState(profile = profile,
      selectedConversationId = id, messages = initial))
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value)
      }
    }
    composeTestRule.onNodeWithText("Reply 116").assertIsDisplayed()
    composeTestRule.runOnIdle {
      state.value = state.value.copy(messages = initial +
        ConversationMessage("message-117", "assistant", "Reply 117"))
    }
    composeTestRule.onNodeWithText("Reply 117").assertIsDisplayed()

    composeTestRule.onNodeWithTag("assistant-message-list").performScrollToNode(hasText("Reply 1"))
    composeTestRule.onNodeWithTag("assistant-message-list").performTouchInput { swipeDown() }
    composeTestRule.onNodeWithText("Reply 0").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-message-list").performTouchInput {
      swipeUp(startY = height * 0.55f, endY = height * 0.45f, durationMillis = 400)
    }
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertIsDisplayed()
    val jumpBounds = composeTestRule.onNodeWithTag("assistant-jump-bottom")
      .fetchSemanticsNode().boundsInRoot
    val viewportBounds = composeTestRule.onNodeWithTag("assistant-content-area")
      .fetchSemanticsNode().boundsInRoot
    assertEquals(viewportBounds.center.x, jumpBounds.center.x, 1f)
    composeTestRule.onNodeWithTag("assistant-jump-arrow", useUnmergedTree = true).assertExists()
    composeTestRule.onNodeWithTag("assistant-jump-working", useUnmergedTree = true).assertDoesNotExist()
    composeTestRule.runOnIdle {
      state.value = state.value.copy(messages = state.value.messages +
        ConversationMessage("message-118", "assistant", "Reply 118"))
    }
    composeTestRule.onNodeWithText("Reply 118").assertIsNotDisplayed()
    composeTestRule.onNodeWithTag("assistant-jump-bottom").performClick()
    composeTestRule.onNodeWithText("Reply 118").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertDoesNotExist()
  }

  @Test fun assistantStreamingTextFollowsTailOnlyWhileAtBottom() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val id = "11111111-2222-3333-4444-555555555555"
    val messages = (0 until 24).map { index ->
      ConversationMessage("message-$index", "assistant", "Reply $index")
    }
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = messages, activeRunId = "run-1", liveMessages = listOf(ConversationMessage("live:run-1", "assistant", "Starting", "run-1"))))
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value)
      }
    }
    val stream = (0 until 24).joinToString("\n\n") { "Paragraph $it" } + "\n\nTail marker"
    composeTestRule.runOnIdle { state.value = state.value.copy(liveMessages = listOf(ConversationMessage("live:run-1", "assistant", stream, "run-1"))) }
    composeTestRule.waitUntil(5_000) { composeTestRule.onNodeWithText("Tail marker").isDisplayed() }

    composeTestRule.onNodeWithTag("assistant-message-list").performScrollToNode(hasText("Reply 1"))
    composeTestRule.onNodeWithTag("assistant-message-list").performTouchInput { swipeDown() }
    composeTestRule.onNodeWithText("Reply 0").assertIsDisplayed()
    composeTestRule.runOnIdle { state.value = state.value.copy(liveMessages = listOf(ConversationMessage("live:run-1", "assistant", stream + "\n\nMore output", "run-1"))) }
    composeTestRule.onNodeWithText("Reply 0").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-message-list").performTouchInput {
      swipeUp(startY = height * 0.55f, endY = height * 0.45f, durationMillis = 400)
    }
    composeTestRule.onNodeWithTag("assistant-jump-bottom").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-jump-working", useUnmergedTree = true).assertExists()
    composeTestRule.onNodeWithTag("assistant-jump-arrow", useUnmergedTree = true).assertDoesNotExist()
    composeTestRule.runOnIdle { state.value = state.value.copy(activeRunId = null, liveMessages = emptyList()) }
    composeTestRule.onNodeWithTag("assistant-jump-arrow", useUnmergedTree = true).assertExists()
    composeTestRule.onNodeWithTag("assistant-jump-working", useUnmergedTree = true).assertDoesNotExist()
  }

  @Test fun assistantOlderPageKeepsVisibleMessageAfterPrepend() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val id = "11111111-2222-3333-4444-555555555555"
    val latest = (20 until 40).map { index ->
      ConversationMessage("message-$index", "assistant", "Reply $index")
    }
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = latest, historyTranscriptId = "transcript-1", historyBefore = "20"))
    var requests = 0
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
          onLoadOlderHistory = {
            requests++
            state.value = state.value.copy(historyLoadingOlder = true)
          })
      }
    }
    composeTestRule.onNodeWithTag("assistant-message-list").performScrollToNode(hasTestTag("assistant-load-older"))
    composeTestRule.onNodeWithTag("assistant-load-older").performClick()
    assertEquals(1, requests)
    composeTestRule.runOnIdle {
      state.value = state.value.copy(messages = (0 until 20).map { index ->
        ConversationMessage("message-$index", "assistant", "Reply $index")
      } + latest, historyBefore = null, historyLoadingOlder = false)
    }
    composeTestRule.onNodeWithText("Reply 20").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-load-older").assertDoesNotExist()
  }

  @Test fun secondaryDestinationsHaveNoComposer() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val selectedTab = mutableStateOf(HomeTab.Conversations)
    val progress = ProgressUiState(gatewayId = "gateway", background = (0 until 5).map { index ->
      ProgressItem("work-$index", "Work $index", "In progress", null, null, null)
    })
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = selectedTab.value, onSelectTab = { selectedTab.value = it },
          connection = ConnectionUiState(profile = profile, progress = progress))
      }
    }

    listOf(
      HomeTab.Conversations to "conversations-list",
      HomeTab.Progress to "progress-overview-list",
      HomeTab.Notes to "notes-list",
      HomeTab.Me to "me-screen",
    ).forEach { (tab, contentTag) ->
      composeTestRule.runOnUiThread { selectedTab.value = tab }
      composeTestRule.waitForIdle()
      composeTestRule.onNodeWithTag(contentTag).assertIsDisplayed()
      composeTestRule.onNodeWithTag("assistant-input").assertDoesNotExist()
    }
  }

  @Test fun tappingChatContentDismissesComposerFocus() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = "test"))
    }

    composeTestRule.onNodeWithTag("assistant-input").performClick()
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
    composeTestRule.onNodeWithTag("assistant-welcome").performTouchInput { click() }
    composeTestRule.onNodeWithTag("assistant-input").assertIsNotFocused()
  }

  @Test fun messageReferencesTargetsAndAttachmentPreviewAreInteractive() {
    val id = "11111111-2222-3333-4444-555555555555"
    val media = ConversationMedia("media-1", "brief.txt", "document", "text/plain", 5,
      "data:text/plain;base64,aGVsbG8=")
    val user = ConversationMessage("user-1", "user", "Review this", hasNonTextContent = true,
      media = listOf(media), references = listOf(ConversationReference("note", "note-1", "3", "Brief")))
    val assistant = ConversationMessage("assistant-1", "assistant", "Created [task](/tasks/task-1)",
      targets = listOf(ConversationTarget("task", "task-1", "Ship", capabilities = listOf("open"))),
      outcome = ConversationOutcome("succeeded", "Created report", listOf(ConversationArtifact(
        "artifact-1", "report.md", "document", "text/markdown", 6, "available", "artifact_store",
        listOf("preview"), "data:text/markdown;base64,cmVwb3J0", null, null))))
    var selectedTab by mutableStateOf(HomeTab.Assistant)
    var openedNote = ""
    var openedTask = ""
    composeTestRule.setContent {
      XopcTheme {
      MainContent(selectedTab = selectedTab, onSelectTab = { selectedTab = it },
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, messages = listOf(user, assistant)),
        onOpenNote = { openedNote = it }, onResolveTaskConversation = { openedTask = it; id },
        onLoadMessageMedia = { _, _ -> "hello".toByteArray() })
      }
    }
    saveAcceptanceScreenshot("message-parity-chat.png")
    val userBounds = composeTestRule.onNodeWithTag("message-more-user-1")
      .fetchSemanticsNode().boundsInRoot
    val assistantBounds = composeTestRule.onNodeWithTag("message-assistant-card-assistant-1", useUnmergedTree = true)
      .fetchSemanticsNode().boundsInRoot
    assertTrue(userBounds.left > assistantBounds.left)
    assertTrue(userBounds.right > assistantBounds.right)
    composeTestRule.onNodeWithTag("message-more-assistant-1").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-reference-note-note-1").performClick()
    composeTestRule.runOnIdle {
      assertEquals("note-1", openedNote)
      assertEquals(HomeTab.Notes, selectedTab)
    }
    composeTestRule.onNodeWithTag("notes-back").performClick()
    composeTestRule.onNodeWithTag("message-media-media-1").performClick()
    composeTestRule.onNodeWithTag("file-preview-text").assertTextContains("hello")
    saveAcceptanceScreenshot("message-parity-preview.png", "message-media-preview")
    composeTestRule.onNodeWithTag("message-media-preview-close").performClick()
    composeTestRule.onNodeWithTag("message-artifact-artifact-1").performScrollTo().performClick()
    composeTestRule.onNodeWithText("hello").assertExists()
    composeTestRule.onNodeWithTag("message-media-preview-close").performClick()
    composeTestRule.onNodeWithTag("message-target-task-task-1").performScrollTo().performClick()
    composeTestRule.runOnIdle {
      assertEquals("task-1", openedTask)
      assertEquals(HomeTab.Assistant, selectedTab)
    }
  }

  @Test fun userImageVoiceAndFileAttachmentsMatchTheHarmonyDisclosureLayout() {
    val id = "11111111-2222-3333-4444-555555555555"
    val png = ByteArrayOutputStream().use { output ->
      Bitmap.createBitmap(12, 12, Bitmap.Config.ARGB_8888).also {
        it.eraseColor(android.graphics.Color.BLUE)
      }.compress(Bitmap.CompressFormat.PNG, 100, output)
      output.toByteArray()
    }
    val media = listOf(
      ConversationMedia("audio-1", "voice.m4a", "audio", "audio/mp4", 2048, "media://audio-1"),
      ConversationMedia("image-1", "one.png", "image", "image/png", png.size.toLong(), "media://image-1"),
      ConversationMedia("image-2", "two.png", "image", "image/png", png.size.toLong(), "media://image-2"),
      ConversationMedia("image-3", "three.png", "image", "image/png", png.size.toLong(), "media://image-3"),
      ConversationMedia("file-1", "one.txt", "document", "text/plain", 3, "media://file-1"),
      ConversationMedia("file-2", "two.bin", "document", "application/octet-stream", 4, "media://file-2"),
      ConversationMedia("file-3", "three.json", "document", "application/json", 5, "media://file-3"),
      ConversationMedia("file-4", "four.csv", "document", "text/csv", 6, "media://file-4"))
    composeTestRule.setContent {
      XopcTheme {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id,
          messages = listOf(ConversationMessage("user-media", "user", "请查看", media = media))),
        onLoadMessageMedia = { _, item -> if (item.mimeType.startsWith("image/")) png else "abc".toByteArray() })
      }
    }
    composeTestRule.onNodeWithTag("message-audio-audio-1").assertExists()
    val audioBounds = composeTestRule.onNodeWithTag("message-audio-audio-1")
      .fetchSemanticsNode().boundsInRoot
    val bubbleBounds = composeTestRule.onNodeWithTag("message-more-user-media")
      .fetchSemanticsNode().boundsInRoot
    assertTrue(audioBounds.width < bubbleBounds.width)
    composeTestRule.onNodeWithTag("message-image-grid", useUnmergedTree = true).assertExists()
    val imageBounds = (1..3).map { index -> composeTestRule.onNodeWithTag("message-image-image-$index")
      .fetchSemanticsNode().boundsInRoot }
    assertEquals(imageBounds[0].top, imageBounds[2].top, 1f)
    assertTrue(imageBounds[2].right <= bubbleBounds.right)
    composeTestRule.onNodeWithTag("message-image-thumbnail-image-1", useUnmergedTree = true).assertExists()
    saveAcceptanceScreenshot("message-media-layout.png")
    composeTestRule.onNodeWithTag("message-image-image-1").performClick()
    composeTestRule.onNodeWithTag("message-media-preview-image").assertExists()
    composeTestRule.onNodeWithTag("file-save-version").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-image-next").performClick()
    composeTestRule.onNodeWithText("2 / 3").assertExists()
    composeTestRule.onNodeWithTag("message-image-pager").performTouchInput { swipeLeft() }
    composeTestRule.onNodeWithText("3 / 3").assertExists()
    composeTestRule.onNodeWithTag("file-save-version").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-media-preview-close").performClick()

    composeTestRule.onNodeWithTag("message-attachments-toggle-user-media").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("message-media-file-4").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("file-preview-text").assertTextContains("abc")
    composeTestRule.onNodeWithTag("message-media-preview-close").performClick()

    composeTestRule.onNodeWithTag("message-media-file-2").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("message-media-preview-binary").assertExists()
    composeTestRule.onNodeWithTag("message-media-open-system").assertExists()
    composeTestRule.onNodeWithTag("message-media-preview-close").performClick()

    composeTestRule.onNodeWithTag("message-audio-audio-1").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("message-media-preview-audio").assertDoesNotExist()
    saveAcceptanceScreenshot("message-inline-audio.png")
  }

  @Test fun failedAssistantOutcomeKeepsAVisibleStatusInsideItsCard() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
            selectedConversationId = id, messages = listOf(ConversationMessage("failed-answer", "assistant", "",
              outcome = ConversationOutcome("failed", null, emptyList())))))
      }
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.message_result_failed)).assertExists()
  }

  @Test fun assistantMarkdownLinkStaysInlineAndOpensItsTarget() {
    val id = "11111111-2222-3333-4444-555555555555"
    var openedTask = ""
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
            selectedConversationId = id,
            messages = listOf(ConversationMessage("linked-answer", "assistant", "[task](/tasks/task-1)"))),
          onResolveTaskConversation = { openedTask = it; id })
      }
    }
    val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
    val link = composeTestRule.onNodeWithText("task", useUnmergedTree = true)
    link.performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
    link.performTouchInput { click(layouts.single().getBoundingBox(0).center) }
    assertEquals("task-1", openedTask)
  }

  @Test fun assistantSettingsAndMcpLinksOpenAndReturnToChat() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var tab by mutableStateOf(HomeTab.Assistant)
    var mutations = 0
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = tab, onSelectTab = { tab = it },
          connection = ConnectionUiState(profile = profile, selectedConversationId = "chat",
            messages = listOf(ConversationMessage("link", "assistant",
              "[Language](xopc://settings/language)\n\n[MCP](xopc://capabilities/mcp?id=example&url=https%3A%2F%2Fexample.com%2Fmcp)"))),
          onCapabilityPanel = { _, _, request ->
            if (request != null) mutations++
            JSONObject("""{"fields":[{"id":"url","label":"Server URL","type":"text"}],
              "actions":[{"id":"create","label":"Check connection"}]}""")
          })
      }
    }
    fun tapLink(label: String) {
      val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
      val link = composeTestRule.onNodeWithText(label, useUnmergedTree = true)
      link.performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
      link.performTouchInput { click(layouts.single().getBoundingBox(0).center) }
    }
    tapLink("Language")
    composeTestRule.onNodeWithTag("language-system").assertExists()
    androidx.test.espresso.Espresso.pressBack()
    tapLink("MCP")
    composeTestRule.onNodeWithTag("capability-field-url").assertTextContains("https://example.com/mcp")
    composeTestRule.onNodeWithTag("capability-panel-create").assertExists()
    assertEquals(0, mutations)
    composeTestRule.onNodeWithTag("capability-panel-close").performClick()
    composeTestRule.onNodeWithTag("assistant-content-area").assertExists()
  }

  @Test fun assistantHttpLinkRequestsExternalConfirmation() {
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
            selectedConversationId = "11111111-2222-3333-4444-555555555555",
            messages = listOf(ConversationMessage("link", "assistant", "[docs](http://example.com/page)"))))
      }
    }
    val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
    composeTestRule.onNodeWithText("docs", useUnmergedTree = true).performSemanticsAction(
      androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
    composeTestRule.onNodeWithText("docs", useUnmergedTree = true).performTouchInput {
      click(layouts.single().getBoundingBox(0).center)
    }
    composeTestRule.waitUntil(5_000) {
      composeTestRule.onNodeWithText("http://example.com/page").isDisplayed()
    }
    composeTestRule.onNodeWithText("http://example.com/page").assertIsDisplayed()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_cancel)).performClick()
    composeTestRule.onNodeWithText("http://example.com/page").assertDoesNotExist()
  }

  private fun saveAcceptanceScreenshot(name: String, tag: String? = null) {
    val node = if (tag == null) composeTestRule.onAllNodes(isRoot()).onFirst()
      else composeTestRule.onNodeWithTag(tag)
    val image = node.captureToImage().asAndroidBitmap()
    val file = File(composeTestRule.activity.getExternalFilesDir(null), name)
    FileOutputStream(file).use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
  }

  @Test fun photoActionOpensSystemPickerAndCancelReturnsWithoutAddingAnAttachment() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val conversationId = "11111111-2222-3333-4444-555555555555"
    val draft = "Keep the draft when cancelling"
    var added = 0
    composeTestRule.setContent {
      MainScreen(connection = ConnectionUiState(profile = profile,
        selectedConversationId = conversationId, realtimeStatus = "connected", draftText = draft),
        onCreateOrdinaryDraft = { conversationId },
        onAddDraftAttachments = { _, _, uris -> added += uris.size })
    }
    val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    val ownPackage = composeTestRule.activity.packageName
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-photos").performClick()
    try {
      composeTestRule.waitUntil(10_000) {
        val foreground = automation.rootInActiveWindow?.packageName?.toString()
        foreground != null && foreground != ownPackage
      }
    } finally {
      automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
    }
    composeTestRule.waitUntil(10_000) {
      automation.rootInActiveWindow?.packageName?.toString() == ownPackage
    }
    composeTestRule.onNodeWithTag("assistant-input").assertTextContains(draft)
    assertEquals(0, added)
  }

  @Test fun systemPhotoSelectionAddsTwoImagesToOneDraftAndAllowsRemovingOne() {
    val context = composeTestRule.activity
    val gatewayId = UUID.randomUUID().toString()
    val conversationId = UUID.randomUUID().toString()
    val sources = mutableListOf<Uri>()
    val store = ChatAttachmentStore(context)
    val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    try {
      for (color in listOf(android.graphics.Color.RED, android.graphics.Color.BLUE)) {
        val source = checkNotNull(context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
          ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, "xopc-picker-${UUID.randomUUID()}.jpg")
            put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
          }))
        sources += source
        context.contentResolver.openOutputStream(source)!!.use { output ->
          Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
            .compress(Bitmap.CompressFormat.JPEG, 90, output)
        }
        context.contentResolver.update(source, ContentValues().apply {
          put(MediaStore.MediaColumns.IS_PENDING, 0)
        }, null, null)
      }
      val connection = mutableStateOf(ConnectionUiState(
        profile = GatewayProfile(gatewayId, "Test", "key", "device", emptyList(), ""),
        selectedConversationId = conversationId, realtimeStatus = "connected",
      ))
      val returnedUris = AtomicReference<List<Uri>?>(null)
      composeTestRule.setContent {
        MainScreen(connection = connection.value,
          onCreateOrdinaryDraft = { conversationId },
          onAddDraftAttachments = { returnedGatewayId, returnedId, uris ->
            assertEquals(gatewayId, returnedGatewayId)
            assertEquals(conversationId, returnedId)
            uris.forEach { store.import(returnedGatewayId, returnedId, it) }
            connection.value = connection.value.copy(draftAttachments = store.list(gatewayId, conversationId))
            returnedUris.set(uris)
          },
          onRemoveDraftAttachment = { id ->
            store.remove(gatewayId, conversationId, id)
            connection.value = connection.value.copy(draftAttachments = store.list(gatewayId, conversationId))
          })
      }
      composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
      composeTestRule.onNodeWithTag("assistant-action-photos").performClick()
      fun pickerNodes(root: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> {
        if (root == null) return emptyList()
        return listOf(root) + (0 until root.childCount).flatMap { pickerNodes(root.getChild(it)) }
      }
      fun photos(): List<AccessibilityNodeInfo> = pickerNodes(automation.rootInActiveWindow)
        .filter { node -> node.isClickable && node.className == "android.widget.FrameLayout" &&
          pickerNodes(node).any { it.viewIdResourceName?.endsWith(":id/icon_thumbnail") == true } }
      composeTestRule.waitUntil(10_000) { photos().size >= 2 }
      for (index in 0..1) {
        check(photos()[index].performAction(AccessibilityNodeInfo.ACTION_CLICK)) { "PHOTO_PICKER_ITEM_UNAVAILABLE" }
      }
      fun confirm() = pickerNodes(automation.rootInActiveWindow).firstOrNull { node ->
        node.isClickable && (node.viewIdResourceName?.endsWith(":id/button_add") == true ||
          node.text?.toString()?.matches(Regex("(?i)add.*2.*")) == true)
      }
      composeTestRule.waitUntil(10_000) { confirm() != null }
      check(confirm()?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) { "PHOTO_PICKER_CONFIRM_UNAVAILABLE" }
      composeTestRule.waitUntil(10_000) { returnedUris.get()?.size == 2 }
      val selected = store.list(gatewayId, conversationId)
      assertEquals(2, selected.size)
      assertTrue(selected.all { it.type == "image" })
      selected.forEach { item -> composeTestRule.onNodeWithTag("assistant-attachment-remove-${item.id}").assertExists() }
      saveAcceptanceScreenshot("chat-multi-photo-draft.png")
      composeTestRule.onNodeWithTag("assistant-attachment-remove-${selected[0].id}").performClick()
      assertEquals(listOf(selected[1]), store.list(gatewayId, conversationId))
    } finally {
      if (automation.rootInActiveWindow?.packageName?.toString() != context.packageName) {
        automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
      }
      sources.forEach { source -> runCatching { context.contentResolver.delete(source, null, null) } }
      store.removeGateway(gatewayId)
    }
  }

  private fun awaitCamera(automation: android.app.UiAutomation) {
    try {
      composeTestRule.waitUntil(10_000) {
        automation.rootInActiveWindow?.packageName?.toString() == "com.android.camera2"
      }
    } catch (error: androidx.compose.ui.test.ComposeTimeoutException) {
      throw AssertionError("Camera did not open; foreground=${automation.rootInActiveWindow?.packageName}", error)
    }
  }

  @Test fun cameraCancelReturnsToConversationWithoutAttachment() {
    InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
      composeTestRule.activity.packageName, Manifest.permission.CAMERA)
    val profile = GatewayProfile(UUID.randomUUID().toString(), "Test", "key", "device", emptyList(), "")
    val conversationId = UUID.randomUUID().toString()
    var added = 0
    composeTestRule.setContent {
      MainScreen(connection = ConnectionUiState(profile = profile,
        selectedConversationId = conversationId, realtimeStatus = "connected"),
        onAddCapturedDraftAttachment = { _, _, _ -> added++ })
    }
    val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    val ownPackage = composeTestRule.activity.packageName
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-camera").performClick()
    try {
      awaitCamera(automation)
    } finally {
      automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
    }
    composeTestRule.waitUntil(10_000) {
      automation.rootInActiveWindow?.packageName?.toString() == ownPackage
    }
    composeTestRule.onNodeWithTag("assistant-input").assertExists()
    assertEquals(0, added)
  }

  @Test fun cameraShutterReturnsToTheSameConversationAndSnapshotsPhoto() {
    InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
      composeTestRule.activity.packageName, Manifest.permission.CAMERA)
    val context = composeTestRule.activity
    val gatewayId = UUID.randomUUID().toString()
    val conversationId = UUID.randomUUID().toString()
    val store = ChatAttachmentStore(context)
    val captured = AtomicReference<ChatAttachment?>()
    val returnedConversationId = AtomicReference<String?>()
    try {
      composeTestRule.setContent {
        MainScreen(connection = ConnectionUiState(profile = GatewayProfile(gatewayId,
          "Test", "key", "device", emptyList(), ""), selectedConversationId = conversationId,
          realtimeStatus = "connected"),
          onAddCapturedDraftAttachment = { returnedGatewayId, returnedId, uri ->
            assertEquals(gatewayId, returnedGatewayId)
            returnedConversationId.set(returnedId)
            captured.set(store.import(returnedGatewayId, returnedId, uri))
          })
      }
      val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
      composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
      composeTestRule.onNodeWithTag("assistant-action-camera").performClick()
      awaitCamera(automation)
      fun findShutter(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.isClickable && (node.viewIdResourceName?.contains("shutter") == true ||
          node.contentDescription?.toString()?.contains("shutter", ignoreCase = true) == true)) return node
        for (index in 0 until node.childCount) {
          findShutter(node.getChild(index))?.let { return it }
        }
        return null
      }
      try {
        composeTestRule.waitUntil(10_000) { findShutter(automation.rootInActiveWindow) != null }
      } catch (error: androidx.compose.ui.test.ComposeTimeoutException) {
        val nodes = mutableListOf<String>()
        fun inspect(node: AccessibilityNodeInfo?) {
          if (node == null || nodes.size >= 80) return
          nodes += "${node.className}:${node.viewIdResourceName}:${node.contentDescription}:${node.isClickable}"
          for (index in 0 until node.childCount) inspect(node.getChild(index))
        }
        inspect(automation.rootInActiveWindow)
        throw AssertionError("Camera shutter not exposed: $nodes", error)
      }
      try {
        check(findShutter(automation.rootInActiveWindow)?.performAction(
          AccessibilityNodeInfo.ACTION_CLICK) == true) { "CAMERA_SHUTTER_UNAVAILABLE" }
        fun findDone(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
          if (node == null) return null
          if (node.viewIdResourceName == "com.android.camera2:id/done_button") return node
          for (index in 0 until node.childCount) {
            findDone(node.getChild(index))?.let { return it }
          }
          return null
        }
        composeTestRule.waitUntil(10_000) { findDone(automation.rootInActiveWindow) != null }
        check(findDone(automation.rootInActiveWindow)?.performAction(
          AccessibilityNodeInfo.ACTION_CLICK) == true) { "CAMERA_CONFIRM_UNAVAILABLE" }
        try {
          composeTestRule.waitUntil(15_000) { captured.get() != null }
        } catch (error: androidx.compose.ui.test.ComposeTimeoutException) {
          val nodes = mutableListOf<String>()
          fun inspect(node: AccessibilityNodeInfo?) {
            if (node == null || nodes.size >= 80) return
            nodes += "${node.className}:${node.viewIdResourceName}:${node.contentDescription}:${node.text}:${node.isClickable}"
            for (index in 0 until node.childCount) inspect(node.getChild(index))
          }
          inspect(automation.rootInActiveWindow)
          throw AssertionError("Camera after shutter: ${automation.rootInActiveWindow?.packageName}: $nodes", error)
        }
      } finally {
        if (captured.get() == null) automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
      }
      assertEquals(conversationId, returnedConversationId.get())
      assertEquals("image", captured.get()?.type)
      assertEquals(listOf(captured.get()), store.list(gatewayId, conversationId))
      val payload = store.wirePayloads(gatewayId, conversationId, listOf(captured.get()!!))
      assert(payload.getJSONObject(0).getString("data").isNotEmpty())
    } finally {
      store.removeGateway(gatewayId)
    }
  }

  @Test fun sidebarBadgeTracksCurrentGatewayAttention() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val item = ProgressItem("attention-1", "Decision", "Choose", null, null, null)
    var homeRefreshes = 0
    var taskRefreshes = 0
    val connection = mutableStateOf(ConnectionUiState(profile = profile,
      progress = ProgressUiState(gatewayId = "gateway", needsUser = listOf(item))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = connection.value,
        onRefreshProgressHome = { homeRefreshes++ }, onRefreshProgressTasks = { taskRefreshes++ })
    }
    composeTestRule.runOnIdle { assert(homeRefreshes == 1 && taskRefreshes == 0) }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("progress-attention-badge", useUnmergedTree = true)
      .assertTextEquals("1")
    composeTestRule.runOnIdle {
      connection.value = connection.value.copy(progress = ProgressUiState(gatewayId = "gateway",
        needsUser = List(100) { index -> item.copy(id = "attention-$index") }))
    }
    composeTestRule.onNodeWithTag("progress-attention-badge", useUnmergedTree = true)
      .assertTextEquals("99+")
    composeTestRule.runOnIdle {
      connection.value = connection.value.copy(progress = ProgressUiState(gatewayId = "other",
        needsUser = listOf(item)))
    }
    composeTestRule.onNodeWithTag("progress-attention-badge", useUnmergedTree = true)
      .assertDoesNotExist()
  }

  @Test fun unpairedConnectionKeepsSettingsReachableWithoutTabs() {
    var pairCalls = 0
    val selectedTab = mutableStateOf(HomeTab.Me)
    composeTestRule.setContent {
      MainContent(selectedTab = selectedTab.value, onSelectTab = { selectedTab.value = it },
        connection = ConnectionUiState(), onPair = { pairCalls++ })
    }
    composeTestRule.onNodeWithTag("pairing-title").assertExists()
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    composeTestRule.onNodeWithTag("pairing-settings").performClick()
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.onNodeWithText("Language").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("language-zh-CN").assertExists()
    composeTestRule.onNodeWithTag("settings-back").performClick()
    composeTestRule.onNodeWithText("Appearance").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("appearance-dark").assertExists()
    composeTestRule.onNodeWithTag("settings-back").performClick()
    composeTestRule.onNodeWithTag("settings-back").performClick()
    composeTestRule.onNodeWithTag("pairing-scan").assertExists()
    composeTestRule.onNodeWithTag("pairing-help").performClick()
    composeTestRule.onNodeWithTag("pairing-ready").performClick()
    composeTestRule.onNodeWithTag("pairing-manual").performClick()
    composeTestRule.onNodeWithTag("pairing-link").assertExists()
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    composeTestRule.onNodeWithTag("pairing-back").assertDoesNotExist()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("pairing-scan").assertExists()
    assert(pairCalls == 0)
  }

  @Test fun unpairedGatewayUsesQrScanAsThePrimaryAction() {
    var scans = 0
    var pairedLink = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(), onPair = { pairedLink = it }, onScanPairing = { scans++ })
    }
    composeTestRule.onNodeWithTag("pairing-scan").assertIsEnabled().performClick()
    composeTestRule.runOnIdle {
      assertEquals(1, scans)
      assertEquals("", pairedLink)
    }
    composeTestRule.onNodeWithTag("pairing-manual").performClick()
    composeTestRule.onNodeWithTag("pairing-link").assertExists()
    composeTestRule.onNodeWithTag("pairing-submit").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("pairing-link").performTextInput("  test-link  ")
    composeTestRule.onNodeWithTag("pairing-submit").assertIsEnabled().performClick()
    assertEquals("test-link", pairedLink)
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    composeTestRule.onNodeWithTag("pairing-back").assertDoesNotExist()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("pairing-scan").assertExists()
  }

  @Test fun pendingGatewayApprovalShowsCodeAndCancelWithoutTabs() {
    var cancellations = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(pairing = true, confirmationCode = "123456"),
        onCancelPairing = { cancellations++ })
    }
    composeTestRule.onNodeWithTag("pairing-confirmation-code").assertExists()
    composeTestRule.onNodeWithTag("pairing-cancel").performClick()
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    assertEquals(1, cancellations)
  }

  @Test fun gatewayQrScanOpensLiveCameraWithoutAPhotoShutter() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val packageName = composeTestRule.activity.packageName
    instrumentation.uiAutomation.executeShellCommand("pm grant $packageName ${Manifest.permission.CAMERA}").close()
    composeTestRule.setContent { MainScreen() }
    composeTestRule.onNodeWithTag("pairing-scan").performClick()
    composeTestRule.onNodeWithTag("pairing-scanner").assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.pairing_scanner_hint)).assertExists()
    composeTestRule.onNodeWithTag("pairing-scanner-pick-image").assertExists()
    composeTestRule.onNodeWithTag("pairing-scanner-close").performClick()
    composeTestRule.onNodeWithTag("pairing-scanner").assertDoesNotExist()
  }

  @Test fun unpairedGatewaySupportsDirectLocalImageScanAction() {
    var imageScans = 0
    composeTestRule.setContent {
      androidx.compose.runtime.CompositionLocalProvider(
        LocalPairingImageScanAction provides PairingImageScanAction(onScanImage = { imageScans++ }),
      ) {
        MainContent(
          selectedTab = HomeTab.Assistant,
          onSelectTab = {},
          connection = ConnectionUiState(),
        )
      }
    }
    composeTestRule.onNodeWithTag("pairing-scan-image").assertIsEnabled().performClick()
    composeTestRule.runOnIdle { assertEquals(1, imageScans) }
  }

  @Test fun pairingScannerDialogDecodesPickedLocalImageAndShowsErrorWhenMissingQr() {
    var detected = ""
    var pickAttempt = 0
    val invalidUri = android.net.Uri.parse("content://ai.xopc.test/no-qr.png")
    val validUri = android.net.Uri.parse("content://ai.xopc.test/valid-qr.png")
    composeTestRule.setContent {
      PairingQrScannerDialog(
        onDetected = { detected = it },
        onClose = {},
        onError = {},
        decodeImageUri = { _, uri ->
          if (uri == validUri) "xopc://pair/v4/from-local-image" else null
        },
        onPickImageOverride = { deliver ->
          pickAttempt++
          deliver(if (pickAttempt == 1) invalidUri else validUri)
        },
      )
    }
    composeTestRule.onNodeWithTag("pairing-scanner-pick-image").performClick()
    composeTestRule.waitUntil(3_000) {
      composeTestRule.onAllNodesWithTag("pairing-scanner-image-error").fetchSemanticsNodes().isNotEmpty()
    }
    assertEquals("", detected)

    composeTestRule.onNodeWithTag("pairing-scanner-pick-image").performClick()
    composeTestRule.waitUntil(3_000) { detected == "xopc://pair/v4/from-local-image" }
    assertEquals("xopc://pair/v4/from-local-image", detected)
  }

  @Test fun settingsOpensShareCenterWithoutTheTopLevelDockAndReturns() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val share = ShareItem("share-1", "note", "Test note", "https://share.example/s/1", null,
      "public", "", "2030-01-01T00:00:00Z", false, false)
    var loads = 0
    var closes = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
        connection = ConnectionUiState(profile = profile,
          shares = ShareCenterUiState("gateway", listOf(share))),
        onLoadShares = { loads++ }, onCloseShares = { closes++ })
    }
    composeTestRule.onNodeWithText("Shared links").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("share-center").assertExists()
    composeTestRule.onNodeWithTag("share-share-1").assertExists()
    composeTestRule.onNodeWithTag("tab-Me").assertDoesNotExist()
    composeTestRule.runOnIdle { assert(loads == 1) }
    composeTestRule.onNodeWithTag("shares-back").performClick()
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.runOnIdle { assert(closes == 1) }
  }

  @Test fun settingsOpensGatewayBackedGoalsDirectly() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val summary = UserModelSummary("Mia", "Designer", UserModelCounts(4, 2, 2, 1, 3),
      "Ship app", "Launch", listOf(UserGoal("g1", "Ship app", "Launch", "active", null, true)),
      emptyList(), emptyList())
    var loads = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {}, connection = ConnectionUiState(
        profile = profile, realtimeStatus = "connected",
        me = MeUiState("gateway", summary)), onLoadUserModel = { loads++ })
    }
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.onNodeWithTag("settings-goals").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("user-goals-screen").assertExists()
    composeTestRule.onNodeWithText("Ship app").assertExists()
    composeTestRule.onNodeWithTag("user-goals-back").performClick()
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    assert(loads == 1)
  }

  @Test fun goalListAndCapsulesSwipeBetweenOngoingAndAchieved() {
    val summary = UserModelSummary("Mia", "", UserModelCounts(0, 0, 0, 0, 0), "", "",
      listOf(UserGoal("ongoing", "In progress", "Keep going", "active", null, false),
        UserGoal("achieved", "Done already", "Delivered", "achieved", null, false)),
      emptyList(), emptyList())
    composeTestRule.setContent {
      UserGoalsScreen(MeUiState("gateway", summary),
        androidx.compose.foundation.layout.PaddingValues(), onRefresh = {}, onSaveGoal = { _, _, _, _, _ -> })
    }
    val ongoing = composeTestRule.onNodeWithTag("user-goals-ongoing")
    val achieved = composeTestRule.onNodeWithTag("user-goals-achieved")
    ongoing.assertIsSelected()
    composeTestRule.onNodeWithTag("goal-ongoing").performTouchInput { swipeLeft() }
    achieved.assertIsSelected()
    composeTestRule.onNodeWithTag("goal-achieved").assertExists()
    composeTestRule.onNodeWithTag("user-goal-sheet").assertDoesNotExist()

    achieved.performTouchInput { swipeRight() }
    ongoing.assertIsSelected()
    composeTestRule.onNodeWithTag("goal-ongoing").assertExists()
    achieved.performClick()
    achieved.assertIsSelected()
    composeTestRule.onNodeWithTag("goal-achieved").performClick()
    composeTestRule.onNodeWithTag("user-goal-sheet").assertExists()
  }

  @Test fun settingsOpensPrivacyMenuAndAppAboutDirectly() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val summary = UserModelSummary("Mia", "Designer", UserModelCounts(0, 0, 0, 0, 0),
      "", "", emptyList(), emptyList(), emptyList())
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {}, connection = ConnectionUiState(
        profile = profile, me = MeUiState("gateway", summary)))
    }
    composeTestRule.onNodeWithTag("settings-privacy-memory").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("about-you-screen").assertExists()
    composeTestRule.onNodeWithTag("about-you-search-toggle").assertDoesNotExist()
    composeTestRule.onNodeWithTag("about-you-menu").performClick()
    composeTestRule.onNodeWithTag("about-you-tab-overview").assertIsSelected()
    composeTestRule.onNodeWithTag("about-you-tab-understanding").performClick()
    composeTestRule.onNodeWithTag("about-you-search-toggle").performClick()
    composeTestRule.onNodeWithTag("about-you-search").assertExists()
    composeTestRule.onNodeWithTag("about-you-search-toggle-close").performClick()
    composeTestRule.onNodeWithTag("about-you-back").performClick()
    composeTestRule.onNodeWithTag("settings-about").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("settings-about-version").assertExists()
    for (link in listOf("website", "support", "privacy", "terms")) {
      composeTestRule.onNodeWithTag("settings-about-$link").assertExists()
    }
    composeTestRule.onNodeWithTag("settings-back").performClick()
    composeTestRule.onNodeWithTag("settings-privacy-memory").assertExists()
  }

  @Test fun meSettingsAppearanceKeepsItsBackPath() {
    val profile = GatewayProfile("gateway", "Test Gateway", "key", "device", emptyList(), "")
    var chosenMode = "system"
    var chosenScheme = "default"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
        connection = ConnectionUiState(profile = profile,
          me = MeUiState(gatewayId = "gateway")),
        appearanceMode = chosenMode, onAppearanceModeChange = { chosenMode = it },
        colorScheme = chosenScheme, onColorSchemeChange = { chosenScheme = it })
    }
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.onNodeWithText("Test Gateway").assertExists()
    composeTestRule.onNodeWithTag("tab-Me").assertDoesNotExist()
    composeTestRule.onNodeWithText("Appearance").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("appearance-dark").performClick()
    assert(chosenMode == "dark")
    composeTestRule.onNodeWithTag("scheme-porcelain").performScrollTo().performClick()
    assert(chosenScheme == "porcelain")
    composeTestRule.onNodeWithTag("settings-back").performClick()
    composeTestRule.onNodeWithText("Current Gateway").assertExists()
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.onNodeWithTag("settings-privacy-memory").assertExists()
  }

  @Test fun languageSettingsFollowHarmonyOptionsAndReturnToSettings() {
    val profile = GatewayProfile("gateway", "Test Gateway", "key", "device", emptyList(), "")
    val selected = mutableStateOf("system")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
        connection = ConnectionUiState(profile = profile,
          me = MeUiState(gatewayId = "gateway")),
        language = selected.value, onLanguageChange = { selected.value = it })
    }
    composeTestRule.onNodeWithText("Language").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("language-system").assertExists()
    composeTestRule.onNodeWithTag("language-zh-CN").performClick()
    assert(selected.value == "zh-CN")
    composeTestRule.onNodeWithTag("tab-Me").assertDoesNotExist()
    composeTestRule.onNodeWithTag("settings-back").performClick()
    composeTestRule.onNodeWithText("中文").assertExists()
    composeTestRule.onNodeWithTag("language-en-US").assertDoesNotExist()
  }

  @Test fun assistantComposerAndActionPanelShareOneBottomSurface() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = "test"))
    }
    composeTestRule.onNodeWithTag("assistant-bottom-surface").assertExists()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-panel").assertExists()
    composeTestRule.onNodeWithTag("assistant-bottom-surface").assertExists()
  }

  @Test fun assistantCompactComposerShowsActionInsteadOfEmptySend() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = "test"))
    }
    composeTestRule.onNodeWithTag("assistant-actions-toggle").assertExists()
    composeTestRule.onNodeWithTag("assistant-send").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-stop").assertDoesNotExist()
  }

  @Test fun nextTurnSuggestionFillsDraftWithoutSending() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val prompt = "Turn the previous response into three steps"
    val suggestion = NextTurnSuggestion("suggestion", "test", "transcript", "main", "en", prompt, Long.MAX_VALUE)
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = "test",
      historyTranscriptId = "transcript", realtimeStatus = "connected", nextTurnSuggestion = suggestion))
    val sent = AtomicReference<String?>(null)
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onAcceptSuggestion = { id -> state.value.nextTurnSuggestion?.takeIf { it.id == id }?.prompt },
        onDraftChange = { state.value = state.value.copy(draftText = it) },
        onSendMessage = { sent.set(state.value.draftText) })
    }
    composeTestRule.onNodeWithTag("assistant-send").assertDoesNotExist()
    val suggestionNode = composeTestRule.onNodeWithTag("assistant-next-turn-suggestion", useUnmergedTree = true)
    val inputBounds = composeTestRule.onNodeWithTag("assistant-input").fetchSemanticsNode().boundsInRoot
    assertTrue(inputBounds.contains(suggestionNode.fetchSemanticsNode().boundsInRoot.center))
    suggestionNode.performTouchInput { click() }
    composeTestRule.onNodeWithTag("assistant-next-turn-suggestion").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-input").assertTextContains(prompt)
    assertEquals(null, sent.get())
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled().performClick()
    assertEquals(prompt, sent.get())
  }

  @Test fun assistantFirstKeystrokeExpandsComposerWithoutLosingEditorFocus() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = "test",
      realtimeStatus = "connected", draftModelReady = true))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onDraftChange = { state.value = state.value.copy(draftText = it) })
    }
    composeTestRule.onNodeWithTag("assistant-input").performClick()
    composeTestRule.onNodeWithTag("assistant-input").performTextInput("Hello")
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").assertExists()
    composeTestRule.onNodeWithTag("assistant-input").performTextClearance()
    composeTestRule.onNodeWithTag("assistant-send").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
  }

  @Test fun gatewayManagementIsReachableFromMeAndRequiresAHealthyProbeToSwitch() {
    val first = GatewayProfile("gateway-a", "Home Gateway", "key", "device", emptyList(), "")
    val second = GatewayProfile("gateway-b", "Work Gateway", "key", "device", emptyList(), "")
    var opened = 0
    var switched = ""
    var removed = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
        connection = ConnectionUiState(profile = first, gatewayProfiles = listOf(first, second),
          gatewayProbes = mapOf("gateway-b" to GatewayProbeUiState(phase = "offline")),
          me = MeUiState(gatewayId = first.gatewayId)),
        onOpenGatewayProfiles = { opened++ }, onActivateGateway = { switched = it },
        onRemoveGateway = { removed = it })
    }
    composeTestRule.onNodeWithText("Home Gateway").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("gateway-profiles-screen").assertExists()
    assert(opened == 1)
    composeTestRule.onNodeWithTag("tab-Me").assertDoesNotExist()
    composeTestRule.onNodeWithTag("gateway-select-gateway-b").performClick()
    composeTestRule.onNodeWithTag("gateway-switch-gateway-b").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("gateway-remove-gateway-b").performClick()
    composeTestRule.onNodeWithTag("gateway-remove-confirm").performClick()
    assert(removed == "gateway-b" && switched.isEmpty())
    composeTestRule.onNodeWithTag("gateways-back").performClick()
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
    composeTestRule.onNodeWithText("Home Gateway").performScrollTo().performClick()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("gateway-profiles-screen").assertDoesNotExist()
    composeTestRule.onNodeWithTag("settings-screen").assertExists()
  }

  @Test fun onlyExplicitGatewaySwitchReturnsToAssistant() {
    val first = GatewayProfile("gateway-a", "Home Gateway", "key", "device", emptyList(), "")
    val second = GatewayProfile("gateway-b", "Work Gateway", "key", "device", emptyList(), "")
    fun connection(active: GatewayProfile, available: GatewayProfile, change: GatewayChange? = null) =
      ConnectionUiState(profile = active, gatewayProfiles = listOf(active, available), gatewayChange = change,
        gatewayProbes = mapOf(available.gatewayId to GatewayProbeUiState(phase = "online")))
    var state by mutableStateOf(connection(first, second))
    var tab by mutableStateOf(HomeTab.Me)
    composeTestRule.setContent {
      MainContent(selectedTab = tab, onSelectTab = { tab = it }, connection = state,
        onActivateGateway = { id ->
          assert(id == first.gatewayId)
          state = connection(first, second, GatewayChange.Switch)
        })
    }
    composeTestRule.onNodeWithText("Home Gateway").performScrollTo().performClick()
    composeTestRule.runOnIdle { state = connection(second, first) }
    composeTestRule.onNodeWithTag("gateway-profiles-screen").assertExists()
    composeTestRule.onNodeWithTag("gateway-select-gateway-a").performClick()
    composeTestRule.onNodeWithTag("gateway-switch-gateway-a").assertIsEnabled().performClick()
    composeTestRule.runOnIdle { assert(tab == HomeTab.Assistant) }
    composeTestRule.onNodeWithTag("gateway-profiles-screen").assertDoesNotExist()
  }

  @Test fun understandingChatActionsPreserveSelectedAssertionAndDoNotSend() {
    val item = UserAssertion("assertion-1", "Prefers concise answers", "user_explicit", recordedAt = 123)
    val summary = UserModelSummary("Mia", "Designer", UserModelCounts(1, 1, 0, 0, 0),
      "", "", emptyList(), listOf(item), emptyList())
    val meState = MeUiState("gateway", summary, assertions = listOf(item), selectedAssertion = item,
      selectedAssertionId = item.id)
    var staged: UserAssertion? = item
    var starts = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Me, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          me = meState),
        onStartUnderstandingChat = { staged = it; starts++ })
    }
    composeTestRule.onNodeWithTag("settings-privacy-memory").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("about-you-menu").performClick()
    composeTestRule.onNodeWithTag("about-you-tab-understanding").performClick()
    composeTestRule.onNodeWithTag("about-you-chat-modify").performClick()
    assert(staged == null && starts == 1)
    composeTestRule.onNodeWithTag("assertion-assertion-1").performClick()
    composeTestRule.onNodeWithTag("about-you-detail-chat").performClick()
    assert(staged == item && starts == 2)
  }

  @Test fun assistantShowsRemovableVersionedUnderstandingReference() {
    val id = "11111111-2222-3333-4444-555555555555"
    var removed = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, draftText = "I want to update this understanding to: ",
          draftRefs = listOf(ConversationContextRef("user_assertion", "assertion-1", "123", "Prefers concise answers"))),
        onRemoveDraftRef = { kind, sourceId -> removed = "$kind:$sourceId" })
    }
    composeTestRule.onNodeWithTag("assistant-ref-user_assertion-assertion-1").assertExists()
    composeTestRule.onNodeWithTag("assistant-remove-ref-user_assertion-assertion-1").performClick()
    assert(removed == "user_assertion:assertion-1")
  }

  @Test fun assistantReferenceActionLoadsNoteAndStagesItWithoutSending() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val item = ReferencePickerItem("note", "note-1", "Brief", "Launch notes", "123")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      realtimeStatus = "connected", draftModelReady = true))
    var sends = 0
    var searches = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onLoadReferences = { kind, query ->
          searches++
          state.value = state.value.copy(referencePicker = ReferencePickerUiState(
            "gateway", id, kind, query, listOf(item)))
        }, onAddDraftRef = { selected ->
          state.value = state.value.copy(draftRefs = state.value.draftRefs +
            ConversationContextRef(selected.kind, selected.id, selected.version, selected.title))
          true
        }, onSendMessage = { sends++ })
    }
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-reference-note").assertIsEnabled().performClick()
    composeTestRule.onNodeWithTag("assistant-reference-note-note-1").performClick()
    composeTestRule.onNodeWithTag("assistant-ref-note-note-1").assertExists()
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled()
    composeTestRule.runOnIdle { assert(searches == 1 && sends == 0) }
    composeTestRule.onNodeWithTag("assistant-send").performClick()
    assert(sends == 1)
  }

  @Test fun assistantFileReferenceBrowsesSearchesAndStagesWorkspaceAttachment() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val folder = ManagedFile("docs", "workspace", "docs", "docs", "directory", "", 0)
    val file = ManagedFile("brief", "workspace", "brief.pdf", "docs/brief.pdf", "file", "application/pdf", 200)
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      realtimeStatus = "connected", draftModelReady = true))
    val paths = mutableListOf<String>()
    var sends = 0
    var selected: ManagedFile? = null
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
          onLoadContextPanel = { mode, path, query ->
            paths += path
            state.value = state.value.copy(contextPanel = ContextPanelUiState("gateway", id, mode,
              files = if (path.isBlank() && query.isBlank()) listOf(folder) else listOf(file),
              filePath = path, fileQuery = query))
          }, onAddContextFile = {
            selected = it
            state.value = state.value.copy(draftAttachments = listOf(ChatAttachment("workspace-brief", "document",
              it.name, it.mimeType, it.size.toInt(), workspaceRelativePath = it.relativePath, workspaceFileId = it.id)))
          }, onSendMessage = { sends++ })
      }
    }
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-reference-file").assertIsEnabled().performClick()
    composeTestRule.onNodeWithTag("assistant-reference-file-docs").performClick()
    composeTestRule.onNodeWithTag("assistant-reference-file-brief").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-reference-file-parent").performClick()
    composeTestRule.onNodeWithTag("assistant-reference-file-docs").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-reference-search").performTextInput("brief")
    composeTestRule.waitUntil(5_000) { state.value.contextPanel.fileQuery == "brief" }
    composeTestRule.onNodeWithTag("assistant-reference-file-brief").performClick()
    composeTestRule.onNodeWithTag("assistant-attachment-remove-workspace-brief").assertExists()
    composeTestRule.onNodeWithTag("assistant-reference-search").assertDoesNotExist()
    composeTestRule.runOnIdle {
      assertEquals(file, selected)
      assertTrue(paths.contains("docs"))
      assertEquals(0, sends)
      assertTrue(state.value.draftRefs.isEmpty())
    }
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled().performClick()
    composeTestRule.runOnIdle { assertEquals(1, sends) }
  }

  @Test fun recordingPadBelongsToChatAndDraftSurvivesLeavingIt() {
    androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation
      .grantRuntimePermission(composeTestRule.activity.packageName, android.Manifest.permission.RECORD_AUDIO)
    var tab by mutableStateOf(HomeTab.Assistant)
    var draft by mutableStateOf("")
    composeTestRule.setContent {
      MainContent(selectedTab = tab, onSelectTab = { tab = it },
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = "conversation", draftText = draft),
        onDraftChange = { draft = it })
    }
    composeTestRule.onNodeWithTag("assistant-input").performTextInput("A longer draft")
    Espresso.closeSoftKeyboard()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-voice").performClick()
    composeTestRule.onNodeWithTag("assistant-voice-record").assertExists()
    composeTestRule.runOnIdle { tab = HomeTab.Notes }
    composeTestRule.onNodeWithTag("assistant-voice-record").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-input").assertDoesNotExist()
    composeTestRule.runOnIdle { tab = HomeTab.Assistant }
    composeTestRule.onNodeWithTag("assistant-input").assertTextContains("A longer draft")
  }

  @Test fun goalEditorPicksOptionalDateAndKeepsDraftAfterSaveFailure() {
    val summary = UserModelSummary("Mia", "Designer", UserModelCounts(0, 0, 0, 0, 0),
      "", "", emptyList(), emptyList(), emptyList())
    val state = mutableStateOf(MeUiState("gateway", summary))
    var saved = ""
    var attempts = 0
    composeTestRule.setContent {
      UserGoalsScreen(state.value, androidx.compose.foundation.layout.PaddingValues(),
        onRefresh = {}, onSaveGoal = { id, title, outcome, _, target ->
          assert(id == null)
          saved = "$title|$outcome|$target"
          attempts++
          state.value = if (attempts == 1) state.value.copy(goalError = true)
          else state.value.copy(goalError = false, savedGoalRevision = state.value.savedGoalRevision + 1)
        })
    }
    composeTestRule.onNodeWithTag("goal-add").performClick()
    composeTestRule.onNodeWithTag("goal-save").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("goal-title").performTextInput("Ship app")
    composeTestRule.onNodeWithTag("goal-outcome").performTextInput("Launch")
    Espresso.closeSoftKeyboard()
    fun captureGoal(name: String, tag: String) {
      val screenshotValues = android.content.ContentValues().apply {
        put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, name)
        put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/xopc-test")
      }
      val resolver = composeTestRule.activity.contentResolver
      val screenshotUri = requireNotNull(resolver.insert(
        android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, screenshotValues))
      resolver.openOutputStream(screenshotUri)!!.use {
        composeTestRule.onNodeWithTag(tag).captureToImage().asAndroidBitmap()
          .compress(Bitmap.CompressFormat.PNG, 100, it)
      }
    }
    captureGoal("goal-editor.png", "user-goal-sheet")
    composeTestRule.onNodeWithTag("goal-date").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("goal-date-picker").assertExists()
    captureGoal("goal-calendar.png", "goal-date-picker")
    composeTestRule.onNodeWithContentDescription("Switch to text input mode").performClick()
    val chosenDate = java.time.LocalDate.now().withDayOfMonth(15)
    composeTestRule.onNode(hasSetTextAction() and hasAnyAncestor(hasTestTag("goal-date-picker")))
      .performTextInput(chosenDate.format(java.time.format.DateTimeFormatter.ofPattern("MMddyyyy")))
    composeTestRule.onNodeWithTag("goal-date-confirm").performClick()
    val date = java.time.LocalDate.now().withDayOfMonth(15).toString()
    composeTestRule.onNodeWithText(date).assertExists()
    composeTestRule.onNodeWithTag("goal-save").performClick()
    assert(saved == "Ship app|Launch|${goalDateTimestamp(date)}")
    composeTestRule.onNodeWithTag("user-goal-sheet").assertExists()
    composeTestRule.onNodeWithTag("goal-save-error").performScrollTo().assertExists()
    composeTestRule.onNodeWithTag("goal-title").performScrollTo().assertTextContains("Ship app")
    composeTestRule.onNodeWithTag("goal-date-clear").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("goal-save").performClick()
    composeTestRule.waitForIdle()
    assert(saved == "Ship app|Launch|null")
    composeTestRule.onNodeWithTag("user-goal-sheet").assertDoesNotExist()
  }

  @Test fun editingGoalPrefillsFieldsAndSendsChangedStatus() {
    val summary = UserModelSummary("Mia", "", UserModelCounts(0, 0, 0, 0, 0), "", "",
      listOf(UserGoal("goal-1", "Ship app", "Launch", "active", null, false)),
      emptyList(), emptyList())
    var received = ""
    composeTestRule.setContent {
      UserGoalsScreen(MeUiState("gateway", summary),
        androidx.compose.foundation.layout.PaddingValues(), onRefresh = {},
        onSaveGoal = { id, title, outcome, status, target ->
          received = "$id|$title|$outcome|$status|$target"
        })
    }
    composeTestRule.onNodeWithTag("goal-goal-1").performClick()
    composeTestRule.onNodeWithTag("goal-title").assertTextContains("Ship app")
    composeTestRule.onNodeWithText("Paused").performClick()
    composeTestRule.onNodeWithTag("goal-save").performClick()
    assert(received == "goal-1|Ship app|Launch|paused|null")
  }

  @Test fun librarySearchKeepsQueryAcrossScopesAndClearsOnBack() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainScreen(connection = ConnectionUiState(profile = profile), spaceLibraryAccess =
        ai.xopc.mobile.gateway.SpaceLibraryAccess(ai.xopc.mobile.gateway.GatewaySession(composeTestRule.activity)))
    }
    composeTestRule.onNodeWithTag("floating-tab-more").performClick()
    composeTestRule.onNodeWithTag("more-library").performClick()
    composeTestRule.onNodeWithTag("space-tab-all").performClick()
    composeTestRule.onNodeWithTag("space-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("space-open-search").performClick()
    composeTestRule.onNodeWithTag("space-search").performTextInput("persistent")
    composeTestRule.onNodeWithTag("space-tab-favorites").performClick()
    composeTestRule.onNodeWithTag("space-search").assertTextContains("persistent")
    Espresso.closeSoftKeyboard()
    composeTestRule.onNodeWithTag("library-back").performClick()
    composeTestRule.onNodeWithTag("space-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("space-tab-favorites").assertIsSelected()
    composeTestRule.onNodeWithTag("space-open-search").performClick()
    assertEquals("", composeTestRule.onNodeWithTag("space-search").fetchSemanticsNode()
      .config[androidx.compose.ui.semantics.SemanticsProperties.EditableText].text)
  }

  @Test fun sidebarAcceptsAnInContentSwipeAndReleasesTheSystemEdge() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainScreen(connection = ConnectionUiState(profile = profile, selectedConversationId = "conversation"))
    }
    val content = composeTestRule.onNodeWithTag("assistant-content-area")
    content.performTouchInput {
      swipe(androidx.compose.ui.geometry.Offset(2f, center.y),
        androidx.compose.ui.geometry.Offset(width * 0.75f, center.y), 350)
    }
    composeTestRule.onNodeWithTag("chat-sidebar").assertDoesNotExist()
    content.performTouchInput {
      swipe(androidx.compose.ui.geometry.Offset(width * 0.25f, center.y),
        androidx.compose.ui.geometry.Offset(width * 0.85f, center.y), 390)
    }
    composeTestRule.onNodeWithTag("chat-sidebar").assertIsDisplayed()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("chat-sidebar").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-sidebar").assertIsDisplayed()
  }

  @Test fun sidebarOpensFromAHorizontalSwipeOnMarkdownTable() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val columns = 1..16
    val table = columns.joinToString(" | ", "| ", " |\n") { "Column $it" } +
      columns.joinToString(" | ", "| ", " |\n") { "---" } +
      columns.joinToString(" | ", "| ", " |") { "Value $it" }
    composeTestRule.setContent {
      MainScreen(connection = ConnectionUiState(profile = profile, selectedConversationId = "conversation",
        messages = listOf(ConversationMessage("table-answer", "assistant", table))))
    }

    composeTestRule.onNodeWithTag("markdown-table", useUnmergedTree = true).assertIsDisplayed()
      .performTouchInput { swipeRight(startX = width * 0.2f, endX = width * 0.8f) }
    composeTestRule.onNodeWithTag("chat-sidebar").assertIsDisplayed()
  }

  @Test fun notesFromMoreLoadsDetailAndReturnsToTheList() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val note = NoteSummary("note-1", "Idea", "Preview", "inbox", "thought", 2000L,
      false, emptyList())
    val state = mutableStateOf(ConnectionUiState(profile = profile,
      notes = NotesUiState(gatewayId = "gateway", items = listOf(note))))
    var loads = 0
    var opened = ""
    composeTestRule.setContent {
      MainScreen(connection = state.value,
        onLoadNotes = { _, _ -> loads++ }, onOpenNote = { id ->
          opened = id
          state.value = state.value.copy(notes = state.value.notes.copy(selectedId = id,
            detail = NoteDetail(id, "Idea", "# Idea", "inbox", "thought", 2000L,
              false, emptyList(), 3L)))
        })
    }
    composeTestRule.onNodeWithTag("floating-tab-more").performClick()
    composeTestRule.onNodeWithTag("more-notes").performClick()
    composeTestRule.onNodeWithTag("notes-open-search").assertIsDisplayed()
    composeTestRule.runOnIdle { assertEquals(1, loads) }
    composeTestRule.onNodeWithTag("note-note-1").performClick()
    assert(opened == "note-1")
    composeTestRule.onNodeWithTag("note-detail-body").assertExists()
    composeTestRule.onNodeWithTag("secondary-bottom-surface").assertDoesNotExist()
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    composeTestRule.onNodeWithTag("notes-back").assertIsDisplayed()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("note-note-1").assertExists()
    composeTestRule.onNodeWithTag("secondary-bottom-surface").assertDoesNotExist()
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("more-notes").assertIsDisplayed()
  }

  @Test fun workbenchMenuSwitchesPagesAndTaskFiltersStillSwipe() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val selectedTab = mutableStateOf(HomeTab.Progress)
    composeTestRule.setContent {
      MainContent(selectedTab = selectedTab.value, onSelectTab = { selectedTab.value = it },
        connection = ConnectionUiState(profile = profile,
          progress = ProgressUiState(gatewayId = "gateway")))
    }
    composeTestRule.onNodeWithTag("secondary-bottom-surface").assertDoesNotExist()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-progress").assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    composeTestRule.onNodeWithTag("secondary-bottom-surface").assertDoesNotExist()
    composeTestRule.onNodeWithTag("main-tab-dock").assertDoesNotExist()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-tasks").assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-automations").assertDoesNotExist()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    val openTasks = composeTestRule.onNodeWithTag("progress-filter-open")
    openTasks.performClick()
    openTasks.assertIsSelected()
    val taskFilters = composeTestRule.onNodeWithTag("progress-task-filter-strip")
    taskFilters.performTouchInput { swipeLeft() }
    composeTestRule.onNodeWithTag("progress-filter-attention").assertIsDisplayed().assertIsSelected()
    taskFilters.performTouchInput { swipeRight() }
    openTasks.assertIsDisplayed().assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-projects").performClick()
    composeTestRule.waitUntil(5_000) { composeTestRule.onNodeWithTag("project-create").isDisplayed() }
    composeTestRule.onNodeWithTag("dock-search-open")
      .assertTextContains(composeTestRule.activity.getString(R.string.progress_search_projects))
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-projects").assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-progress").performClick()
    composeTestRule.waitUntil(5_000) { composeTestRule.onNodeWithTag("progress-overview-list").isDisplayed() }
  }

  @Test fun automationEditKeepsDraftAndRequiresDiscardConfirmation() {
    val item = AutomationSummary("auto-edit", "Morning brief", "", true, "schedule", "0 9 * * *",
      "Summarize", null, null, null, null, null, 123L,
      canEditDetails = true, canEditSchedule = true, canDelete = true)
    var current = item
    val state = mutableStateOf(ProgressUiState(gatewayId = "test-gateway",
      automations = AutomationUiState(items = listOf(item))))
    var saved = ""
    composeTestRule.setContent {
      ProgressScreen(state = state.value, insets = androidx.compose.foundation.layout.PaddingValues(),
        onRefreshHome = {}, onRefreshTasks = {}, onLoadMore = {}, onOpenTask = {},
        onSearchChange = {}, onSubmitSearch = {}, onTaskCommand = {}, onStartTask = {},
        onCreateTaskWithChat = {}, onLoadProjects = {}, onOpenProject = {},
        onCreateTask = {}, onOpenTaskChat = {}, onSaveTask = { _, _, _ -> },
        onOpenChat = {}, onLoadAutomations = {}, onOpenAutomation = { id ->
          state.value = state.value.copy(automations = state.value.automations.copy(selectedId = id, detail = current))
        }, onUpdateAutomation = { _, name, _, _, _ ->
          saved = name
          current = current.copy(name = name, updatedAtMs = 124L)
          state.value = state.value.copy(automations = state.value.automations.copy(detail = current,
            editedRevision = state.value.automations.editedRevision + 1))
        }, initialPage = "automations")
    }
    composeTestRule.onNodeWithTag("automation-auto-edit").performClick()
    composeTestRule.onNodeWithTag("automation-edit").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("automation-edit-name").performTextClearance()
    composeTestRule.onNodeWithTag("automation-edit-name").performTextInput("Morning brief updated")
    composeTestRule.onNodeWithTag("progress-back").assertExists()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("automation-edit-discard-confirm").assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_cancel)).performClick()
    composeTestRule.onNodeWithTag("automation-edit-save").performScrollTo().performClick()
    assert(saved == "Morning brief updated")
    composeTestRule.onNodeWithTag("automation-edit").assertExists()
  }

  @Test fun progressOverviewOpensKnownChatAndShowsTaskDetails() {
    val task = ProgressTask("task-1", "Release checklist", "Verify build", "review", null, 10, null, null)
    val attention = ProgressItem("wait-1", "Review release", "Needs approval", "Needs you", null,
      ProgressAction("Open chat", "/chat/chat-1"))
    var openedChat: String? = null
    var openedTask: String? = null
    val progress = mutableStateOf(ProgressUiState(needsUser = listOf(attention), tasks = listOf(task), taskTotal = 1))
    composeTestRule.setContent {
      ProgressScreen(progress.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        openedTask = id
        progress.value = progress.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _, _ -> }, { openedChat = it })
    }
    composeTestRule.onNodeWithText("Review release").performClick()
    assert(openedChat == "chat-1")
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    composeTestRule.onNodeWithTag("progress-task-task-1").performClick()
    assert(openedTask == "task-1")
    composeTestRule.onNodeWithText("Verify build").assertExists()
    composeTestRule.onNodeWithTag("progress-back").assertExists()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-task-task-1").assertExists()
  }

  @Test fun progressOverviewShowsAndOpensTheUpcomingAutomation() {
    val state = mutableStateOf(ProgressUiState(automationMetrics = AutomationMetrics(3, 2, 0, 0,
      AutomationMetricsNext("auto-next", "Morning brief", 2_000L))))
    val automation = AutomationSummary("auto-next", "Morning brief", "Summarizes the day", true,
      "manual", "", "", null, null, null, null, null)
    var openedAutomation: String? = null
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(),
        onRefreshHome = {}, onRefreshTasks = {}, onLoadMore = {}, onOpenTask = {},
        onSearchChange = {}, onSubmitSearch = {}, onTaskCommand = {}, onStartTask = {},
        onCreateTaskWithChat = {}, onLoadProjects = {}, onOpenProject = {},
        onCreateTask = {}, onOpenTaskChat = {}, onSaveTask = { _, _, _ -> },
        onOpenChat = {}, onOpenAutomation = { id ->
          openedAutomation = id
          state.value = state.value.copy(automations = AutomationUiState(selectedId = id, detail = automation))
        })
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_upcoming))
      .performScrollTo().assertExists()
    composeTestRule.onNodeWithTag("progress-upcoming-auto-next").performScrollTo().performClick()
    assert(openedAutomation == "auto-next")
    composeTestRule.onAllNodesWithText("Morning brief").assertCountEquals(1)
    composeTestRule.onNodeWithText("Summarizes the day").assertExists()
  }

  @Test fun progressOpensTaskConversationOutsideLoadedPage() {
    val item = ProgressItem("wait-2", "Review unretrieved task", "Needs approval", null, null,
      ProgressAction("Open task", "/tasks/task-2"))
    var requested = ""
    composeTestRule.setContent {
      ProgressScreen(ProgressUiState(needsUser = listOf(item)),
        androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {},
        {}, { requested = it }, { _, _, _ -> }, {})
    }
    composeTestRule.onNodeWithTag("progress-item-wait-2").performClick()
    assertEquals("task-2", requested)
    composeTestRule.onNodeWithTag("progress-task-detail").assertDoesNotExist()
  }

  @Test fun progressRejectsExternalRouteAndDisablesUnsupportedActions() {
    assert(progressDestination("https://example.com") == null)
    assert(progressDestination("//example.com/tasks/1") == null)
    val item = ProgressItem("unsafe", "Unsafe destination", "External", null, null,
      ProgressAction("Open", "https://example.com"))
    composeTestRule.setContent {
      ProgressScreen(ProgressUiState(needsUser = listOf(item)),
        androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {}, {}, {}, {}, {}, {},
        {}, {}, {}, {}, { _, _, _ -> }, {})
    }
    composeTestRule.onNodeWithTag("progress-item-unsafe").assertIsNotEnabled()
  }

  @Test fun progressHomeDecisionShowsReviewAndRequiresConfirmation() {
    val approve = ProgressHomeAction("connector_decision", "Approve", "approval-1", "approve")
    val item = ProgressItem("approval", "Connector permission", "Review request", null, null, null,
      "Full permission scope", approve)
    val progress = mutableStateOf(ProgressUiState(needsUser = listOf(item)))
    var requested: ProgressHomeAction? = null
    composeTestRule.setContent {
      ProgressScreen(state = progress.value, insets = androidx.compose.foundation.layout.PaddingValues(),
        onRefreshHome = {}, onRefreshTasks = {}, onLoadMore = {}, onOpenTask = {},
        onSearchChange = {}, onSubmitSearch = {}, onTaskCommand = {}, onStartTask = {},
        onCreateTaskWithChat = {}, onLoadProjects = {}, onOpenProject = {},
        onCreateTask = {}, onOpenTaskChat = {},
        onSaveTask = { _, _, _ -> }, onHomeAction = { requested = it }, onOpenChat = {})
    }
    composeTestRule.onNodeWithTag("progress-review-approval").performClick()
    composeTestRule.onNodeWithTag("progress-review-detail-approval", useUnmergedTree = true).assertExists()
    composeTestRule.onNodeWithTag("progress-home-primary-approval").performClick()
    assert(requested == null)
    composeTestRule.onNodeWithTag("progress-home-action-confirm").performClick()
    assert(requested == approve)
    progress.value = progress.value.copy(homeActionBusy = true, homeActionError = true)
    composeTestRule.onNodeWithTag("progress-home-primary-approval").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("progress-home-action-error").assertExists()
  }

  @Test fun progressTaskSearchAndFiltersKeepTheirSeparateState() {
    val open = ProgressTask("task-open", "Open work", "", "active", null, 10, null, null)
    val closed = ProgressTask("task-closed", "Closed work", "", "closed", "done", 11, 11, null)
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val mainConversation = "11111111-2222-3333-4444-555555555555"
    val taskConversation = "22222222-3333-4444-5555-666666666666"
    var connection by mutableStateOf(ConnectionUiState(profile = profile,
      selectedConversationId = mainConversation,
      progress = ProgressUiState(gatewayId = profile.gatewayId, tasks = listOf(open, closed), taskTotal = 2)))
    var submitted = ""
    composeTestRule.setContent {
      MainScreen(connection = connection,
        onResolveTaskConversation = { taskConversation },
        onRestoreTaskConversation = { taskId, id ->
          connection = connection.copy(selectedConversationId = id, taskConversationTaskId = taskId)
        },
        onRestoreConversation = { id ->
          connection = connection.copy(selectedConversationId = id, taskConversationTaskId = null)
        },
        onProgressTaskSearchChange = {
          connection = connection.copy(progress = connection.progress.copy(taskSearchText = it))
        },
        onSubmitProgressTaskSearch = {
          submitted = connection.progress.taskSearchText
          connection = connection.copy(progress = connection.progress.copy(taskSearch = submitted.trim()))
        })
    }
    composeTestRule.onNodeWithTag("floating-tab-workbench").performClick()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    composeTestRule.onNodeWithTag("progress-workflows").assertDoesNotExist()
    composeTestRule.onNodeWithTag("dock-search-input").assertDoesNotExist()
    composeTestRule.onNodeWithTag("progress-filter-open").performClick()
    composeTestRule.onNodeWithTag("progress-task-task-open").assertExists()
    composeTestRule.onNodeWithTag("progress-task-task-closed").assertDoesNotExist()
    composeTestRule.onNodeWithTag("progress-filter-closed").performClick()
    composeTestRule.onNodeWithTag("progress-task-task-open").assertDoesNotExist()
    composeTestRule.onNodeWithTag("progress-task-task-closed").assertExists()
    composeTestRule.onNodeWithTag("progress-task-task-closed").performClick()
    composeTestRule.onNodeWithTag("task-chat-close").assertIsDisplayed()
    composeTestRule.runOnIdle { assertEquals(taskConversation, connection.selectedConversationId) }
    composeTestRule.onNodeWithTag("work-page-pager").assertDoesNotExist()
    Espresso.closeSoftKeyboard()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-task-task-open").assertDoesNotExist()
    composeTestRule.onNodeWithTag("progress-task-task-closed").assertIsDisplayed()
    composeTestRule.onNodeWithTag("dock-search-open").assertIsDisplayed().performClick()
    composeTestRule.onNodeWithTag("dock-search-input").performTextInput("release")
    composeTestRule.waitUntil(5_000) { submitted == "release" }
    composeTestRule.onNodeWithTag("progress-task-refresh").assertDoesNotExist()
    composeTestRule.onNodeWithTag("dock-search-close").performClick()
    composeTestRule.onNodeWithTag("dock-search-input").assertDoesNotExist()
    composeTestRule.onNodeWithTag("dock-search-open").assertIsDisplayed()
    composeTestRule.onNodeWithTag("progress-filter-closed").assertIsSelected()
    composeTestRule.waitUntil(5_000) { connection.progress.taskSearchText.isEmpty() && submitted.isEmpty() }
  }

  @Test fun workbenchBackKeepsOverviewAndTasksInSync() {
    composeTestRule.setContent {
      ProgressScreen(ProgressUiState(), androidx.compose.foundation.layout.PaddingValues(),
        onRefreshHome = {}, onRefreshTasks = {}, onLoadMore = {}, onOpenTask = {},
        onSearchChange = {}, onSubmitSearch = {}, onTaskCommand = {}, onStartTask = {},
        onCreateTaskWithChat = {}, onLoadProjects = {}, onOpenProject = {}, onCreateTask = {},
        onOpenTaskChat = {}, onSaveTask = { _, _, _ -> }, onOpenChat = {}, initialPage = "tasks")
    }

    composeTestRule.onNodeWithTag("progress-open-search").assertIsDisplayed()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-overview-list").assertIsDisplayed()
    composeTestRule.onNodeWithTag("progress-open-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-progress").assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    composeTestRule.onNodeWithTag("progress-open-search").assertIsDisplayed()
    composeTestRule.onNodeWithTag("progress-create-task-chat").assertIsDisplayed()
  }

  @Test fun progressNewTaskOpensCreationChatWithoutSubmitting() {
    val state = mutableStateOf(ProgressUiState())
    var prepared = 0
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {},
        {}, {}, {}, {}, { prepared++ }, {}, {}, {}, {}, { _, _, _ -> }, {})
    }
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    composeTestRule.onNodeWithTag("progress-create-task-chat").assertIsEnabled().performClick()
    assert(prepared == 1)
    state.value = state.value.copy(creatingTaskChat = true)
    composeTestRule.onNodeWithTag("progress-create-task-chat").assertIsNotEnabled()
    state.value = state.value.copy(creatingTaskChat = false, createTaskChatError = true)
    composeTestRule.onNodeWithTag("progress-create-task-error").assertExists()
  }

  @Test fun globalTaskCreationDoesNotRequireProjectAndOpensTheNewTask() {
    val state = mutableStateOf(ProgressUiState())
    var openedTask = ""
    var submittedProject: String? = null
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(),
        onRefreshHome = {}, onRefreshTasks = {}, onLoadMore = {}, onOpenTask = { openedTask = it },
        onSearchChange = {}, onSubmitSearch = {}, onTaskCommand = {}, onStartTask = {},
        onCreateTaskWithChat = {}, onLoadProjects = {}, onOpenProject = {},
        onCreateTask = { draft ->
          submittedProject = draft.projectId
          state.value = state.value.copy(createSavedRevision = 1, createdTaskId = "new-task")
        }, onOpenTaskChat = {}, onSaveTask = { _, _, _ -> }, onOpenChat = {}, initialPage = "tasks")
    }
    composeTestRule.onNodeWithTag("progress-create-task").performClick()
    composeTestRule.onNodeWithTag("progress-create-title").performTextInput("New task")
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    composeTestRule.onNodeWithTag("progress-create-save").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("progress-detail-loading").assertExists()
    composeTestRule.runOnIdle {
      assertEquals("", submittedProject)
      assertEquals("new-task", openedTask)
    }
  }

  @Test fun progressProjectTaskCreateKeepsFormAndReturnsToProject() {
    val project = ProgressProject("project-1", "Alpha", "", "active", "Plan work")
    val state = mutableStateOf(ProgressUiState(projects = listOf(project)))
    var loadedProjects = 0
    var savedTitle = ""
    var savedProject = ""
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {},
        {}, {}, {}, {}, {}, { loadedProjects++ }, { id ->
          state.value = state.value.copy(projectId = id, project = project)
        }, { draft ->
          savedTitle = draft.title
          savedProject = draft.projectId
          state.value = state.value.copy(createSavedRevision = 1)
        }, {}, { _, _, _ -> }, {})
    }
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-projects").performClick()
    assert(loadedProjects == 1)
    composeTestRule.onNodeWithTag("progress-project-project-1").performClick()
    composeTestRule.onNodeWithTag("progress-project-tabs").performClick()
    composeTestRule.onNodeWithTag("progress-project-tab-tasks").performClick()
    composeTestRule.onNodeWithTag("progress-project-add-task").performClick()
    composeTestRule.onNodeWithTag("progress-create-save").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("progress-create-title").performTextInput("New task")
    composeTestRule.onNodeWithTag("progress-create-body").performTextInput("Description")
    composeTestRule.onNodeWithTag("progress-back").assertExists()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-create-discard-confirm").assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_cancel)).performClick()
    composeTestRule.onNodeWithTag("progress-task-create").assertExists()
    composeTestRule.onNodeWithTag("progress-create-save").performScrollTo().performClick()
    assert(savedTitle == "New task")
    assert(savedProject == "project-1")
    composeTestRule.onNodeWithTag("progress-project-detail").assertExists()
  }

  @Test fun projectDetailExposesNotesAndAutomationsAndOpensTheirItems() {
    val project = ProgressProject("project-1", "Alpha", "", "active", "Plan work")
    val note = NoteSummary("note-1", "Plan", "Project brief", "inbox", "thought", 10,
      false, emptyList())
    val automation = AutomationSummary("auto-1", "Daily check", "", true, "schedule", "", "",
      "project-1", null, null, null, null)
    val state = mutableStateOf(ProgressUiState(projects = listOf(project), projectNotes = listOf(note),
      projectAutomations = listOf(automation)))
    var openedNote = ""
    var openedAutomation = ""
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {},
        {}, {}, {}, {}, {}, {}, { id -> state.value = state.value.copy(projectId = id, project = project) },
        {}, {}, { _, _, _ -> }, {}, onOpenNote = { openedNote = it },
        onOpenAutomation = { openedAutomation = it })
    }
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-projects").performClick()
    composeTestRule.onNodeWithTag("progress-project-project-1").performClick()
    composeTestRule.onNodeWithTag("progress-project-tabs").performClick()
    composeTestRule.onNodeWithTag("progress-project-tab-notes").performClick()
    composeTestRule.onNodeWithTag("progress-project-note-note-1").performClick()
    assertEquals("note-1", openedNote)
    composeTestRule.onNodeWithTag("progress-project-tabs").performClick()
    composeTestRule.onNodeWithTag("progress-project-tab-automations").performClick()
    composeTestRule.onNodeWithTag("progress-project-automation-auto-1").performClick()
    assertEquals("auto-1", openedAutomation)
  }

  @Test fun projectChatsReturnToTheProjectAndRestoreTheMainConversation() {
    val project = ProgressProject("project-1", "Alpha", "", "active", "")
    val existing = ai.xopc.mobile.gateway.ProgressProjectSession("project-chat-1", "Planning", 4)
    val progress = ProgressUiState(gatewayId = "gateway", projects = listOf(project), projectSessions = listOf(existing))
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var selectedTab by mutableStateOf(HomeTab.Projects)
    var connection by mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = "main-chat",
      progress = progress))
    var createdFor = ""
    composeTestRule.setContent {
      MainContent(selectedTab = selectedTab, onSelectTab = { selectedTab = it }, connection = connection,
        onOpenProgressProject = { connection = connection.copy(progress = progress.copy(projectId = it, project = project)) },
        onRestoreConversation = { connection = connection.copy(selectedConversationId = it, projectChatOriginId = null) },
        onSelectProjectConversation = { id, projectId ->
          connection = connection.copy(selectedConversationId = id, projectChatOriginId = projectId)
        },
        onCreateProjectConversation = { createdFor = it; "new-project-chat" })
    }
    composeTestRule.onNodeWithTag("progress-project-project-1").performClick()
    composeTestRule.onNodeWithTag("progress-project-tabs").performClick()
    composeTestRule.onNodeWithTag("progress-project-tab-sessions").performClick()
    composeTestRule.onNodeWithTag("progress-project-session-${existing.id}").performClick()
    composeTestRule.onNodeWithTag("project-chat-close").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-header-voice-call").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-identity").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-options").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar").assertIsDisplayed()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("project-chat-close").assertIsDisplayed()
    composeTestRule.runOnIdle {
      assertEquals(existing.id, connection.selectedConversationId)
      connection = connection.copy(progress = progress)
    }
    composeTestRule.onNodeWithTag("project-chat-close").performClick()
    composeTestRule.onNodeWithTag("progress-project-session-${existing.id}").assertIsDisplayed()
    composeTestRule.runOnIdle { assertEquals("main-chat", connection.selectedConversationId) }
    composeTestRule.onNodeWithTag("progress-project-new-chat").performClick()
    composeTestRule.onNodeWithTag("project-chat-close").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-header-sidebar").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-header-voice-call").assertDoesNotExist()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-project-session-${existing.id}").assertIsDisplayed()
    composeTestRule.runOnIdle {
      assertEquals(project.id, createdFor)
      assertEquals("main-chat", connection.selectedConversationId)
    }
  }

  @Test fun progressTaskAllowsDirectManualCompletionWithoutConfirmation() {
    val task = ProgressTask("task-ready", "Ready work", "", "ready", null, 10, null, null,
      version = 2, allowedCommands = listOf("move", "close", "mark_ready"),
      criteria = listOf(ai.xopc.mobile.gateway.TaskCriterion("Works", "passed", true)))
    val state = mutableStateOf(ProgressUiState(tasks = listOf(task), taskTotal = 1))
    var command = ""
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        state.value = state.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, { command = it }, {}, {}, {}, {}, {},
        {}, { _, _, _ -> }, {}, initialPage = "detail", initialItemId = task.id)
    }
    composeTestRule.onNodeWithTag("progress-task-status").performClick()
    composeTestRule.onNodeWithTag("progress-phase-closed").performScrollTo().performClick()
    assertEquals("move:closed", command)
    composeTestRule.onNodeWithTag("progress-command-confirm").assertDoesNotExist()
    composeTestRule.onNodeWithTag("progress-command-reopen").assertDoesNotExist()
  }

  @Test fun progressTaskStartRequiresAgentAndConfirmation() {
    val task = ProgressTask("task-start", "Start work", "", "ready", null, 10, null, null,
      version = 5, allowedCommands = listOf("start"))
    val state = mutableStateOf(ProgressUiState(tasks = listOf(task), taskTotal = 1,
      agents = listOf(ai.xopc.mobile.gateway.ConversationAgent("research", "Research", ""))))
    var startedWith = ""
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        state.value = state.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, {}, { startedWith = it }, {}, {}, {}, {},
        {}, { _, _, _ -> }, {}, initialPage = "detail", initialItemId = task.id)
    }
    composeTestRule.onNodeWithTag("progress-task-status").performClick()
    composeTestRule.onNodeWithTag("progress-command-start").performScrollTo().assertIsNotEnabled()
    composeTestRule.onNodeWithTag("progress-start-agent").performScrollTo().performClick()
    composeTestRule.onNodeWithText("Research").performClick()
    composeTestRule.onNodeWithTag("progress-command-start").performScrollTo().assertIsEnabled().performClick()
    assert(startedWith.isEmpty())
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_cancel)).performClick()
    assert(startedWith.isEmpty())
    composeTestRule.onNodeWithTag("progress-command-start").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("progress-start-confirm").performClick()
    assert(startedWith == "research")
  }

  @Test fun progressTaskListOpensTaskConversationDirectly() {
    val task = ProgressTask("task-chat", "Discuss work", "", "ready", null, 10, null, null, version = 2)
    var opened = ""
    composeTestRule.setContent {
      ProgressScreen(ProgressUiState(tasks = listOf(task), taskTotal = 1),
        androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {},
        {}, { opened = it }, { _, _, _ -> }, {})
    }
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    composeTestRule.onNodeWithTag("progress-task-task-chat").performClick()
    composeTestRule.onNodeWithTag("progress-task-detail").assertDoesNotExist()
    assertEquals(task.id, opened)
  }

  @Test fun progressTaskReviewOpensConversationWithoutWriting() {
    val action = ProgressHomeAction("task_review", "Review result", taskId = "task-review")
    val item = ProgressItem("review", "Review", "Ready for acceptance", null, null, null, primaryAction = action)
    var opened = ""
    var mutated = false
    composeTestRule.setContent {
      ProgressScreen(ProgressUiState(needsUser = listOf(item)),
        androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {},
        {}, { opened = it }, { _, _, _ -> }, {}, onHomeAction = { mutated = true })
    }
    composeTestRule.onNodeWithTag("progress-home-primary-review").performClick()
    composeTestRule.onNodeWithTag("progress-task-detail").assertDoesNotExist()
    composeTestRule.onNodeWithTag("progress-home-action-confirm").assertDoesNotExist()
    assertEquals("task-review", opened)
    assertEquals(false, mutated)
  }

  @Test fun progressTaskStatusAllowsCompletionWithoutChangingAcceptance() {
    val task = ProgressTask("task-status", "Status work", "", "ready", null, 1, null, null,
      version = 3, allowedCommands = listOf("move", "close"))
    val state = mutableStateOf(ProgressUiState(tasks = listOf(task), taskTotal = 1))
    var command = ""
    var started = false
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        state.value = state.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, { command = it }, { started = true }, {}, {}, {}, {}, {}, { _, _, _ -> }, {}, initialPage = "detail", initialItemId = task.id)
    }
    composeTestRule.onNodeWithTag("progress-task-status").performClick()
    composeTestRule.onNodeWithTag("progress-phase-active").performScrollTo().performClick()
    assertEquals("move:active", command)
    assertEquals(false, started)
    composeTestRule.onNodeWithTag("progress-phase-closed").performScrollTo().performClick()
    assertEquals("move:closed", command)
    assertEquals(false, started)
    composeTestRule.onNodeWithTag("progress-command-cancel").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("progress-command-confirm").performClick()
    assertEquals("cancel_task", command)
  }

  @Test fun progressTaskEditSavesPriorityAndExplicitlyClearsProjectAndDate() {
    val task = ProgressTask("task-fields", "Fields work", "", "ready", null, 1, null, "project",
      priority = "normal", version = 3, dueAt = 12345)
    val state = mutableStateOf(ProgressUiState(tasks = listOf(task), taskTotal = 1,
      projects = listOf(ai.xopc.mobile.gateway.ProgressProject("project", "Project", "", "active", ""))))
    var saved: ai.xopc.mobile.gateway.ProgressTaskEdit? = null
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        state.value = state.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, version, edit ->
        assertEquals(3, version); saved = edit
      }, {}, initialPage = "detail", initialItemId = task.id)
    }
    composeTestRule.onNodeWithTag("progress-task-edit").performClick()
    composeTestRule.onNodeWithTag("progress-edit-project").performScrollTo().performClick()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_no_project)).performClick()
    composeTestRule.onNodeWithTag("progress-edit-priority").performScrollTo().performClick()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_priority_critical)).performClick()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_clear_due_date)).performScrollTo().performClick()
    composeTestRule.onNodeWithTag("progress-edit-save").performScrollTo().performClick()
    assertEquals("critical", saved?.priority)
    assertEquals("", saved?.projectId)
    assertEquals(null, saved?.dueAt)
  }

  @Test fun progressTaskEditKeepsDraftUntilConfirmedSaveOrDiscard() {
    val task = ProgressTask("task-edit", "Original task", "Original body", "ready", null, 10, null,
      "project-1", version = 2)
    val state = mutableStateOf(ProgressUiState(tasks = listOf(task), taskTotal = 1))
    var savedTitle = ""
    var savedVersion = 0
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        state.value = state.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, version, edit ->
        val title = edit.title
        savedTitle = title
        savedVersion = version
        state.value = state.value.copy(detailTask = task.copy(title = title, version = 3), editSavedRevision = 1)
      }, {}, initialPage = "detail", initialItemId = task.id)
    }
    composeTestRule.onNodeWithTag("progress-task-edit").performClick()
    composeTestRule.onNodeWithTag("progress-edit-title").performTextClearance()
    composeTestRule.onNodeWithTag("progress-edit-title").performTextInput("Edited task")
    composeTestRule.onNodeWithTag("progress-back").assertExists()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-discard-confirm").assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_cancel)).performClick()
    composeTestRule.onNodeWithTag("progress-task-editor").assertExists()
    composeTestRule.onNodeWithTag("progress-edit-save").performScrollTo().performClick()
    assert(savedTitle == "Edited task")
    assert(savedVersion == 2)
    composeTestRule.onNodeWithTag("progress-task-detail").assertExists()
  }

  @Test fun progressTaskEditDiscardRefreshesLatestDetail() {
    val task = ProgressTask("task-discard", "Original", "", "ready", null, 10, null, null, version = 2)
    val state = mutableStateOf(ProgressUiState(tasks = listOf(task), taskTotal = 1))
    var opens = 0
    composeTestRule.setContent {
      ProgressScreen(state.value, androidx.compose.foundation.layout.PaddingValues(), {}, {}, {}, { id ->
        opens++
        state.value = state.value.copy(detailTaskId = id, detailTask = task)
      }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _, _ -> }, {}, initialPage = "detail", initialItemId = task.id)
    }
    composeTestRule.onNodeWithTag("progress-task-edit").performClick()
    composeTestRule.onNodeWithTag("progress-edit-title").performTextInput(" changed")
    composeTestRule.onNodeWithTag("progress-back").assertExists()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("progress-discard-confirm").performClick()
    composeTestRule.onNodeWithTag("progress-task-detail").assertExists()
    assert(opens == 2)
  }

  @Test fun sidebarOpensWorkbenchAndIndependentAutomations() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var projectReads = 0
    var automationReads = 0
    composeTestRule.setContent {
      MainScreen(connection = ConnectionUiState(profile = profile),
        onLoadProgressProjects = { projectReads++ }, onLoadAutomations = { automationReads++ })
    }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-projects").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-sidebar-workbench").performClick()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-progress").assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-projects").performClick()
    composeTestRule.onNodeWithTag("progress-project-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("projects-open-search").performClick()
    composeTestRule.onNodeWithTag("progress-project-search").assertIsFocused()
    composeTestRule.onNodeWithTag("projects-open-search-close").performClick()
    composeTestRule.runOnIdle { assertEquals(1, projectReads) }
    composeTestRule.onNodeWithTag("progress-back").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-workbench").performClick()
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-progress").assertIsSelected()
    composeTestRule.onNodeWithTag("work-page-progress").performClick()
    composeTestRule.onNodeWithTag("progress-back").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-automations").performClick()
    composeTestRule.onNodeWithTag("work-page-menu").assertDoesNotExist()
    composeTestRule.onNodeWithTag("automation-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("automation-open-search").performClick()
    composeTestRule.onNodeWithTag("automation-search").assertIsFocused()
    composeTestRule.onNodeWithTag("automation-open-search-close").performClick()
    composeTestRule.runOnIdle { assertEquals(1, automationReads) }
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("chat-sidebar-workbench").assertIsDisplayed()
  }

  @Test fun conversationTargetsOpenTheirDetailsAndReturnToTheSameChat() {
    val project = ai.xopc.mobile.gateway.ProgressProject("project-1", "Target project", "", "active", "")
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val targets = listOf("project" to project.id, "automation" to "automation-1")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = "origin",
      progress = ProgressUiState(gatewayId = "gateway"), messages = listOf(
        ConversationMessage("reply", "assistant", "Review the results", targets = targets.map { (kind, id) ->
          ConversationTarget(kind, id, id, capabilities = listOf("open"))
        }))))
    var automationId = ""
    var automationListLoads = 0
    composeTestRule.setContent {
      MainScreen(connection = state.value, onOpenProgressProject = { id ->
        state.value = state.value.copy(progress = state.value.progress.copy(projectId = id, project = project))
      }, onOpenAutomation = { id ->
        automationId = id
        state.value = state.value.copy(progress = state.value.progress.copy(
          automations = AutomationUiState(selectedId = id, detailLoading = true)))
      }, onLoadAutomations = { automationListLoads++ })
    }
    composeTestRule.onNodeWithTag("message-target-project-project-1").performClick()
    composeTestRule.onNodeWithTag("progress-project-detail").assertIsDisplayed()
    composeTestRule.onNodeWithTag("progress-back").performClick()
    composeTestRule.onNodeWithTag("message-target-automation-automation-1").performClick()
    composeTestRule.onNodeWithTag("automation-detail-loading").assertIsDisplayed()
    composeTestRule.runOnIdle {
      assertEquals("automation-1", automationId)
      assertEquals(0, automationListLoads)
    }
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("message-target-project-project-1").assertIsDisplayed()
  }

  @Test
  fun selectingConversationRoutesToSharedAssistantState() {
    val id = "11111111-2222-3333-4444-555555555555"
    var selected = ""
    val navigation = MobileTabNavState(MobileNavSnapshot(selectedTab = MobileTab.Conversations))
    composeTestRule.setContent {
      MainContent(navState = navigation,
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          conversations = listOf(ConversationSummary(id, "A chat", "2026-10-04", 2, "main"))),
        onSelectConversation = { selected = it })
    }
    openConversationHistory()
    composeTestRule.onNodeWithText("A chat").performClick()
    composeTestRule.runOnIdle {
      assertEquals(id, selected)
      assertEquals(id, (navigation.topRoute as? MobileRoute.SessionChat)?.effectiveConversationId)
    }
  }

  @Test fun conversationsLoadMoreIsStateDrivenAndRetryable() {
    var loads = 0
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversationsHasMore = true,
          conversationsMoreError = true), onLoadMoreConversations = { loads++ })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversations-load-more").assertIsEnabled().performClick()
    assert(loads == 1)
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_more_error)).assertExists()
  }

  @Test fun conversationsLoadMoreCannotRepeatWhileLoading() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversationsHasMore = true,
          conversationsLoadingMore = true))
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversations-load-more").assertIsNotEnabled()
  }

  @Test fun unstartedDraftsAreHiddenFromConversationHistory() {
    val id = "11111111-2222-3333-4444-555555555555"
    var discarded: String? = null
    var selected: String? = null
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile,
          conversations = listOf(ConversationSummary(id, "New conversation", Instant.now().toString(), 0, "main", true))),
        onSelectConversation = { selected = it }, onDiscardDraft = { discarded = it })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("discard-draft-$id").assertDoesNotExist()
    composeTestRule.onNodeWithTag("conversation-row-$id").assertDoesNotExist()
    composeTestRule.runOnIdle { assertEquals(null, discarded); assertEquals(null, selected) }
  }

  @Test fun conversationsListShowsTodaySectionAndRelativeTime() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val entry = ConversationSummary("11111111-2222-3333-4444-555555555555", "Recent chat",
      Instant.now().toString(), 2, "main")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversations = listOf(entry)))
    }
    openConversationHistory()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_today)).assertExists()
    val locale = composeTestRule.activity.resources.configuration.locales[0]
    val label = if (locale.language == "zh") "刚刚" else "Now"
    composeTestRule.onNodeWithText(label).assertExists()
  }

  @Test fun conversationSearchChangesWithoutSubmitAndCanBeCleared() {
    val query = mutableStateOf("")
    val changes = mutableListOf<String>()
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversationSearch = query.value),
        onConversationSearchChange = { text -> query.value = text; changes += text })
    }
    composeTestRule.onNodeWithTag("conversations-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-search").performClick()
    composeTestRule.onNodeWithTag("conversations-search").assertIsFocused().performTextInput("alpha")
    assert(changes.last() == "alpha")
    composeTestRule.onNodeWithTag("conversations-clear").performClick()
    assert(query.value == "")
    composeTestRule.onNodeWithTag("conversations-clear").assertDoesNotExist()
    composeTestRule.onNodeWithTag("conversations-open-search").performClick()
    composeTestRule.onNodeWithTag("conversations-search").assertExists()
  }

  private fun openConversationHistory() {
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-history").performClick()
  }

  private fun selectCapability(category: String) {
    if (composeTestRule.onAllNodesWithTag("capability-back").fetchSemanticsNodes().isNotEmpty()) {
      composeTestRule.onNodeWithTag("capability-back").performClick()
    }
    val more = composeTestRule.onNodeWithTag("more-list")
    if (composeTestRule.onAllNodesWithTag("more-list").fetchSemanticsNodes().isEmpty()) {
      if (composeTestRule.onAllNodesWithTag("chat-sidebar").fetchSemanticsNodes().isEmpty()) {
        composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
      }
      composeTestRule.onNodeWithTag("chat-sidebar-more").performClick()
    }
    val entry = "more-capability-$category"
    more.performScrollToNode(hasTestTag("more-capabilities"))
    if (composeTestRule.onAllNodesWithTag(entry).fetchSemanticsNodes().isEmpty()) {
      composeTestRule.onNodeWithTag("more-capabilities").performClick()
    }
    more.performScrollToNode(hasTestTag(entry))
    composeTestRule.onNodeWithTag(entry).performClick()
  }

  private fun assertCapabilityTitle(title: Int) {
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(title)).assertIsDisplayed()
    composeTestRule.onNodeWithTag("capability-page-menu").assertDoesNotExist()
  }

  @Test fun capabilityCatalogActionsAndSearchStayInTheirCategory() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#19aa71"/></svg>"""
    val logo = "data:image/svg+xml;base64," + java.util.Base64.getEncoder().encodeToString(svg.toByteArray())
    val theme = InstrumentationRegistry.getArguments().getString("capabilityTheme", "light")
    var savedSkill: String? = null
    val chatSetups = mutableListOf<Pair<String, Boolean>>()
    fun form(id: String, label: String, action: String) = JSONObject()
      .put("fields", JSONArray().put(JSONObject().put("id", id).put("type", "text").put("label", label)))
      .put("actions", JSONArray().put(JSONObject().put("id", action).put("label", "Continue")))
    fun mcpPanel(input: JSONObject?): JSONObject {
      val url = "https://example.com/mcp"
      fun action(id: String, label: String) = JSONObject().put("id", id).put("label", label)
      fun field(id: String, label: String, type: String) = JSONObject().put("id", id).put("label", label).put("type", type)
      fun condition(mode: String) = JSONObject().put("field", "mcp-mode").put("value", mode)
      fun option(id: String, label: String) = JSONObject().put("id", id).put("label", label)
      fun checked() = JSONObject().put("flow", "mcp-fixture").put("revision", 2).put("headline", "example.com")
        .put("message", "Connection verified").put("tone", "success")
        .put("actions", JSONArray().put(action("save", "Add connection")).put(action("edit", "Back")))
      val operation = input?.optString("action")
      val values = input?.optJSONObject("values")
      return when {
        input != null && operation == "save" && input.optString("flow") == "mcp-fixture" && input.optInt("revision") == 2 ->
          JSONObject().put("message", "Connection added").put("actions", JSONArray().put(action("done", "Done").put("dismiss", true)))
        operation == "review-command" && values?.optString("command") == "node" ->
          JSONObject().put("flow", "mcp-fixture").put("revision", 1).put("headline", "node")
            .put("reviewText", "[\"node\"]").put("message", "Runs on the Gateway host")
            .put("actions", JSONArray().put(action("confirm-check", "Run and check")).put(action("edit", "Back")))
        operation == "confirm-check" -> checked()
        operation == "create" && values?.optString("url") == url -> checked()
        operation == "select" && values?.optString("selection") == "0" -> checked()
        operation == "preview" && values?.optString("mcp-json") == """{"url":"https://example.com/mcp"}""" ->
          JSONObject().put("flow", "mcp-fixture").put("revision", 1).put("headline", "Choose a server")
            .put("fields", JSONArray().put(field("selection", "Server", "select").put("value", "0")
              .put("options", JSONArray().put(option("0", "example.com")))))
            .put("actions", JSONArray().put(action("select", "Check selected connection")).put(action("edit", "Back")))
        else -> JSONObject().put("fields", JSONArray()
          .put(field("mcp-mode", "Add method", "select").put("presentation", "segmented")
            .put("value", if (operation == "edit") "json" else "link")
            .put("options", JSONArray().put(option("link", "Server URL")).put(option("json", "Paste JSON")).put(option("stdio", "Command"))))
          .put(field("url", "Server URL", "text").put("visibleWhen", condition("link")))
          .put(field("command", "Executable", "text").put("visibleWhen", condition("stdio")))
          .put(field("mcp-json", "MCP JSON configuration", "multiline").put("retain", true).put("visibleWhen", condition("json"))))
          .put("actions", JSONArray().put(action("create", "Check connection").put("visibleWhen", condition("link")))
            .put(action("preview", "Preview configuration").put("visibleWhen", condition("json")))
            .put(action("review-command", "Review command").put("visibleWhen", condition("stdio"))))
      }
    }
    fun captureCategory(category: String) {
      if (android.os.Build.VERSION.SDK_INT < 29) return
      val resolver = composeTestRule.activity.contentResolver
      val screenshot = requireNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, "capability-$theme-$category.png")
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/xopc-test")
      }))
      requireNotNull(resolver.openOutputStream(screenshot)).use {
        composeTestRule.onNode(isRoot()).captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
      }
    }
    composeTestRule.setContent {
      XopcTheme(darkTheme = theme == "dark") {
        MainScreen(connection = ConnectionUiState(profile = profile),
          onCapabilitySetupChat = { prompt, agentSetup -> chatSetups += prompt to agentSetup },
          onCapabilityPanel = { category, id, input ->
          when {
            id == "marketplace:search" -> form("query", "Search skills", "search")
            id == "mcp:setup" -> mcpPanel(input)
            category == "connections" -> form("account", "Account", "authorize")
            category == "agents" -> form("name", "Name", "save")
            category == "channels" -> form("scope", "Scope", "pair")
            category == "plugins" -> form("enabled", "Plugin", "start")
            else -> {
              if (input?.optString("action") == "save") savedSkill = input.getJSONObject("values").getString("enabled")
              JSONObject().put("fields", JSONArray().put(JSONObject().put("id", "enabled").put("type", "toggle")
                .put("label", "Enable skill").put("value", savedSkill ?: "true")))
                .put("actions", JSONArray().put(JSONObject().put("id", "save").put("label", "Save settings")))
            }
          }
        }, onLoadCapabilities = { category ->
          val group = when (category) {
            "skills" -> "installed"
            "connections" -> "connected"
            "agents" -> "expert"
            "channels" -> "configured"
            else -> "available"
          }
          ai.xopc.mobile.gateway.CapabilityPage(
            if (category == "plugins") listOf(
              ai.xopc.mobile.gateway.CapabilityItem("meeting-plugin", "Meeting Plugin", "Plan and prepare meetings.", "installed", iconUrl = logo),
              ai.xopc.mobile.gateway.CapabilityItem("document-plugin", "Document Plugin", group = "available"),
            ) else listOf(ai.xopc.mobile.gateway.CapabilityItem(category, "Meeting $category", group = group, iconUrl = logo)),
          )
        })
      }
    }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-search").performTouchInput { swipeLeft() }
    composeTestRule.waitUntil(5000) {
      composeTestRule.onAllNodesWithTag("chat-sidebar").fetchSemanticsNodes().isEmpty()
    }
    selectCapability("plugins")
    assertCapabilityTitle(R.string.capability_plugins)
    composeTestRule.onNodeWithTag("capability-row-meeting-plugin").assertIsDisplayed()
    composeTestRule.onNodeWithTag("capability-row-meeting-plugin").performTouchInput { swipeLeft() }
    composeTestRule.onNodeWithTag("capability-row-meeting-plugin").assertIsDisplayed()
    composeTestRule.onNodeWithTag("capability-row-skills").assertDoesNotExist()
    composeTestRule.onNodeWithTag("capability-panel-close").assertDoesNotExist()
    composeTestRule.onNodeWithTag("capability-refresh").assertDoesNotExist()
    composeTestRule.waitUntil(5000) {
      composeTestRule.onAllNodesWithTag("capability-brand-loaded", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    }
    captureCategory("plugins")
    composeTestRule.onNodeWithTag("capability-row-meeting-plugin").performClick()
    composeTestRule.onNodeWithTag("capability-panel-start").assertIsDisplayed()
    composeTestRule.onNodeWithTag("capability-panel-close").performClick()
    composeTestRule.onNodeWithTag("capability-add-plugins").performClick()
    composeTestRule.onNodeWithTag("capability-search").performTextInput("Meeting")
    composeTestRule.onNodeWithTag("capability-row-document-plugin").assertDoesNotExist()
    composeTestRule.onNodeWithTag("capability-discover").assertDoesNotExist()
    composeTestRule.onNodeWithTag("capability-search-clear").performClick()
    composeTestRule.onNodeWithTag("capability-row-document-plugin").assertIsDisplayed()
    for (kind in listOf("skills", "connections", "agents", "channels")) {
      selectCapability(kind)
      composeTestRule.onNodeWithTag("capability-row-$kind").assertIsDisplayed()
      composeTestRule.onNodeWithTag("capability-row-meeting-plugin").assertDoesNotExist()
      if (kind == "skills") {
        val setup = composeTestRule.onNodeWithTag("capability-add-$kind").assertIsDisplayed()
        assertTrue(setup.fetchSemanticsNode().boundsInRoot.right >=
          composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.capability_skills))
            .fetchSemanticsNode().boundsInRoot.right)
        setup.performClick()
        composeTestRule.onNodeWithTag("capability-field-query").assertIsDisplayed()
        composeTestRule.onNodeWithTag("capability-panel-close").performClick()
      }
      if (kind == "connections") {
        composeTestRule.onNodeWithTag("capability-add-mcp").performClick()
        composeTestRule.onNodeWithTag("capability-field-url").performTextInput("https://example.com/mcp")
        composeTestRule.onNodeWithTag("capability-panel-create").performClick()
        composeTestRule.onNodeWithText("Connection verified").assertIsDisplayed()
        composeTestRule.onNodeWithText("Connection added").assertDoesNotExist()
        composeTestRule.onNodeWithTag("capability-panel-save").performClick()
        composeTestRule.onNodeWithText("Connection added").assertIsDisplayed()
        composeTestRule.onNodeWithTag("capability-panel-done").performClick()
        composeTestRule.onNodeWithTag("capability-add-mcp").performClick()
        composeTestRule.onNodeWithTag("capability-option-json").performClick()
        composeTestRule.onNodeWithTag("capability-panel-create").assertDoesNotExist()
        val json = composeTestRule.onNodeWithTag("capability-field-mcp-json")
        val preview = composeTestRule.onNodeWithTag("capability-panel-preview")
        json.performTextInput("""{"url":"https://example.com/mcp"}""")
        preview.performClick()
        composeTestRule.onNodeWithText("Choose a server").assertIsDisplayed()
        composeTestRule.onNodeWithTag("capability-panel-edit").performClick()
        preview.performClick()
        composeTestRule.onNodeWithTag("capability-panel-select").performClick()
        composeTestRule.onNodeWithText("Connection verified").assertIsDisplayed()
        composeTestRule.onNodeWithText("Connection added").assertDoesNotExist()
        composeTestRule.onNodeWithTag("capability-panel-save").performClick()
        composeTestRule.onNodeWithText("Connection added").assertIsDisplayed()
        composeTestRule.onNodeWithTag("capability-panel-done").performClick()
        composeTestRule.onNodeWithTag("capability-add-mcp").performClick()
        composeTestRule.onNodeWithTag("capability-option-stdio").performClick()
        composeTestRule.onNodeWithTag("capability-field-command").performTextInput("node")
        composeTestRule.onNodeWithTag("capability-panel-review-command").performClick()
        composeTestRule.onNodeWithTag("capability-panel-review-text").assertIsDisplayed()
        composeTestRule.onNodeWithTag("capability-panel-save").assertDoesNotExist()
        composeTestRule.onNodeWithTag("capability-panel-confirm-check").performClick()
        composeTestRule.onNodeWithText("Connection verified").assertIsDisplayed()
        composeTestRule.onNodeWithText("Connection added").assertDoesNotExist()
        composeTestRule.onNodeWithTag("capability-panel-save").performClick()
        composeTestRule.onNodeWithText("Connection added").assertIsDisplayed()
        composeTestRule.onNodeWithTag("capability-panel-done").performClick()
      }
      if (kind == "skills" || kind == "agents") {
        composeTestRule.onNodeWithTag("capability-chat-setup-$kind").performClick()
      }
      if (kind != "agents") {
        composeTestRule.waitUntil(5000) {
          composeTestRule.onAllNodesWithTag("capability-brand-loaded", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
      }
      captureCategory(kind)
      if (kind == "agents") {
        composeTestRule.onNodeWithTag("capability-row-$kind").assertIsEnabled()
        composeTestRule.onNodeWithTag("capability-settings-$kind").performClick()
      } else {
        composeTestRule.onNodeWithTag("capability-row-$kind").performClick()
      }
      if (kind == "skills") {
        composeTestRule.onNodeWithTag("capability-field-enabled").performClick()
        composeTestRule.onNodeWithTag("capability-panel-save").performClick()
        composeTestRule.runOnIdle { assert(savedSkill == "false") }
      }
      composeTestRule.onNodeWithTag("capability-open-chat").assertDoesNotExist()
      if (kind == "connections") composeTestRule.onNodeWithTag("capability-panel-authorize").assertIsDisplayed()
      if (kind == "agents") composeTestRule.onNodeWithTag("capability-start-chat").assertExists()
      if (kind == "channels") composeTestRule.onNodeWithTag("capability-panel-pair").assertIsDisplayed()
      composeTestRule.onNodeWithTag("capability-panel-close").performClick()
    }
    composeTestRule.runOnIdle {
      assertTrue(chatSetups.map { it.second } == listOf(false, true))
    }
  }

  @Test fun deviceConnectionsToggleOnlyTheReportedCapability() {
    val allowed = AtomicReference(false)
    val tool = "mobile.file.pick"
    composeTestRule.setContent {
      XopcTheme {
        DeviceConnectionsScreen(
          load = {
            val phone = ConnectedDevice("phone", "Test phone", "mobile", "android", "phone-endpoint", "foreground",
              setOf(tool), emptyList(), listOf(DeviceCapability(tool, "Files", "文件", allowed.get())))
            DeviceConnections(phone.id, listOf(phone))
          },
          openChat = {}, shareFile = {}, useLocalTool = { error("The authorization switch must not open the capability") },
          pair = {}, setCapability = { name, enabled, deviceId ->
            assertEquals(tool, name)
            assertEquals("phone", deviceId)
            allowed.set(enabled)
          },
        )
      }
    }
    val toggle = composeTestRule.onNodeWithTag("device-grant-$tool")
    toggle.assertIsOff().performClick().assertIsOn()
    toggle.performClick().assertIsOff()
  }

  @Test fun deviceConnectionsOpenOnlyTheAuthorizedComputer() {
    val target = AtomicReference<String?>(null)
    val own = ConnectedDevice("phone", "Test phone", "mobile", "android", "phone-endpoint", "foreground",
      setOf("mobile.file.pick"), emptyList())
    val online = ConnectedDevice("mac", "Work MacBook", "desktop", "darwin", "laptop-endpoint", "background",
      setOf("desktop.folder.search"), listOf(DeviceConnectionFolder("downloads", "downloads", "Downloads")))
    val offline = ConnectedDevice("windows", "Offline PC", "desktop", "win32", null, "offline", emptySet(), emptyList())
    composeTestRule.setContent {
      XopcTheme {
        CapabilitiesScreen(androidx.compose.foundation.layout.PaddingValues(), MeUiState(), emptyMap(),
          onLoad = { ai.xopc.mobile.gateway.CapabilityPage(emptyList()) }, onOpenAgent = {}, onExit = {},
          onSetupChat = { _, _ -> }, onPanel = { _, _, _ -> JSONObject() },
          onLoadDevices = { DeviceConnections(own.id, listOf(own, online, offline)) }, onUseComputer = { target.set(it) },
          initialCategoryKey = "devices")
      }
    }
    assertCapabilityTitle(R.string.capability_devices)
    composeTestRule.waitUntil(5_000) { composeTestRule.onAllNodesWithText("Offline PC").fetchSemanticsNodes().isNotEmpty() }
    composeTestRule.onNodeWithTag("capability-search").assertDoesNotExist()
    composeTestRule.onNodeWithText("Offline PC").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("device-use-in-chat").assertDoesNotExist()
    composeTestRule.onNodeWithTag("device-connections-back").performClick()
    composeTestRule.onNodeWithText("Work MacBook").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("device-use-in-chat").performScrollTo().assertIsEnabled().performClick()
    composeTestRule.waitUntil(5_000) { target.get() == online.endpointId }
  }

  @SdkSuppress(minSdkVersion = 29)
  @Test fun capabilitySetupOpensExplicitAuthorizationAndSavesScanOnlyQr() {
    val authorization = "https://example.com/authorize-device"
    val qrPayload = "https://example.com/scan/" + UUID.randomUUID()
    composeTestRule.setContent {
      XopcTheme {
        CapabilitiesScreen(androidx.compose.foundation.layout.PaddingValues(), MeUiState(), emptyMap(),
          onLoad = { category ->
            ai.xopc.mobile.gateway.CapabilityPage(if (category == "channels") listOf(
              ai.xopc.mobile.gateway.CapabilityItem("direct", "Direct setup", group = "available"),
              ai.xopc.mobile.gateway.CapabilityItem("scan", "Scan setup", group = "available"),
              ai.xopc.mobile.gateway.CapabilityItem("form", "Long setup form", group = "available"),
            ) else emptyList())
          },
          onOpenAgent = {}, onExit = {}, onSetupChat = { _, _ -> },
          onPanel = { _, id, _ ->
            when (id) {
              "direct" -> JSONObject().put("qrUrl", qrPayload)
                .put("authorizationUrl", authorization).put("deviceVerificationCode", "123456")
              "form" -> JSONObject().put("fields", JSONArray((1..10).map { field ->
                JSONObject().put("id", "option-$field").put("type", "text").put("label", "Option $field")
              })).put("actions", JSONArray().put(JSONObject().put("id", "save").put("label", "Save")))
              else -> JSONObject().put("qrUrl", qrPayload)
            }
          },
          initialCategoryKey = "channels")
      }
    }
    composeTestRule.onNodeWithTag("capability-row-direct").performClick()
    composeTestRule.onNodeWithTag("capability-panel-qr").assertDoesNotExist()
    val close = composeTestRule.onNodeWithTag("capability-panel-close")
    val compactTop = close.fetchSemanticsNode().boundsInRoot.top
    fun drawerTop() = close.fetchSemanticsNode().boundsInRoot.top
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val filter = IntentFilter(Intent.ACTION_VIEW).apply {
      addDataScheme("https")
      addDataAuthority("example.com", null)
      addDataPath("/authorize-device", PatternMatcher.PATTERN_LITERAL)
    }
    val monitor = instrumentation.addMonitor(filter, null, true)
    try {
      composeTestRule.onNodeWithTag("capability-panel-open-authorization").performClick()
      composeTestRule.waitUntil(5000) { monitor.hits == 1 }
    } finally {
      instrumentation.removeMonitor(monitor)
    }
    val otherMethods = composeTestRule.onNodeWithTag("capability-panel-other-methods")
    otherMethods.performClick()
    composeTestRule.onNodeWithTag("capability-panel-qr").assertExists()
    composeTestRule.waitUntil(5000) { drawerTop() < compactTop - 48f }
    otherMethods.performClick()
    composeTestRule.waitUntil(5000) { drawerTop() >= compactTop - 8f }
    close.performClick()

    composeTestRule.onNodeWithTag("capability-row-scan").performClick()
    composeTestRule.onNodeWithTag("capability-panel-open-authorization").assertDoesNotExist()
    val resolver = composeTestRule.activity.contentResolver
    val collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    val idColumn = MediaStore.Images.Media._ID
    fun qrIds(): Set<Long> = resolver.query(collection, arrayOf(idColumn),
      "${MediaStore.Images.Media.DISPLAY_NAME} LIKE ? AND ${MediaStore.Images.Media.IS_PENDING} = 0",
      arrayOf("xopc-qr-%"), null)?.use { rows ->
      buildSet { while (rows.moveToNext()) add(rows.getLong(0)) }
    }.orEmpty()
    val before = qrIds()
    composeTestRule.onNodeWithTag("capability-panel-save-qr").assertIsDisplayed().performClick()
    composeTestRule.waitUntil(5000) { (qrIds() - before).isNotEmpty() }
    val uri = ContentUris.withAppendedId(collection, (qrIds() - before).single())
    try {
      val bitmap = requireNotNull(resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) })
      val pixels = IntArray(bitmap.width * bitmap.height)
      bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
      val data = BinaryBitmap(HybridBinarizer(RGBLuminanceSource(bitmap.width, bitmap.height, pixels)))
      assertEquals(qrPayload, QRCodeReader().decode(data).text)
    } finally {
      resolver.delete(uri, null, null)
    }
    close.performClick()
    composeTestRule.onNodeWithTag("capability-row-form").performClick()
    composeTestRule.waitUntil(5000) { drawerTop() < compactTop - 48f }
    val save = composeTestRule.onNodeWithTag("capability-panel-save")
    save.assertIsDisplayed()
    composeTestRule.onNodeWithTag("capability-field-option-10").performScrollTo().assertIsDisplayed()
    save.assertIsDisplayed()
  }

  @Test fun capabilityPagerRestoresListWhileSlowCategoryLoads() {
    val slow = kotlinx.coroutines.CompletableDeferred<Unit>()
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      XopcTheme {
        MainScreen(connection = ConnectionUiState(profile = profile), onLoadCapabilities = { category ->
          if (category == "skills") slow.await()
          ai.xopc.mobile.gateway.CapabilityPage((0..24).map { index ->
            ai.xopc.mobile.gateway.CapabilityItem("$category-$index", "Result $index", group = "installed")
          })
        })
      }
    }
    selectCapability("plugins")
    assertCapabilityTitle(R.string.capability_plugins)
    val catalog = composeTestRule.onNodeWithTag("capability-catalog-plugins")
    catalog.performTouchInput { swipeLeft() }
    assertCapabilityTitle(R.string.capability_plugins)
    catalog.performTouchInput { swipeUp() }
    composeTestRule.onNodeWithTag("capability-row-plugins-0").assertIsNotDisplayed()
    selectCapability("skills")
    assertCapabilityTitle(R.string.capability_skills)
    composeTestRule.onNodeWithTag("capability-loading").assertIsDisplayed()
    slow.complete(Unit)
    composeTestRule.waitUntil(5000) {
      composeTestRule.onAllNodesWithTag("capability-row-skills-0").fetchSemanticsNodes().isNotEmpty()
    }
    val device = InstrumentationRegistry.getInstrumentation().uiAutomation
    val display = composeTestRule.activity.resources.displayMetrics
    val y = display.heightPixels / 2
    android.os.ParcelFileDescriptor.AutoCloseInputStream(
      device.executeShellCommand("input swipe 1 $y ${display.widthPixels * 3 / 4} $y 350"),
    ).use { it.readBytes() }
    composeTestRule.waitUntil(5000) {
      composeTestRule.onAllNodesWithTag("capability-catalog-skills").fetchSemanticsNodes().isEmpty()
    }
  }

  @Test fun sidebarConversationMenuKeepsShortTapAndConfirmsSingleDeletion() {
    val first = ConversationSummary("first", "First conversation", "2026-11-20", 1, "main")
    val second = ConversationSummary("second", "Second conversation", "2026-11-19", 1, "main")
    val state = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      recentConversations = listOf(first, second)))
    var opened: String? = null
    var renamed: String? = null
    var deleted = emptyList<String>()
    composeTestRule.setContent {
      MainScreen(connection = state.value, onSelectConversation = { opened = it }, onBeginRename = { renamed = it },
        onTogglePin = { id ->
          state.value = state.value.copy(recentConversations = state.value.recentConversations?.map {
            if (it.id == id) it.copy(status = if (it.status == "pinned") "active" else "pinned") else it
          })
        }, onBatchConversations = { ids, action ->
          assertEquals("delete", action)
          deleted = ids
          state.value = state.value.copy(
            recentConversations = state.value.recentConversations?.filterNot { it.id in ids },
            batchConversationRevision = state.value.batchConversationRevision + 1)
        })
    }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    val list = composeTestRule.onNodeWithTag("chat-sidebar-list")
    val firstRow = composeTestRule.onNodeWithTag("chat-sidebar-conversation-first")
    val secondRow = composeTestRule.onNodeWithTag("chat-sidebar-conversation-second")
    list.performScrollToNode(hasTestTag("chat-sidebar-conversation-second"))
    secondRow.performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("chat-sidebar-action-rename").performClick()
    composeTestRule.runOnIdle { assertEquals("second", renamed); assertEquals(null, opened) }
    secondRow.performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("chat-sidebar-action-pin").performClick()
    assertTrue(secondRow.fetchSemanticsNode().boundsInRoot.top < firstRow.fetchSemanticsNode().boundsInRoot.top)
    secondRow.performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("chat-sidebar-action-unpin").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-sidebar-action-delete").performClick()
    composeTestRule.runOnIdle { assertTrue(deleted.isEmpty()) }
    composeTestRule.onNodeWithTag("chat-sidebar-delete-confirm").performClick()
    composeTestRule.runOnIdle { assertEquals(listOf("second"), deleted) }
    secondRow.assertDoesNotExist()
    firstRow.performTouchInput { click() }
    composeTestRule.runOnIdle { assertEquals("first", opened) }
  }

  @Test fun sidebarSearchKeepsSearchOpenWhenHistoryModeChanges() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent { MainScreen(connection = ConnectionUiState(profile = profile)) }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-search").performClick()
    val search = composeTestRule.onNodeWithTag("conversations-search")
    val mode = composeTestRule.onNodeWithTag("sessions-mode-menu")
    val context = composeTestRule.activity
    search.assertIsDisplayed()
    mode.performClick()
    composeTestRule.onNodeWithTag("sessions-mode-projects").performClick()
    search.assertTextContains(context.getString(R.string.conversations_search_projects))
    mode.performClick()
    composeTestRule.onNodeWithTag("sessions-mode-recent").performClick()
    search.assertTextContains(context.getString(R.string.conversations_search))
  }

  @Test fun sidebarKeepsCachedRecentsWhileSearchAndRefreshRun() {
    val cached = ConversationSummary("cached", "Cached conversation", "", 3, "main")
    val searchResult = ConversationSummary("filtered", "Filtered conversation", "", 1, "main")
    val latest = ConversationSummary("latest", "Latest conversation", "", 2, "main")
    val connection = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      conversations = listOf(searchResult), conversationSearch = "filtered", conversationResultsQuery = "filtered",
      recentConversations = listOf(cached), conversationsLoading = true, recentConversationsLoading = true))
    var recentRefreshes = 0
    composeTestRule.setContent {
      MainScreen(connection = connection.value, onRefreshRecentConversations = { recentRefreshes++ })
    }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.runOnIdle { assertEquals(1, recentRefreshes) }
    composeTestRule.onNodeWithTag("chat-sidebar-conversation-cached").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-sidebar-conversation-filtered").assertDoesNotExist()
    composeTestRule.runOnIdle {
      connection.value = connection.value.copy(recentConversationsLoading = false, recentConversationsError = true)
    }
    composeTestRule.onNodeWithTag("chat-sidebar-conversation-cached").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-sidebar-retry").assertIsDisplayed()
    composeTestRule.runOnIdle {
      connection.value = connection.value.copy(recentConversations = listOf(latest), recentConversationsError = false)
    }
    composeTestRule.onNodeWithTag("chat-sidebar-conversation-cached").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-sidebar-conversation-latest").assertIsDisplayed()
  }

  @Test fun bottomSearchFiltersMoreAndRestoresTheDock() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      XopcTheme { MainContent(connection = ConnectionUiState(profile = profile, realtimeStatus = "connected")) }
    }
    composeTestRule.onNodeWithTag("floating-tab-more").performClick()
    val open = composeTestRule.onNodeWithTag("dock-search-open")
    val dock = composeTestRule.onNodeWithTag("floating-tab-bar")
    val projects = composeTestRule.onNodeWithTag("more-projects")
    val projectsName = projects.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.Text].single().text
    val idleBounds = open.assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    assertTrue(idleBounds.bottom < dock.fetchSemanticsNode().boundsInRoot.top)
    open.performClick()
    val field = composeTestRule.onNodeWithTag("dock-search-input")
    field.assertIsFocused()
    dock.assertDoesNotExist()
    composeTestRule.waitUntil(5_000) { field.fetchSemanticsNode().boundsInRoot.bottom < idleBounds.bottom }
    field.performTextInput(projectsName)
    field.assertTextContains(projectsName)
    projects.assertExists()
    val resultBounds = projects.fetchSemanticsNode().boundsInRoot
    val viewportBounds = composeTestRule.onNodeWithTag("more-list").fetchSemanticsNode().boundsInRoot
    val searchBounds = field.fetchSemanticsNode().boundsInRoot
    assertEquals(idleBounds.height, searchBounds.height, 1f)
    assertTrue(resultBounds.width > 0f && resultBounds.height > 0f)
    assertTrue(resultBounds.top >= viewportBounds.top && resultBounds.bottom < searchBounds.top)
    composeTestRule.onNodeWithTag("more-spaces").assertDoesNotExist()
    composeTestRule.onNodeWithTag("more-pin-hint").assertDoesNotExist()
    composeTestRule.onNodeWithTag("dock-search-close").performClick()
    open.assertIsDisplayed()
    dock.assertIsDisplayed()
    composeTestRule.onNodeWithTag("more-spaces").assertIsDisplayed()
    composeTestRule.onNodeWithTag("more-list").performScrollToNode(hasTestTag("more-pin-hint"))
    val hint = composeTestRule.onNodeWithTag("more-pin-hint").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    assertTrue(hint.bottom <= idleBounds.top)
    composeTestRule.onNodeWithTag("floating-tab-workbench").performClick()
    open.assertIsDisplayed().assertTextContains(composeTestRule.activity.getString(R.string.dock_search_progress))
    composeTestRule.onNodeWithTag("work-page-menu").performClick()
    composeTestRule.onNodeWithTag("work-page-tasks").performClick()
    open.assertTextContains(composeTestRule.activity.getString(R.string.progress_search))
  }

  @Test fun moreCardSwipeOpensSidebarWithoutOpeningTheCard() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      XopcTheme { MainContent(connection = ConnectionUiState(profile = profile, realtimeStatus = "connected")) }
    }
    composeTestRule.onNodeWithTag("floating-tab-more").performClick()
    val list = composeTestRule.onNodeWithTag("more-list")
    val workshop = composeTestRule.onNodeWithTag("more-spaces").assertIsDisplayed()
    val start = workshop.fetchSemanticsNode().boundsInRoot.center - list.fetchSemanticsNode().boundsInRoot.topLeft
    list.performTouchInput {
      swipe(start, androidx.compose.ui.geometry.Offset(width * 0.88f, start.y), 400)
    }
    composeTestRule.onNodeWithTag("chat-sidebar").assertIsDisplayed()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("floating-tab-bar").assertIsDisplayed()
    workshop.assertIsDisplayed().performClick()
    composeTestRule.onNodeWithTag("floating-tab-bar").assertDoesNotExist()
    Espresso.pressBack()
    workshop.assertIsDisplayed()
  }

  @Test fun moreCardsCanBeDraggedAndSavedOrCanceled() {
    val preferences = InstrumentationRegistry.getInstrumentation().targetContext
      .getSharedPreferences("more-layout", android.content.Context.MODE_PRIVATE)
    val previous = preferences.getString("card-order", null)
    preferences.edit().remove("card-order").commit()
    try {
      val connection = ConnectionUiState(
        profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
        realtimeStatus = "connected",
      )
      val nav = MobileTabNavState(MobileNavSnapshot())
      composeTestRule.setContent {
        XopcTheme { MainContent(connection = connection, navState = nav) }
      }
      val more = composeTestRule.onNodeWithTag("floating-tab-more")
      val chats = composeTestRule.onNodeWithTag("floating-tab-conversations")
      val workshop = composeTestRule.onNodeWithTag("more-spaces")
      val projects = composeTestRule.onNodeWithTag("more-projects")
      fun workshopFirst() = workshop.fetchSemanticsNode().boundsInRoot.center.x <
        projects.fetchSemanticsNode().boundsInRoot.center.x

      fun startSorting() {
        workshop.performTouchInput { longClick(durationMillis = 360) }
        composeTestRule.onNodeWithTag("more-reorder-menu").performClick()
        composeTestRule.onNodeWithTag("more-reorder-done").assertIsDisplayed()
      }

      fun dragWorkshopToProjects() {
        val delta = projects.fetchSemanticsNode().boundsInRoot.center -
          workshop.fetchSemanticsNode().boundsInRoot.center
        workshop.performTouchInput { swipe(center, center + delta, durationMillis = 480) }
      }

      more.performClick()
      assertTrue(workshopFirst())
      workshop.performTouchInput { longClick(durationMillis = 360) }
      val menu = composeTestRule.onNodeWithTag("more-reorder-menu").assertIsDisplayed()
      Espresso.pressBack()
      menu.assertDoesNotExist()
      workshop.assertIsDisplayed()
      startSorting()
      dragWorkshopToProjects()
      assertFalse(workshopFirst())
      composeTestRule.onNodeWithTag("more-reorder-cancel").performClick()
      assertTrue(workshopFirst())
      startSorting()
      dragWorkshopToProjects()
      assertFalse(workshopFirst())
      composeTestRule.onNodeWithTag("more-reorder-done").performClick()
      assertEquals("more-projects,more-spaces", preferences.getString("card-order", "")?.split(',')?.take(2)?.joinToString(","))
      chats.performClick()
      more.performClick()
      assertFalse(workshopFirst())
    } finally {
      preferences.edit().putString("card-order", previous).commit()
    }
  }

  @Test fun sidebarKeepsSearchVisibleAndAutomaticallyAppendsOlderConversations() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val rows = (1..20).map { ConversationSummary("row-$it", "Conversation $it", "", 1, "main") }
    val older = ConversationSummary("older", "Older conversation", "", 1, "main")
    val connection = mutableStateOf(ConnectionUiState(profile = profile, recentConversations = rows,
      recentConversationsNextOffset = 20))
    var requests = 0
    val darkTheme = mutableStateOf(false)
    composeTestRule.setContent {
      XopcTheme(darkTheme = darkTheme.value) {
        MainScreen(connection = connection.value, onLoadMoreRecentConversations = {
          requests++
          connection.value = connection.value.copy(recentConversations = rows + older, recentConversationsNextOffset = null)
        })
      }
    }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    val list = composeTestRule.onNodeWithTag("chat-sidebar-list")
    val search = composeTestRule.onNodeWithTag("chat-sidebar-search")
    val olderRow = composeTestRule.onNodeWithTag("chat-sidebar-conversation-older")
    search.assertIsDisplayed()
    olderRow.assertDoesNotExist()
    repeat(8) {
      if (!olderRow.isDisplayed()) list.performTouchInput { swipeUp() }
    }
    olderRow.assertIsDisplayed()
    composeTestRule.runOnIdle { assertEquals(1, requests) }
    search.assertIsDisplayed()
    val toolbar = composeTestRule.onNodeWithTag("chat-sidebar-toolbar").fetchSemanticsNode().boundsInRoot
    val newChat = composeTestRule.onNodeWithTag("chat-sidebar-new").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    val searchBounds = search.fetchSemanticsNode().boundsInRoot
    val sidebarSettings = composeTestRule.onNodeWithTag("chat-sidebar-settings").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    assertEquals(toolbar.left, newChat.left, 1f)
    assertTrue(newChat.width < toolbar.width / 2 && newChat.right < searchBounds.left)
    assertEquals(newChat.center.y, searchBounds.center.y, 1f)
    assertEquals(searchBounds.center.y, sidebarSettings.center.y, 1f)
    assertEquals(searchBounds.right, sidebarSettings.left, 1f)
    val capsuleInset = with(composeTestRule.density) { 4.dp.toPx() }
    assertEquals(toolbar.right, sidebarSettings.right + capsuleInset, 1f)
    for (action in listOf("history", "more")) {
      val bounds = composeTestRule.onNodeWithTag("chat-sidebar-$action").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
      assertTrue(bounds.bottom < toolbar.top)
    }
    saveAcceptanceScreenshot("sidebar-toolbar.png")
    composeTestRule.onNodeWithTag("chat-sidebar-settings").performClick()
    composeTestRule.onNodeWithTag("settings-screen").assertIsDisplayed()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-more").performClick()
    composeTestRule.onNodeWithTag("more-spaces").assertIsDisplayed()
    composeTestRule.onNodeWithTag("more-back").performClick()
    composeTestRule.onNodeWithTag("floating-tab-more").performClick()
    val workshop = composeTestRule.onNodeWithTag("more-spaces").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    val projects = composeTestRule.onNodeWithTag("more-projects").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    assertEquals(workshop.top, projects.top, 1f)
    assertEquals(workshop.width, projects.width, 1f)
    assertTrue(workshop.right < projects.left)
    saveAcceptanceScreenshot("more-grid.png")
    composeTestRule.runOnIdle { darkTheme.value = true }
    saveAcceptanceScreenshot("more-grid-dark.png")
    composeTestRule.runOnIdle { darkTheme.value = false }
    val settings = composeTestRule.onNodeWithTag("more-settings")
    val header = settings.assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    assertTrue(header.bottom <= workshop.top)
    settings.performClick()
    composeTestRule.onNodeWithTag("settings-screen").assertIsDisplayed()
    Espresso.pressBack()
    val more = composeTestRule.onNodeWithTag("more-list")
    more.performScrollToNode(hasTestTag("more-edit-tabs"))
    val share = composeTestRule.onNodeWithTag("more-share-center").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    val edit = composeTestRule.onNodeWithTag("more-edit-tabs").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
    assertEquals(share.top, edit.top, 1f)
    assertEquals(share.width, edit.width, 1f)
    assertTrue(share.right < edit.left)
    saveAcceptanceScreenshot("more-profile-cards.png")
    more.performScrollToNode(hasTestTag("more-capabilities"))
    composeTestRule.onNodeWithTag("more-capabilities").performClick()
    more.performScrollToNode(hasTestTag("more-capability-skills"))
    composeTestRule.onNodeWithTag("more-capability-skills").performClick()
    composeTestRule.onNodeWithTag("capability-back").assertIsDisplayed()
  }

  @Test fun conversationsBottomCaptureActionsDisplayChooseExpertAndNewChat() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile))
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversations-open-search").assertIsDisplayed()
    composeTestRule.onNodeWithTag("conversations-capture-actions").assertIsDisplayed()
    composeTestRule.onNodeWithTag("conversations-choose-expert").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chats-new").assertIsDisplayed()
  }

  @Test fun conversationsLoadNextPageWhenScrolledNearEnd() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val rows = (1..40).map { index ->
      ConversationSummary("00000000-0000-0000-0000-${index.toString().padStart(12, '0')}",
        "Chat $index", Instant.now().toString(), 1, "main")
    }
    val loadingMore = mutableStateOf(false)
    var requests = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversations = rows,
          conversationsHasMore = true, conversationsLoadingMore = loadingMore.value),
        onLoadMoreConversations = { requests++; loadingMore.value = true })
    }
    openConversationHistory()
    composeTestRule.runOnIdle { assert(requests == 0) }
    composeTestRule.onNodeWithTag("conversations-list").performScrollToIndex(40)
    composeTestRule.waitUntil(5_000) { requests == 1 }
    composeTestRule.runOnIdle { assert(requests == 1) }
  }

  @Test fun conversationsPullRefreshKeepsExistingRowsAndRetryWorks() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val row = ConversationSummary("11111111-2222-3333-4444-555555555555", "Keep this chat",
      Instant.now().toString(), 1, "main")
    val state = mutableStateOf(ConnectionUiState(profile = profile, conversations = listOf(row)))
    var refreshes = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {}, connection = state.value,
        onRefreshConversations = {
          refreshes++
          state.value = state.value.copy(conversationsLoading = true)
        })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversations-list").performTouchInput { swipeDown() }
    composeTestRule.waitUntil(5_000) { refreshes == 1 }
    composeTestRule.onNodeWithText("Keep this chat").assertExists()
    composeTestRule.runOnIdle { state.value = state.value.copy(conversationsLoading = false, conversationsError = true) }
    composeTestRule.onNodeWithTag("conversations-retry").performClick()
    composeTestRule.runOnIdle { assert(refreshes == 2) }
  }

  @Test fun conversationTaskChildExpandsAndOpensTaskScopedConversation() {
    val parent = "11111111-2222-3333-4444-555555555555"
    val childId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var opened: String? = null
    var selectedTab: HomeTab? = null
    composeTestRule.setContent {
      XopcTheme {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = { selectedTab = it },
        connection = ConnectionUiState(profile = profile,
          conversations = listOf(ConversationSummary(parent, "Parent chat", Instant.now().toString(), 1, "main")),
          conversationTaskGroups = mapOf(parent to ConversationTaskGroup(1, 1,
            listOf(ConversationTaskChild("task-1", "Research task", "active", "running", childId))))),
        onSelectTaskChildConversation = { taskId, conversationId -> opened = "$taskId:$conversationId" })
      }
    }
    composeTestRule.onNodeWithTag("conversation-task-task-1").assertDoesNotExist()
    composeTestRule.onNodeWithTag("conversation-tasks-$parent").performClick()
    composeTestRule.onNodeWithText("Research task").assertExists()
    val parentBounds = composeTestRule.onNodeWithTag("conversation-row-$parent").fetchSemanticsNode().boundsInRoot
    val buttonBounds = composeTestRule.onNodeWithTag("conversation-tasks-$parent").fetchSemanticsNode().boundsInRoot
    val arrowBounds = composeTestRule.onNodeWithTag("conversation-task-chevron-$parent", useUnmergedTree = true)
      .fetchSemanticsNode().boundsInRoot
    assertTrue(kotlin.math.abs(arrowBounds.center.x - buttonBounds.center.x) < 1f)
    assertTrue("Arrow $arrowBounds should be centered in parent $parentBounds",
      kotlin.math.abs(arrowBounds.center.y - parentBounds.center.y) < 1f)
    val childBounds = composeTestRule.onNodeWithTag("conversation-task-task-1").fetchSemanticsNode().boundsInRoot
    val titleBounds = composeTestRule.onNodeWithTag("conversation-task-title-task-1", useUnmergedTree = true)
      .fetchSemanticsNode().boundsInRoot
    val density = composeTestRule.density.density
    assertTrue("Parent rows should remain compact", parentBounds.height <= 65f * density)
    assertTrue("Child titles should retain mobile reading space", titleBounds.left - childBounds.left <= 45f * density)
    composeTestRule.onNodeWithTag("conversation-tasks-$parent").performClick()
    composeTestRule.onNodeWithTag("conversation-task-task-1").assertDoesNotExist()
    composeTestRule.onNodeWithTag("conversation-tasks-$parent").performClick()
    composeTestRule.mainClock.advanceTimeBy(600)
    composeTestRule.waitForIdle()
    saveAcceptanceScreenshot("conversation-task-expanded.png")
    composeTestRule.onNodeWithTag("conversation-task-task-1").performClick()
    composeTestRule.runOnIdle {
      assert(opened == "task-1:$childId")
      assert(selectedTab == HomeTab.Assistant)
    }
  }

  @Test fun remoteConversationRenameRequiresNonblankNameAndKeepsDialogOnError() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val ui = mutableStateOf(ConnectionUiState(profile = profile,
      conversations = listOf(ConversationSummary(id, "Old title", Instant.now().toString(), 2, "main"))))
    var saved = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {}, connection = ui.value,
        onBeginRename = { ui.value = ui.value.copy(renameDraftId = it, renameDraftText = "Old title") },
        onRenameDraftChange = { ui.value = ui.value.copy(renameDraftText = it) },
        onSaveRename = { saved++ })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("rename-conversation-$id").performClick()
    composeTestRule.onNodeWithTag("conversations-rename-input").performTextClearance()
    composeTestRule.onNodeWithTag("conversations-rename-save").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("conversations-rename-input").performTextInput("New title")
    composeTestRule.onNodeWithTag("conversations-rename-save").assertIsEnabled().performClick()
    assert(saved == 1)
    composeTestRule.runOnIdle { ui.value = ui.value.copy(renameError = true) }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_rename_error)).assertExists()
  }

  @Test fun conversationShareWaitsForConfirmationAndShowsResult() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val state = mutableStateOf(ConnectionUiState(profile = profile,
      conversations = listOf(ConversationSummary(id, "Share test", Instant.now().toString(), 2, "main"))))
    var begins = 0
    var confirms = 0
    var requestedShare: Pair<Long, List<String>>? = null
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {}, connection = state.value,
        onBeginConversationShare = {
          begins++
          state.value = state.value.copy(conversationShareId = id, conversationSharePreview = ConversationSharePreview(
            id, "transcript-1", 9, "2026-10-05T00:00:00Z", "Share test", 2, 1,
            attachments = listOf(ConversationShareAttachment("report", "report.md"))))
        }, onConfirmConversationShare = { ttl, files ->
          confirms++
          requestedShare = ttl to files
          state.value = state.value.copy(conversationSharePreview = null,
            conversationShareResult = ConversationShare(id, "share-1", "Share test",
              "https://share.example/s/test", "public", "", "2030-01-01T00:00:00Z"))
        }, onRevokeConversationShare = {
          state.value = state.value.copy(conversationShareResult = null, conversationShareRevoked = true)
        }, onDismissConversationShare = {
          state.value = state.value.copy(conversationSharePreview = null,
            conversationShareResult = null)
        })
    }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-search").performClick()
    Espresso.closeSoftKeyboard()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("share-conversation-$id").performClick()
    composeTestRule.runOnIdle { assert(begins == 1 && confirms == 0) }
    composeTestRule.onNodeWithTag("conversations-share-attachments").performClick()
    composeTestRule.onNodeWithTag("conversations-share-file-report").assertIsOff().performClick()
    composeTestRule.onNodeWithTag("conversations-share-expiry").performClick()
    composeTestRule.onNodeWithTag("conversations-share-expiry-604800000").performClick()
    composeTestRule.onNodeWithTag("conversations-share-confirm").performClick()
    composeTestRule.runOnIdle {
      assert(confirms == 1)
      assertEquals(604_800_000L to listOf("report"), requestedShare)
    }
    composeTestRule.onNodeWithTag("conversations-share-url").assertTextContains("https://share.example/s/test")
    composeTestRule.onNodeWithTag("conversations-share-copy").assertExists()
    composeTestRule.onNodeWithTag("conversations-share-system").assertExists()
    composeTestRule.onNodeWithTag("conversations-share-revoke").performClick()
    composeTestRule.onNodeWithTag("conversations-share-revoke-confirm").performClick()
    composeTestRule.onNodeWithTag("conversations-share-url").assertDoesNotExist()
    composeTestRule.onNodeWithTag("conversations-share-again").assertExists()
  }

  @Test fun conversationSelectionBatchesOnlySelectedRowsAndConfirmsDelete() {
    val first = "11111111-2222-3333-4444-555555555555"
    val second = "22222222-3333-4444-5555-666666666666"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var opened = 0
    var batchIds = emptyList<String>()
    var batchAction = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversations = listOf(
          ConversationSummary(first, "First chat", Instant.now().toString(), 2, "main"),
          ConversationSummary(second, "Second chat", Instant.now().toString(), 2, "main"))),
        onSelectConversation = { opened++ },
        onBatchConversations = { ids, action -> batchIds = ids; batchAction = action })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversation-row-$first").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("select-conversation-$first").performClick()
    composeTestRule.onNodeWithTag("conversation-row-$second").performClick()
    composeTestRule.onNodeWithTag("conversations-batch-delete").performClick()
    composeTestRule.runOnIdle { assert(opened == 0 && batchIds.isEmpty()) }
    composeTestRule.onNodeWithTag("conversations-batch-delete-confirm").performClick()
    composeTestRule.runOnIdle {
      assert(batchIds == listOf(first, second))
      assert(batchAction == "delete")
    }
  }

  @Test fun longPressOpensConversationActionsWithoutOpeningChat() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var opened = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile,
          conversations = listOf(ConversationSummary(id, "Long press chat", Instant.now().toString(), 2, "main"))),
        onSelectConversation = { opened++ })
    }
    openConversationHistory()
    composeTestRule.onNodeWithText("Long press chat").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("pin-conversation-$id").assertExists()
    assert(opened == 0)
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_cancel))
      .performScrollTo().performTouchInput { click() }
    composeTestRule.onNodeWithTag("pin-conversation-$id").assertDoesNotExist()
  }

  @Test fun remoteConversationPinActionReflectsStatusWithoutOpeningChat() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val item = mutableStateOf(ConversationSummary(id, "Pinned chat", Instant.now().toString(), 2, "main"))
    var selected = false
    var toggles = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversations = listOf(item.value)),
        onSelectConversation = { selected = true }, onTogglePin = {
          toggles++
          item.value = item.value.copy(status = if (item.value.status == "pinned") "active" else "pinned")
        })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("pin-conversation-$id").performClick()
    assert(toggles == 1)
    assert(!selected)
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_pinned)).assertExists()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_unpin)).performClick()
    assert(toggles == 2)
    assert(item.value.status == "active")
  }

  @Test fun archivedConversationRemainsVisibleAndOffersUnarchive() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val item = mutableStateOf(ConversationSummary(id, "Archive test", Instant.now().toString(), 2, "main"))
    var toggles = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, conversations = listOf(item.value)),
        onToggleArchive = {
          toggles++
          item.value = item.value.copy(status = if (item.value.status == "archived") "active" else "archived")
        })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("archive-conversation-$id").performClick()
    assert(toggles == 1)
    composeTestRule.onNodeWithText("Archive test").assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_archived)).assertExists()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.conversations_unarchive)).performClick()
    assert(toggles == 2)
    assert(item.value.status == "active")
  }

  @Test fun deleteHidesRemoteRowUntilUndoWithoutCallingGatewayFromUi() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val ui = mutableStateOf(ConnectionUiState(profile = profile,
      conversations = listOf(ConversationSummary(id, "Delete test", Instant.now().toString(), 2, "main"))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {}, connection = ui.value,
        onScheduleDelete = { ui.value = ui.value.copy(pendingDeleteId = it) },
        onUndoDelete = { ui.value = ui.value.copy(pendingDeleteId = null) })
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("delete-conversation-$id").performClick()
    assert(ui.value.pendingDeleteId == id)
    composeTestRule.onNodeWithText("Delete test").assertDoesNotExist()
    composeTestRule.onNodeWithTag("conversations-undo-delete").performClick()
    composeTestRule.onNodeWithText("Delete test").assertExists()
  }

  @Test fun pendingDeleteDisablesSelectedAssistantComposer() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id,
          pendingDeleteId = id, draftText = "Do not send", realtimeStatus = "connected"))
    }
    composeTestRule.onNodeWithTag("assistant-send").assertIsNotEnabled()
  }

  @Test fun inlineSkillReplacesOnlyTheSlashToken() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var requests = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = "chat"),
        onLoadComposerPalette = {
          requests++
          listOf(ai.xopc.mobile.gateway.ComposerPaletteItem("skill:meeting", "Meeting", insertion = "/skill:meeting ", skill = true))
        })
    }
    val input = composeTestRule.onNodeWithTag("assistant-input")
    input.performClick().performTextInput("Please ")
    composeTestRule.runOnIdle { assertEquals(0, requests) }
    input.performTextInput("/meet")
    composeTestRule.onNodeWithTag("composer-palette-skill:meeting").performClick()
    input.assertTextContains("Please /skill:meeting ")
    composeTestRule.runOnIdle { assertEquals(1, requests) }
  }

  @Test fun tappingChatDismissesKeyboardWithoutLosingDraft() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = "chat",
          messages = (1..50).map { ConversationMessage("message-$it", "assistant", "Reply $it") },
          draftText = "Keep this draft"))
    }
    val input = composeTestRule.onNodeWithTag("assistant-input")
    input.performClick().assertIsFocused()
    val list = composeTestRule.onNodeWithTag("assistant-message-list")
    list.performTouchInput { swipeDown() }
    input.assertIsFocused()
    list.performTouchInput { click() }
    input.assertIsNotFocused().assertTextContains("Keep this draft")
  }

  @Test fun assistantActionsAndKeyboardFocusAreMutuallyExclusive() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id))
    }
    composeTestRule.onNodeWithTag("assistant-input").performClick()
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-panel").assertExists()
    composeTestRule.onNodeWithTag("assistant-input").assertIsNotFocused()
    composeTestRule.onNodeWithTag("tab-Assistant").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-action-photos").assertIsEnabled()
    composeTestRule.onNodeWithTag("assistant-input").performClick()
    composeTestRule.onNodeWithTag("assistant-action-panel").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
  }

  @Test fun assistantChatAvatarOpensOverviewAndClosesBackToTheSameConversation() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val agent = ai.xopc.mobile.gateway.AssistantRecord("ada", "assistant", "ready", "Ada", "loopi", null)
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = profile, selectedConversationId = "assistant",
            me = MeUiState(gatewayId = "gateway", agent = agent), draftText = "Keep this draft"))
      }
    }
    composeTestRule.onNodeWithTag("chat-assistant-overview").performClick()
    composeTestRule.onNodeWithTag("assistant-overview").assertExists()
    composeTestRule.onNodeWithTag("assistant-composer-shell").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-overview-close").performClick()
    composeTestRule.onNodeWithTag("assistant-input").assertTextContains("Keep this draft")
  }

  @Test fun floatingChatHeaderKeepsItsClearanceWhenAppearanceChangesDuringReading() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val agent = ai.xopc.mobile.gateway.AssistantRecord("ada", "assistant", "ready", "Ada", "loopi", null)
    val dark = mutableStateOf(false)
    val selectedId = mutableStateOf("assistant")
    val messages = List(20) { index -> ConversationMessage("reply-$index", "assistant", "Reply $index") }
    composeTestRule.setContent {
      val density = LocalDensity.current.density
      CompositionLocalProvider(LocalDensity provides Density(density, 1.8f)) {
        XopcTheme(darkTheme = dark.value) {
          MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
            connection = ConnectionUiState(profile = profile, selectedConversationId = selectedId.value,
              me = MeUiState(gatewayId = "gateway", agent = agent), messages = messages, chatError = true,
              progress = ProgressUiState(gatewayId = "gateway",
                needsUser = listOf(ProgressItem("waiting", "Review", "", "Waiting", null, null)))))
        }
      }
    }
    fun checkHeader() {
      val header = composeTestRule.onNodeWithTag("chat-floating-header").fetchSemanticsNode().boundsInRoot
      val mask = composeTestRule.onNodeWithTag("chat-status-bar-background").fetchSemanticsNode().boundsInRoot
      val retry = composeTestRule.onNodeWithTag("assistant-status-retry").fetchSemanticsNode().boundsInRoot
      assertTrue("The status bar sits above the header controls", mask.bottom <= header.top)
      assertTrue("The connection banner starts below the title controls", retry.top >= header.bottom)
    }
    checkHeader()
    val list = composeTestRule.onNodeWithTag("assistant-message-list")
    list.performTouchInput { swipeDown() }
    composeTestRule.runOnIdle { dark.value = true }
    checkHeader()
    composeTestRule.onNodeWithTag("chat-assistant-overview").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-switch-agent").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.runOnIdle { selectedId.value = "ordinary" }
    list.performTouchInput { swipeDown() }
    composeTestRule.runOnIdle { dark.value = false }
    checkHeader()
    composeTestRule.onNodeWithTag("chat-header-agent").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-voice-call").assertDoesNotExist()
    composeTestRule.onNodeWithTag("session-chat-switch").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-voice-call").assertIsDisplayed()
  }

  @Test fun scheduleIdeaOpensUnsentConfigurationAndReturnsToList() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = "source",
      progress = ProgressUiState(gatewayId = "gateway", automations = AutomationUiState(listLoaded = true))))
    val tab = mutableStateOf(HomeTab.Automations)
    var sends = 0
    var automationReads = 0
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = tab.value, onSelectTab = { tab.value = it }, connection = state.value,
          onLoadAutomations = { automationReads++ },
          onRequestAutomationConfiguration = { project, assistantLocale ->
            assertEquals(null, project)
            assertEquals(null, assistantLocale)
            "schedule-conversation"
          }, onShowAutomationConfiguration = { id, prompt ->
            state.value = state.value.copy(selectedConversationId = id, automationConfigurationChat = true, draftText = prompt)
          }, onRestoreConversation = { id ->
            state.value = state.value.copy(selectedConversationId = id, automationConfigurationChat = false, draftText = "")
          }, onSendMessage = { sends++ })
      }
    }
    composeTestRule.onNodeWithTag("automation-idea-morning").performClick()
    composeTestRule.onNodeWithTag("automation-configuration-close").assertExists()
    composeTestRule.onNodeWithTag("assistant-input").assertTextContains(
      composeTestRule.activity.getString(R.string.automation_idea_morning_prompt))
    assertEquals(0, sends)
    composeTestRule.onNodeWithTag("automation-configuration-close").performClick()
    composeTestRule.onNodeWithTag("automation-ideas").assertExists()
    composeTestRule.runOnIdle {
      assertEquals("source", state.value.selectedConversationId)
      assertEquals(2, automationReads)
    }
  }

  @Test fun assistantActionGridMatchesHarmonyAndMovesOrdinaryVoiceCallToPanel() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id))
    }
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    listOf("photos", "camera", "local-files", "voice", "reference-note", "reference-task", "reference-file", "switch-agent", "voice-call").forEach {
      composeTestRule.onNodeWithTag("assistant-action-$it").assertExists()
    }
    composeTestRule.onNodeWithTag("assistant-action-new-chat").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-action-search").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-voice-call").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-action-voice-call").assertIsEnabled()
  }

  @Test fun assistantKeepsConversationHeaderCompactAndMovesConfigurationIntoOptions() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, selectedAgentId = "main", selectedModelId = "test/one"))
    }
    composeTestRule.onNodeWithTag("chat-ordinary-title").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-agent").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-switch-agent").performClick()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_agent_search)).assertExists()
    composeTestRule.onNodeWithTag("chat-options-close").performClick()
    composeTestRule.onNodeWithTag("assistant-agent").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-model").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-context").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-new").assertExists()
    composeTestRule.onNodeWithTag("assistant-agent").assertExists()
    composeTestRule.onNodeWithTag("assistant-model").assertExists()
    composeTestRule.onNodeWithTag("assistant-context").assertExists()
  }

  @Test fun messageSearchUsesBottomControlsAndFiltersEachCategory() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = profile, selectedConversationId = "search-conversation",
            messages = listOf(
              ConversationMessage("text", "assistant", "Project plan https://example.com/docs"),
              ConversationMessage("file", "user", "Budget", media = listOf(
                ConversationMedia("pdf", "budget.pdf", "file", "application/pdf", 10, "file"))),
              ConversationMessage("image", "user", "Diagram", media = listOf(
                ConversationMedia("png", "diagram.png", "image", "image/png", 10, "image"))))))
      }
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-search").performClick()
    val input = composeTestRule.onNodeWithTag("chat-message-search-input")
    input.assertIsFocused()
    val firstCategory = composeTestRule.onNodeWithTag("chat-search-category-messages")
    composeTestRule.waitUntil(5_000) {
      val categoryBounds = firstCategory.fetchSemanticsNode().boundsInRoot
      val inputBounds = input.fetchSemanticsNode().boundsInRoot
      categoryBounds.height > 0 && inputBounds.height > 0 && categoryBounds.bottom <= inputBounds.top
    }
    val resolver = composeTestRule.activity.contentResolver
    val screenshot = requireNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
      ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, "chat-search-aligned.png")
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/xopc-test")
      }))
    resolver.openOutputStream(screenshot).use { output ->
      composeTestRule.onNodeWithTag("chat-message-search-screen").captureToImage().asAndroidBitmap()
        .compress(Bitmap.CompressFormat.PNG, 100, output!!)
    }
    composeTestRule.onNodeWithTag("chat-search-result-text").assertDoesNotExist()
    val tabs = listOf("messages", "files", "links", "images").map {
      composeTestRule.onNodeWithTag("chat-search-category-$it").fetchSemanticsNode().boundsInRoot
    }
    tabs.zipWithNext().forEach { (left, right) -> assertTrue(left.right <= right.left) }
    input.performTextInput("project")
    composeTestRule.onNodeWithTag("chat-search-result-text").assertExists()
    composeTestRule.onNodeWithTag("chat-search-result-file").assertDoesNotExist()
    input.performTextClearance()
    composeTestRule.onNodeWithTag("chat-search-category-files").performClick()
    composeTestRule.onNodeWithTag("chat-search-result-file").assertExists()
    composeTestRule.onNodeWithTag("chat-search-result-image").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-search-category-images").performClick()
    composeTestRule.onNodeWithTag("chat-search-result-image").assertExists()
    composeTestRule.onNodeWithTag("chat-search-category-links").performClick()
    composeTestRule.onNodeWithTag("chat-search-result-text").assertExists().performClick()
    composeTestRule.onNodeWithTag("chat-message-search-screen").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-detail-panel").assertExists()
    Espresso.closeSoftKeyboard()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-search").performClick()
    composeTestRule.onNodeWithTag("chat-search-close").performClick()
    composeTestRule.onNodeWithTag("chat-message-search-screen").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-composer-shell").assertExists()
  }

  @Test fun emptyAssistantShowsWelcomeButNeverTreatsItAsAChatMessage() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val ui = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = ui.value)
    }
    composeTestRule.onNodeWithTag("assistant-welcome").assertExists()
    val greeting = composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_welcome))
    greeting.assertExists()
    val viewport = composeTestRule.onNodeWithTag("assistant-welcome-viewport").fetchSemanticsNode().boundsInRoot
    val logo = composeTestRule.onNodeWithTag("assistant-welcome-loopi").fetchSemanticsNode().boundsInRoot
    val headline = greeting.fetchSemanticsNode().boundsInRoot
    val composer = composeTestRule.onNodeWithTag("assistant-composer-shell").fetchSemanticsNode().boundsInRoot
    val density = composeTestRule.activity.resources.displayMetrics.density
    assertTrue(viewport.bottom <= composer.top)
    assertEquals(viewport.center.x, logo.center.x, 1f)
    assertEquals(if (viewport.height / density < 620f) 88f else 108f, logo.width / density, 1f)
    assertEquals(18f, (headline.top - logo.bottom) / density, 1f)
    assertEquals("viewport=$viewport logo=$logo headline=$headline composer=$composer density=$density",
      viewport.center.y - (if (viewport.height / density < 620f) 6f * density else 0f),
      (logo.top + headline.bottom) / 2f, 2f)
    val screenshotValues = ContentValues().apply {
      put(MediaStore.Images.Media.DISPLAY_NAME, "chat-welcome-aligned.png")
      put(MediaStore.Images.Media.MIME_TYPE, "image/png")
      put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/xopc-test")
    }
    val resolver = composeTestRule.activity.contentResolver
    val screenshot = requireNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, screenshotValues))
    resolver.openOutputStream(screenshot).use { output ->
      composeTestRule.onNode(isRoot()).captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, output!!)
    }
    composeTestRule.runOnIdle { ui.value = ui.value.copy(historyLoading = true) }
    composeTestRule.onNodeWithTag("assistant-welcome").assertDoesNotExist()
    composeTestRule.runOnIdle {
      ui.value = ui.value.copy(historyLoading = false,
        messages = listOf(ConversationMessage("message-1", "user", "A real message", "turn-1")))
    }
    composeTestRule.onNodeWithTag("assistant-welcome").assertDoesNotExist()
    composeTestRule.onNodeWithText("A real message").assertExists()
  }

  @Test fun taskWelcomeRecommendationFillsDraftWithoutSendingAndKeepsItEditable() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val task = ContextWorkItem("task-1", "Review release")
    val context = ConversationContext(id, null, task, null, emptyList(), false, emptyList(), false)
    val ui = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id, context = context,
      taskWelcome = TaskWelcomeInfo("Review release", "review", "verifying", "Approve the release", null, null)))
    var sends = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = ui.value,
        onDraftChange = { ui.value = ui.value.copy(draftText = it) }, onSendMessage = { sends++ })
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.welcome_task_attention_title,
      "Approve the release")).assertExists()
    composeTestRule.onNodeWithTag("assistant-welcome-recommendation").performClick()
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
    assert(ui.value.draftText.contains("Approve the release"))
    assert(sends == 0)
    composeTestRule.onNodeWithTag("assistant-input").performTextInput(" More context")
    assert(ui.value.draftText.endsWith(" More context"))
    assert(sends == 0)
  }

  @Test fun projectWelcomePrioritizesBlockerAndOnlyFillsComposer() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val project = ContextWorkItem("project-1", "Alpha")
    val context = ConversationContext(id, project, null, null, emptyList(), false, emptyList(), false)
    val ui = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id, context = context,
      projectWelcome = ProjectWelcomeInfo("Alpha", "Approval needed", "Retry build", "Ship release")))
    var sends = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = ui.value,
        onDraftChange = { ui.value = ui.value.copy(draftText = it) }, onSendMessage = { sends++ })
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.welcome_project_blocked_title,
      "Approval needed")).assertExists()
    composeTestRule.onNodeWithTag("assistant-welcome-recommendation").performClick()
    assert(ui.value.draftText.contains("Approval needed"))
    assert(sends == 0)
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
    composeTestRule.runOnIdle {
      ui.value = ui.value.copy(projectWelcome = ProjectWelcomeInfo("Alpha", null, "Retry build", "Ship release"))
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.welcome_project_failure_title,
      "Retry build")).assertExists()
  }

  @Test fun actionSheetBlocksDeletingTheSelectedActiveRun() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Conversations, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id, activeRunId = "run-1",
          conversations = listOf(ConversationSummary(id, "Running chat", Instant.now().toString(), 2, "main"))))
    }
    openConversationHistory()
    composeTestRule.onNodeWithTag("conversation-row-$id").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("delete-conversation-$id").assertIsNotEnabled()
  }

  @Test fun assistantMessageDetailShowsOnlyContentAndKeepsExecutionInChat() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val ui = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = listOf(ConversationMessage("message-1", "assistant", "Summary for user", "turn-1"))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = ui.value,
        onOpenExecution = { ui.value = ui.value.copy(executionMessageId = it, executionLoading = true) },
        onCloseExecution = { ui.value = ui.value.copy(executionMessageId = null, executionDetail = null) })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-message-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-detail-action").performScrollTo().performClick()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_message_detail)).assertDoesNotExist()
    composeTestRule.onNode(hasText(composeTestRule.activity.getString(R.string.tab_assistant)) and
      hasAnyAncestor(hasTestTag("message-detail-panel"))).assertDoesNotExist()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_close)).assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-execution").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-detail-scroll").assertIsDisplayed()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("message-detail-scroll").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-assistant-card-message-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-execution-action").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("execution-loading").assertExists()
    val sheetBounds = composeTestRule.onNodeWithTag("execution-sheet").fetchSemanticsNode().boundsInRoot
    val closeBounds = composeTestRule.onNodeWithTag("execution-back").fetchSemanticsNode().boundsInRoot
    fun assertStableExecutionSheet() {
      composeTestRule.onNodeWithTag("execution-back").assertIsDisplayed()
      assertEquals(sheetBounds, composeTestRule.onNodeWithTag("execution-sheet").fetchSemanticsNode().boundsInRoot)
      assertEquals(closeBounds, composeTestRule.onNodeWithTag("execution-back").fetchSemanticsNode().boundsInRoot)
    }
    composeTestRule.runOnIdle {
      ui.value = ui.value.copy(executionLoading = false, executionDetail = ExecutionDetail("turn-1", listOf(
        ExecutionStep("step-1", "tool", "search", "", "first query", "", "done"),
        ExecutionStep("step-2", "tool", "search", "", "second query", "", "done"))))
    }
    composeTestRule.onNodeWithTag("execution-group-step-1").performClick()
    composeTestRule.onNodeWithTag("execution-preview-step-2").assertExists()
    assertStableExecutionSheet()
    composeTestRule.runOnIdle {
      ui.value = ui.value.copy(executionDetail = ExecutionDetail("turn-1", (1..40).map {
        ExecutionStep("many-$it", "tool", if (it % 2 == 0) "search" else "web", "", "Preview $it", "", "done")
      }))
    }
    composeTestRule.onNodeWithTag("execution-scroll").performScrollToIndex(39)
    composeTestRule.onNodeWithTag("execution-group-many-40").assertIsDisplayed()
    assertStableExecutionSheet()
    composeTestRule.runOnIdle { ui.value = ui.value.copy(executionDetail = null, executionError = true) }
    composeTestRule.onNodeWithTag("execution-retry").assertIsDisplayed()
    assertStableExecutionSheet()
    composeTestRule.runOnIdle { ui.value = ui.value.copy(executionError = false) }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_execution_empty)).assertIsDisplayed()
    assertStableExecutionSheet()
    composeTestRule.onNodeWithTag("execution-back").performClick()
    composeTestRule.onNodeWithTag("message-detail-scroll").assertDoesNotExist()
  }

  @Test fun messageDetailLongAnswerScrollsAndDismissesWithoutFooter() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val answer = (1..24).joinToString("\n\n") { "Paragraph $it" }
    val ui = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = listOf(ConversationMessage("long-answer", "assistant", answer, "turn-1"),
        ConversationMessage("latest-answer", "assistant", "Later response", "turn-2"))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = ui.value,
        onOpenExecution = { ui.value = ui.value.copy(executionMessageId = it) },
        onCloseExecution = { ui.value = ui.value.copy(executionMessageId = null) })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-long-answer").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-detail-action").performScrollTo().performClick()
    val lastParagraph = hasText("Paragraph 24") and hasAnyAncestor(hasTestTag("message-detail-scroll"))
    composeTestRule.onNode(lastParagraph).performScrollTo().assertIsDisplayed()
    composeTestRule.onNodeWithTag("message-execution").assertDoesNotExist()
    Espresso.pressBack()
    composeTestRule.onNodeWithTag("message-detail-scroll").assertDoesNotExist()
  }

  @Test fun mediaOnlyAssistantAnswerStillExposesDetailWithoutEmptyCopy() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val media = ConversationMedia("report-1", "report.txt", "document", "text/plain", 5,
      "data:text/plain;base64,aGVsbG8=")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id,
          messages = listOf(ConversationMessage("answer-media", "assistant", "", media = listOf(media)))))
    }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-media").performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnLongClick) { it() }
    composeTestRule.onNodeWithTag("message-detail-action").assertExists()
    composeTestRule.onNodeWithTag("message-copy-action").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-detail-action").performScrollTo().performClick()
    composeTestRule.onAllNodesWithText("report.txt").onFirst().assertExists()
  }

  @Test fun historicalLongMessagesStayExpandedByDefault() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val longUser = (1..6).joinToString("\n") { "用户第${it}行" }
    val longAnswer = (1..9).joinToString("\n") { "第${it}行内容" }
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id,
          messages = listOf(
            ConversationMessage("user-long", "user", longUser, "turn-user"),
            ConversationMessage("answer-long", "assistant", longAnswer, "turn-long"),
            ConversationMessage("answer-latest", "assistant", "最新消息保持展开", "turn-latest"))))
    }
    composeTestRule.onNodeWithTag("message-preview-user-long", useUnmergedTree = true).assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-view-more-user-long").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-preview-answer-long", useUnmergedTree = true).assertDoesNotExist()
  }

  @Test fun historicalLongAssistantUsesEightLinePreviewAndBottomSheetDetail() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val longAnswer = (1..9).joinToString("\n") { "第${it}行内容" }
    composeTestRule.setContent {
      androidx.compose.runtime.CompositionLocalProvider(
        ai.xopc.mobile.theme.LocalChatDisplayPreferences provides
          ai.xopc.mobile.theme.ChatDisplayPreferences(collapseLongMessages = true),
      ) {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
          connection = ConnectionUiState(profile = profile, selectedConversationId = id,
            messages = listOf(
              ConversationMessage("answer-long", "assistant", longAnswer, "turn-long"),
              ConversationMessage("answer-latest", "assistant", "最新消息保持展开", "turn-latest"))))
      }
    }
    composeTestRule.onNodeWithTag("message-preview-answer-long", useUnmergedTree = true).assertExists()
    composeTestRule.onNodeWithTag("message-view-more-answer-long").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-assistant-card-answer-long").performTouchInput { click() }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_message_detail)).assertDoesNotExist()
    composeTestRule.onNode(hasText("第9行内容", substring = true) and
      hasAnyAncestor(hasTestTag("message-detail-scroll"))).assertExists()
    composeTestRule.onNodeWithTag("message-view-more-answer-latest").assertDoesNotExist()
  }

  @Test fun assistantExecutionEntryOpensBottomSheetAndSingleToolExpands() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val ui = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = listOf(ConversationMessage("answer-1", "assistant", "完成", "turn-1"))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = ui.value,
        onOpenExecution = { ui.value = ui.value.copy(executionMessageId = it,
          executionDetail = ExecutionDetail("turn-1", listOf(
            ExecutionStep("tool-1", "tool", "fetch", "", "https://example.com/result", "", "done")))) },
        onCloseExecution = { ui.value = ui.value.copy(executionMessageId = null, executionDetail = null) })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-execution-action").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("execution-group-tool-1").assertExists()
    composeTestRule.onNodeWithTag("execution-group-tool-1").performClick()
    composeTestRule.onNodeWithTag("execution-detail-tool-1").assertExists()
    composeTestRule.onNodeWithTag("execution-preview-tool-1").assertExists()
    composeTestRule.onNodeWithTag("execution-preview-tool-1").performClick()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.message_open_external_title)).assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.progress_cancel)).performClick()
    composeTestRule.onNodeWithTag("execution-detail-tool-1").assertExists()
  }

  @Test fun assistantMessageMenuCopiesAnswerOrOnlyItsCodeBlocks() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val answer = "Explanation\n```kotlin\nval x = 1\n```\nMore\n```sh\necho ok\n```"
    val copied = mutableListOf<String>()
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id,
          messages = listOf(ConversationMessage("message-1", "assistant", answer))),
        onCopyMessageText = { copied += it })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-message-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-copy-code-action").performScrollTo().performClick()
    composeTestRule.runOnIdle { assert(copied == listOf("val x = 1\n\necho ok")) }
    composeTestRule.onNodeWithTag("message-copy-code-action").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-assistant-card-message-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-copy-action").performScrollTo().performClick()
    composeTestRule.runOnIdle { assert(copied == listOf("val x = 1\n\necho ok", answer)) }
  }

  @Test fun assistantSelectTextOpensInlineAndCopiesTheWholeRenderedAnswer() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val answer = "A **useful** answer with several words."
    val copied = mutableListOf<String>()
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = "11111111-2222-3333-4444-555555555555",
          messages = listOf(ConversationMessage("message-selection", "assistant", answer))),
        onCopyMessageText = { copied += it })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-message-selection").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-select-text-action").performClick()
    composeTestRule.onNodeWithTag("message-inline-selection").assertExists()
    composeTestRule.onNodeWithTag("message-detail-panel").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-selection-toolbar").assertIsDisplayed()
    composeTestRule.onNodeWithTag("message-selection-share").assertExists()
    composeTestRule.onNodeWithTag("message-selection-select-all").performClick()
    composeTestRule.onNodeWithTag("message-selection-copy").performClick()
    composeTestRule.runOnIdle { assertEquals(listOf("A useful answer with several words."), copied) }
    composeTestRule.onNodeWithTag("message-inline-selection").assertDoesNotExist()
  }

  @Test fun assistantMessageMenuOmitsCopyCodeWithoutFencedCode() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id,
          messages = listOf(ConversationMessage("message-1", "assistant", "Plain answer"))))
    }
    composeTestRule.onNodeWithTag("message-assistant-card-message-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-copy-action").assertExists()
    composeTestRule.onNodeWithTag("message-copy-code-action").assertDoesNotExist()
  }

  @Test fun shortAssistantReplyHugsItsTextWhileRevealing() {
    composeTestRule.setContent {
      XopcTheme {
        Column {
          ChatMessageCard(ConversationMessage("short", "assistant", "OK"),
            onMore = {}, onOpenTarget = {}, onOpenPreview = { _, _ -> }, onOpenLink = {}, onCopy = {},
            revealAnswer = true, streaming = true)
          ChatMessageCard(ConversationMessage("code", "assistant", "```sh\necho OK\n```"),
            onMore = {}, onOpenTarget = {}, onOpenPreview = { _, _ -> }, onOpenLink = {}, onCopy = {})
        }
      }
    }
    composeTestRule.onNodeWithText("OK").assertIsDisplayed()
    val short = composeTestRule.onNodeWithTag("message-assistant-card-short").fetchSemanticsNode().boundsInRoot
    val code = composeTestRule.onNodeWithTag("message-assistant-card-code").fetchSemanticsNode().boundsInRoot
    assertTrue(short.width < code.width / 2)
    assertTrue(kotlin.math.abs(short.left - code.left) < 1)
  }

  @Test fun assistantMessageShowsActionsOnlyOnLongPress() {
    var opened = false
    composeTestRule.setContent {
      ChatMessageCard(ConversationMessage("answer-actions", "assistant", "Useful answer"),
        onMore = { opened = true }, onOpenTarget = {}, onOpenPreview = { _, _ -> },
        onOpenLink = {}, onCopy = {})
    }
    for (tag in listOf("message-copy-answer-actions", "message-save-note-answer-actions",
      "message-read-aloud-answer-actions", "message-more-answer-actions")) {
      composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-actions")
      .performTouchInput { longClick() }
    composeTestRule.runOnIdle { assertTrue(opened) }
  }

  @Test fun assistantMessageMenuSavesOnlyNonblankAnswerAndClosesOnSelection() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = listOf(ConversationMessage("answer-1", "assistant", "Useful answer"))))
    val saved = mutableListOf<String>()
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onSaveMessageAsNote = { saved += it })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-save-note-action").performScrollTo().assertIsEnabled().performClick()
    composeTestRule.runOnIdle { assertEquals(listOf("answer-1"), saved) }
    composeTestRule.onNodeWithTag("message-save-note-action").assertDoesNotExist()
    composeTestRule.runOnIdle { state.value = state.value.copy(savingMessageNoteId = "answer-1") }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-save-note-action").assertIsNotEnabled()
  }

  @Test fun readAloudSuspendsAcrossConversationsAndContinuesThroughNewReplies() {
    val original = "11111111-2222-3333-4444-555555555555"
    val other = "11111111-2222-3333-4444-666666666666"
    val messages = listOf(
      ConversationMessage("answer-first", "assistant", "First reply"),
      ConversationMessage("question-next", "user", "Continue"),
      ConversationMessage("answer-second", "assistant", "Second reply")
    )
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val chat = ConnectionUiState(profile = profile, selectedConversationId = original,
      historyTranscriptId = "original", messages = messages)
    val state = mutableStateOf(chat)
    val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onSpeechChunk = { text, _ ->
          requests.add(text)
          silentSpeech(if (text == "First reply") 24_000 else 1_600)
        })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-first").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-read-aloud-action").performScrollTo().performClick()
    composeTestRule.waitUntil(5_000) { composeTestRule.onAllNodesWithTag("assistant-read-aloud-toggle").fetchSemanticsNodes().isNotEmpty() }
    composeTestRule.runOnIdle {
      state.value = chat.copy(selectedConversationId = other, historyTranscriptId = "other", messages = emptyList())
    }
    composeTestRule.onNodeWithTag("assistant-read-aloud-controls").assertDoesNotExist()
    assertEquals(listOf("First reply"), requests.toList())
    composeTestRule.runOnIdle {
      state.value = chat.copy(messages = messages + listOf(
        ConversationMessage("question-new", "user", "Anything else"),
        ConversationMessage("answer-third", "assistant", "Third reply")
      ))
    }
    composeTestRule.waitUntil(10_000) { requests.size >= 4 }
    assertEquals(listOf("First reply", "First reply", "Second reply", "Third reply"), requests.toList())
    val waiting = composeTestRule.activity.getString(R.string.assistant_speech_waiting)
    composeTestRule.waitUntil(5_000) { composeTestRule.onAllNodesWithText(waiting).fetchSemanticsNodes().isNotEmpty() }
    composeTestRule.onNodeWithTag("assistant-read-aloud-stop").performClick()
    composeTestRule.onNodeWithTag("assistant-read-aloud-controls").assertDoesNotExist()
  }

  @Test fun readAloudPrefetchesWhileFirstChunkLoadsAndRetriesAtTheBoundary() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val first = "A".repeat(139) + "."
    val second = "B".repeat(35) + "."
    val firstReady = kotlinx.coroutines.CompletableDeferred<Unit>()
    val secondAttempts = java.util.concurrent.atomic.AtomicInteger()
    val chat = ConnectionUiState(profile = profile, selectedConversationId = id, historyTranscriptId = "transcript",
      messages = listOf(ConversationMessage("long", "assistant", "$first $second")))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = chat, onSpeechChunk = { text, _ ->
        when (text) {
          first -> firstReady.await()
          second -> if (secondAttempts.incrementAndGet() == 1) throw java.io.IOException("Temporary failure")
          else -> error("Unexpected chunk")
        }
        silentSpeech(4_000)
      })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-long").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-read-aloud-action").performScrollTo().performClick()
    composeTestRule.waitUntil(5_000) { secondAttempts.get() == 1 }
    composeTestRule.onNodeWithTag("assistant-read-aloud-toggle").assertDoesNotExist()
    firstReady.complete(Unit)
    val waiting = composeTestRule.activity.getString(R.string.assistant_speech_waiting)
    composeTestRule.waitUntil(5_000) { composeTestRule.onAllNodesWithText(waiting).fetchSemanticsNodes().isNotEmpty() }
    assertEquals(2, secondAttempts.get())
  }

  private fun silentSpeech(samples: Int): ByteArray {
    val size = samples * 2
    return ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN).apply {
      put("RIFF".toByteArray()); putInt(36 + size); put("WAVEfmt ".toByteArray())
      putInt(16); putShort(1); putShort(1); putInt(8000); putInt(16000)
      putShort(2); putShort(16); put("data".toByteArray()); putInt(size)
    }.array()
  }

  @Test fun assistantMessageRegenerateUsesItsPrecedingTextTurn() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var regenerated = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = profile, selectedConversationId = id,
          realtimeStatus = "connected", messages = listOf(
            ConversationMessage("user-1", "user", "Explain this"),
            ConversationMessage("answer-1", "assistant", "First answer"))),
        onRegenerateMessage = { regenerated = it; true })
    }
    composeTestRule.onNodeWithTag("message-assistant-card-answer-1").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-regenerate-action").performScrollTo().assertIsEnabled().performClick()
    composeTestRule.runOnIdle { assertEquals("answer-1", regenerated) }
    composeTestRule.onNodeWithTag("message-regenerate-action").assertDoesNotExist()
  }

  @Test fun userMessageReuseFillsEditableDraftWithoutSending() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = listOf(ConversationMessage("user-1", "user", "Original request")), draftText = "Other draft"))
    var reused = ""
    var sends = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onReuseMessage = { messageId ->
          reused = messageId
          state.value = state.value.copy(draftText = "Original request")
          true
        }, onSendMessage = { sends++ })
    }
    composeTestRule.onNodeWithTag("message-user-copy-user-1").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-user-reuse-user-1").assertDoesNotExist()
    composeTestRule.onNodeWithText("Original request").performTouchInput { click() }
    composeTestRule.onNodeWithTag("message-copy-action").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-reuse-action").assertDoesNotExist()
    composeTestRule.onNodeWithText("Original request").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-copy-action").assertExists()
    composeTestRule.onNodeWithTag("message-reuse-action").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("assistant-input").assertTextEquals("Original request")
    composeTestRule.runOnIdle {
      assertEquals("user-1", reused)
      assertEquals(0, sends)
    }
    composeTestRule.onNodeWithTag("message-reuse-action").assertDoesNotExist()
  }

  @Test fun userMessageReuseDoesNotDropMediaOrStagedReferences() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      messages = listOf(ConversationMessage("media", "user", "Look here", hasNonTextContent = true),
        ConversationMessage("plain", "user", "Text only")),
      draftRefs = listOf(ConversationContextRef("note", "note-1", "1", "Note"))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value)
    }
    composeTestRule.onNodeWithTag("message-more-media").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-reuse-action").assertDoesNotExist()
    composeTestRule.onNodeWithTag("message-copy-action").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("message-more-plain").performTouchInput { longClick() }
    composeTestRule.onNodeWithTag("message-reuse-action").assertIsNotEnabled()
  }

  @Test fun assistantAttachmentActionStagesAndCanSendWithoutText() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val item = ChatAttachment("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "document",
      "brief.txt", "text/plain", 3)
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      realtimeStatus = "connected", draftAttachments = listOf(item)))
    var picked = ""
    var removed = ""
    var sent = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onPickDraftAttachment = { kind, _, _ -> picked = kind }, onRemoveDraftAttachment = { removed = it },
        onSendMessage = { sent++ })
    }
    composeTestRule.onNodeWithTag("assistant-attachment-${item.id}").assertExists()
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled().performClick()
    assertEquals(1, sent)
    composeTestRule.onNodeWithTag("assistant-attachment-remove-${item.id}").performClick()
    assertEquals(item.id, removed)
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-photos").assertIsEnabled().performClick()
    assertEquals("photos", picked)
    composeTestRule.onNodeWithTag("assistant-actions-toggle").performClick()
    composeTestRule.onNodeWithTag("assistant-action-camera").assertIsEnabled().performClick()
    assertEquals("camera", picked)
  }

  @Test fun assistantDraftImageOpensPreviewAndCanBeRemoved() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val item = ChatAttachment("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "image",
      "photo.png", "image/png", 42)
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      draftAttachments = listOf(item)))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onPreviewDraftImage = { _, _ -> Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888) },
        onRemoveDraftAttachment = { state.value = state.value.copy(draftAttachments = emptyList()) })
    }
    composeTestRule.onNodeWithTag("assistant-attachment-thumbnail-${item.id}",
      useUnmergedTree = true).assertExists()
    composeTestRule.onNodeWithTag("assistant-attachment-${item.id}").performClick()
    composeTestRule.onNodeWithTag("assistant-attachment-preview-image").assertExists()
    composeTestRule.onNodeWithTag("assistant-attachment-preview").performTouchInput { swipeDown() }
    composeTestRule.onNodeWithTag("assistant-attachment-remove-${item.id}").performClick()
    composeTestRule.onNodeWithTag("assistant-attachment-${item.id}").assertDoesNotExist()
  }

  @Test
  fun unresolvedTaskChatHidesThePreviousComposerAndRetriesWithoutChangingConversations() {
    val previous = "11111111-2222-4333-8444-555555555555"
    val taskConversation = "22222222-3333-4444-8555-666666666666"
    val taskId = "task-1"
    val firstResult = CompletableDeferred<String>()
    var attempts = 0
    val connection = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      selectedConversationId = previous, draftText = "Previous conversation draft", realtimeStatus = "connected",
    ))
    val nav = MobileTabNavState(MobileNavSnapshot().openTaskChat(taskId))
    val sent = mutableListOf<String>()
    composeTestRule.setContent {
      XopcTheme {
        MainContent(connection = connection.value, navState = nav,
          onResolveTaskConversation = {
            if (++attempts == 1) firstResult.await() else taskConversation
          },
          onRestoreTaskConversation = { task, id ->
            connection.value = connection.value.copy(
              selectedConversationId = id, taskConversationTaskId = task, draftText = "Task draft",
            )
          },
          onSendMessage = { sent.add(it) })
      }
    }
    composeTestRule.onNodeWithTag("assistant-history-skeleton").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-composer-shell").assertDoesNotExist()
    composeTestRule.runOnIdle { firstResult.completeExceptionally(IllegalStateException("offline")) }
    composeTestRule.onNodeWithTag("task-chat-open-retry").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-send").assertDoesNotExist()
    composeTestRule.runOnIdle { assertEquals(previous, connection.value.selectedConversationId) }
    composeTestRule.onNodeWithTag("task-chat-open-retry").performClick()
    composeTestRule.onNodeWithTag("task-chat-header").assertIsDisplayed()
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled().performClick()
    composeTestRule.runOnIdle {
      assertEquals(2, attempts)
      assertEquals(listOf(taskConversation), sent)
    }
  }

  @Test
  fun leavingAnUnresolvedTaskDoesNotReopenItWhenTheRequestFinishes() {
    val result = CompletableDeferred<String>()
    val connection = ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      selectedConversationId = "11111111-2222-4333-8444-555555555555",
    )
    val nav = MobileTabNavState(MobileNavSnapshot().openTaskChat("task-1"))
    val restored = mutableListOf<String>()
    composeTestRule.setContent {
      XopcTheme {
        MainContent(connection = connection, navState = nav,
          onResolveTaskConversation = { result.await() },
          onRestoreTaskConversation = { _, id -> restored.add(id) })
      }
    }
    composeTestRule.onNodeWithTag("task-chat-close").performClick()
    composeTestRule.onNodeWithTag("task-chat-close").assertDoesNotExist()
    composeTestRule.runOnIdle { result.complete("22222222-3333-4444-8555-666666666666") }
    composeTestRule.runOnIdle {
      assertTrue(nav.activeStack.isEmpty())
      assertTrue(restored.isEmpty())
    }
  }

  @Test
  fun p0ConversationAndAssistantShareComposerAndSidebarNavigation() {
    val draft = "11111111-2222-4333-8444-555555555555"
    val assistant = AssistantRecord("ada", "33333333-4444-4555-8666-777777777777", "ready", "Ada", "loopi", null)
    val history = "22222222-3333-4444-8555-666666666666"
    val recent = ConversationSummary(history, "P0 history", Instant.now().toString(), 1, "main")
    val connection = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      realtimeStatus = "connected", draftModelReady = true,
      me = MeUiState(gatewayId = "gateway", agent = assistant),
      assistantChatSnapshot = ChatSessionSnapshot(conversationId = assistant.conversationId),
      selectedModelId = "test/one",
      models = listOf(ConversationModel("test/one", "One", "off")),
      recentConversations = listOf(recent),
      conversations = listOf(ConversationSummary(draft, "", "", 0, "main", isLocalDraft = true), recent),
    ))
    val nav = MobileTabNavState(MobileNavSnapshot())
    val submitted = mutableListOf<String>()
    composeTestRule.setContent {
      XopcTheme {
        MainContent(
          connection = connection.value,
          navState = nav,
          onCreateOrdinaryDraft = { draft },
          onSelectConversation = { connection.value = connection.value.copy(selectedConversationId = it) },
          onDraftChange = { connection.value = connection.value.copy(draftText = it) },
          onSendMessage = { submitted += connection.value.draftText },
          onConversationSearchChange = { connection.value = connection.value.copy(conversationSearch = it) },
        )
      }
    }
    composeTestRule.onNodeWithTag("assistant-input").assertIsDisplayed().assertIsEnabled()
    fun compactGap(): Float {
      val input = composeTestRule.onNodeWithTag("assistant-input").fetchSemanticsNode().boundsInRoot
      val add = composeTestRule.onNodeWithTag("assistant-actions-toggle").fetchSemanticsNode().boundsInRoot
      val voice = composeTestRule.onNodeWithTag("assistant-voice-toggle").fetchSemanticsNode().boundsInRoot
      assertTrue(add.center.x < input.center.x && input.center.x < voice.center.x)
      composeTestRule.onNodeWithTag("assistant-model").assertDoesNotExist()
      val shell = composeTestRule.onNodeWithTag("assistant-composer-shell").fetchSemanticsNode().boundsInRoot
      val dock = composeTestRule.onNodeWithTag("floating-tab-bar").fetchSemanticsNode().boundsInRoot
      return dock.top - shell.bottom
    }
    val conversationGap = compactGap()
    assertEquals(with(composeTestRule.density) { 8.dp.toPx() }, conversationGap, 1f)
    val dock = composeTestRule.onNodeWithTag("floating-tab-bar").fetchSemanticsNode().boundsInRoot
    val composer = composeTestRule.onNodeWithTag("assistant-composer-shell").fetchSemanticsNode().boundsInRoot
    assertEquals(with(composeTestRule.density) { 48.dp.toPx() }, composer.height, 1f)
    assertEquals(with(composeTestRule.density) { 12.dp.toPx() }, composer.left, 1f)
    fun assertDockAligned(tag: String) {
      val control = composeTestRule.onNodeWithTag(tag).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
      assertEquals(composer.height, control.height, 1f)
      assertEquals(composer.bottom, control.bottom, 1f)
      assertEquals(composer.left, control.left, 1f)
      assertEquals(composer.right, control.right, 1f)
    }
    assertEquals(composer.left, dock.left, 1f)
    assertEquals(composer.right, dock.right, 1f)
    saveAcceptanceScreenshot("p0-conversation-compact.png")
    val tabs = mapOf("conversations" to R.string.tab_conversations, "ada" to R.string.p0_tab_assistant,
      "workbench" to R.string.tab_progress, "more" to R.string.tab_more)
    for ((tab, labelId) in tabs) {
      val tag = "floating-tab-$tab"
      val label = composeTestRule.activity.getString(labelId)
      val button = composeTestRule.onNode(hasTestTag(tag) and androidx.compose.ui.test.hasContentDescription(label))
        .assertIsDisplayed().fetchSemanticsNode().boundsInRoot
      val minTarget = with(composeTestRule.density) { 44.dp.toPx() } - 1f
      assertTrue(button.height >= minTarget && button.width >= minTarget)
      composeTestRule.onNode(hasAnyAncestor(hasTestTag(tag)) and hasText(label), useUnmergedTree = true)
        .assertDoesNotExist()
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-model").performClick()
    composeTestRule.onNodeWithTag("model-test/one").assertExists()
    composeTestRule.onNodeWithTag("chat-options-close").performClick()
    composeTestRule.onNodeWithTag("floating-tab-ada").performClick()
    composeTestRule.runOnIdle { assertEquals(MobileTab.Ada, nav.selectedTab) }
    assertEquals(conversationGap, compactGap(), 1f)
    assertDockAligned("assistant-composer-shell")
    saveAcceptanceScreenshot("p0-assistant-compact.png")
    composeTestRule.onNodeWithTag("assistant-input").performTouchInput { click() }
    composeTestRule.onNodeWithTag("assistant-input").assertIsFocused()
    composeTestRule.waitUntil(5_000) {
      val focusedInput = composeTestRule.onNodeWithTag("assistant-input").fetchSemanticsNode().boundsInRoot
      val focusedAdd = composeTestRule.onNodeWithTag("assistant-actions-toggle").fetchSemanticsNode().boundsInRoot
      focusedAdd.center.y > focusedInput.center.y
    }
    composeTestRule.onNodeWithTag("assistant-model").assertDoesNotExist()
    Espresso.closeSoftKeyboard()
    composeTestRule.onNodeWithTag("floating-tab-workbench").performClick()
    composeTestRule.runOnIdle { assertEquals(MobileTab.Workbench, nav.selectedTab) }
    composeTestRule.onNodeWithTag("floating-tab-workbench").assertIsSelected()
    assertDockAligned("dock-search-open")
    saveAcceptanceScreenshot("p0-progress-tab.png")
    composeTestRule.onNodeWithTag("floating-tab-more").performClick()
    composeTestRule.onNodeWithTag("floating-tab-more").assertIsSelected()
    composeTestRule.onNodeWithTag("more-spaces").assertIsDisplayed()
    assertDockAligned("dock-search-open")
    saveAcceptanceScreenshot("p0-more-tab.png")
    composeTestRule.onNodeWithTag("more-list").performScrollToNode(hasTestTag("more-notes"))
    composeTestRule.onNodeWithTag("more-notes").performTouchInput { longClick(durationMillis = 360) }
    val replaceProgress = composeTestRule.onNodeWithTag("more-pin-replace-workbench").assertIsDisplayed()
    saveAcceptanceScreenshot("more-pin-menu.png")
    replaceProgress.performClick()
    composeTestRule.onNodeWithTag("floating-tab-notes").assertIsDisplayed()
    composeTestRule.onNodeWithTag("floating-tab-workbench").assertDoesNotExist()
    composeTestRule.onNodeWithTag("floating-tab-more").assertIsSelected()
    composeTestRule.onNodeWithTag("floating-tab-notes").performClick()
    assertDockAligned("notes-open-search")
    composeTestRule.onNodeWithTag("notes-capture-actions").assertIsDisplayed()
    composeTestRule.onNodeWithTag("floating-tab-conversations").performClick()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-more").performClick()
    composeTestRule.onNodeWithTag("more-spaces").assertIsDisplayed()
    composeTestRule.onNodeWithTag("more-back").performClick()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-conversation-$history").performClick()
    composeTestRule.runOnIdle { assertEquals(history, connection.value.selectedConversationId) }
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-search").performClick()
    composeTestRule.onNodeWithTag("conversations-search").performTextInput("P0 history")
    composeTestRule.runOnIdle { assertEquals("P0 history", connection.value.conversationSearch) }
    composeTestRule.onNodeWithTag("conversation-row-$history").performClick()
    composeTestRule.onNodeWithTag("session-chat-back").performClick()
    composeTestRule.onNodeWithTag("conversations-search").assertExists()
    composeTestRule.runOnIdle { assertEquals("P0 history", connection.value.conversationSearch) }
    Espresso.closeSoftKeyboard()
    composeTestRule.onNodeWithTag("conversations-back").performClick()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-new").performClick()
    composeTestRule.onNodeWithTag("assistant-input").performTextInput("P0 draft")
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled().performClick()
    composeTestRule.runOnIdle { assertEquals(listOf("P0 draft"), submitted) }
  }

  @Test
  fun floatingTabBarFillsTheSameWidthWithTwoThreeAndFourTabs() {
    val tabs = mutableStateOf(MobileTab.primaryTabs)
    composeTestRule.setContent {
      XopcTheme {
        FloatingTabBar(
          selectedTab = MobileTab.Conversations,
          onSelectTab = {},
          assistantAvatar = null,
          assistantAppearance = "loopi",
          assistantUnread = 0,
          assistantActive = false,
          workbenchAttention = 0,
          tabs = tabs.value,
          modifier = Modifier.testTag("floating-tab-host"),
        )
      }
    }
    val gutter = with(composeTestRule.density) { 12.dp.toPx() }
    for (count in listOf(4, 3, 2)) {
      val visible = MobileTab.primaryTabs.take(count)
      composeTestRule.runOnIdle { tabs.value = visible }
      val host = composeTestRule.onNodeWithTag("floating-tab-host").fetchSemanticsNode().boundsInRoot
      val bar = composeTestRule.onNodeWithTag("floating-tab-bar").fetchSemanticsNode().boundsInRoot
      val buttons = visible.map {
        composeTestRule.onNodeWithTag("floating-tab-${it.key}").fetchSemanticsNode().boundsInRoot
      }
      assertEquals(host.left + gutter, bar.left, 1f)
      assertEquals(host.right - gutter, bar.right, 1f)
      assertTrue(buttons.all { kotlin.math.abs(it.width - buttons.first().width) <= 1f })
      assertEquals(bar.left + with(composeTestRule.density) { 4.dp.toPx() }, buttons.first().left, 1f)
      assertEquals(bar.right - with(composeTestRule.density) { 4.dp.toPx() }, buttons.last().right, 1f)
    }
  }

  @Test
  fun composerContextRailStartsAtTheComposerEdgeAndScrollsOverflowWithoutABackdrop() {
    val chipCount = mutableStateOf(1)
    val canvas = Color(0xFFEEF2F6)
    val control = Color.White
    composeTestRule.setContent {
      XopcTheme {
        ChatComposerContextDock(
          showsCollar = true,
          modifier = Modifier.background(canvas),
          chips = {
            repeat(chipCount.value) { index ->
              Box(Modifier.width(88.dp).height(32.dp).background(control).testTag("context-chip-$index"))
            }
          },
          composer = {
            Box(Modifier.fillMaxWidth().padding(horizontal = ROOT_DOCK_HORIZONTAL_PADDING).height(48.dp)
              .background(control).testTag("context-test-composer"))
          },
        )
      }
    }
    val rail = composeTestRule.onNodeWithTag("chat-context-collar")
    val first = composeTestRule.onNodeWithTag("context-chip-0")
    val last = composeTestRule.onNodeWithTag("context-chip-7")
    val composer = composeTestRule.onNodeWithTag("context-test-composer")
    assertEquals(composer.fetchSemanticsNode().boundsInRoot.left, first.fetchSemanticsNode().boundsInRoot.left, 1f)
    val image = rail.captureToImage().asAndroidBitmap()
    assertEquals(canvas.toArgb(), image.getPixel(image.width - 3, image.height / 2))

    composeTestRule.runOnIdle { chipCount.value = 8 }
    last.assertIsNotDisplayed()
    repeat(3) { if (!last.isDisplayed()) rail.performTouchInput { swipeLeft() } }
    last.assertIsDisplayed()
    first.assertIsNotDisplayed()
    repeat(3) { if (!first.isDisplayed()) rail.performTouchInput { swipeRight() } }
    first.assertIsDisplayed()
    assertEquals(composer.fetchSemanticsNode().boundsInRoot.left, first.fetchSemanticsNode().boundsInRoot.left, 1f)
  }

  @Test
  fun floatingTabFeedbackFollowsTheCapsuleAndKeepsTheFullSlotClickable() {
    val selected = mutableStateOf<MobileTab>(MobileTab.Conversations)
    composeTestRule.setContent {
      XopcTheme {
        FloatingTabBar(
          selectedTab = selected.value,
          onSelectTab = { selected.value = it },
          assistantAvatar = null,
          assistantAppearance = "loopi",
          assistantUnread = 0,
          assistantActive = false,
          workbenchAttention = 0,
          tabs = MobileTab.primaryTabs,
        )
      }
    }
    val more = composeTestRule.onNodeWithTag("floating-tab-more")
    val conversations = composeTestRule.onNodeWithTag("floating-tab-conversations")
    val resting = more.captureToImage().asAndroidBitmap()
    val hoverX = resting.width / 2 - with(composeTestRule.density) { 18.dp.roundToPx() }
    val centerY = resting.height / 2
    more.performMouseInput { moveTo(Offset(2f, center.y)) }
    val hovered = more.captureToImage().asAndroidBitmap()
    assertTrue(resting.getPixel(hoverX, centerY) != hovered.getPixel(hoverX, centerY))
    assertEquals(resting.getPixel(2, centerY), hovered.getPixel(2, centerY))
    assertEquals(resting.getPixel(hoverX, 1), hovered.getPixel(hoverX, 1))
    more.assertIsNotSelected()

    conversations.performMouseInput { moveTo(center) }
    assertEquals(resting.getPixel(hoverX, centerY), more.captureToImage().asAndroidBitmap().getPixel(hoverX, centerY))
    more.performTouchInput { down(Offset(2f, center.y)) }
    val pressed = more.captureToImage().asAndroidBitmap()
    assertEquals(hovered.getPixel(hoverX, centerY), pressed.getPixel(hoverX, centerY))
    assertEquals(resting.getPixel(2, centerY), pressed.getPixel(2, centerY))
    assertEquals(resting.getPixel(hoverX, 1), pressed.getPixel(hoverX, 1))
    more.performTouchInput { cancel() }
    more.assertIsNotSelected()
    assertEquals(resting.getPixel(hoverX, centerY), more.captureToImage().asAndroidBitmap().getPixel(hoverX, centerY))

    more.performTouchInput { click(Offset(2f, center.y)) }
    more.assertIsSelected()
  }

  @Test
  fun creatingAnOrdinaryDraftUsesTheReturnedIdEvenWhenTheOldChatIsStillSelected() {
    val previous = "11111111-2222-4333-8444-555555555555"
    val draft = "22222222-3333-4444-8555-666666666666"
    val result = CompletableDeferred<String>()
    val connection = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      selectedConversationId = previous, draftText = "Old draft",
      conversations = listOf(ConversationSummary(previous, "Previous chat", "", 1, "main")),
    ))
    val nav = MobileTabNavState(MobileNavSnapshot().openOrdinaryChat(previous))
    composeTestRule.setContent {
      XopcTheme {
        MainContent(connection = connection.value, navState = nav,
          onCreateOrdinaryDraft = { result.await() },
          onSelectConversation = { id -> connection.value = connection.value.copy(
            selectedConversationId = id, draftText = "",
          ) })
      }
    }
    composeTestRule.onNodeWithTag("session-chat-back").performClick()
    composeTestRule.onNodeWithTag("conversations-new").performClick()
    composeTestRule.runOnIdle {
      assertEquals(previous, connection.value.selectedConversationId)
      result.complete(draft)
    }
    composeTestRule.onNodeWithTag("assistant-composer-shell").assertIsDisplayed()
    composeTestRule.runOnIdle {
      assertEquals(draft, (nav.topRoute as MobileRoute.SessionChat).conversationId)
      assertEquals(draft, connection.value.selectedConversationId)
      assertEquals(1, nav.activeStack.size)
    }
  }

  @Test
  fun localDraftCanOpenBeforeGatewayHasListedIt() {
    var created = 0
    var sent = 0
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, draftText = "Hello", realtimeStatus = "connected", draftModelReady = true,
          conversations = listOf(ConversationSummary(id, "", "", 0, "main", isLocalDraft = true))),
        onCreateOrdinaryDraft = { created++; id }, onSendMessage = { sent++ })
    }
    composeTestRule.onNodeWithTag("chat-floating-header").assertIsDisplayed()
    composeTestRule.onNodeWithTag("chat-header-voice-call").assertDoesNotExist()
    composeTestRule.onNodeWithTag("session-chat-switch").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-new").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-options").assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-send").assertIsEnabled().performClick()
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-new").performClick()
    composeTestRule.runOnIdle {
      assertEquals(1, sent)
      assertEquals(1, created)
    }
  }

  @Test
  fun localDraftWaitsForModelBeforeSending() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, draftText = "Hello", realtimeStatus = "connected", draftModelLoading = true,
          draftModelReady = false))
    }
    composeTestRule.onNodeWithTag("assistant-send").assertIsNotEnabled()
  }

  @Test
  fun activeRunShowsStopAndInvokesCallback() {
    var stops = 0
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, activeRunId = "run-1", realtimeStatus = "connected"),
        onStopRun = { stops++ })
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_running)).assertDoesNotExist()
    composeTestRule.onNodeWithTag("assistant-stop").assertIsEnabled().performClick()
    assert(stops == 1)
  }

  @Test
  fun transientChatLoadingUsesSkeletonWithoutHeaderStatusText() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, historyLoading = true, draftModelLoading = true,
          taskScopeLoading = true, realtimeStatus = "connecting"))
    }
    composeTestRule.onNodeWithTag("assistant-history-skeleton").assertExists()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_reconnecting))
      .assertDoesNotExist()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_model_loading))
      .assertDoesNotExist()
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_task_scope_loading))
      .assertDoesNotExist()
  }

  @Test fun contextSheetShowsScopeAndRefreshesOnOpen() {
    var refreshes = 0
    val id = "11111111-2222-3333-4444-555555555555"
    val context = ConversationContext(id, ContextWorkItem("p", "Alpha"), ContextWorkItem("t", "Review"),
      ContextEnvironment("managed_worktree", "/work/alpha", true, "main"),
      listOf(ContextSource("n", "Brief", false)), false, emptyList(), true)
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, context = context), onReloadContext = { refreshes++ })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-context").performClick()
    assert(refreshes == 1)
    composeTestRule.onNodeWithText("/work/alpha", substring = true).assertExists()
    composeTestRule.onNodeWithText("Brief").assertExists()
    composeTestRule.onNodeWithTag("context-project").assertExists()
    composeTestRule.onNodeWithTag("context-add-reference").assertExists()
    composeTestRule.onNodeWithTag("context-back").assertDoesNotExist()
    androidx.test.espresso.Espresso.closeSoftKeyboard()
    androidx.test.espresso.Espresso.pressBack()
    composeTestRule.onNodeWithTag("assistant-session-files").assertExists()
  }

  @Test fun chatOptionsFollowHarmonyInformationOrder() {
    val id = "11111111-2222-3333-4444-555555555555"
    val context = ConversationContext(id, ContextWorkItem("p", "Alpha"), null,
      ContextEnvironment("managed_worktree", "/work/alpha", true, "main"),
      emptyList(), false, emptyList(), false)
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, context = context))
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    val tags = listOf("assistant-context", "assistant-agent", "assistant-model", "assistant-thinking", "assistant-new",
      "assistant-session-files")
    val tops = tags.map { composeTestRule.onNodeWithTag(it).fetchSemanticsNode().boundsInRoot.top }
    assertTrue(tops.zipWithNext().all { (a, b) -> a < b })
    composeTestRule.onNodeWithText("Alpha · Worktree").assertExists()
  }

  @Test fun environmentChoicesShowAvailabilityAndReason() {
    val id = "11111111-2222-3333-4444-555555555555"
    val context = ConversationContext(id, ContextWorkItem("p", "Alpha"), null,
      ContextEnvironment("local_checkout", "/work/alpha", true, "main"),
      emptyList(), false, emptyList(), false)
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, context = context,
          contextPanel = ContextPanelUiState(mode = "environment", environment =
            ai.xopc.mobile.gateway.ContextEnvironmentOptions(true, "Worktree unavailable"))))
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-context").performClick()
    composeTestRule.onNodeWithTag("context-environment").performClick()
    composeTestRule.onNodeWithTag("context-local").assertIsEnabled()
    composeTestRule.onNodeWithTag("context-worktree").assertIsNotEnabled()
    composeTestRule.onNodeWithText("Worktree unavailable").assertExists()
  }

  @Test fun sessionFilesOpenReadOnlyPreviewWithoutAttachingToDraft() {
    val id = "11111111-2222-3333-4444-555555555555"
    val file = ai.xopc.mobile.gateway.ManagedFile("file-1", "space-1", "readme.txt",
      "readme.txt", "file", "text/plain", 5)
    var loadedMode = ""
    var attached = false
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id,
          contextPanel = ContextPanelUiState(mode = "files", files = listOf(file))),
        onLoadContextPanel = { mode, _, _ -> loadedMode = mode },
        onNoteFileContent = { "Hello".toByteArray() },
        onAddContextFile = { attached = true })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-session-files").performClick()
    composeTestRule.runOnIdle { assertEquals("files", loadedMode) }
    composeTestRule.onNodeWithTag("session-file-file-1").performClick()
    composeTestRule.waitUntil(5_000) {
      composeTestRule.onAllNodesWithText("Hello", substring = true).fetchSemanticsNodes().isNotEmpty()
    }
    composeTestRule.runOnIdle { assertTrue(!attached) }
  }

  @Test fun contextSheetOpensProjectChoicesAndCreatesScopedConversation() {
    val id = "11111111-2222-3333-4444-555555555555"
    val context = ConversationContext(id, ContextWorkItem("old", "Old project"), null,
      null, emptyList(), false, emptyList(), false)
    var requestedMode = ""
    var selectedProject: String? = null
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, context = context,
          contextPanel = ContextPanelUiState(mode = "project", projects = listOf(
            ProgressProject("new", "New project", "A description", "active", "")))),
        onLoadContextPanel = { mode, _, _ -> requestedMode = mode },
        onCreateContextConversation = { project, _ -> selectedProject = project })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-context").performClick()
    composeTestRule.onNodeWithTag("context-project").performClick()
    assert(requestedMode == "project")
    composeTestRule.onNodeWithTag("context-project-new").performClick()
    assert(selectedProject == "new")
  }

  @Test fun contextSheetBrowsesAndSetsWorkingDirectory() {
    val id = "11111111-2222-3333-4444-555555555555"
    var browsedPath = ""
    var saved = 0
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id,
          context = ConversationContext(id, null, null, null, emptyList(), false, emptyList(), false),
          contextPanel = ContextPanelUiState(mode = "directory", directories = ContextDirectoryPage(
            "/workspace", "/", listOf(ContextDirectory("project", "/workspace/project", true))))),
        onLoadContextPanel = { _, path, _ -> browsedPath = path },
        onSetContextDirectory = { saved++ })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-context").performClick()
    composeTestRule.onNodeWithTag("context-directory").performClick()
    composeTestRule.onNodeWithTag("context-directory-project").performClick()
    assert(browsedPath == "/workspace/project")
    composeTestRule.onNodeWithTag("context-use-directory").performClick()
    assert(saved == 1)
  }

  @Test fun contextSheetAddsNoteReferenceToCurrentDraft() {
    val id = "11111111-2222-3333-4444-555555555555"
    var added = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id,
          context = ConversationContext(id, null, null, null, emptyList(), false, emptyList(), false),
          referencePicker = ReferencePickerUiState(kind = "note", items = listOf(
            ReferencePickerItem("note", "note-1", "Meeting notes", "Recent decisions", "42")))),
        onAddDraftRef = { added = it.id; true })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-context").performClick()
    composeTestRule.onNodeWithTag("context-add-reference").performClick()
    composeTestRule.onNodeWithTag("context-reference-note-note-1").performClick()
    assert(added == "note-1")
  }

  @Test
  fun stoppingRunDisablesRepeatedStop() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, activeRunId = "run-1", stoppingRun = true))
    }
    composeTestRule.onNodeWithText(composeTestRule.activity.getString(R.string.assistant_stopping)).assertExists()
    composeTestRule.onNodeWithTag("assistant-stop").assertIsNotEnabled()
  }

  @Test
  fun activeRunRendersLiveOutputWithoutChangingSavedMessages() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, activeRunId = "run-1", liveMessages = listOf(ConversationMessage("live:run-1", "assistant", "Partial answer", "run-1"))))
    }
    composeTestRule.onNodeWithText("Partial answer").assertExists()
    composeTestRule.onNodeWithTag("assistant-live-output").assertExists()
  }

  @Test
  fun restoredPendingInputBlocksNewSendAndOffersExplicitRetry() {
    var retries = 0
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, draftText = "New draft", pendingInput = PendingInput(id, "Unconfirmed input"),
          realtimeStatus = "connected"), onRetryPendingInput = { retries++ })
    }
    composeTestRule.onNodeWithText("Unconfirmed input").assertExists()
    composeTestRule.onNodeWithTag("assistant-send").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("assistant-retry").assertIsEnabled().performClick()
    assert(retries == 1)
  }

  @Test
  fun modelPickerShowsSelectedModelAndRoutesChoice() {
    var selected = ""
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, selectedModelId = "test/one",
          models = listOf(ConversationModel("test/one", "One", "off"), ConversationModel("test/two", "Two", "low"))),
        onSelectModel = { selected = it })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-model").performClick()
    composeTestRule.onNodeWithTag("model-test/two").performClick()
    assert(selected == "test/two")
  }

  @Test
  fun modelPickerBlocksChangesDuringRun() {
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, selectedModelId = "test/one", activeRunId = "run-1",
          models = listOf(ConversationModel("test/two", "Two", "low"))))
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-model").performClick()
    composeTestRule.onNodeWithTag("model-test/two").assertIsNotEnabled()
  }

  @Test
  fun agentSwitchConfirmsDiscardBeforeCreatingNewConversation() {
    var chosen = ""
    var discarded = false
    val id = "11111111-2222-3333-4444-555555555555"
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {},
        connection = ConnectionUiState(profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
          selectedConversationId = id, selectedAgentId = "main", draftText = "Unsent draft",
          agents = listOf(ConversationAgent("main", "Main", ""), ConversationAgent("research", "Research", ""))),
        onSwitchAgent = { agent, discard -> chosen = agent; discarded = discard })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-agent").performClick()
    composeTestRule.onNodeWithTag("agent-research").performClick()
    assert(chosen.isEmpty())
    composeTestRule.onNodeWithTag("agent-discard-confirm").performClick()
    assert(chosen == "research")
    assert(discarded)
  }

  @Test fun modelChoiceStaysOpenOnFailureAndClosesOnlyAfterSaved() {
    val state = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      selectedConversationId = "11111111-2222-3333-4444-555555555555", selectedModelId = "test/one",
      models = listOf(ConversationModel("test/one", "One", "off"), ConversationModel("test/two", "Two", "low"))))
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onSelectModel = { state.value = state.value.copy(modelSaving = true, modelError = false) })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-model").performClick()
    composeTestRule.onNodeWithTag("model-test/two").performClick()
    composeTestRule.onNodeWithTag("model-test/two").assertIsNotEnabled()
    composeTestRule.runOnIdle { state.value = state.value.copy(modelSaving = false, modelError = true) }
    composeTestRule.onNodeWithTag("model-test/two").assertIsEnabled()
    composeTestRule.onNodeWithTag("chat-options-panel").assertIsDisplayed()
    composeTestRule.onNodeWithTag("model-test/two").performClick()
    composeTestRule.runOnIdle {
      state.value = state.value.copy(modelSaving = false, selectedModelId = "test/two")
    }
    composeTestRule.onNodeWithTag("chat-options-panel").assertDoesNotExist()
  }

  @Test fun thinkingChoiceUsesSameSheetAndClosesAfterSaved() {
    val state = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      selectedConversationId = "11111111-2222-3333-4444-555555555555", selectedModelId = "test/one",
      thinkingLevel = "low", models = listOf(ConversationModel("test/one", "One", "low", "levels", listOf("low", "high")))))
    var chosen = ""
    composeTestRule.setContent {
      MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
        onSelectThinking = { chosen = it; state.value = state.value.copy(modelSaving = true) })
    }
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("assistant-thinking").performClick()
    composeTestRule.onNodeWithTag("thinking-high").performClick()
    composeTestRule.runOnIdle { assertEquals("high", chosen) }
    composeTestRule.onNodeWithTag("chat-options-panel").assertIsDisplayed()
    composeTestRule.runOnIdle { state.value = state.value.copy(modelSaving = false, thinkingLevel = "high") }
    composeTestRule.onNodeWithTag("chat-options-panel").assertDoesNotExist()
    composeTestRule.onNodeWithTag("chat-header-identity").performClick()
    composeTestRule.onNodeWithTag("chat-options-close").performClick()
    composeTestRule.onNodeWithTag("chat-options-panel").assertDoesNotExist()
  }


  @Test fun sidebarShowsTheRealAssistantNameAndKeepsTheProfileInTheFooter() {
    val assistantId = "11111111-2222-3333-4444-555555555555"
    val agent = ai.xopc.mobile.gateway.AssistantRecord("assistant", assistantId, "ready", "Ada", "loopi", null)
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    var opens = 0
    composeTestRule.setContent {
      XopcTheme(darkTheme = true) {
        MainScreen(connection = ConnectionUiState(profile = profile, selectedConversationId = assistantId,
          me = MeUiState(gatewayId = "gateway", agent = agent),
          conversations = listOf(ConversationSummary("ordinary", "Project discussion", "", 1, "main"))),
          onOpenAssistant = { opens++ })
      }
    }
    composeTestRule.onNodeWithTag("chat-assistant-name").assertTextEquals("Ada")
    saveAcceptanceScreenshot("android-assistant-chat.png")
    composeTestRule.onNodeWithTag("chat-header-sidebar").performClick()
    composeTestRule.onNodeWithTag("chat-sidebar-assistant").assertTextContains("Ada")
    val newChat = composeTestRule.onNodeWithTag("chat-sidebar-new").fetchSemanticsNode().boundsInRoot
    val profileBounds = composeTestRule.onNodeWithTag("chat-sidebar-profile").fetchSemanticsNode().boundsInRoot
    assertTrue(kotlin.math.abs(newChat.center.y - profileBounds.center.y) < 2f)
    saveAcceptanceScreenshot("android-chat-sidebar.png")
    composeTestRule.onNodeWithTag("chat-sidebar-assistant").performClick()
    composeTestRule.runOnIdle { assertEquals(1, opens) }
  }
}
