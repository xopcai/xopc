package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationSummary
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class AutomationScreensTest {
  @get:Rule val composeTestRule = createAndroidComposeRule<ComponentActivity>()

  private val enabled = AutomationSummary(
    id = "auto-1",
    name = "Morning brief",
    description = "Daily summary",
    enabled = true,
    triggerKind = "schedule",
    schedule = "0 9 * * *",
    instruction = "Summarize my day",
    projectId = null,
    nextRunAtMs = 1000L,
    lastRunAtMs = null,
    lastRunStatus = null,
    lastError = null,
    updatedAtMs = 123L,
  )
  private val paused = AutomationSummary(
    id = "auto-2",
    name = "Weekly review",
    description = "",
    enabled = false,
    triggerKind = "manual",
    schedule = "",
    instruction = "<page_automation_context>internal</page_automation_context> Review the week",
    projectId = null,
    nextRunAtMs = null,
    lastRunAtMs = null,
    lastRunStatus = null,
    lastError = null,
    updatedAtMs = 124L,
  )
  private val run = AutomationRunSummary(
    id = "run-1",
    automationId = "auto-1",
    automationName = "Morning brief",
    status = "succeeded",
    summary = "Done",
    error = null,
    conversationId = "chat-1",
    createdAtMs = 1000L,
    startedAtMs = 1100L,
    durationMs = 41_000L,
  )

  @Test fun automationListFiltersSearchesPreviewAndOpensTaskConversation() {
    var opened = ""
    var toggled = ""
    var created = 0
    var filter by mutableStateOf("all")
    var searchOpen by mutableStateOf(false)
    composeTestRule.setContent {
      Column {
        AutomationHeaderFilterButton(
          items = listOf(enabled, paused),
          filter = filter,
          onFilter = { filter = it },
        )
        AutomationListContent(
          state = AutomationUiState(items = listOf(enabled, paused)),
          gatewayId = "gateway-1",
          onRefresh = {},
          onOpen = { opened = it },
          searchOpen = searchOpen,
          filter = filter,
          onFilter = { filter = it },
          onToggle = { id, action -> toggled = "$id:$action" },
          onSearchOpenChange = { searchOpen = it },
          onSchedule = { if (it.isEmpty()) created++ },
        )
      }
    }
    composeTestRule.onNodeWithTag("automation-create").performClick()
    assertEquals(1, created)
    composeTestRule.onNodeWithTag("automation-filter-button").performClick()
    composeTestRule.onNodeWithTag("automation-filter-all").assertIsSelected()
    composeTestRule.onNodeWithTag("automation-filter-paused").performClick()
    composeTestRule.onNodeWithTag("automation-auto-1").assertDoesNotExist()
    composeTestRule.onNodeWithText("page_automation_context", substring = true).assertDoesNotExist()
    composeTestRule.onNodeWithTag("automation-auto-2").performClick()
    assertEquals("auto-2", opened)
    composeTestRule.onNodeWithTag("automation-filter-button").performClick()
    composeTestRule.onNodeWithTag("automation-filter-all").performClick()
    composeTestRule.onNodeWithTag("automation-card-menu-auto-1").performClick()
    composeTestRule.onNodeWithTag("automation-card-toggle").performClick()
    assertEquals("auto-1:pause", toggled)
    composeTestRule.onNodeWithTag("automation-open-search").performClick()
    composeTestRule.onNodeWithTag("automation-search").performTextInput("Daily summary")
    composeTestRule.onNodeWithText("0 9 * * *", substring = true).assertDoesNotExist()
    composeTestRule.onNodeWithTag("automation-auto-1").assertExists()
    composeTestRule.onNodeWithTag("automation-auto-2").assertDoesNotExist()
  }

  @Test fun emptyListShowsInlineStarterCardsAndBottomActionSearchDock() {
    var draft = ""
    var searchOpen by mutableStateOf(false)
    composeTestRule.setContent {
      AutomationListContent(
        state = AutomationUiState(listLoaded = true),
        gatewayId = "gateway-1",
        onRefresh = {},
        onOpen = {},
        searchOpen = searchOpen,
        onSearchOpenChange = { searchOpen = it },
        onSchedule = { draft = it },
      )
    }
    composeTestRule.onNodeWithTag("automation-empty-state").assertExists()
    composeTestRule.onNodeWithTag("automation-create").assertExists()
    composeTestRule.onNodeWithTag("automation-idea-morning").performClick()
    assertEquals(composeTestRule.activity.getString(ai.xopc.mobile.R.string.automation_idea_morning_prompt), draft)
    composeTestRule.onNodeWithTag("automation-open-search").performClick()
    composeTestRule.onNodeWithTag("automation-search").performTextInput("Unmatched")
    composeTestRule.onNodeWithTag("automation-empty-state").assertDoesNotExist()
    searchOpen = false
    composeTestRule.onNodeWithTag("automation-active-search-chip").assertExists()
    composeTestRule.onNodeWithTag("automation-active-search-clear").performClick()
    composeTestRule.onNodeWithTag("automation-empty-state").assertExists()
  }

  @Test fun timelineRunEntryRendersMarkdownAndHandlesActiveAndFailedActions() {
    var openedSheet = 0
    var openedDiagnostics = 0
    var repaired = 0
    var cancelled = 0
    var rerunCount = 0
    composeTestRule.setContent {
      Column {
        AutomationRunTimelineEntry(
          run = run.copy(summary = "## Result\n\n**Done**"),
          automationName = "Morning brief",
          readOnly = false,
          actionBusy = false,
          onOpenSheet = { openedSheet++ },
          onOpenDiagnostics = { openedDiagnostics++ },
          onCopyText = {},
          onRepairWithAda = { repaired++ },
          onCancelRun = { cancelled++ },
          onRerun = { rerunCount++ },
        )
        AutomationRunTimelineEntry(
          run = run.copy(id = "run-active", status = "running"),
          automationName = "Morning brief",
          readOnly = false,
          actionBusy = false,
          onOpenSheet = {},
          onOpenDiagnostics = {},
          onCopyText = {},
          onRepairWithAda = null,
          onCancelRun = { cancelled++ },
          onRerun = {},
        )
        AutomationRunTimelineEntry(
          run = run.copy(id = "run-failed", status = "failed", error = "Token expired"),
          automationName = "Morning brief",
          readOnly = false,
          actionBusy = false,
          onOpenSheet = {},
          onOpenDiagnostics = { openedDiagnostics++ },
          onCopyText = {},
          onRepairWithAda = { repaired++ },
          onCancelRun = {},
          onRerun = { rerunCount++ },
        )
      }
    }
    composeTestRule.onNodeWithTag("automation-run-summary-run-1").assertExists()
    composeTestRule.onNodeWithTag("markdown-heading").assertTextEquals("Result")
    composeTestRule.onNodeWithTag("automation-run-header-run-1").performClick()
    assertEquals(1, openedSheet)
    composeTestRule.onNodeWithTag("automation-cancel-run-run-active").performClick()
    assertEquals(0, cancelled)
    composeTestRule.onNodeWithTag("automation-cancel-confirm").performClick()
    assertEquals(1, cancelled)
    composeTestRule.onNodeWithTag("automation-run-repair-run-failed").performClick()
    assertEquals(1, repaired)
    composeTestRule.onNodeWithTag("automation-rerun-run-failed").performClick()
    assertEquals(1, rerunCount)
    composeTestRule.onNodeWithTag("automation-run-diagnostics-run-failed").performClick()
    assertEquals(1, openedDiagnostics)
  }

  @Test fun controlSheetSupportsRunToggleEditDiagnosticsAndDelete() {
    val managed = enabled.copy(canEditSchedule = true, canEditDetails = false, canDelete = true)
    val state = mutableStateOf(
      AutomationUiState(
        selectedId = managed.id,
        detail = managed,
        runs = listOf(run),
        runEventsByRunId = mapOf("run-1" to listOf(AutomationRunEvent("ev-1", "Queued", 1000L))),
        editError = true,
      ),
    )
    val actions = mutableListOf<String>()
    var savedCron = ""
    var deletions = 0
    composeTestRule.setContent {
      AutomationControlSheet(
        item = managed,
        state = state.value,
        agents = emptyList(),
        initialFocusedRunId = "run-1",
        onDismiss = {},
        onAction = { actions += it },
        onUpdate = { _, _, cron, _ -> savedCron = cron },
        onDelete = { deletions++ },
        onLoadRunEvents = {},
        onRunAction = { _, _ -> },
      )
    }
    composeTestRule.onNodeWithTag("automation-run-now").performClick()
    assertEquals(emptyList<String>(), actions)
    composeTestRule.onNodeWithTag("automation-run-confirm").performClick()
    assertEquals(listOf("run"), actions)
    composeTestRule.onNodeWithTag("automation-toggle").performClick()
    assertEquals(listOf("run", "pause"), actions)
    composeTestRule.onNodeWithTag("automation-edit").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("automation-edit-error").assertExists()
    composeTestRule.onNodeWithTag("automation-edit-save").assertIsNotEnabled()
    composeTestRule.onNodeWithTag("automation-edit-cron").assertDoesNotExist()
    composeTestRule.onNodeWithTag("automation-edit-advanced").performScrollTo().performClick()
    composeTestRule.onNodeWithTag("automation-edit-cron").performScrollTo().performTextInput(" 1")
    composeTestRule.onNodeWithTag("automation-edit-save").performScrollTo().performClick()
    assertEquals("0 9 * * * 1", savedCron)
    composeTestRule.onNodeWithText("Queued").assertExists()
    composeTestRule.onNodeWithTag("automation-delete").performScrollTo().performClick()
    assertEquals(0, deletions)
    composeTestRule.onNodeWithTag("automation-delete-confirm").performClick()
    assertEquals(1, deletions)
  }
}
