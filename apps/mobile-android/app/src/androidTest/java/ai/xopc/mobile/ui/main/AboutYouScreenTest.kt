package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.MemoryDocFrontmatter
import ai.xopc.mobile.gateway.MemoryDocMeta
import ai.xopc.mobile.gateway.MemoryParsedDoc
import ai.xopc.mobile.gateway.MemoryParsedEntry
import ai.xopc.mobile.gateway.MemoryParsedSection
import ai.xopc.mobile.gateway.MemoryRevision
import ai.xopc.mobile.gateway.MemoryTreeResponse
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Rule
import org.junit.Test

class AboutYouScreenTest {
  @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

  private fun sampleTree() = MemoryTreeResponse(
    memoryDir = "/tmp/.xopc/memory",
    profile = MemoryDocMeta("profile", "PROFILE.md", "profile", "关于你", "global", "", "核心画像", 10, 200, 1, 1735689600000L),
    projects = listOf(
      MemoryDocMeta("projects/xopc", "projects/xopc.md", "project", "xopc", "project", "xopc", "个人助手", 8, 160, 2, 1735689600000L),
    ),
    topics = emptyList(),
    agents = emptyList(),
    journals = emptyList(),
    recentRevisionCount = 1,
    totalEntries = 3,
    profileCharLimit = 2500,
  )

  private fun sampleRevisions() = listOf(
    MemoryRevision("rev-1", "batch-1", "profile", "PROFILE.md", "关于你", "user", "patch", "更新沟通偏好", "+ 回答先给结论", 1735689600000L, null),
  )

  private fun sampleProfileDoc() = MemoryParsedDoc(
    docId = "profile",
    relPath = "PROFILE.md",
    frontmatter = MemoryDocFrontmatter("profile", "关于你", "profile", "global", "global", "", "", "2026-12-13"),
    narrativeSummary = "你是全栈工程师，偏好简洁直接的中文回复。",
    rawMarkdown = "# 关于你\n\n## 沟通与表达\n- 回答先给结论\n",
    lineCount = 4,
    charCount = 40,
    updatedAt = 1735689600000L,
    sections = listOf(
      MemoryParsedSection(
        title = "沟通与表达",
        bodyText = "",
        entries = listOf(
          MemoryParsedEntry("k1", "profile", "沟通与表达", null, true, false, null, "explicit", null, "- 📌 回答先给结论", "回答先给结论"),
        ),
      ),
    ),
  )

  @Test fun showsPortraitNotebooksAndThreeTabs() {
    rule.setContent {
      AboutYouScreen(
        gatewayId = "gateway",
        repository = null,
        insets = PaddingValues(),
        onBack = {},
        initialTree = sampleTree(),
        initialProfileDoc = sampleProfileDoc(),
        initialRevisions = sampleRevisions(),
      )
    }
    rule.onNodeWithTag("about-you-screen").assertExists()
    rule.onNodeWithText(rule.activity.getString(R.string.memory_portrait_title)).assertExists()
    rule.onNodeWithText("回答先给结论").assertExists()
    rule.onNodeWithTag("about-you-menu").performClick()
    rule.onNodeWithTag("about-you-tab-timeline").performClick()
    rule.onNodeWithText("更新沟通偏好").assertExists()
    rule.onNodeWithTag("about-you-menu").performClick()
    rule.onNodeWithTag("about-you-tab-settings").performClick()
    rule.onNodeWithText(rule.activity.getString(R.string.memory_consolidate_button)).assertExists()
  }

  @Test fun togglesGlobalSearchBar() {
    rule.setContent {
      AboutYouScreen(
        gatewayId = "gateway",
        repository = null,
        insets = PaddingValues(),
        onBack = {},
        initialTree = sampleTree(),
        initialProfileDoc = sampleProfileDoc(),
      )
    }
    rule.onNodeWithTag("about-you-search-toggle").performClick()
    rule.onNodeWithTag("about-you-search").assertExists()
    rule.onNodeWithTag("about-you-search-toggle-close").performClick()
    rule.onNodeWithTag("about-you-search").assertDoesNotExist()
  }
}
