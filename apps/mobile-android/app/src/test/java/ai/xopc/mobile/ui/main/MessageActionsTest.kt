package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageActionsTest {
  @Test fun extractsMultipleNonemptyFencedBlocksWithoutLanguageLabels() {
    assertEquals("val x = 1\n\nprint(x)", extractMarkdownCodeBlocks(
      "Intro\n```kotlin\n val x = 1 \n```\n```\n \n```\n```python\nprint(x)\n```"))
  }

  @Test fun noFenceHasNoCopyCodeAction() {
    assertEquals("", extractMarkdownCodeBlocks("Only a `small inline sample`."))
  }

  @Test fun extractsLinksAndRoutesOnlySupportedInternalDestinations() {
    assertEquals(listOf(MessageMarkdownLink("Task", "/tasks/task-1")),
      extractMessageMarkdownLinks("Open [Task](/tasks/task-1)"))
    assertEquals("task", messageLinkTarget("xopc://open?kind=task&id=task-1")?.kind)
    assertEquals("task-detail", messageLinkTarget("xopc://open?kind=task&id=task-1&view=detail")?.kind)
    assertEquals("task", messageLinkTarget("xopc://open?kind=task&id=task-1&view=chat")?.kind)
    assertEquals("note-1", messageLinkTarget("#/notes/note-1")?.id)
    assertNull(messageLinkTarget("/notes/../secret"))
    assertNull(messageLinkTarget("javascript:alert(1)"))
    assertEquals("language", messageLinkTarget("xopc://settings/language")?.id)
    assertEquals("appearance", messageLinkTarget("#/settings/appearance")?.id)
    assertEquals("", messageLinkTarget("/settings")?.id)
    assertEquals("automation-run", messageLinkTarget("#/automations?run=run-1")?.kind)
    assertEquals("https://example.com/mcp",
      messageLinkTarget("xopc://capabilities/mcp?id=example&url=https%3A%2F%2Fexample.com%2Fmcp")?.summary)
    assertNull(messageLinkTarget("xopc://capabilities/mcp?id=example&url=http%3A%2F%2Fexample.com"))
    assertNull(messageLinkTarget("xopc://open?kind=settings&id=capabilities/plugins"))
    assertNull(messageLinkTarget("/capabilities/plugins"))
    assertNull(messageLinkTarget("/settings/not-a-section"))
    assertNull(messageLinkTarget("/notes/%2fsecret"))
    assertNull(messageLinkTarget("//external.example/settings/language"))
    assertEquals("", messageLinkTarget("xopc://open?kind=settings")?.id)
    assertNull(messageLinkTarget("xopc://open?"))
    assertNull(messageLinkTarget("xopc://user@open?kind=task&id=task-1"))
    assertNull(messageLinkTarget("xopc://open:8080?kind=task&id=task-1"))
    assertEquals("file-1", messageLinkTarget("xopc-file:file-1")?.id)
    assertNull(messageLinkTarget("xopc-file:.."))
    assertNull(messageLinkTarget("xopc-file:."))
    assertNull(messageLinkTarget("xopc-file:file-1?token=1"))
    assertNull(messageLinkTarget("xopc-file:file-1#frag"))
    assertEquals("src/main.kt", messageLinkTarget("xopc://workspace/file?path=src%2Fmain.kt")?.id)
    assertNull(messageLinkTarget("xopc://workspace/file?path=%2Fetc%2Fpasswd"))
    assertNull(messageLinkTarget("xopc://workspace/file?path=src%2F.%2Fmain.kt"))
    assertNull(messageLinkTarget("xopc://workspace/file?path=src%2F%2Fmain.kt"))
    val reportUrl = "file:///Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html"
    val reportTarget = messageLinkTarget(reportUrl)
    assertEquals("workspace_file", reportTarget?.kind)
    assertEquals("/Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html", reportTarget?.id)
    assertEquals("2026-12-10-browser-engine-comparison-codeact.html", reportTarget?.title)
    assertEquals("/Users/me/My Report.xlsx", messageLinkTarget("file://localhost/Users/me/My%20Report.xlsx")?.id)
    assertEquals("C:/Users/me/My Report.xlsx", messageLinkTarget("file:///C:/Users/me/My%20Report.xlsx")?.id)
    assertEquals("/Users/me/app.ts", messageLinkTarget("file:///Users/me/app.ts#L42")?.id)
    assertEquals("/Users/me/app.ts", messageLinkTarget("file:///Users/me/app.ts:42")?.id)
    assertEquals("/Users/me/c++.md", messageLinkTarget("file:///Users/me/c++.md")?.id)
    assertTrue(isValidResolvableFilePath("/Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html"))
    assertFalse(isValidResolvableFilePath("/etc/passwd"))
    assertFalse(externalMessageLink(reportUrl))
    listOf(
      "file:///etc/passwd",
      "file:///private",
      "file:///Users/me/../secret.html",
      "file:///Users/me/./a.html",
      "file:///Users/me//a.html",
      "file:///api/files/a.html",
      "file:///xopc/workspace/a.html",
      "file://evil.test/Users/me/a.html",
      "file://user@localhost/Users/me/a.html",
      "file://localhost:8080/Users/me/a.html",
      "file:///Users/me/a.html?token=1",
      "file:///Users/me/a.html#section",
      "file:///Users/me/%ZZ.html",
      "file:///Users/me/a.html/",
    ).forEach { assertNull("Expected $it to be rejected", messageLinkTarget(it)) }
  }

  @Test fun bareAbsoluteLocalPathsResolveForMarkdownImagesAndRejectUnsafeTargets() {
    val imagePath = "/Users/micjoyce/.gemini/antigravity-cli/brain/conv-1/kitten_3_meadow_butterfly.jpg"
    val target = messageLinkTarget(imagePath)
    assertEquals("workspace_file", target?.kind)
    assertEquals(imagePath, target?.id)
    assertEquals("kitten_3_meadow_butterfly.jpg", target?.title)

    val media = markdownImageToConversationMedia(imagePath, "花丛扑蝶的三花小猫")
    assertEquals("", media.uri)
    assertEquals(imagePath, media.workspaceRelativePath)
    assertEquals("花丛扑蝶的三花小猫", media.name)
    assertTrue(isValidResolvableFilePath(imagePath))

    assertEquals("/Users/me/My Report.png", messageLinkTarget("/Users/me/My Report.png")?.id)
    assertEquals("/Users/me/My Report.png", messageLinkTarget("</Users/me/My Report.png>")?.id)
    assertEquals("/Users/me/My Report.png", messageLinkTarget("/Users/me/My%20Report.png")?.id)
    assertEquals("C:/Users/me/My Report.webp", messageLinkTarget("C:/Users/me/My Report.webp")?.id)
    assertEquals("~/Pictures/cat.avif", messageLinkTarget("~/Pictures/cat.avif")?.id)
    assertTrue(isValidResolvableFilePath("~/Pictures/cat.avif"))
    assertEquals("/Users/me/app.ts", messageLinkTarget("/Users/me/app.ts#L42")?.id)
    assertEquals("/Users/me/app.ts", messageLinkTarget("/Users/me/app.ts:42")?.id)
    assertEquals("note", messageLinkTarget("/notes/report.md")?.kind)

    listOf(
      "/etc/passwd",
      "/private",
      "/Users/me/../secret.jpg",
      "/Users/me/./a.jpg",
      "/Users/me//a.jpg",
      "/api/files/a.jpg",
      "/xopc/workspace/a.jpg",
      "/Users/me/a.jpg?token=1",
      "/Users/me/a.jpg#section",
      "/Users/me/%ZZ.jpg",
      "/Users/me/a.jpg/",
      "#/Users/me/a.jpg",
      "//evil.test/a.jpg",
      "~/../secret.jpg",
    ).forEach { assertNull("Expected $it to be rejected", messageLinkTarget(it)) }
  }

  @Test fun messagePreviewThresholdsMatchHarmonyHistoryRules() {
    assertEquals(4, messagePreviewLineLimit("user"))
    assertEquals(8, messagePreviewLineLimit("assistant"))
    assertFalse(messageNeedsPreview("assistant", (1..8).joinToString("\n") { "第${it}行" }))
    assertTrue(messageNeedsPreview("assistant", (1..9).joinToString("\n") { "第${it}行" }))
    assertFalse(messageNeedsPreview("user", (1..4).joinToString("\n") { "第${it}行" }))
    assertTrue(messageNeedsPreview("user", (1..5).joinToString("\n") { "第${it}行" }))
  }

  @Test fun messagePreviewEligibilityDefaultsOffAndRespectsSetting() {
    assertFalse(ai.xopc.mobile.theme.AppearancePreference.DEFAULT_COLLAPSE_LONG_MESSAGES)
    assertFalse(messagePreviewEligible(collapseLongMessages = false, messageId = "old", latestMessageId = "latest", isPersisted = true))
    assertTrue(messagePreviewEligible(collapseLongMessages = true, messageId = "old", latestMessageId = "latest", isPersisted = true))
    assertFalse(messagePreviewEligible(collapseLongMessages = true, messageId = "latest", latestMessageId = "latest", isPersisted = true))
    assertFalse(messagePreviewEligible(collapseLongMessages = true, messageId = "old", latestMessageId = "latest", isPersisted = false))
  }
}
