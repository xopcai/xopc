package ai.xopc.mobile.gateway

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class UserModelRepositoryTest {
  @Test fun parsesMemoryTreeAndDocuments() {
    val tree = MemoryRepository.parseTree("""{
      "memoryDir":"/Users/demo/.xopc/memory",
      "profile":{"docId":"profile","relPath":"PROFILE.md","kind":"profile","title":"关于你","scopeType":"global","scopeId":"","summary":"核心画像","lineCount":10,"charCount":200,"entryCount":3,"updatedAt":1735689600000},
      "projects":[{"docId":"projects/xopc","relPath":"projects/xopc.md","kind":"project","title":"xopc","scopeType":"project","scopeId":"xopc","summary":"个人助手","lineCount":8,"charCount":150,"entryCount":2,"updatedAt":1735689600000}],
      "topics":[],
      "agents":[],
      "journals":[],
      "recentRevisionCount":1,
      "totalEntries":5,
      "profileCharLimit":2500
    }""")
    assertEquals("/Users/demo/.xopc/memory", tree.memoryDir)
    assertEquals("profile", tree.profile?.docId)
    assertEquals(1, tree.projects.size)
    assertEquals("xopc", tree.projects[0].title)
    assertEquals(5, tree.totalEntries)
  }

  @Test fun parsesMemoryDocWithSectionsAndEntries() {
    val doc = MemoryRepository.parseDoc(JSONObject("""{
      "docId":"profile",
      "relPath":"PROFILE.md",
      "frontmatter":{"id":"profile","title":"关于你","kind":"profile","scope":"global","scopeType":"global","scopeId":"","summary":"","updated":"2026-12-13"},
      "narrativeSummary":"你是全栈工程师，偏好简洁直接的中文回复。",
      "rawMarkdown":"# 关于你\n\n## 沟通与表达\n- 回答简洁直接\n",
      "lineCount":4,
      "charCount":40,
      "updatedAt":1735689600000,
      "sections":[
        {
          "title":"沟通与表达",
          "bodyText":"",
          "entries":[
            {
              "entryKey":"k1",
              "docId":"profile",
              "sectionTitle":"沟通与表达",
              "entryDate":null,
              "pinned":true,
              "isHardRule":false,
              "checked":null,
              "origin":"explicit",
              "sourceRef":"xopc://chat/c1",
              "rawText":"- 📌 回答简洁直接",
              "cleanText":"回答简洁直接"
            }
          ]
        }
      ]
    }"""))
    assertEquals("profile", doc.docId)
    assertEquals("你是全栈工程师，偏好简洁直接的中文回复。", doc.narrativeSummary)
    assertEquals(1, doc.sections.size)
    assertEquals("沟通与表达", doc.sections[0].title)
    val entry = doc.sections[0].entries.single()
    assertEquals("k1", entry.entryKey)
    assertEquals("回答简洁直接", entry.cleanText)
    assertEquals("explicit", entry.origin)
    assertEquals(true, entry.pinned)
  }
}
