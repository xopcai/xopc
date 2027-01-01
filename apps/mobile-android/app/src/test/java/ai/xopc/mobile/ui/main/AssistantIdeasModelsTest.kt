package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistantIdeasModelsTest {
  @Test
  fun floorsIncludeOnboardingOnlyInColdStart() {
    val cold = AssistantIdeasCatalog.floors(isZh = true, isColdStart = true)
    assertEquals(listOf("onboarding", "delegate", "follow", "schedule", "daily", "setup"), cold.map { it.id })

    val warm = AssistantIdeasCatalog.floors(isZh = true, isColdStart = false)
    assertEquals(listOf("delegate", "follow", "schedule", "daily", "setup"), warm.map { it.id })

    val en = AssistantIdeasCatalog.floors(isZh = false, isColdStart = false)
    assertEquals(listOf("delegate", "follow", "schedule", "daily", "setup"), en.map { it.id })
    assertTrue(en.all { it.items.isNotEmpty() })

    val coldIds = cold.flatMap { it.items }.map { it.id }
    assertEquals(coldIds.size, coldIds.toSet().size)
  }

  @Test
  fun initialSlotIndexAlignsWithFirstEmptySlotAndCaret() {
    val briefPrompt = "帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。"
    assertEquals(1, AssistantIdeasCatalog.initialSlotIndex(briefPrompt))
    assertEquals(briefPrompt.indexOf("「」") + 1, AssistantIdeasCatalog.caretOffset(briefPrompt))

    val allDefaultPrompt = "帮我设一个自动化：每天「早上 8:30」，整理「AI 动态」。"
    assertEquals(0, AssistantIdeasCatalog.initialSlotIndex(allDefaultPrompt))
  }

  @Test
  fun quickCollarItemsAdaptToColdStart() {
    val cold = AssistantIdeasCatalog.quickCollarItems(isZh = true, isColdStart = true)
    assertEquals(
      listOf("ada-idea-profile", "ada-idea-brief", "ada-idea-follow", "ada-idea-research"),
      cold.map { it.id },
    )
    val warm = AssistantIdeasCatalog.quickCollarItems(isZh = false, isColdStart = false)
    assertEquals(
      listOf("ada-idea-research", "ada-idea-follow", "ada-idea-brief", "ada-idea-today"),
      warm.map { it.id },
    )
  }

  @Test
  fun caretOffsetTargetsEmptyChineseAndEnglishSlots() {
    val zhPrompt = "帮我持续跟进「」，重点留意「」，有进展提醒我。"
    assertEquals(zhPrompt.indexOf("「」") + 1, AssistantIdeasCatalog.caretOffset(zhPrompt))

    val enPrompt = "Keep following up on \"\", watching for \"\"."
    assertEquals(enPrompt.indexOf("\"\"") + 1, AssistantIdeasCatalog.caretOffset(enPrompt))
  }

  @Test
  fun replaceSlotAdvancesAcrossMultipleSlotsAndCompletes() {
    val prompt = "帮我持续跟进「」，重点留意「」，有进展提醒我。"
    val first = AssistantIdeasCatalog.replaceSlot(prompt, slotIndex = 0, value = "发版验收", totalSlots = 2)
    assertEquals("帮我持续跟进「发版验收」，重点留意「」，有进展提醒我。", first.text)
    assertEquals(1, first.nextSlotIndex)

    val second = AssistantIdeasCatalog.replaceSlot(first.text, slotIndex = 1, value = "阻塞风险", totalSlots = 2)
    assertEquals("帮我持续跟进「发版验收」，重点留意「阻塞风险」，有进展提醒我。", second.text)
    assertNull(second.nextSlotIndex)
    assertEquals(second.text.length, second.caretOffset)
  }

  @Test
  fun parsePromptSegmentsHighlightsSlots() {
    val segments = AssistantIdeasCatalog.parsePromptSegments("深度调研「」并对比「已填」", emptyPlaceholder = "待填入")
    assertEquals(
      listOf(
        AssistantIdeaPromptSegment("深度调研", isSlot = false),
        AssistantIdeaPromptSegment("「待填入」", isSlot = true),
        AssistantIdeaPromptSegment("并对比", isSlot = false),
        AssistantIdeaPromptSegment("「已填」", isSlot = true),
      ),
      segments,
    )
  }
}
