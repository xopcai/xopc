package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ContextDelegatedTask
import ai.xopc.mobile.gateway.ContextEnvironment
import ai.xopc.mobile.gateway.ContextWorkItem
import ai.xopc.mobile.gateway.ConversationContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatHeaderChromeTest {

  @Test
  fun formatsModelSubtitleWithThinkingAndFastMode() {
    assertEquals(
      "Claude Sonnet 4.5 · 高 ⚡",
      chatModelSubtitle("Claude Sonnet 4.5", "levels", "high", isFastEnabled = true, isZh = true),
    )
    assertEquals(
      "GPT-5",
      chatModelSubtitle("GPT-5", "levels", "off", isFastEnabled = false, isZh = false),
    )
    assertEquals(
      "GPT-5 · Med",
      chatModelSubtitle("GPT-5", "toggle", "medium", isFastEnabled = false, isZh = false),
    )
    assertNull(chatModelSubtitle("", "levels", "high", isFastEnabled = true, isZh = true))
  }

  @Test
  fun contextStripOmitsCasualChatsAndSurfacesProjectTaskAndWorktree() {
    assertNull(chatContextStrip(null, null, isZh = true))
    assertNull(
      chatContextStrip(
        ConversationContext(
          conversationId = "c1",
          project = null,
          task = null,
          environment = ContextEnvironment("local_checkout", "/tmp", true, "main"),
          sources = emptyList(),
          sourcesHasMore = false,
          unavailableSections = emptyList(),
          workingDirectoryLocked = false,
        ),
        null,
        isZh = true,
      ),
    )

    val projectTask = chatContextStrip(
      ConversationContext(
        conversationId = "c2",
        project = ContextWorkItem("p1", "xopc"),
        task = ContextWorkItem("t1", "优化顶栏", "waiting_user"),
        environment = ContextEnvironment("managed_worktree", "/tmp", true, "feat/header"),
        sources = emptyList(),
        sourcesHasMore = false,
        unavailableSections = emptyList(),
        workingDirectoryLocked = true,
      ),
      null,
      isZh = true,
    )!!
    assertTrue(projectTask.hasProject)
    assertEquals("xopc", projectTask.projectTitle)
    assertEquals("优化顶栏 · 待你处理", projectTask.taskText)
    assertTrue(projectTask.needsAttention)
    assertNull(projectTask.environmentTag)

    val delegated = chatContextStrip(
      ConversationContext(
        conversationId = "c3",
        project = ContextWorkItem("p1", "xopc"),
        task = null,
        environment = null,
        sources = emptyList(),
        sourcesHasMore = false,
        unavailableSections = emptyList(),
        workingDirectoryLocked = true,
        delegatedTasks = listOf(
          ContextDelegatedTask("t1", "A", "running", "running"),
          ContextDelegatedTask("t2", "B", "waiting_user", null),
        ),
        delegatedTaskCount = 2,
      ),
      null,
      isZh = true,
    )!!
    assertEquals("2 项任务 · 1 待处理", delegated.taskText)
    assertTrue(delegated.needsAttention)
    assertTrue(delegated.isTaskActive)

    val worktree = chatContextStrip(
      ConversationContext(
        conversationId = "c4",
        project = ContextWorkItem("p1", "xopc"),
        task = null,
        environment = ContextEnvironment("managed_worktree", "/tmp", true, "feat/mobile"),
        sources = emptyList(),
        sourcesHasMore = false,
        unavailableSections = emptyList(),
        workingDirectoryLocked = true,
      ),
      null,
      isZh = false,
    )!!
    assertEquals("Worktree · feat/mobile", worktree.environmentTag)
  }

  @Test
  fun deduplicatesRuntimeBadgeWhenIncludedInAgentName() {
    assertFalse(shouldShowRuntimeBadge("Claude Code", "Claude"))
    assertTrue(shouldShowRuntimeBadge("前端专家", "Claude"))
    assertFalse(shouldShowRuntimeBadge("主助理", null))
  }

  @Test
  fun shortensModelNamesForCompactHeader() {
    assertEquals("Sonnet 4.6", shortModelName("Claude Sonnet 4.6"))
    assertEquals("Opus 4.5", shortModelName("Claude Opus 4.5 (20250514)"))
    assertEquals("Sonnet 3.7", shortModelName("Claude 3.7 Sonnet (Thinking)"))
    assertEquals("Sonnet 4.5", shortModelName("Anthropic: Claude Sonnet 4.5"))
    assertEquals("sonnet-4-6", shortModelName("anthropic/claude-sonnet-4-6-20260514"))
    assertEquals("sonnet-3.5", shortModelName("openrouter/anthropic/claude-3.5-sonnet:free"))
    assertEquals("GPT-5.4", shortModelName("GPT-5.4"))
    assertEquals("GPT-5.4 Mini", shortModelName("OpenAI GPT-5.4 Mini (Preview)"))
    assertEquals("gpt-5.4", shortModelName("openai/gpt-5.4-2025-04-14"))
    assertEquals("Gemini 2.5 Pro", shortModelName("Google Gemini 2.5 Pro Preview"))
    assertEquals("gemini-2.5-pro", shortModelName("google/gemini-2.5-pro-preview-06-05"))
    assertEquals("Grok 4", shortModelName("xAI Grok 4"))
    assertEquals("MiniMax M2.5", shortModelName("MiniMax M2.5"))
    assertEquals("标准", shortModelName("标准"))
    assertEquals("Standard", shortModelName("Standard"))
    assertNull(shortModelName("   "))
    assertNull(shortModelName(null))
  }

  @Test
  fun splitsModelSubtitlePartsAndFormatsHeaderIdentityWithTitleOnly() {
    val parts = chatModelSubtitleParts("Claude Sonnet 4.6", "levels", "medium", isFastEnabled = true, isZh = true)
    assertEquals(ChatHeaderModelParts("Claude Sonnet 4.6", "· 中 ⚡"), parts)

    val fastOnly = chatModelSubtitleParts("GPT-5.4", "levels", "off", isFastEnabled = true, isZh = true)
    assertEquals(ChatHeaderModelParts("GPT-5.4", "⚡"), fastOnly)
    assertEquals("GPT-5.4 ⚡", fastOnly?.fullText)

    val defaultTitled = chatHeaderIdentity(
      conversationTitle = "重构移动端导航方案",
      isDraft = false,
      agentId = "main",
      defaultAgentId = "main",
      agentName = "主助理",
      runtimeBadge = null,
      modelParts = parts,
      isZh = true,
    )
    assertEquals("重构移动端导航方案", defaultTitled.primaryText)
    assertNull(defaultTitled.secondaryText)
    assertEquals("Sonnet 4.6", defaultTitled.modelName)
    assertEquals("重构移动端导航方案", defaultTitled.accessibilitySummary)

    val expertTitled = chatHeaderIdentity(
      conversationTitle = "重构移动端导航方案",
      isDraft = false,
      agentId = "architect",
      defaultAgentId = "main",
      agentName = "架构专家",
      runtimeBadge = "Claude",
      modelParts = parts,
      isZh = true,
    )
    assertEquals("重构移动端导航方案", expertTitled.primaryText)
    assertNull(expertTitled.secondaryText)
    assertEquals("Sonnet 4.6", expertTitled.modelName)
    assertEquals("重构移动端导航方案", expertTitled.accessibilitySummary)

    val draft = chatHeaderIdentity(
      conversationTitle = "新对话",
      isDraft = true,
      agentId = "architect",
      defaultAgentId = "main",
      agentName = "架构专家",
      runtimeBadge = "Claude",
      modelParts = parts,
      isZh = true,
    )
    assertEquals("架构专家", draft.primaryText)
    assertNull(draft.secondaryText)
    assertEquals("Sonnet 4.6", draft.modelName)
    assertEquals("架构专家", draft.accessibilitySummary)

    val fallbackZh = chatHeaderIdentity(
      conversationTitle = null,
      isDraft = true,
      agentId = "main",
      defaultAgentId = "main",
      agentName = "主助理",
      runtimeBadge = null,
      modelParts = null,
      isZh = true,
    )
    assertEquals("新对话", fallbackZh.primaryText)
    assertNull(fallbackZh.secondaryText)
    assertNull(fallbackZh.modelName)
    assertEquals("新对话", fallbackZh.accessibilitySummary)

    val fallbackEn = chatHeaderIdentity(
      conversationTitle = null,
      isDraft = true,
      agentId = "main",
      defaultAgentId = "main",
      agentName = "Main",
      runtimeBadge = null,
      modelParts = null,
      isZh = false,
    )
    assertEquals("New chat", fallbackEn.primaryText)
    assertNull(fallbackEn.secondaryText)
    assertNull(fallbackEn.modelName)
    assertEquals("New chat", fallbackEn.accessibilitySummary)
  }
}
