package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.theme.XopcTheme
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class TaskChatHeaderTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test fun taskConversationKeepsSearchAndSettingsAccessible() {
    val task = ProgressTask("header-task", "Header task", "", "queued", 0, null, null, version = 1, allowedCommands = listOf("complete", "cancel"))
    val conversationId = "11111111-2222-4333-8444-555555555555"
    val state = mutableStateOf(ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      progress = ProgressUiState(gatewayId = "gateway", tasks = listOf(task), taskTotal = 1)))
    var openedTask = ""
    compose.setContent {
      XopcTheme {
        MainScreen(connection = state.value,
          onOpenProgressTask = { id -> state.value = state.value.copy(progress = state.value.progress.copy(
            detailTaskId = id, detailTask = task)) },
          onResolveTaskConversation = { id ->
            openedTask = id
            conversationId
          },
          onRestoreTaskConversation = { taskId, id ->
            state.value = state.value.copy(selectedConversationId = id, taskConversationTaskId = taskId)
          })
      }
    }
    compose.onNodeWithTag("floating-tab-more").performClick()
    compose.onNodeWithTag("more-tasks").performClick()
    compose.onNodeWithTag("progress-task-header-task").performScrollTo().performClick()
    compose.runOnIdle { assertEquals(task.id, openedTask) }
    compose.onNodeWithTag("task-chat-header").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-action-tray").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-tray-action").assertIsDisplayed()
    compose.onNodeWithTag("assistant-composer-shell").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-overview").assertDoesNotExist()
    compose.onNodeWithTag("task-chat-info").performClick()
    compose.onNodeWithTag("task-chat-overview").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-edit").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-cancel").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-status").assertDoesNotExist()
    compose.onNodeWithTag("task-chat-edit").performClick()
    compose.onNodeWithTag("progress-task-editor").assertIsDisplayed()
    androidx.test.espresso.Espresso.pressBack()
    compose.onNodeWithTag("task-chat-overview").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-details-close").performClick()
    compose.onNodeWithTag("task-chat-overview").assertDoesNotExist()
    compose.onNodeWithTag("assistant-composer-shell").assertIsDisplayed()
    compose.onNodeWithTag("task-chat-menu").performClick()
    compose.onNodeWithText(compose.activity.getString(R.string.progress_edit_task)).assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.progress_adjust_status)).assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.progress_cancel_task)).assertIsDisplayed()
    compose.onNodeWithText(compose.activity.getString(R.string.assistant_options)).performClick()
    compose.onNodeWithTag("chat-options-panel").assertIsDisplayed()
    compose.onNodeWithTag("chat-options-close").performClick()
    compose.onNodeWithTag("task-chat-menu").performClick()
    compose.onNodeWithText(compose.activity.getString(R.string.chat_assistant_search)).performClick()
  }
}
