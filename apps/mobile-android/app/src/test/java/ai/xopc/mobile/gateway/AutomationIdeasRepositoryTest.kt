package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationIdeasRepositoryTest {
  @Test
  fun buildsScopedAndRefreshPathsSafely() {
    assertEquals(
      "/api/automations/ideas?locale=zh&limit=3",
      buildAutomationIdeasPath("zh-CN", null, 3, refresh = false),
    )
    assertEquals(
      "/api/automations/ideas/refresh?locale=en&limit=6&projectId=proj-1",
      buildAutomationIdeasPath("en-US", "proj-1", 12, refresh = true),
    )
  }

  @Test
  fun parsesIdeasPayloadWithDraftAndCapabilities() {
    val raw = """
      {
        "ok": true,
        "payload": {
          "scope": { "kind": "workspace" },
          "catalogSource": "store",
          "personalizedCount": 1,
          "generatedAt": 1700000000000,
          "categories": [{ "id": "daily", "label": "每日节奏", "count": 1 }],
          "featured": [
            {
              "id": "personalized:project-pulse:xopc",
              "intentKey": "project_pulse:xopc",
              "source": "personalized",
              "category": "project",
              "icon": "folder",
              "title": "每周复盘 xopc",
              "summary": "汇总本周进展",
              "cadenceLabel": "每周五 17:00",
              "reason": "基于你的活跃项目 xopc",
              "prompt": "每周五汇总 xopc 进展",
              "activationMode": "quick_create",
              "draft": {
                "name": "xopc 周报",
                "cron": "0 17 * * 5",
                "tz": "Asia/Shanghai",
                "cadenceLabel": "每周五 17:00",
                "instruction": "汇总 xopc 本周进展"
              },
              "requiredCapabilities": [
                { "id": "projects", "label": "项目", "connected": true }
              ],
              "graduated": false,
              "score": 120
            }
          ],
          "catalog": []
        }
      }
    """.trimIndent()

    val parsed = parseAutomationIdeasResponse(raw)
    assertEquals("store", parsed.catalogSource)
    assertEquals(1, parsed.personalizedCount)
    assertEquals(1, parsed.featured.size)
    assertTrue(parsed.featured[0].isPersonalized)
    assertEquals("0 17 * * 5", parsed.featured[0].draft?.cron)
    assertEquals("projects", parsed.featured[0].requiredCapabilities[0].id)
  }
}
