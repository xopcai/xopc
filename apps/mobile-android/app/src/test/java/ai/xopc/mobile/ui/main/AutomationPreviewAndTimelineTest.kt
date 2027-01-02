package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AutomationRepository
import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.ConversationMessage
import androidx.compose.ui.unit.dp
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationPreviewAndTimelineTest {
  private fun sampleAutomation(
    id: String = "auto-1",
    enabled: Boolean = true,
    triggerKind: String = "schedule",
    schedule: String = "0 9 * * *",
    intervalMs: Long? = null,
    onceAtMs: Long? = null,
    lastRunStatus: String? = null,
  ) = AutomationSummary(
    id = id,
    name = "Morning brief",
    description = "",
    enabled = enabled,
    triggerKind = triggerKind,
    schedule = schedule,
    instruction = "Summarize my day",
    projectId = null,
    nextRunAtMs = null,
    lastRunAtMs = null,
    lastRunStatus = lastRunStatus,
    lastError = null,
    updatedAtMs = 123L,
    intervalMs = intervalMs,
    onceAtMs = onceAtMs,
  )

  @Test
  fun sanitizePreviewPrefersCleanedDescriptionAndStripsXmlAndMarkdown() {
    assertEquals(
      "Daily summary for AI news",
      sanitizeAutomationPreview("  Daily summary for AI news  ", "Fallback instruction"),
    )

    val withPairedXml = """
      <page_automation_context>
      {"pageId":"page-1","controller":"auto-update"}
      </page_automation_context>
      ## Morning Briefing
      - **Collect** top updates from `AI Agent` feeds
      ```json
      {"limit": 10}
      ```
    """.trimIndent()
    val cleaned = sanitizeAutomationPreview("", withPairedXml)
    assertFalse("Raw XML context tag must never leak", cleaned.contains("page_automation_context"))
    assertFalse("Raw JSON inside context block must be stripped", cleaned.contains("page-1"))
    assertFalse("Markdown fences must be stripped", cleaned.contains("```"))
    assertFalse("Heading markers must be stripped", cleaned.contains("##"))
    assertTrue("Cleaned human text must remain", cleaned.contains("Morning Briefing Collect top updates from AI Agent feeds"))

    val withUnclosedLeadingTag = "<page_automation_context>  Refresh dashboard metrics every hour"
    assertEquals(
      "Refresh dashboard metrics every hour",
      sanitizeAutomationPreview("", withUnclosedLeadingTag),
    )

    // Falls back to instruction if description contains only internal context XML.
    assertEquals(
      "Summarize project blockers",
      sanitizeAutomationPreview(
        "<automation_context>internal metadata</automation_context>",
        "Summarize project blockers",
      ),
    )
  }

  @Test
  fun frequencyCategoryClassifiesAllScheduleShapes() {
    assertEquals(R.string.automation_freq_daily, automationFrequencyCategoryRes(sampleAutomation(schedule = "30 8 * * *")))
    assertEquals(R.string.automation_freq_weekdays, automationFrequencyCategoryRes(sampleAutomation(schedule = "0 9 * * 1-5")))
    assertEquals(R.string.automation_freq_weekly, automationFrequencyCategoryRes(sampleAutomation(schedule = "0 9 * * 1")))
    assertEquals(R.string.automation_freq_monthly, automationFrequencyCategoryRes(sampleAutomation(schedule = "0 10 15 * *")))
    assertEquals(R.string.automation_freq_once, automationFrequencyCategoryRes(sampleAutomation(onceAtMs = 1_700_000_000_000L)))
    assertEquals(R.string.automation_freq_custom, automationFrequencyCategoryRes(sampleAutomation(intervalMs = 3_600_000L)))
    assertEquals(R.string.automation_freq_custom, automationFrequencyCategoryRes(sampleAutomation(schedule = "*/15 * * * *")))
    assertEquals(R.string.automation_freq_custom, automationFrequencyCategoryRes(sampleAutomation(triggerKind = "manual", schedule = "")))
  }

  @Test
  fun filterMatchesActiveAttentionAndPausedConsistently() {
    val active = sampleAutomation(id = "a", enabled = true, lastRunStatus = "succeeded")
    val attention = sampleAutomation(id = "b", enabled = true, lastRunStatus = "failed")
    val paused = sampleAutomation(id = "c", enabled = false, lastRunStatus = "succeeded")

    assertTrue(automationMatchesFilter(active, "enabled"))
    assertFalse(automationMatchesFilter(attention, "enabled"))
    assertTrue(automationMatchesFilter(attention, "attention"))
    assertFalse(automationMatchesFilter(active, "attention"))
    assertTrue(automationMatchesFilter(paused, "paused"))
    assertTrue(automationMatchesFilter(paused, "all"))

    val completedOnce = sampleAutomation(
      id = "d",
      enabled = false,
      onceAtMs = 1_700_000_000_000L,
      lastRunStatus = "succeeded",
    ).copy(lastRunAtMs = 1_700_000_005_000L)
    val pausedOnce = sampleAutomation(
      id = "e",
      enabled = false,
      onceAtMs = 1_700_000_000_000L,
      lastRunStatus = null,
    )
    assertTrue(isCompletedOneTimeAutomation(completedOnce))
    assertFalse(isCompletedOneTimeAutomation(pausedOnce))
    assertFalse(automationMatchesFilter(completedOnce, "paused"))
    assertTrue(automationMatchesFilter(completedOnce, "all"))
    assertTrue(automationMatchesFilter(pausedOnce, "paused"))

    // Active run takes precedence over a prior failure on the status badge.
    val rerunningAfterFailure = active.copy(lastRunStatus = "failed", runningRunId = "run-live")
    assertEquals(R.string.automation_status_running, automationStatusRes(rerunningAfterFailure))
    assertEquals(R.string.automation_attention, automationStatusRes(attention))
    assertEquals(R.string.automation_status_active, automationStatusRes(active))
    assertEquals(R.string.automation_status_completed, automationStatusRes(completedOnce))
    assertEquals(R.string.automation_paused, automationStatusRes(paused))

    // Offset ISO-8601 timestamps (+08:00) parse into onceAtMs for completed one-time detection.
    val offsetRaw = """{"automations":[{"id":"once-offset","name":"Release","enabled":false,
      "trigger":{"kind":"schedule","schedule":{"kind":"once","at":"2026-12-23T02:38:00+08:00"}},
      "action":{"kind":"agent","instruction":"Ship"},
      "state":{"lastRunStatus":"succeeded","lastRunAtMs":1797964740000},"updatedAtMs":127}]}"""
    val parsedOffset = AutomationRepository.parseList(offsetRaw).single()
    assertTrue(isCompletedOneTimeAutomation(parsedOffset))
    assertEquals(R.string.automation_status_completed, automationStatusRes(parsedOffset))
  }

  @Test
  fun visibleUserAutomationsExcludesSystemManagedTasks() {
    val raw = """{"automations":[
      {"id":"auto-1","name":"Morning brief","enabled":true,
        "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * *"}},
        "action":{"kind":"agent","instruction":"Summarize my day"},"state":{},"updatedAtMs":123},
      {"id":"obs-1","name":"Watch fare","enabled":true,
        "trigger":{"kind":"schedule","schedule":{"kind":"interval","everyMs":3600000}},
        "action":{"kind":"agent","instruction":"Check fare"},
        "management":{"owner":"observation","editable":["enabled"],"runnable":true,"deletable":true},"state":{},"updatedAtMs":124},
      {"id":"system-proactivity","name":"Personal AI attention checks","enabled":true,
        "trigger":{"kind":"schedule","schedule":{"kind":"interval","everyMs":60000}},
        "action":{"kind":"system","capability":"proactivity.tick"},
        "management":{"owner":"proactivity","editable":["enabled","trigger"],"runnable":true,"deletable":false},"state":{},"updatedAtMs":125},
      {"id":"system-proactive-pulse","name":"Proactive pulse digest flush","enabled":true,
        "trigger":{"kind":"schedule","schedule":{"kind":"interval","everyMs":14400000}},
        "action":{"kind":"system","capability":"proactive.pulse.flush"},
        "management":{"owner":"proactivity","editable":["enabled","trigger"],"runnable":true,"deletable":false},"state":{},"updatedAtMs":126}
    ]}"""
    val parsed = AutomationRepository.parseList(raw)
    assertEquals(listOf("auto-1", "obs-1"), visibleUserAutomations(parsed).map { it.id })
  }

  @Test
  fun interleavesRunsAndChatMessagesChronologically() {
    val run1 = AutomationRunSummary("r1", "auto-1", "Task", "succeeded", "First", null, null, 1000L, 1000L, 5000L)
    val run2 = AutomationRunSummary("r2", "auto-1", "Task", "failed", null, "Boom", null, 3000L, 3000L, 2000L)
    val msg1 = ConversationMessage(id = "m1", role = "user", text = "Change to 8am", timestampMs = 2000L)
    val msg2 = ConversationMessage(id = "m2", role = "assistant", text = "Updated!", timestampMs = 4000L)

    val timeline = interleaveAutomationTimeline(listOf(run2, run1), listOf(msg1, msg2))
    assertEquals(
      listOf("automation-run-r1", "m1", "automation-run-r2", "m2"),
      timeline.map { it.key },
    )
  }

  @Test
  fun interleaveHandlesEqualTimestampsNewestFirstRunsAndNullTimestampsDeterministically() {
    // Backend returns runs newest-first: r2 (newer) before r1 (older), sharing the same startedAtMs.
    val r2 = AutomationRunSummary("r2", "auto-1", "Task", "succeeded", "Second", null, null, 1000L, 1000L, 1000L)
    val r1 = AutomationRunSummary("r1", "auto-1", "Task", "succeeded", "First", null, null, 1000L, 1000L, 1000L)
    val m1 = ConversationMessage(id = "m1", role = "user", text = "Before", timestampMs = 1000L)
    val mMidNoTs = ConversationMessage(id = "m2", role = "assistant", text = "Mid no ts", timestampMs = null)
    val m3 = ConversationMessage(id = "m3", role = "user", text = "Later", timestampMs = 5000L)
    val mLive = ConversationMessage(id = "m4", role = "assistant", text = "Streaming...", timestampMs = null)

    val timeline = interleaveAutomationTimeline(listOf(r2, r1), listOf(m1, mMidNoTs, m3, mLive))
    assertEquals(
      listOf("automation-run-r1", "automation-run-r2", "m1", "m2", "m3", "m4"),
      timeline.map { it.key },
    )
    assertEquals(listOf("r1", "r2"), sortAutomationRunsChronologically(listOf(r2, r1)).map { it.id })
  }

  @Test
  fun runStatusHelpersHandleAllActiveAndRetryableStates() {
    assertTrue(isAutomationRunActive("queued"))
    assertTrue(isAutomationRunActive("running"))
    assertTrue(isAutomationRunActive("cancelling"))
    assertFalse(isAutomationRunActive("succeeded"))

    assertTrue(isAutomationRunRetryable("failed"))
    assertTrue(isAutomationRunRetryable("timeout"))
    assertTrue(isAutomationRunRetryable("timed_out"))
    assertTrue(isAutomationRunRetryable("cancelled"))
    assertFalse(isAutomationRunRetryable("succeeded"))
  }

  @Test
  fun openConfigurationBodyEmitsOnlyValidNonBlankKeys() {
    val empty = AutomationRepository.buildOpenConfigurationBody(projectId = null, automationId = "  ", runId = "")
    assertEquals(0, empty.length())

    val scoped = AutomationRepository.buildOpenConfigurationBody(
      projectId = " proj-1 ",
      automationId = "auto-1",
      runId = "run-9",
    )
    assertEquals(3, scoped.length())
    assertEquals("proj-1", scoped.getString("projectId"))
    assertEquals("auto-1", scoped.getString("automationId"))
    assertEquals("run-9", scoped.getString("runId"))

    val onlyRun = AutomationRepository.buildOpenConfigurationBody(runId = "run-7")
    assertEquals(1, onlyRun.length())
    assertEquals("run-7", onlyRun.getString("runId"))
    assertFalse(onlyRun.has("automationId"))
    assertFalse(onlyRun.has("projectId"))

    assertThrows(IllegalArgumentException::class.java) {
      AutomationRepository.buildOpenConfigurationBody(automationId = "bad id/with spaces")
    }
  }

  @Test
  fun updateBodyPreservesTzAgentModelAndDelivery() {
    val raw = """{"automations":[{"id":"auto-1","name":"Morning brief","enabled":true,
      "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * *","tz":"Asia/Shanghai"}},
      "action":{"kind":"agent","agentId":"analyst","model":"anthropic/claude-sonnet-4","instruction":"Old"},
      "delivery":{"notificationPolicy":"all","destinations":[{"kind":"push"}]},
      "state":{"nextRunAtMs":1000},"updatedAtMs":123}]}"""
    val item = AutomationRepository.parseList(raw).single()
    assertFalse(item.isSystemManaged)
    assertTrue(item.canEditDetails)
    assertTrue(item.canEditSchedule)

    val patch = AutomationRepository.buildUpdateBody(item, "Morning brief v2", "New instruction", "30 8 * * 1-5")
    assertEquals(123L, patch.getLong("expectedRevision"))
    assertEquals("Morning brief v2", patch.getString("name"))
    assertEquals("30 8 * * 1-5", patch.getJSONObject("trigger").getJSONObject("schedule").getString("expr"))
    assertEquals("Asia/Shanghai", patch.getJSONObject("trigger").getJSONObject("schedule").getString("tz"))
    assertEquals("analyst", patch.getJSONObject("action").getString("agentId"))
    assertEquals("anthropic/claude-sonnet-4", patch.getJSONObject("action").getString("model"))
    assertEquals("New instruction", patch.getJSONObject("action").getString("instruction"))
    assertFalse(patch.has("delivery"))

    // Managed schedule-only automation omits name/action and preserves tz.
    val managedScheduleOnly = item.copy(canEditDetails = false, canEditSchedule = true)
    val schedulePatch = AutomationRepository.buildUpdateBody(managedScheduleOnly, item.name, item.instruction, "15 7 * * *")
    assertFalse(schedulePatch.has("name"))
    assertFalse(schedulePatch.has("action"))
    assertEquals("15 7 * * *", schedulePatch.getJSONObject("trigger").getJSONObject("schedule").getString("expr"))
    assertEquals("Asia/Shanghai", schedulePatch.getJSONObject("trigger").getJSONObject("schedule").getString("tz"))
    assertThrows(IllegalArgumentException::class.java) {
      AutomationRepository.buildUpdateBody(managedScheduleOnly, "Renamed", item.instruction, "15 7 * * *")
    }
  }

  @Test
  fun formatsShortRunDuration() {
    assertNull(formatRunDurationShort(null))
    assertEquals("1s", formatRunDurationShort(400L))
    assertEquals("41s", formatRunDurationShort(41_200L))
    assertEquals("2m5s", formatRunDurationShort(125_000L))
  }

  @Test
  fun automationStringResourcesHaveFullEnZhParityAndNoDeadKeys() {
    val srcDir = listOf(File("src"), File("app/src")).first { it.isDirectory }
    val enFile = srcDir.resolve("main/res/values/strings.xml")
    val zhFile = srcDir.resolve("main/res/values-zh-rCN/strings.xml")

    fun parseResourceMap(file: File, tagName: String): Map<String, String> {
      val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
      val nodes = doc.getElementsByTagName(tagName)
      return buildMap {
        for (i in 0 until nodes.length) {
          val el = nodes.item(i)
          val name = el.attributes?.getNamedItem("name")?.nodeValue ?: continue
          if (name.contains("automation")) put(name, el.textContent.orEmpty())
        }
      }
    }

    val enStrings = parseResourceMap(enFile, "string")
    val zhStrings = parseResourceMap(zhFile, "string")
    assertEquals("English and Chinese automation string keys must match 100%", enStrings.keys, zhStrings.keys)

    val enPlurals = parseResourceMap(enFile, "plurals")
    val zhPlurals = parseResourceMap(zhFile, "plurals")
    assertEquals("English and Chinese automation plurals keys must match 100%", enPlurals.keys, zhPlurals.keys)

    val fmtPattern = Regex("""%[0-9$]*[sd]""")
    for ((key, enVal) in enStrings) {
      val enFmt = fmtPattern.findAll(enVal).map { it.value }.toList()
      val zhFmt = fmtPattern.findAll(zhStrings.getValue(key)).map { it.value }.toList()
      assertEquals("Format specifiers mismatch for $key", enFmt, zhFmt)
    }

    val allSources = srcDir.walkTopDown()
      .filter { it.isFile && (it.extension == "kt" || it.extension == "xml") && it.name != "strings.xml" }
      .joinToString("\n") { it.readText() }

    val deadStrings = enStrings.keys.filter { key ->
      !allSources.contains("R.string.$key") && !allSources.contains("@string/$key")
    }
    assertEquals("Dead automation strings must be removed", emptyList<String>(), deadStrings)

    val deadPlurals = enPlurals.keys.filter { key ->
      !allSources.contains("R.plurals.$key") && !allSources.contains("@plurals/$key")
    }
    assertEquals("Dead automation plurals must be removed", emptyList<String>(), deadPlurals)
  }

  @Test
  fun beginOpenAutomationConversationSeedsWarmCacheWithoutLoadingFlicker() {
    val itemA = sampleAutomation(id = "auto-a")
    val itemB = sampleAutomation(id = "auto-b")
    val runB = AutomationRunSummary("run-b1", "auto-b", "Morning brief", "succeeded", "Summary", null, null, 1000L, 1000L, 2000L)
    val eventB = AutomationRunEvent("ev-1", "Done", 1001L)
    val cachedB = AutomationDetailSnapshot(
      detail = itemB,
      runs = listOf(runB),
      runsLoaded = true,
      conversationId = "conv-b",
      conversationReadOnly = false,
      runEventsByRunId = mapOf("run-b1" to listOf(eventB)),
    )
    val previousViewingA = AutomationUiState(
      items = listOf(itemA, itemB),
      selectedId = "auto-a",
      detail = itemA,
      runs = emptyList(),
      conversationId = "conv-a",
    )

    val warmOpen = beginOpenAutomationConversationState(
      previous = previousViewingA,
      automationId = "auto-b",
      runId = null,
      cached = cachedB,
    )
    assertEquals("auto-b", warmOpen.selectedId)
    assertEquals(itemB, warmOpen.detail)
    assertEquals(listOf(runB), warmOpen.runs)
    assertEquals("conv-b", warmOpen.conversationId)
    assertEquals(mapOf("run-b1" to listOf(eventB)), warmOpen.runEventsByRunId)
    assertFalse("Warm cache open must not flash detail skeleton", warmOpen.detailLoading)
    assertFalse("Warm cache open must not flash runs skeleton", warmOpen.runsLoading)
    assertFalse("Warm cache open must not flash conversation loading", warmOpen.conversationLoading)

    val coldOpen = beginOpenAutomationConversationState(
      previous = previousViewingA,
      automationId = "auto-b",
      runId = null,
      cached = null,
    )
    assertEquals(itemB, coldOpen.detail)
    assertFalse("Detail seeded from list is already available", coldOpen.detailLoading)
    assertTrue("Cold open waits for runs before revealing timeline", coldOpen.runsLoading)
    assertTrue("Cold open waits for conversation resolution", coldOpen.conversationLoading)
    assertNull(coldOpen.conversationId)
    assertEquals(emptyList<AutomationRunSummary>(), coldOpen.runs)
  }

  @Test
  fun automationHeaderClearanceColdLoadingAndRevealPreventFirstFrameJumps() {
    assertEquals(
      36.dp + XOPC_PAGE_HEADER_HEIGHT,
      resolveChatHeaderClearance(
        measuredHeightDp = null,
        chatTopInset = 36.dp,
        isAdaChat = false,
        hasAutomationHeader = true,
      ),
    )
    assertEquals(
      98.dp,
      resolveChatHeaderClearance(
        measuredHeightDp = 98.dp,
        chatTopInset = 36.dp,
        isAdaChat = false,
        hasAutomationHeader = true,
      ),
    )

    assertTrue(shouldShowAutomationColdLoading(isAutomationConversationRoute = true, historyLoading = true, automationRunsLoading = false))
    assertTrue(shouldShowAutomationColdLoading(isAutomationConversationRoute = true, historyLoading = false, automationRunsLoading = true))
    assertFalse(shouldShowAutomationColdLoading(isAutomationConversationRoute = true, historyLoading = false, automationRunsLoading = false))
    assertFalse(shouldShowAutomationColdLoading(isAutomationConversationRoute = false, historyLoading = true, automationRunsLoading = true))

    assertFalse(
      "Must wait for initial scroll commit when runs exist even if chat messages are empty",
      shouldRevealChatTimeline(positionedAtLatest = false, timelineEmpty = false),
    )
    assertTrue(shouldRevealChatTimeline(positionedAtLatest = true, timelineEmpty = false))
    assertTrue(shouldRevealChatTimeline(positionedAtLatest = false, timelineEmpty = true))

    val loadingWithRuns = AutomationUiState(conversationLoading = true, runsLoading = false)
    assertTrue(
      "Read-only screen must not flash runs while configuration chat is still resolving",
      shouldShowAutomationReadOnlyLoading(loadingWithRuns, hasSortedRuns = true),
    )
    val settledReadOnly = AutomationUiState(conversationLoading = false, conversationReadOnly = true, runsLoading = false)
    assertFalse(shouldShowAutomationReadOnlyLoading(settledReadOnly, hasSortedRuns = true))
  }
}
