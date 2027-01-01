package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class AutomationRepositoryTest {
  private val automation = """{"id":"auto-1","name":"Morning brief","enabled":true,
    "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * *","tz":"Asia/Shanghai"}},
    "action":{"kind":"agent","agentId":"analyst","instruction":"Summarize my day"},
    "delivery":{"notificationPolicy":"attention","destinations":[]},
    "state":{"nextRunAtMs":1000,"runningRunId":"run-live","lastRunStatus":"succeeded"},"updatedAtMs":123,
    "management":{"owner":"user","editable":["enabled"],"runnable":true,"deletable":true}}"""

  @Test fun parsesAutomationListAndDetailWithIdentityCheck() {
    val items = AutomationRepository.parseList("""{"automations":[$automation]}""")
    val parsed = items.single()
    assertEquals("Morning brief", parsed.name)
    assertEquals("0 9 * * *", parsed.schedule)
    assertEquals(1000L, parsed.nextRunAtMs)
    assertEquals(123L, parsed.updatedAtMs)
    assertEquals(true, parsed.canToggle)
    assertEquals(false, parsed.canEditSchedule)
    assertEquals(true, parsed.canDelete)
    assertEquals("analyst", parsed.agentId)
    assertEquals("attention", parsed.notificationPolicy)
    assertEquals("run-live", parsed.runningRunId)
    assertEquals("Asia/Shanghai", parsed.timeZone)
    assertEquals("auto-1", AutomationRepository.parseDetail("auto-1", """{"automation":$automation}""").id)
    assertThrows(IllegalArgumentException::class.java) {
      AutomationRepository.parseDetail("auto-2", """{"automation":$automation}""")
    }
  }

  @Test fun managedSchedulePermissionDoesNotGrantInstructionEditing() {
    val triggerOnly = automation.replace("[\"enabled\"]", "[\"trigger\"]")
    val item = AutomationRepository.parseList("""{"automations":[$triggerOnly]}""").single()
    assertEquals(true, item.canEditSchedule)
    assertEquals(false, item.canEditDetails)
    assertEquals(false, item.canToggle)
    val unmanaged = AutomationRepository.parseList("""{"automations":[${automation.substringBefore(",\n    \"management\"")}}]}""").single()
    assertEquals(true, unmanaged.canEditDetails)
    assertEquals(true, unmanaged.canDelete)
  }

  @Test fun parsesAutomationMetricsAndUpcomingRun() {
    val metrics = AutomationRepository.parseMetrics("""{"totalAutomations":3,
      "enabledAutomations":2,"runningRuns":1,"failedLastHour":0,
      "nextRun":{"automationId":"auto-1","name":"Morning brief","runAtMs":2000}}""")
    assertEquals(3, metrics.totalAutomations)
    assertEquals("auto-1", metrics.nextRun?.automationId)
    assertEquals(2000L, metrics.nextRun?.runAtMs)
  }

  @Test fun managedAutomationCannotExposeForbiddenActions() {
    val restricted = automation.replace("\"enabled\"],\"runnable\":true", "],\"runnable\":false")
    val item = AutomationRepository.parseList("""{"automations":[$restricted]}""").single()
    assertEquals(false, item.canRun)
    assertEquals(false, item.canToggle)
    assertThrows(IllegalArgumentException::class.java) {
      AutomationRepository.parseRunDetailForAutomation("other", """{"run":{"id":"run-1",
        "automationId":"auto-1","status":"queued"}}""")
    }
  }

  @Test fun openConfigurationPayloadOmitsNullAndBlankKeys() {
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

    assertThrows(IllegalArgumentException::class.java) {
      AutomationRepository.buildOpenConfigurationBody(automationId = "bad id/with spaces")
    }
  }

  @Test fun updatePayloadPreservesTimezoneAgentAndModelWithoutClobberingDelivery() {
    val unmanagedWithModel = """{"id":"auto-1","name":"Morning brief","enabled":true,
      "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * *","tz":"Asia/Shanghai"}},
      "action":{"kind":"agent","agentId":"analyst","model":"anthropic/claude-sonnet-4","instruction":"Old"},
      "delivery":{"notificationPolicy":"all","destinations":[{"kind":"push"}]},
      "state":{"nextRunAtMs":1000},"updatedAtMs":123}"""
    val item = AutomationRepository.parseList("""{"automations":[$unmanagedWithModel]}""").single()
    val patch = AutomationRepository.buildUpdateBody(item, "Morning brief v2", "New instruction", "30 8 * * 1-5")
    assertEquals(123L, patch.getLong("expectedRevision"))
    assertEquals("Morning brief v2", patch.getString("name"))
    assertEquals("30 8 * * 1-5", patch.getJSONObject("trigger").getJSONObject("schedule").getString("expr"))
    assertEquals("Asia/Shanghai", patch.getJSONObject("trigger").getJSONObject("schedule").getString("tz"))
    assertEquals("analyst", patch.getJSONObject("action").getString("agentId"))
    assertEquals("anthropic/claude-sonnet-4", patch.getJSONObject("action").getString("model"))
    assertEquals("New instruction", patch.getJSONObject("action").getString("instruction"))
    assertEquals(false, patch.has("delivery"))
  }

  @Test fun runHistoryAndEventsRequireMatchingIdentifiers() {
    val run = """{"id":"run-1","automationId":"auto-1","automationName":"Morning brief",
      "status":"succeeded","summary":"Done","conversationId":"chat-1","createdAtMs":1000,"manual":true}"""
    val parsedRun = AutomationRepository.parseRuns("auto-1", """{"runs":[$run]}""").single()
    assertEquals("run-1", parsedRun.id)
    assertEquals(true, parsedRun.manual)
    assertEquals("chat-1", AutomationRepository.parseRunDetail("run-1", """{"run":$run}""").conversationId)
    assertThrows(IllegalArgumentException::class.java) {
      AutomationRepository.parseRuns("auto-2", """{"runs":[$run]}""")
    }
    assertEquals("Queued", AutomationRepository.parseEvents(
      """{"events":[{"id":"event-1","message":"Queued","createdAtMs":1000}]}""").single().message)
  }
}
