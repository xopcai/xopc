package ai.xopc.mobile.gateway

import java.time.ZonedDateTime
import java.time.ZoneId
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatStartersRepositoryTest {

  private fun sampleEnvelopeJson(nowMs: Long = 1_797_088_000_000L): String = """
    {
      "ok": true,
      "payload": {
        "greeting": {
          "callName": "Michael",
          "timezone": "Asia/Shanghai"
        },
        "scope": {
          "kind": "project",
          "projectId": "proj-xopc",
          "projectName": "XOPC Mobile"
        },
        "cards": [
          {
            "id": "card-1",
            "source": "home_opportunity",
            "iconKind": "code_change",
            "title": "Review PR #42 regressions",
            "teaser": "2 tests failed on Android CI",
            "summary": "Recent commit in XOPC Mobile introduced a layout shift on Android CI.",
            "citations": [
              {
                "anchorText": "XOPC Mobile",
                "sourceType": "project",
                "sourceLabel": "XOPC Mobile",
                "excerpt": "2 instrumentation checks reported overflow.",
                "observedAt": $nowMs,
                "href": "/projects/proj-xopc"
              },
              {
                "anchorText": "Android CI",
                "sourceType": "github",
                "sourceLabel": "CI Run #918",
                "excerpt": "testDebugUnitTest failed in UiArchitectureGuardTest.",
                "observedAt": $nowMs,
                "href": "https://github.com/example/repo/actions/runs/918"
              }
            ],
            "ctaLabel": "Inspect failures",
            "prefillPrompt": "Summarize the 2 Android CI failures in XOPC Mobile and propose a fix.",
            "contextBinding": {
              "projectId": "proj-xopc",
              "projectName": "XOPC Mobile",
              "evidenceCount": 2
            },
            "backgroundAction": {
              "kind": "start_opportunity",
              "targetId": "opp-1",
              "expectedRevision": 3,
              "label": "Run fix in background"
            },
            "feedbackTarget": {
              "kind": "home_opportunity",
              "targetId": "opp-1",
              "expectedRevision": 3
            },
            "expiresAt": ${nowMs + 7_200_000L}
          },
          {
            "id": "card-2",
            "source": "welcome_readiness",
            "iconKind": "setup",
            "title": "Connect calendar",
            "teaser": "Get morning briefing leads",
            "summary": "Link your calendar to surface upcoming meetings.",
            "citations": [],
            "ctaLabel": "Connect now",
            "prefillPrompt": "Help me connect my calendar.",
            "feedbackTarget": {
              "kind": "readiness_idea",
              "targetId": "idea-calendar"
            }
          }
        ],
        "clarification": {
          "id": "clar-1",
          "revision": 2,
          "question": "Focus on Android or iOS first?",
          "options": [
            { "id": "opt-a", "label": "Android" },
            { "id": "opt-b", "label": "iOS" }
          ],
          "evidenceIds": ["ev-1", "ev-2"]
        },
        "isColdStart": false,
        "generatedAt": $nowMs
      }
    }
  """.trimIndent()

  @Test
  fun parsesFullEnvelopeWithNestedModels() {
    val now = 1_797_088_000_000L
    val response = parseChatStartersResponse(sampleEnvelopeJson(now))

    assertEquals("Michael", response.greeting.callName)
    assertEquals("Asia/Shanghai", response.greeting.timezone)
    assertEquals("project", response.scope.kind)
    assertEquals("proj-xopc", response.scope.projectId)
    assertEquals("XOPC Mobile", response.scope.projectName)
    assertFalse(response.isColdStart)
    assertEquals(now, response.generatedAt)

    assertEquals(2, response.cards.size)
    val first = response.cards[0]
    assertEquals("card-1", first.id)
    assertEquals("home_opportunity", first.source)
    assertEquals("code_change", first.iconKind)
    assertEquals("Review PR #42 regressions", first.title)
    assertEquals("2 tests failed on Android CI", first.teaser)
    assertEquals(2, first.citations.size)
    assertEquals("/projects/proj-xopc", first.citations[0].href)
    assertEquals("XOPC Mobile", first.contextBinding?.projectName)
    assertEquals(2, first.contextBinding?.evidenceCount)
    assertEquals("start_opportunity", first.backgroundAction?.kind)
    assertEquals("opp-1", first.backgroundAction?.targetId)
    assertEquals(3, first.backgroundAction?.expectedRevision)
    assertEquals("home_opportunity", first.feedbackTarget?.kind)
    assertEquals(now + 7_200_000L, first.expiresAt)

    val clarification = response.clarification
    assertNotNull(clarification)
    assertEquals("clar-1", clarification!!.id)
    assertEquals(2, clarification.revision)
    assertEquals(2, clarification.options.size)
    assertEquals(listOf("ev-1", "ev-2"), clarification.evidenceIds)
  }

  @Test
  fun filtersExpiredAndDismissedCardsAndCapsAtLimit() {
    val now = 1_000_000L
    val cards = (1..7).map { idx ->
      ChatStarterCard(
        id = "card-$idx",
        source = if (idx == 2) "welcome_readiness" else "home_opportunity",
        iconKind = "research",
        title = "Title $idx",
        teaser = "Teaser $idx",
        summary = "Summary $idx",
        ctaLabel = "Go",
        prefillPrompt = "Prompt $idx",
        feedbackTarget = if (idx == 2) ChatStarterFeedbackTarget("readiness_idea", "idea-2") else null,
        expiresAt = if (idx == 1) now - 1L else now + 60_000L,
      )
    }

    val active = filterActiveStarterCards(
      cards = cards,
      dismissedIds = setOf("idea-2", "card-4"),
      nowMs = now,
      maxCount = 5,
    )
    assertEquals(listOf("card-3", "card-5", "card-6", "card-7"), active.map { it.id })

    val capped = filterActiveStarterCards(
      cards = cards.drop(1), // 6 non-expired cards
      dismissedIds = emptySet(),
      nowMs = now,
      maxCount = 5,
    )
    assertEquals(5, capped.size)
  }

  @Test
  fun buildsGlobalAndProjectScopedQueryUrls() {
    assertEquals(
      "/api/home/starters?locale=zh&limit=5",
      buildStartersRequestPath(locale = "zh-CN", projectId = null, limit = 5),
    )
    assertEquals(
      "/api/home/starters?locale=en&limit=5",
      buildStartersRequestPath(locale = "en-US", projectId = "   ", limit = 99),
    )
    assertEquals(
      "/api/home/starters?locale=zh&projectId=proj-xopc&limit=3",
      buildStartersRequestPath(locale = "zh", projectId = "proj-xopc", limit = 3),
    )
    // Invalid project IDs containing slashes/query chars are dropped safely
    assertEquals(
      "/api/home/starters?locale=en&limit=1",
      buildStartersRequestPath(locale = "en", projectId = "../bad?id=1", limit = 0),
    )
  }

  @Test
  fun formatsTimeOfDayGreetingInZhAndEnWithFallbacks() {
    val shanghai = ZoneId.of("Asia/Shanghai")
    val morningMs = ZonedDateTime.of(2026, 12, 12, 9, 0, 0, 0, shanghai).toInstant().toEpochMilli()
    val afternoonMs = ZonedDateTime.of(2026, 12, 12, 15, 0, 0, 0, shanghai).toInstant().toEpochMilli()
    val eveningMs = ZonedDateTime.of(2026, 12, 12, 20, 30, 0, 0, shanghai).toInstant().toEpochMilli()

    assertEquals("Michael，早上好" to "今天想先推进什么？", formatStarterGreeting("Michael", "Asia/Shanghai", true, morningMs))
    assertEquals("Michael，下午好" to "下午想推进什么？", formatStarterGreeting("Michael", "Asia/Shanghai", true, afternoonMs))
    assertEquals("Michael，晚上好" to "今晚想推进什么？", formatStarterGreeting("Michael", "Asia/Shanghai", true, eveningMs))
    assertEquals("晚上好" to "今晚想推进什么？", formatStarterGreeting(null, "Asia/Shanghai", true, eveningMs))

    assertEquals("Good morning, Michael" to "What would you like to move forward?", formatStarterGreeting("Michael", "Asia/Shanghai", false, morningMs))
    assertEquals("Good afternoon, Michael" to "What would you like to move forward?", formatStarterGreeting("Michael", "Asia/Shanghai", false, afternoonMs))
    assertEquals("Good evening, Michael" to "What would you like to move forward?", formatStarterGreeting("Michael", "Asia/Shanghai", false, eveningMs))
    assertEquals("Good evening" to "What would you like to move forward?", formatStarterGreeting("  ", "Asia/Shanghai", false, eveningMs))

    // Invalid timezone falls back cleanly without throwing
    val fallback = formatStarterGreeting("Michael", "Invalid/Zone", false, eveningMs)
    assertTrue(fallback.first.endsWith(", Michael"))
  }

  @Test
  fun buildsFeedbackAndBackgroundActionPayloadsMatchingContract() {
    val now = 1_700_000_000_000L

    val oppSnooze = buildStarterFeedbackRequest(
      target = ChatStarterFeedbackTarget("home_opportunity", "opp-1", expectedRevision = 4),
      action = StarterFeedbackAction.SNOOZED,
      idempotencyKey = "idem-1",
      nowMs = now,
    )!!
    assertEquals("/api/home/opportunities/opp-1/feedback", oppSnooze.path)
    assertEquals("POST", oppSnooze.method)
    val oppBody = JSONObject(oppSnooze.body)
    assertEquals("idem-1", oppBody.getString("idempotencyKey"))
    assertEquals(4, oppBody.getInt("expectedRevision"))
    assertEquals("snoozed", oppBody.getString("kind"))
    assertTrue(oppBody.getLong("snoozedUntil") > now)

    val oppDiscuss = buildStarterFeedbackRequest(
      target = ChatStarterFeedbackTarget("home_opportunity", "opp-1", expectedRevision = 4),
      action = StarterFeedbackAction.DISCUSSED,
      idempotencyKey = "idem-discuss-1",
      nowMs = now,
    )!!
    assertEquals("/api/home/opportunities/opp-1/action", oppDiscuss.path)
    assertEquals("POST", oppDiscuss.method)
    val oppDiscussBody = JSONObject(oppDiscuss.body)
    assertEquals("discuss", oppDiscussBody.getString("mode"))
    assertEquals(4, oppDiscussBody.getInt("expectedRevision"))
    assertEquals("idem-discuss-1", oppDiscussBody.getString("idempotencyKey"))

    val inboxMute = buildStarterFeedbackRequest(
      target = ChatStarterFeedbackTarget("proactive_item", "item-9"),
      action = StarterFeedbackAction.LESS_LIKE_THIS,
      idempotencyKey = "idem-2",
      nowMs = now,
    )!!
    assertEquals("/api/proactive/inbox/item-9/act", inboxMute.path)
    val inboxBody = JSONObject(inboxMute.body)
    assertEquals("mute_rule", inboxBody.getString("action"))
    assertEquals("digest_only", inboxBody.getString("mode"))

    val matterResolve = buildStarterFeedbackRequest(
      target = ChatStarterFeedbackTarget("follow_up_matter", "m-7", expectedRevision = 2),
      action = StarterFeedbackAction.ALREADY_DONE,
      idempotencyKey = "idem-3",
      nowMs = now,
    )!!
    assertEquals("/api/proactivity/matters/m-7", matterResolve.path)
    assertEquals("PATCH", matterResolve.method)
    val matterBody = JSONObject(matterResolve.body)
    assertEquals("resolved", matterBody.getString("status"))
    assertEquals(2, matterBody.getInt("expectedRevision"))

    // readiness_idea is local-only
    assertNull(
      buildStarterFeedbackRequest(
        target = ChatStarterFeedbackTarget("readiness_idea", "idea-1"),
        action = StarterFeedbackAction.ALREADY_DONE,
      ),
    )

    val startOpp = buildStarterBackgroundActionRequest(
      action = ChatStarterBackgroundAction("start_opportunity", "opp-1", expectedRevision = 5, label = "Start"),
      idempotencyKey = "idem-bg-1",
    )!!
    assertEquals("/api/home/opportunities/opp-1/action", startOpp.path)
    assertEquals("POST", startOpp.method)
    val bgBody = JSONObject(startOpp.body)
    assertEquals("start", bgBody.getString("mode"))
    assertEquals(5, bgBody.getInt("expectedRevision"))
    assertEquals("idem-bg-1", bgBody.getString("idempotencyKey"))

    val approveItem = buildStarterBackgroundActionRequest(
      action = ChatStarterBackgroundAction("approve_proactive_item", "item-2", label = "Approve"),
      idempotencyKey = "idem-bg-2",
    )!!
    assertEquals("/api/proactive/inbox/item-2/act", approveItem.path)
    assertEquals("approve", JSONObject(approveItem.body).getString("action"))
  }

  @Test
  fun matchesNonOverlappingCitationAnchorSpans() {
    val summary = "Recent commit in XOPC Mobile introduced a layout shift on Android CI."
    val citations = listOf(
      ChatStarterCitation("XOPC Mobile", "project", "XOPC Mobile", "excerpt 1"),
      ChatStarterCitation("android ci", "github", "CI Run #918", "excerpt 2"),
      ChatStarterCitation("Unmatched Anchor", "file", "README.md", "excerpt 3"),
    )

    val spans = findCitationAnchorRanges(summary, citations)
    assertEquals(2, spans.size)
    assertEquals("XOPC Mobile", summary.substring(spans[0].start, spans[0].end))
    assertEquals("Android CI", summary.substring(spans[1].start, spans[1].end))
  }
}
