package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationRepository
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatTaskStripTest {
  @Test fun resolvesStatusAndFallbackOperationAcrossTaskLifecycle() {
    val created = resolveChatTaskStripPresentation(status = null, operation = "created")
    assertEquals(ChatTaskStripTone.Accent, created.tone)
    assertEquals(R.string.conversations_task_running, created.labelRes)

    val completed = resolveChatTaskStripPresentation(status = "completed", operation = "updated")
    assertEquals(ChatTaskStripTone.Success, completed.tone)
    assertEquals(R.string.conversations_task_completed, completed.labelRes)

    val review = resolveChatTaskStripPresentation(status = "waiting_user", operation = "updated")
    assertEquals(ChatTaskStripTone.Warning, review.tone)
    assertEquals(R.string.task_status_waiting_user, review.labelRes)

    val failed = resolveChatTaskStripPresentation(status = "failed", operation = "failed")
    assertEquals(ChatTaskStripTone.Danger, failed.tone)
    assertEquals(R.string.conversations_task_failed, failed.labelRes)
  }

  @Test fun parsesDeliveryOperationIntoConversationTarget() {
    val history = ConversationRepository.parseHistory(
      "11111111-1111-4111-8111-111111111111",
      """
        {"session":{"key":"11111111-1111-4111-8111-111111111111","messages":[
          {"id":"m1","role":"assistant","content":"已提交调研","deliveries":[
            {"version":2,"operation":"created","primary":{"kind":"task","id":"task-1","title":"端侧模型最新进展｜调研与对比笔记","capabilities":["open"]}}
          ]}
        ]}}
      """.trimIndent(),
    )
    val target = history.messages.single().targets.single()
    assertEquals("task", target.kind)
    assertEquals("created", target.operation)
  }
}
