package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ModelSettingsMappingTest {
  @Test
  fun allKnownTaskIntentsAndUsesHaveLabelsAndIcons() {
    val expectedTasks = listOf(
      "fast",
      "suggestion",
      "reasoning",
      "coding",
      "review",
      "vision",
      "understanding",
      "browser",
    )
    for (task in expectedTasks) {
      assertNotNull("Missing label for task '$task'", modelRouteLabelRes(task, isTask = true))
      assertNotNull("Missing icon for task '$task'", modelRouteIcon(task))
    }
    assertEquals(R.string.ms_browser, modelRouteLabelRes("browser", isTask = true))
    assertEquals(R.drawable.action_browser_preview, modelRouteIcon("browser"))

    val expectedUses = listOf(
      "chat",
      "background",
      "vision",
      "image",
      "transcription",
      "speech",
      "conversation",
      "video",
      "music",
    )
    for (use in expectedUses) {
      assertNotNull("Missing label for use '$use'", modelRouteLabelRes(use, isTask = false))
      assertNotNull("Missing icon for use '$use'", modelRouteIcon(use))
    }
  }

  @Test
  fun unknownFutureKeysFallBackSafelyWithoutThrowing() {
    assertNull(modelRouteLabelRes("future_unknown_intent", isTask = true))
    assertNull(modelRouteLabelRes("future_unknown_use", isTask = false))
    assertEquals(R.drawable.action_task_list, modelRouteIcon("future_unknown_intent"))
  }
}
