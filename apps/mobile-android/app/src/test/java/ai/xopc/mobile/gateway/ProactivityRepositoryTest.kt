package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProactivityRepositoryTest {

  @Test
  fun parseFollowingResponseParsesMattersOneShotRecurringAndCounts() {
    val raw = """
      {
        "ok": true,
        "payload": {
          "matters": [
            {
              "id": "matter-1",
              "title": "Track Q3 vendor quote",
              "goal": "Wait for updated pricing sheet",
              "notifyWhen": "When vendor replies",
              "status": "waiting_user",
              "nextCheckAt": 1765500000000,
              "lastCheckedAt": 1765490000000,
              "lastSummary": "Vendor asked for seat count",
              "revision": 4
            }
          ],
          "oneShot": [
            {
              "followUpId": "fu-1",
              "taskId": "task-42",
              "taskTitle": "Approve release notes",
              "subject": "Release approval",
              "summary": "Waiting on sign-off",
              "waitSummary": "Confirm section 2",
              "status": "active",
              "displayState": "scheduled",
              "checkAt": 1765510000000,
              "revision": 2
            },
            {
              "id": "fu-2",
              "subject": "Fallback subject",
              "summary": "",
              "status": "active",
              "displayState": "scheduled",
              "checkAt": null,
              "revision": 1
            }
          ],
          "recurring": [
            {
              "id": "rec-1",
              "subject": "Monitor CI flakes",
              "summary": "Check daily build status",
              "status": "active",
              "nextCheckAt": 1765520000000,
              "revision": 3
            },
            {
              "id": "rec-2",
              "subject": "Weekly digest",
              "summary": "",
              "status": "paused",
              "nextCheckAt": null,
              "revision": 5
            }
          ],
          "waitingMatterCount": 1,
          "inboxPendingCount": 2,
          "digestBufferedCount": 3,
          "activeCount": 4
        }
      }
    """.trimIndent()

    val snapshot = ProactivityRepository.parseFollowingResponse(raw)
    assertEquals(1, snapshot.matters.size)
    assertEquals("matter-1", snapshot.matters[0].id)
    assertEquals("Track Q3 vendor quote", snapshot.matters[0].title)
    assertEquals("waiting_user", snapshot.matters[0].status)
    assertEquals("Vendor asked for seat count", snapshot.matters[0].lastSummary)
    assertEquals(1765500000000L, snapshot.matters[0].nextCheckAt)
    assertEquals(4, snapshot.matters[0].revision)

    assertEquals(2, snapshot.oneShot.size)
    assertEquals("fu-1", snapshot.oneShot[0].id)
    assertEquals("Approve release notes", snapshot.oneShot[0].displayTitle)
    assertEquals("Confirm section 2", snapshot.oneShot[0].waitSummary)
    assertEquals(1765510000000L, snapshot.oneShot[0].checkAt)
    assertEquals("fu-2", snapshot.oneShot[1].id)
    assertEquals("Fallback subject", snapshot.oneShot[1].displayTitle)
    assertNull(snapshot.oneShot[1].checkAt)

    assertEquals(2, snapshot.recurring.size)
    assertEquals("rec-1", snapshot.recurring[0].id)
    assertEquals("active", snapshot.recurring[0].status)
    assertEquals(3, snapshot.recurring[0].revision)
    assertEquals("paused", snapshot.recurring[1].status)
    assertNull(snapshot.recurring[1].nextCheckAt)

    assertEquals(1, snapshot.waitingMatterCount)
    assertEquals(2, snapshot.inboxPendingCount)
    assertEquals(3, snapshot.digestBufferedCount)
    assertEquals(4, snapshot.activeCount)
    assertTrue(snapshot.hasItems)
  }

  @Test
  fun parseFollowingResponseHandlesEmptyPayloadAndDerivesActiveCount() {
    val snapshot = ProactivityRepository.parseFollowingResponse("""{"ok":true,"payload":{}}""")
    assertTrue(snapshot.matters.isEmpty())
    assertTrue(snapshot.oneShot.isEmpty())
    assertTrue(snapshot.recurring.isEmpty())
    assertEquals(0, snapshot.activeCount)
    assertFalse(snapshot.hasItems)
  }

  @Test(expected = IllegalArgumentException::class)
  fun parseFollowingResponseRejectsNotOkEnvelope() {
    ProactivityRepository.parseFollowingResponse("""{"ok":false,"error":"Owner access is required"}""")
  }

  @Test
  fun parseAutonomyPromotionsResponseParsesItems() {
    val raw = """
      {
        "ok": true,
        "payload": {
          "items": [
            {
              "id": "promo-1",
              "title": "Auto-prepare morning briefing",
              "summary": "You approved this 3 times in a row.",
              "safetyBoundary": "Prepares private local drafts only.",
              "consecutiveApprovals": 3,
              "status": "pending"
            },
            {
              "id": "promo-2",
              "title": "Already accepted",
              "summary": "Enabled",
              "safetyBoundary": "Read-only",
              "consecutiveApprovals": 5,
              "status": "accepted"
            }
          ]
        }
      }
    """.trimIndent()

    val items = ProactivityRepository.parseAutonomyPromotionsResponse(raw)
    assertEquals(2, items.size)
    assertEquals("promo-1", items[0].id)
    assertEquals("Auto-prepare morning briefing", items[0].title)
    assertEquals("Prepares private local drafts only.", items[0].safetyBoundary)
    assertEquals(3, items[0].consecutiveApprovals)
    assertEquals("pending", items[0].status)
    assertEquals("accepted", items[1].status)
  }

  @Test
  fun parseFocusRulesResponseParsesModesAndEnabledState() {
    val raw = """
      {
        "ok": true,
        "payload": {
          "rules": [
            {
              "id": "focus-1",
              "title": "Production incidents",
              "instruction": "Alert immediately on SEV-1",
              "mode": "watch",
              "enabled": true,
              "revision": 2
            },
            {
              "id": "focus-2",
              "title": "Marketing newsletters",
              "instruction": "Mute promotional emails",
              "mode": "mute",
              "enabled": false,
              "revision": 4
            },
            {
              "id": "focus-3",
              "title": "AI research",
              "instruction": "Include in daily briefing",
              "mode": "briefing_topic",
              "enabled": true,
              "revision": 1
            },
            {
              "id": "focus-4",
              "title": "Unknown mode fallback",
              "instruction": "Fallback to watch",
              "mode": "unexpected",
              "enabled": true,
              "revision": 1
            }
          ]
        }
      }
    """.trimIndent()

    val rules = ProactivityRepository.parseFocusRulesResponse(raw)
    assertEquals(4, rules.size)
    assertEquals("watch", rules[0].mode)
    assertTrue(rules[0].enabled)
    assertEquals(2, rules[0].revision)

    assertEquals("mute", rules[1].mode)
    assertFalse(rules[1].enabled)
    assertEquals(4, rules[1].revision)

    assertEquals("briefing_topic", rules[2].mode)
    assertEquals("watch", rules[3].mode)
  }

  @Test
  fun patchBodyBuildersProduceExpectedPayloadsAndValidateInputs() {
    val attentionBody = JSONObject(ProactivityRepository.buildAttentionPatchBody(3, "paused"))
    assertEquals(3, attentionBody.getInt("revision"))
    assertEquals("paused", attentionBody.getString("status"))

    val stopBody = JSONObject(ProactivityRepository.buildAttentionPatchBody(4, "completed"))
    assertEquals(4, stopBody.getInt("revision"))
    assertEquals("completed", stopBody.getString("status"))

    val focusBody = JSONObject(ProactivityRepository.buildFocusRulePatchBody(false, 7))
    assertFalse(focusBody.getBoolean("enabled"))
    assertEquals(7, focusBody.getInt("expectedRevision"))

    val scheduleBody = JSONObject(ProactivityRepository.buildScheduleEnabledPatchBody(true, 1765500000123L))
    assertTrue(scheduleBody.getBoolean("enabled"))
    assertEquals(1765500000123L, scheduleBody.getLong("expectedRevision"))
  }

  @Test(expected = IllegalArgumentException::class)
  fun buildAttentionPatchBodyRejectsUnknownStatus() {
    ProactivityRepository.buildAttentionPatchBody(1, "deleted")
  }

  @Test
  fun followingBadgeCountCombinesActiveFollowingPendingPromotionsAndEnabledSchedules() {
    val following = ProactiveFollowingSnapshot(activeCount = 2)
    val promotions = listOf(
      AutonomyPromotion("p1", "Pending", "", "", 3, "pending"),
      AutonomyPromotion("p2", "Dismissed", "", "", 3, "dismissed"),
    )
    val schedules = listOf(
      AutomationSummary("s1", "Morning", "", true, "schedule", "0 9 * * *", "Run", null, null, null, null, null, 100L),
      AutomationSummary("s2", "Paused", "", false, "schedule", "0 18 * * *", "Run", null, null, null, null, null, 100L),
    )
    assertEquals(4, ProactivityRepository.followingBadgeCount(following, promotions, schedules))
    assertEquals(0, ProactivityRepository.followingBadgeCount(null, null, null))
  }

  @Test
  fun isFollowingEmptyReflectsAllFourCollections() {
    assertTrue(
      ProactivityRepository.isFollowingEmpty(
        following = ProactiveFollowingSnapshot(),
        promotions = listOf(AutonomyPromotion("p1", "Done", "", "", 3, "accepted")),
        schedules = emptyList(),
        focusRules = emptyList(),
      ),
    )
    assertFalse(
      ProactivityRepository.isFollowingEmpty(
        following = ProactiveFollowingSnapshot(),
        promotions = listOf(AutonomyPromotion("p1", "Pending", "", "", 3, "pending")),
        schedules = emptyList(),
        focusRules = emptyList(),
      ),
    )
    assertFalse(
      ProactivityRepository.isFollowingEmpty(
        following = ProactiveFollowingSnapshot(),
        promotions = emptyList(),
        schedules = emptyList(),
        focusRules = listOf(ProactiveFocusRule("r1", "Rule", "Watch", "watch", true, 1)),
      ),
    )
  }

  @Test
  fun prefillCursorOffsetPlacesCursorInsideEmptyQuotesOrAtEnd() {
    val zhFollowUp = "帮我持续跟进一下「」，有进展或到时间再提醒我"
    assertEquals(zhFollowUp.indexOf('」'), ProactivityRepository.prefillCursorOffset(zhFollowUp))

    val enFollowUp = "Keep following up on \"\", and remind me when there is an update or when it is due"
    assertEquals(enFollowUp.indexOf("\"\"") + 1, ProactivityRepository.prefillCursorOffset(enFollowUp))

    val plainPrompt = "Help me get this done: "
    assertEquals(plainPrompt.length, ProactivityRepository.prefillCursorOffset(plainPrompt))
  }
}
