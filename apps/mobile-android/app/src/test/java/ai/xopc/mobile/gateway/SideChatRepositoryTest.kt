package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.SideChatUiState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SideChatRepositoryTest {
  private fun sampleView(
    id: String = "sc-1",
    status: String = "idle",
    preview: String? = null,
    lastActiveAt: String = "2026-12-10T10:00:00.000Z",
    expiresAt: String? = "2026-12-10T16:00:00.000Z",
    runId: String? = null,
    messageCount: Int = 0,
    selections: List<SideChatSelection> = emptyList(),
  ) = SideChatView(
    id = id,
    parentConversationId = "parent-1",
    parentTitle = "Main",
    preview = preview,
    clientInstanceId = "mobile-android-1",
    status = status,
    createdAt = lastActiveAt,
    lastActiveAt = lastActiveAt,
    lastSeenAt = lastActiveAt,
    expiresAt = expiresAt,
    runId = runId,
    messageCount = messageCount,
    selections = selections,
    config = SideChatConfig("main", "openai/gpt-5", "high"),
  )

  @Test
  fun derivesPillTitlesAndSortsCollarByPriority() {
    assertEquals("对比 WebVoy…", SideChatPresentation.pillTitle(sampleView(preview = "对比 WebVoyager 和 Mind2Web"), true, 1, 10))
    assertEquals("侧边对话 2", SideChatPresentation.pillTitle(sampleView(), true, 2))
    assertEquals("Side chat 2", SideChatPresentation.pillTitle(sampleView(), false, 2))

    val idle = sampleView(id = "idle", lastActiveAt = "2026-12-10T12:00:00.000Z")
    val unread = sampleView(id = "unread", lastActiveAt = "2026-12-10T09:00:00.000Z")
    val running = sampleView(id = "running", status = "running", runId = "r1", lastActiveAt = "2026-12-10T08:00:00.000Z")
    val waiting = sampleView(id = "waiting", status = "waiting-approval", lastActiveAt = "2026-12-10T07:00:00.000Z")

    val sorted = SideChatPresentation.sortForCollar(listOf(idle, unread, running, waiting), setOf("unread"))
    assertEquals(listOf("waiting", "running", "unread", "idle"), sorted.map { it.id })
  }

  @Test
  fun detectsWarningWindowAndFormatsQuote() {
    val expiresMs = SideChatPresentation.parseIsoMs("2026-12-10T16:00:00.000Z")!!
    val idle = sampleView(expiresAt = "2026-12-10T16:00:00.000Z")
    assertFalse(SideChatPresentation.isExpiringSoon(idle, expiresMs - 6 * 60_000L, 0L))
    assertTrue(SideChatPresentation.isExpiringSoon(idle, expiresMs - 4 * 60_000L, 0L))

    assertEquals("> a\n> b\n\n", SideChatPresentation.formatQuoteForMainChat("a\nb", ""))
    assertEquals("hi\n\n> ans\n\n", SideChatPresentation.formatQuoteForMainChat("ans", "hi"))
  }

  @Test
  fun evaluatesPromoteReadinessAndUnsentDraftState() {
    val emptyIdle = sampleView(id = "empty", status = "idle", messageCount = 0)
    val runningWithMsgs = sampleView(id = "busy", status = "running", runId = "run-1", messageCount = 2)
    val waitingWithMsgs = sampleView(id = "waiting", status = "waiting-input", runId = null, messageCount = 2)
    val ready = sampleView(id = "ready", status = "idle", messageCount = 2)

    val state = SideChatUiState(
      items = listOf(emptyIdle, runningWithMsgs, waitingWithMsgs, ready),
      draftsById = mapOf("ready" to "unsent follow-up"),
    )

    assertFalse(state.hasMessagesFor("empty"))
    assertFalse(state.canPromote("empty"))
    assertTrue(state.hasMessagesFor("busy"))
    assertFalse(state.canPromote("busy"))
    assertTrue(state.isBusyForPromote("waiting"))
    assertFalse(state.canPromote("waiting"))
    assertTrue(state.hasMessagesFor("ready"))
    assertTrue(state.canPromote("ready"))
    assertTrue(state.hasDraftFor("ready"))
    assertFalse(state.hasDraftFor("empty"))
    assertFalse(state.copy(sendingIds = setOf("ready")).canPromote("ready"))
    assertFalse(state.copy(promotingIds = setOf("ready")).canPromote("ready"))
    assertFalse(state.copy(endedById = mapOf("ready" to SideChatEndedReason.PROMOTED)).canPromote("ready"))
  }
}
