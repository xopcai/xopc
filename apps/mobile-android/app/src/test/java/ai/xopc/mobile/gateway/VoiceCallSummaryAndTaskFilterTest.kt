package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.formatVoiceSummaryDuration
import ai.xopc.mobile.ui.main.isRawIdentifierTitle
import ai.xopc.mobile.ui.main.matchesTaskFilterGroup
import ai.xopc.mobile.ui.main.resolveVoiceSummaryIsZh
import ai.xopc.mobile.ui.main.resolveVoiceSummaryTaskTitle
import ai.xopc.mobile.ui.main.taskFilterCounts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceCallSummaryAndTaskFilterTest {
  @Test fun parsesStructuredVoiceCallSummaryFromHistoryMetadata() {
    val id = "11111111-2222-4333-8444-555555555555"
    val raw = """
      {
        "session": {
          "key": "$id",
          "messages": [
            {
              "id": "m-call-1",
              "role": "assistant",
              "startsNewBubble": true,
              "turnId": "voice-publication:call-summary:call-42",
              "content": "**语音通话** · 1分35秒\n\n- 整理本周周报（后台处理中）",
              "metadata": {
                "voiceCallSummary": {
                  "callId": "call-42",
                  "durationMs": 95000,
                  "language": "zh",
                  "tasks": [
                    {
                      "taskId": "task-weekly-1",
                      "title": "整理本周周报",
                      "status": "running",
                      "tools": ["notes_read"]
                    },
                    {
                      "taskId": "task-unnamed-2",
                      "status": "suspended"
                    }
                  ],
                  "approvals": [
                    {
                      "requestId": "req-1",
                      "title": "发送会议纪要邮件",
                      "decision": "approved",
                      "riskLevel": "high"
                    }
                  ],
                  "artifacts": [
                    {
                      "artifactId": "art-1",
                      "kind": "code",
                      "title": "sync_script.py"
                    }
                  ],
                  "attachmentsCount": 2
                }
              }
            }
          ]
        },
        "pagination": { "hasMore": false }
      }
    """.trimIndent()

    val history = ConversationRepository.parseHistory(id, raw)
    assertEquals(1, history.messages.size)
    val message = history.messages.single()
    val summary = message.voiceCallSummary
    assertNotNull(summary)
    assertEquals("call-42", summary!!.callId)
    assertEquals(95_000L, summary.durationMs)
    assertEquals("zh", summary.language)
    assertEquals(2, summary.tasks.size)
    assertEquals("task-weekly-1", summary.tasks[0].taskId)
    assertEquals("整理本周周报", summary.tasks[0].title)
    assertEquals("running", summary.tasks[0].status)
    assertEquals(listOf("notes_read"), summary.tasks[0].tools)
    assertNull(summary.tasks[1].title)
    assertEquals("suspended", summary.tasks[1].status)
    assertEquals(1, summary.approvals.size)
    assertEquals("approved", summary.approvals[0].decision)
    assertEquals("high", summary.approvals[0].riskLevel)
    assertEquals(1, summary.artifacts.size)
    assertEquals("code", summary.artifacts[0].kind)
    assertEquals(2, summary.attachmentsCount)

    assertTrue(resolveVoiceSummaryIsZh("zh", "en"))
    assertFalse(resolveVoiceSummaryIsZh("en", "zh"))
    assertTrue(resolveVoiceSummaryIsZh(null, "zh"))
    assertFalse(resolveVoiceSummaryIsZh(null, "en"))
  }

  @Test fun fallsBackCleanlyToMarkdownWhenVoiceCallSummaryMissingOrInvalid() {
    val id = "11111111-2222-4333-8444-555555555555"
    val raw = """
      {
        "session": {
          "key": "$id",
          "messages": [
            {
              "id": "m-plain",
              "role": "assistant",
              "startsNewBubble": true,
              "content": "**Voice call** · 30s"
            },
            {
              "id": "m-invalid",
              "role": "assistant",
              "startsNewBubble": true,
              "content": "**Voice call** · 45s",
              "metadata": { "voiceCallSummary": { "durationMs": 45000 } }
            }
          ]
        },
        "pagination": { "hasMore": false }
      }
    """.trimIndent()

    val history = ConversationRepository.parseHistory(id, raw)
    assertEquals(2, history.messages.size)
    assertNull(history.messages[0].voiceCallSummary)
    assertEquals("**Voice call** · 30s", history.messages[0].text)
    assertNull(history.messages[1].voiceCallSummary)
    assertEquals("**Voice call** · 45s", history.messages[1].text)
  }

  @Test fun voiceCallSummaryNeverMergesIntoAdjacentAssistantBubble() {
    val id = "11111111-2222-4333-8444-555555555555"
    val raw = """
      {
        "session": {
          "key": "$id",
          "messages": [
            {
              "id": "m-1",
              "role": "assistant",
              "content": "Previous assistant text"
            },
            {
              "id": "m-2",
              "role": "assistant",
              "content": "**Voice call** · 12s",
              "metadata": {
                "voiceCallSummary": {
                  "callId": "call-sep",
                  "durationMs": 12000,
                  "tasks": [],
                  "approvals": [],
                  "artifacts": [],
                  "attachmentsCount": 1
                }
              }
            }
          ]
        },
        "pagination": { "hasMore": false }
      }
    """.trimIndent()

    val history = ConversationRepository.parseHistory(id, raw)
    assertEquals(2, history.messages.size)
    assertNull(history.messages[0].voiceCallSummary)
    assertEquals("call-sep", history.messages[1].voiceCallSummary?.callId)
  }

  @Test fun voiceSummaryTaskTitleRejectsRawUuidsAndToolIds() {
    assertTrue(isRawIdentifierTitle("550e8400-e29b-41d4-a716-446655440000"))
    assertTrue(isRawIdentifierTitle("task_1234abcd5678"))
    assertTrue(isRawIdentifierTitle("notes_read"))
    assertTrue(isRawIdentifierTitle("xopc.calendar.list_events"))
    assertFalse(isRawIdentifierTitle("整理本周周报"))
    assertFalse(isRawIdentifierTitle("Draft weekly report"))

    assertEquals("后台任务", resolveVoiceSummaryTaskTitle(null, 1, 1, isZh = true))
    assertEquals("Background task", resolveVoiceSummaryTaskTitle("550e8400-e29b-41d4-a716-446655440000", 1, 1, isZh = false))
    assertEquals("后台任务 2", resolveVoiceSummaryTaskTitle("web_search", 2, 3, isZh = true))
    assertEquals("Draft weekly report", resolveVoiceSummaryTaskTitle("  # Draft weekly report  ", 1, 1, isZh = false))
  }

  @Test fun formatsVoiceSummaryDurationForChineseAndEnglish() {
    assertEquals("45秒", formatVoiceSummaryDuration(45_000L, isZh = true))
    assertEquals("1分35秒", formatVoiceSummaryDuration(95_000L, isZh = true))
    assertEquals("2分钟", formatVoiceSummaryDuration(120_000L, isZh = true))
    assertEquals("1小时5分", formatVoiceSummaryDuration(3_900_000L, isZh = true))
    assertEquals("45s", formatVoiceSummaryDuration(45_000L, isZh = false))
    assertEquals("1m 35s", formatVoiceSummaryDuration(95_000L, isZh = false))
    assertEquals("1h 5m", formatVoiceSummaryDuration(3_900_000L, isZh = false))
  }

  @Test fun fourGroupTaskFilteringPartitionsAllSixLifecycleStatesCleanly() {
    val waiting = ProgressTask("t-wait", "Waiting", "", "waiting_user", 1, null, null)
    val failed = ProgressTask("t-fail", "Failed", "", "failed", 2, null, null)
    val running = ProgressTask("t-run", "Running", "", "running", 3, null, null)
    val queued = ProgressTask("t-queue", "Queued", "", "queued", 4, null, null)
    val completed = ProgressTask("t-done", "Done", "", "completed", 5, 5, null)
    val cancelled = ProgressTask("t-cancel", "Cancelled", "", "cancelled", 6, 6, null)
    val overridden = ProgressTask("t-override", "Presentation override", "", "running", 7, null, null,
      presentationStatus = "waiting_user")
    val tasks = listOf(waiting, failed, running, queued, completed, cancelled, overridden)

    assertEquals(
      listOf("t-wait", "t-fail", "t-override"),
      tasks.filter { matchesTaskFilterGroup(it, "attention") }.map { it.id },
    )
    assertEquals(
      listOf("t-run", "t-queue"),
      tasks.filter { matchesTaskFilterGroup(it, "in_progress") }.map { it.id },
    )
    assertEquals(
      listOf("t-done", "t-cancel"),
      tasks.filter { matchesTaskFilterGroup(it, "completed") }.map { it.id },
    )
    assertEquals(
      tasks.map { it.id },
      tasks.filter { matchesTaskFilterGroup(it, "all") }.map { it.id },
    )

    val counts = taskFilterCounts(tasks)
    assertEquals(3, counts["attention"])
    assertEquals(2, counts["in_progress"])
    assertEquals(2, counts["completed"])
    assertEquals(7, counts["all"])
  }
}
