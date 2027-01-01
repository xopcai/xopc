package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserInputFormView
import ai.xopc.mobile.gateway.BrowserTakeoverView
import ai.xopc.mobile.gateway.ConversationMessage
import org.junit.Assert.assertEquals
import org.junit.Test

class BrowserInteractionTimelineTest {
  private fun form(
    id: String = "email",
    conversationId: String = "chat",
    runId: String = "tool-only",
    createdAt: Long = 200L,
    status: String = "invalid",
  ) = BrowserInputFormView(
    formId = id, conversationId = conversationId, runId = runId, toolCallId = "tool-$id",
    revision = 2, title = "Enter email", siteOrigin = "https://example.com", siteHost = "example.com",
    category = "personal_info", mode = "form", status = status, createdAt = createdAt, updatedAt = 500L,
  )

  private fun takeover(conversationId: String = "chat", createdAt: Long = 210L) = BrowserTakeoverView(
    assistanceId = "verify", conversationId = conversationId, runId = "tool-only", toolCallId = "tool-verify",
    revision = 1, kind = "captcha", title = "Verify", message = "", phase = "requested",
    browserSessionId = "browser", createdAt = createdAt,
  )

  private fun message(id: String, at: Long?, role: String, turn: String, text: String = id) =
    ConversationMessage(id, role, text, turnId = turn, timestampMs = at)

  private fun place(
    messages: List<ConversationMessage>,
    forms: List<BrowserInputFormView> = listOf(form()),
    takeovers: List<BrowserTakeoverView> = emptyList(),
    hasOlderHistory: Boolean = false,
    loadedHistory: List<ConversationMessage> = messages,
  ): List<String> = placeBrowserInteractions(
    messages.mapIndexed { index, message -> AutomationTimelineEntry.ChatEntry(index, message, message.timestampMs ?: 0) },
    "chat", forms, takeovers, hasOlderHistory, loadedHistory,
  ).map { it.key }

  @Test
  fun toolOnlyRoundStaysBeforeNewQuestionAndAnswerEvenAfterFormExpires() {
    val history = listOf(
      message("register", 100, "user", "clarify"),
      message("hidden-tool-row", 195, "assistant", "tool-only", ""),
      message("news-question", 300, "user", "news"),
      message("news-answer", 400, "assistant", "news"),
    )
    val visible = chatPresentationMessages(history, emptyList())
    assertEquals(listOf("register", "browser-input-form-email", "browser-takeover-verify", "news-question", "news-answer"),
      place(visible, takeovers = listOf(takeover()), loadedHistory = history))
  }

  @Test
  fun expirationDoesNotHideCardWhenItsToolOnlyTurnIsInTheLoadedPage() {
    val history = listOf(
      message("tool", 205, "assistant", "tool-only", ""),
      message("next", 300, "user", "next"),
    )
    val visible = chatPresentationMessages(history, emptyList())
    val expected = listOf("browser-input-form-email", "next")
    for (status in listOf("init", "invalid")) {
      assertEquals(expected, place(visible, listOf(form(status = status)), hasOlderHistory = true, loadedHistory = history))
    }
  }

  @Test
  fun undatedCardCanUseItsHiddenTurnTimestamp() {
    val history = listOf(
      message("first", 100, "user", "first"),
      message("tool", 205, "assistant", "tool-only", ""),
      message("next", 300, "user", "next"),
    )
    assertEquals(listOf("first", "browser-input-form-email", "next"), place(
      chatPresentationMessages(history, emptyList()), listOf(form(createdAt = 0)), loadedHistory = history,
    ))
  }

  @Test
  fun sameTurnAssistantAnchorWinsOverTimestampAndUserAnchor() {
    val messages = listOf(
      message("request", 100, "user", "tool-only"),
      message("reply", 250, "assistant", "tool-only"),
      message("next", 300, "user", "other"),
    )
    assertEquals(listOf("request", "reply", "browser-input-form-email", "next"), place(messages))
  }

  @Test
  fun staleCardsFromAnotherConversationDoNotRender() {
    val messages = listOf(message("current", 100, "user", "tool-only"))
    assertEquals(listOf("current"), place(messages, listOf(form(conversationId = "old")), listOf(takeover("old"))))
  }

  @Test
  fun olderTerminalCardsJoinWhenHistoryIsLoadedButPendingCardsRemainReachable() {
    val recent = listOf(message("news", 300, "user", "news"))
    val pending = form(id = "pending", createdAt = 210, status = "init")
    assertEquals(listOf("browser-input-form-pending", "news"),
      place(recent, listOf(form(), pending), hasOlderHistory = true))
    assertEquals(listOf("register", "browser-input-form-email", "browser-input-form-pending", "news"),
      place(listOf(message("register", 100, "user", "original")) + recent, listOf(form(), pending)))
  }

  @Test
  fun activeCardRemainsReachableInAnEmptyChatAndUnplacedTerminalCardDoesNot() {
    assertEquals(listOf("browser-input-form-pending"), place(emptyList(), listOf(
      form(createdAt = 0), form(id = "pending", createdAt = 0, status = "init"),
    )))
  }

  @Test
  fun historicalCardDoesNotFollowAnUndatedOptimisticMessage() {
    val visible = listOf(message("old", 100, "user", "old"), message("new", null, "user", "new"))
    assertEquals(listOf("old", "browser-input-form-email", "new"), place(visible))
  }
}
