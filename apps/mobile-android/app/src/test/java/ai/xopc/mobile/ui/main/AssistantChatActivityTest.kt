package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AssistantWork
import org.junit.Assert.assertEquals
import org.junit.Test

class AssistantChatActivityTest {
  @Test
  fun filtersWorkingTasksAndAdvancesCarouselSlides() {
    val running = AssistantWork("t-run", "Compare foldables", "running", "running", false, 1L)
    val queued = AssistantWork("t-queue", "Draft launch summary", "queued", "queued", false, 2L)
    val attention = AssistantWork("t-attn", "Approve deployment", "waiting_user", "waiting_user", true, 3L)
    val done = AssistantWork("t-done", "Done work", "completed", "completed", false, 4L)
    val all = listOf(running, queued, attention, done)

    val working = assistantChatWorkingItems(all)
    assertEquals(listOf("t-run", "t-queue"), working.map { it.id })
    assertEquals(1, assistantChatAttentionCount(all))
    assertEquals(1, assistantChatNextSlideIndex(0, working.size))
    assertEquals(0, assistantChatNextSlideIndex(1, working.size))
    assertEquals(0, assistantChatNextSlideIndex(0, 1))
  }

  @Test
  fun cachesAssistantWorkSnapshotAcrossReturnTransitions() {
    AssistantChatActivityCache.clear()
    val running = AssistantWork("t-run", "Deep research", "running", "running", false, 10L)
    val snapshot = AssistantActivitySnapshot(current = listOf(running), inboxPendingCount = 2)
    AssistantChatActivityCache.put("ada-conv-1", snapshot)
    assertEquals(snapshot, AssistantChatActivityCache.get("ada-conv-1"))
    assertEquals(null, AssistantChatActivityCache.get(""))
    AssistantChatActivityCache.clear()
    assertEquals(null, AssistantChatActivityCache.get("ada-conv-1"))
  }
}
