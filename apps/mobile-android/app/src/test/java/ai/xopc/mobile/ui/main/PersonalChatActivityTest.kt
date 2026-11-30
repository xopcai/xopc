package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.PersonalWork
import org.junit.Assert.assertEquals
import org.junit.Test

class PersonalChatActivityTest {
  @Test
  fun filtersWorkingTasksAndAdvancesCarouselSlides() {
    val running = PersonalWork("t-run", "Compare foldables", "active", "running", "running", false, 1L)
    val queued = PersonalWork("t-queue", "Draft launch summary", "active", "queued", "queued", false, 2L)
    val attention = PersonalWork("t-attn", "Approve deployment", "active", "needsUser", "running", true, 3L)
    val done = PersonalWork("t-done", "Done work", "closed", "completed", "completed", false, 4L)
    val all = listOf(running, queued, attention, done)

    val working = personalChatWorkingItems(all)
    assertEquals(listOf("t-run", "t-queue"), working.map { it.id })
    assertEquals(1, personalChatAttentionCount(all, pendingAttention = 0))
    assertEquals(3, personalChatAttentionCount(all, pendingAttention = 3))
    assertEquals(1, personalChatNextSlideIndex(0, working.size))
    assertEquals(0, personalChatNextSlideIndex(1, working.size))
    assertEquals(0, personalChatNextSlideIndex(0, 1))
  }
}
