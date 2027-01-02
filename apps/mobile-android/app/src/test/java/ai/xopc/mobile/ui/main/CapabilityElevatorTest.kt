package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.CapabilityItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CapabilityElevatorTest {
  @Test
  fun connectionSectionsGroupInstalledFirstAndKeepCustomLast() {
    val items = listOf(
      CapabilityItem("custom-mcp", "Custom MCP", group = "available", storeCategory = "custom", storeCategoryLabel = "其他"),
      CapabilityItem("docs-1", "腾讯文档", group = "available", storeCategory = "docs", storeCategoryLabel = "知识文档"),
      CapabilityItem("prod-1", "滴答清单", group = "available", storeCategory = "productivity", storeCategoryLabel = "效率工具"),
      CapabilityItem("docs-2", "扫描全能王", group = "available", storeCategory = "docs", storeCategoryLabel = "知识文档"),
      CapabilityItem("gmail", "Gmail", group = "connected", storeCategory = "productivity", storeCategoryLabel = "效率工具"),
      CapabilityItem("slack", "Slack", group = "attention", storeCategory = "productivity", storeCategoryLabel = "效率工具"),
      CapabilityItem("legacy", "Legacy", group = "available"),
    )

    val sections = buildConnectionElevatorSections(
      items = items,
      includeInstalledSection = true,
      installedTitle = "我的应用",
      fallbackCategoryTitle = "其他",
    )

    assertEquals(listOf("mine", "docs", "productivity", "custom"), sections.map { it.id })
    assertEquals(listOf("slack", "gmail"), sections[0].items.map { it.id })
    assertEquals(listOf("docs-1", "docs-2"), sections[1].items.map { it.id })
    assertEquals(listOf("prod-1"), sections[2].items.map { it.id })
    assertEquals(listOf("custom-mcp", "legacy"), sections[3].items.map { it.id })
  }

  @Test
  fun connectionSectionsFallBackWhenStoreCategoriesAbsent() {
    val legacy = listOf(
      CapabilityItem("gmail", "Gmail", group = "available"),
      CapabilityItem("github", "GitHub", group = "connected"),
    )
    assertTrue(buildConnectionElevatorSections(legacy, true, "My apps", "Other").isEmpty())
  }

  @Test
  fun skillStoreSectionsRespectCanonicalCategoryOrder() {
    val categories = listOf(
      "agents" to "AI 智能体",
      "ops" to "商业运营",
      "content" to "内容创作",
    )
    val items = listOf(
      CapabilityItem("s-content", "写作", group = "available", storeCategory = "content", storeCategoryLabel = "内容创作"),
      CapabilityItem("s-agents", "智能体", group = "available", storeCategory = "agents", storeCategoryLabel = "AI 智能体"),
      CapabilityItem("s-extra", "扩展", group = "available", storeCategory = "extra", storeCategoryLabel = "扩展分类"),
      CapabilityItem("s-none", "未分类", group = "available"),
    )

    val sections = buildSkillStoreElevatorSections(items, categories, "其他")
    assertEquals(listOf("agents", "content", "extra", "custom"), sections.map { it.id })
    assertEquals(listOf("AI 智能体", "内容创作", "扩展分类", "其他"), sections.map { it.title })
  }

  @Test
  fun resolveActiveSectionHandlesTopMiddleAndBottomReachability() {
    val ids = listOf("docs", "productivity", "design", "device")
    val starts = mapOf("docs" to 1, "productivity" to 5, "design" to 10, "device" to 15)

    assertEquals("docs", resolveElevatorActiveSection(ids, starts, firstVisibleItemIndex = 0, canScrollForward = true, canScrollBackward = false))
    assertEquals("productivity", resolveElevatorActiveSection(ids, starts, firstVisibleItemIndex = 7, canScrollForward = true, canScrollBackward = true))
    assertEquals("device", resolveElevatorActiveSection(ids, starts, firstVisibleItemIndex = 12, canScrollForward = false, canScrollBackward = true))
    assertEquals("docs", resolveElevatorActiveSection(ids, starts, firstVisibleItemIndex = 0, canScrollForward = false, canScrollBackward = false))
  }

  @Test
  fun agentStoreSectionsFollowCanonicalCategoryOrderAndAppendExtras() {
    val categories = listOf(
      ai.xopc.mobile.gateway.StoreAgentCategory("engineering", "工程研发"),
      ai.xopc.mobile.gateway.StoreAgentCategory("research", "研究分析"),
      ai.xopc.mobile.gateway.StoreAgentCategory("personal", "个人助理"),
    )
    fun item(slug: String, categoryId: String) = ai.xopc.mobile.gateway.StoreAgentCatalogItem(
      id = slug, name = slug, title = slug, description = "", categoryId = categoryId,
      iconUrl = null, emoji = null, version = "1.0.0", downloads = 10, author = "xopcai",
      verified = true, installed = false, installedAgentId = null, oneJob = null,
      antiJobs = emptyList(), playbooks = emptyList(), routines = emptyList(),
    )
    val sections = buildAgentStoreElevatorSections(
      items = listOf(
        item("daily-briefing", "personal"),
        item("pr-reviewer", "engineering"),
        item("legal-helper", "legal"),
        item("uncat", ""),
      ),
      categories = categories,
      fallbackCategoryTitle = "其他",
    )

    assertEquals(listOf("engineering", "personal", "legal", "custom"), sections.map { it.id })
    assertEquals(listOf("工程研发", "个人助理", "legal", "其他"), sections.map { it.title })
    assertEquals(listOf("pr-reviewer"), sections[0].items.map { it.name })
    assertEquals(listOf("daily-briefing"), sections[1].items.map { it.name })
  }
}
