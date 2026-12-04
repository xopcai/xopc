package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AssistantWork
import org.junit.Assert.assertEquals
import org.junit.Test

class AssistantChatActivityTest {
  @Test
  fun filtersWorkingTasksAndAdvancesCarouselSlides() {
    val running = AssistantWork("t-run", "Compare foldables", "active", "running", "running", false, 1L)
    val queued = AssistantWork("t-queue", "Draft launch summary", "active", "queued", "queued", false, 2L)
    val attention = AssistantWork("t-attn", "Approve deployment", "active", "needsUser", "running", true, 3L)
    val done = AssistantWork("t-done", "Done work", "closed", "completed", "completed", false, 4L)
    val all = listOf(running, queued, attention, done)

    val working = assistantChatWorkingItems(all)
    assertEquals(listOf("t-run", "t-queue"), working.map { it.id })
    assertEquals(1, assistantChatAttentionCount(all, pendingAttention = 0))
    assertEquals(3, assistantChatAttentionCount(all, pendingAttention = 3))
    assertEquals(1, assistantChatNextSlideIndex(0, working.size))
    assertEquals(0, assistantChatNextSlideIndex(1, working.size))
    assertEquals(0, assistantChatNextSlideIndex(0, 1))
  }
}
