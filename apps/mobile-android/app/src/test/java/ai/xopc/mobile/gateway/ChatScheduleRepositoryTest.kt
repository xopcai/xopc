package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatScheduleRepositoryTest {
  private val conversationId = "11111111-1111-1111-1111-111111111111"

  @Test
  fun parseStateResponseParsesScheduleDraftAndRuns() {
    val raw = """
      {
        "ok": true,
        "payload": {
          "conversationId": "$conversationId",
          "schedule": {
            "id": "sched-1",
            "conversationId": "$conversationId",
            "transcriptId": "tr-1",
            "mode": "watch",
            "status": "active",
            "prompt": "Summarize the latest PR comments",
            "watchPrompt": "/skill:github-pr Check PR #42 for new reviews",
            "watcherState": "{\"commentCount\":3,\"ci\":\"green\"}",
            "watcherAgentId": "coder",
            "watcherModel": "openai/gpt-5",
            "schedule": { "kind": "interval", "everyMs": 900000, "anchorMs": 1700000000000 },
            "stopCondition": "PR is merged or closed",
            "busyPolicy": "skip",
            "maxRuns": 50,
            "runCount": 4,
            "skipCount": 1,
            "consecutiveFailures": 0,
            "maxConsecutiveFailures": 3,
            "expiresAtMs": 1700086400000,
            "nextRunAtMs": 1700000900000,
            "lastRunAtMs": 1700000000000,
            "lastRunStatus": "noop",
            "stoppedReason": null,
            "createdAtMs": 1699999000000,
            "updatedAtMs": 1700000000000
          },
          "draft": {
            "id": "sched-draft-2",
            "conversationId": "$conversationId",
            "transcriptId": null,
            "mode": "direct",
            "status": "draft",
            "prompt": "Daily standup reminder",
            "watchPrompt": null,
            "schedule": { "kind": "cron", "expr": "0 9 * * 1-5", "tz": "Asia/Shanghai" },
            "busyPolicy": "skip",
            "maxRuns": null,
            "runCount": 0,
            "skipCount": 0,
            "consecutiveFailures": 0,
            "maxConsecutiveFailures": 3,
            "createdAtMs": 1700000000000,
            "updatedAtMs": 1700000000000
          },
          "runs": [
            {
              "id": "run-2",
              "scheduleId": "sched-1",
              "conversationId": "$conversationId",
              "roundNumber": 4,
              "status": "skipped",
              "decision": null,
              "skipReason": "active_run",
              "stoppedSchedule": false,
              "triggeredAtMs": 1700000000000,
              "finishedAtMs": 1700000001000
            },
            {
              "id": "run-1",
              "scheduleId": "sched-1",
              "conversationId": "$conversationId",
              "roundNumber": 3,
              "status": "succeeded",
              "decision": "dispatch",
              "sessionInputId": "inp-1",
              "agentRunId": "arun-1",
              "stoppedSchedule": false,
              "watcherSummary": "1 new review comment",
              "triggeredAtMs": 1699999100000,
              "finishedAtMs": 1699999105000
            }
          ]
        }
      }
    """.trimIndent()

    val state = ChatScheduleRepository.parseStateResponse(raw)
    assertEquals(conversationId, state.conversationId)

    val schedule = state.schedule
    assertNotNull(schedule)
    assertEquals("sched-1", schedule!!.id)
    assertTrue(schedule.isWatch)
    assertTrue(schedule.isActive)
    assertEquals("coder", schedule.watcherAgentId)
    assertEquals("openai/gpt-5", schedule.watcherModel)
    assertNull(schedule.stoppedReason)
    assertEquals(50, schedule.maxRuns)
    assertEquals(4, schedule.runCount)
    assertEquals(1, schedule.skipCount)
    assertEquals(
      ChatScheduleRule.Interval(everyMs = 900_000L, anchorMs = 1700000000000L),
      schedule.schedule,
    )

    val draft = state.draft
    assertNotNull(draft)
    assertTrue(draft!!.isDraft)
    assertFalse(draft.isWatch)
    assertNull(draft.watchPrompt)
    assertNull(draft.maxRuns)
    assertEquals(
      ChatScheduleRule.Cron(expr = "0 9 * * 1-5", tz = "Asia/Shanghai"),
      draft.schedule,
    )

    assertEquals(2, state.runs.size)
    assertEquals("skipped", state.runs[0].status)
    assertEquals("active_run", state.runs[0].skipReason)
    assertEquals("dispatch", state.runs[1].decision)
    assertEquals("1 new review comment", state.runs[1].watcherSummary)
  }

  @Test
  fun parseScheduleProposalExtractsDeliveriesAndIgnoresOtherKinds() {
    val deliveries = JSONArray(
      """
        [
          {
            "presentation": { "kind": "table", "items": [] }
          },
          {
            "presentation": {
              "kind": "chat_schedule_proposal",
              "scheduleId": "prop-1",
              "conversationId": "$conversationId",
              "mode": "watch",
              "prompt": "Alert me when CI fails",
              "watchPrompt": "/skill:github-ci Check latest run",
              "watcherAgentId": "main",
              "watcherModel": "anthropic/claude-sonnet-4",
              "schedule": { "kind": "interval", "everyMs": 600000 },
              "stopCondition": "CI passes",
              "maxRuns": 20,
              "expiresInHours": 12,
              "missingDetails": ["Confirm target repository", "Confirm branch name"],
              "hasBaseline": true
            }
          }
        ]
      """.trimIndent(),
    )

    val proposals = ChatScheduleRepository.parseScheduleProposals(deliveries)
    assertEquals(1, proposals.size)
    val proposal = proposals[0]
    assertEquals("prop-1", proposal.scheduleId)
    assertEquals(conversationId, proposal.conversationId)
    assertEquals("watch", proposal.mode)
    assertEquals("/skill:github-ci Check latest run", proposal.watchPrompt)
    assertEquals(ChatScheduleRule.Interval(600_000L), proposal.schedule)
    assertEquals("CI passes", proposal.stopCondition)
    assertEquals(20, proposal.maxRuns)
    assertEquals(12.0, proposal.expiresInHours!!, 0.001)
    assertEquals(listOf("Confirm target repository", "Confirm branch name"), proposal.missingDetails)
    assertTrue(proposal.hasBaseline)
  }

  @Test
  fun formatWatcherStateSummaryHandlesJsonAndPlainText() {
    val json = """{"ci":"green","pr":42,"labels":["bug","urgent"],"empty":"","nested":{"a":1},"nullVal":null}"""
    val summary = ChatScheduleRepository.formatWatcherStateSummary(json)
    assertTrue(summary.contains("ci: green"))
    assertTrue(summary.contains("pr: 42"))
    assertTrue(summary.contains("labels: 2"))
    assertFalse(summary.contains("empty"))
    assertFalse(summary.contains("nested"))
    assertFalse(summary.contains("nullVal"))

    assertEquals("All checks passing", ChatScheduleRepository.formatWatcherStateSummary("  All checks passing  "))
    assertEquals("{invalid json", ChatScheduleRepository.formatWatcherStateSummary("{invalid json"))
  }

  @Test
  fun parseScheduleRuleAndCadenceFormatting() {
    val interval15 = ChatScheduleRepository.parseScheduleRule(
      JSONObject("""{"kind":"interval","everyMs":900000}"""),
    )
    assertEquals(ChatScheduleRule.Interval(900_000L), interval15)
    assertEquals("Every 15m", ChatScheduleRepository.formatScheduleCadence(interval15, isZh = false))
    assertEquals("每 15 分钟", ChatScheduleRepository.formatScheduleCadence(interval15, isZh = true))

    val interval2h = ChatScheduleRepository.parseScheduleRule(
      JSONObject("""{"kind":"interval","everyMs":7200000}"""),
    )
    assertEquals("Every 2h", ChatScheduleRepository.formatScheduleCadence(interval2h, isZh = false))
    assertEquals("每 2 小时", ChatScheduleRepository.formatScheduleCadence(interval2h, isZh = true))

    val cron = ChatScheduleRepository.parseScheduleRule(
      JSONObject("""{"kind":"cron","expr":"*/30 * * * *","tz":"UTC"}"""),
    )
    assertEquals(ChatScheduleRule.Cron("*/30 * * * *", "UTC"), cron)
    assertEquals("Cron (*/30 * * * *)", ChatScheduleRepository.formatScheduleCadence(cron, isZh = false))
    assertEquals("*/30 * * * *", ChatScheduleRepository.ruleToJson(cron).getString("expr"))
  }

  @Test
  fun parseSkillPromptSegmentsSplitsSkillTokensCleanly() {
    val segments = ChatScheduleRepository.parseSkillPromptSegments(
      "/skill:github-pr Check PR #10 and /skill:slack_notify me, not foo/skill:ignored",
    )
    assertEquals(
      listOf(
        SchedulePromptSegment.Skill("github-pr"),
        SchedulePromptSegment.Text(" Check PR #10 and "),
        SchedulePromptSegment.Skill("slack_notify"),
        SchedulePromptSegment.Text(" me, not foo/skill:ignored"),
      ),
      segments,
    )
  }

  @Test
  fun triggerNowWithHandles409SessionBusyGracefully() {
    val conflictBody = """
      {
        "ok": false,
        "error": { "code": "SESSION_BUSY", "message": "Skipped because session is busy (active_run)" },
        "payload": {
          "triggered": false,
          "skipReason": "active_run",
          "run": {
            "id": "run-9",
            "scheduleId": "sched-1",
            "conversationId": "$conversationId",
            "roundNumber": 5,
            "status": "skipped",
            "skipReason": "active_run",
            "stoppedSchedule": false,
            "triggeredAtMs": 1700000100000
          },
          "state": {
            "conversationId": "$conversationId",
            "schedule": null,
            "draft": null,
            "runs": []
          }
        }
      }
    """.trimIndent()

    val result = ChatScheduleRepository.triggerNowWith(conversationId, "sched-1") {
      throw GatewayHttpException(
        status = 409,
        code = "SESSION_BUSY",
        detail = "Skipped because session is busy (active_run)",
        body = conflictBody,
      )
    }

    assertFalse(result.triggered)
    assertEquals("active_run", result.skipReason)
    assertEquals("run-9", result.run?.id)
    assertEquals(conversationId, result.state?.conversationId)

    val fallbackResult = ChatScheduleRepository.triggerNowWith(conversationId, "sched-1") {
      throw GatewayHttpException(
        status = 409,
        code = "SESSION_BUSY",
        detail = "Skipped because session is busy (awaiting_clarification)",
        body = null,
      )
    }
    assertFalse(fallbackResult.triggered)
    assertEquals("awaiting_clarification", fallbackResult.skipReason)
    assertNull(fallbackResult.run)
  }

  @Test
  fun parseRealtimeUpdateMergesLatestRunAndSchedule() {
    val existing = ChatScheduleState(
      conversationId = conversationId,
      schedule = null,
      draft = null,
      runs = listOf(
        ChatScheduleRun(
          id = "run-1",
          scheduleId = "sched-1",
          conversationId = conversationId,
          roundNumber = 1,
          status = "noop",
          triggeredAtMs = 1000L,
        ),
      ),
    )
    val eventData = JSONObject(
      """
        {
          "conversationId": "$conversationId",
          "schedule": {
            "id": "sched-1",
            "conversationId": "$conversationId",
            "mode": "watch",
            "status": "paused",
            "prompt": "Notify on update",
            "schedule": { "kind": "interval", "everyMs": 300000 }
          },
          "draft": null,
          "latestRun": {
            "id": "run-2",
            "scheduleId": "sched-1",
            "conversationId": "$conversationId",
            "roundNumber": 2,
            "status": "succeeded",
            "decision": "dispatch",
            "triggeredAtMs": 2000L
          }
        }
      """.trimIndent(),
    )

    val merged = ChatScheduleRepository.parseRealtimeUpdate(eventData, existing)
    assertNotNull(merged)
    assertEquals("paused", merged!!.schedule?.status)
    assertNull(merged.draft)
    assertEquals(2, merged.runs.size)
    assertEquals("run-2", merged.runs[0].id)
    assertEquals("run-1", merged.runs[1].id)
  }
}
