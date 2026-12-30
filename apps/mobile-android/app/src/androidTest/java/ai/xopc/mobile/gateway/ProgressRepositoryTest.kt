package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ProgressRepositoryTest {
  @Test fun parsesTaskPageAndRejectsUnknownStatus() {
    val raw = """{"ok":true,"total":2,"items":[{"task":{"id":"task-1","title":"Build",
      "status":"completed","body":"Done","updatedAt":10,"closedAt":11,"version":2},
      "status":"completed","presentation":{"status":"completed"}}]}"""
    val page = ProgressRepository.parseTasks(raw)
    assertEquals(2, page.total)
    assertEquals("completed", page.items.single().status)
    assertEquals(11L, page.items.single().closedAt)
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseTasks(raw.replace("\"completed\"", "\"unknown\""))
    }
  }

  @Test fun detailRequiresMatchingIdentityAndKeepsDisplayFields() {
    val raw = """{"ok":true,"status":"waiting_user","task":{"id":"task-2","title":"Review","status":"waiting_user",
      "body":"Check outputs","priority":"high","projectId":"project-1","updatedAt":42,"version":3,
      "contract":{"expectedOutputs":["comparison.md"]}},
      "presentation":{"status":"waiting_user","reason":"Confirm the budget"},
      "attention":[{"kind":"input_required","summary":"Confirm the budget"}],
      "allowedCommands":["complete","cancel"]}"""
    val task = ProgressRepository.parseTaskDetail("task-2", raw)
    assertEquals("waiting_user", task.status)
    assertEquals("project-1", task.projectId)
    assertEquals("high", task.priority)
    assertEquals(listOf("Confirm the budget"), task.attention)
    assertEquals(listOf("comparison.md"), task.expectedOutputs)
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseTaskDetail("another-task", raw)
    }
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseTaskDetail("task-2", raw, minimumVersion = 4)
    }
  }

  @Test fun taskPatchMustConfirmIdentityAndNewVersion() {
    val raw = """{"ok":true,"task":{"id":"task-2","title":"Edited","status":"queued",
      "updatedAt":22,"version":4}}"""
    assertEquals("Edited", ProgressRepository.parseTaskUpdate("task-2", 3, raw).title)
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseTaskUpdate("other", 3, raw)
    }
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseTaskUpdate("task-2", 4, raw)
    }
  }

  @Test fun projectAndCreateResponsesRequireIdentity() {
    val detail = """{"ok":true,"project":{"id":"project-1","name":"Alpha","status":"active",
      "defaultAgentId":"research","workspaceRoot":"/work/alpha","executionMode":"managed_worktree"}}"""
    assertEquals("Alpha", ProgressRepository.parseProjectDetail("project-1", detail).name)
    assertEquals("research", ProgressRepository.parseProjectDetail("project-1", detail).defaultAgentId)
    assertEquals("/work/alpha", ProgressRepository.parseProjectDetail("project-1", detail).workspaceRoot)
    assertEquals("managed_worktree", ProgressRepository.parseProjectDetail("project-1", detail).executionMode)
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseProjectDetail("project-2", detail)
    }
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseProjectDetail("project-1", detail.replace("managed_worktree", "unknown"))
    }
    val created = """{"ok":true,"task":{"id":"task-new","title":"New","status":"queued",
      "projectId":"project-1","updatedAt":10,"version":1}}"""
    assertEquals("task-new", ProgressRepository.parseTaskCreate(created).id)
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseTaskCreate(created.replace("\"version\":1", "\"version\":0"))
    }
  }

  @Test fun projectSessionsKeepConversationRowsButExcludeTaskOrigins() {
    val raw = """{"ok":true,"sessions":[
      {"key":"11111111-1111-4111-8111-111111111111","displayName":"Planning","messageCount":4},
      {"key":"22222222-2222-4222-8222-222222222222","name":"Task chat","messageCount":2,
        "customData":{"origin":"task"}}]}"""
    val sessions = ProgressRepository.parseProjectSessions(raw)
    assertEquals(1, sessions.size)
    assertEquals("Planning", sessions.single().title)
    assertEquals(4, sessions.single().messageCount)
    assertThrows(IllegalArgumentException::class.java) {
      ProgressRepository.parseProjectSessions(raw.replace("\"messageCount\":4", "\"messageCount\":-1"))
    }
  }

  @Test fun taskDetailsKeepEditableContent() {
    val title = "T".repeat(300)
    val body = "Body ".repeat(1000)
    val raw = org.json.JSONObject().put("ok", true)
      .put("status", "waiting_user")
      .put("task", org.json.JSONObject()
        .put("id", "task-1").put("title", title).put("body", body).put("status", "waiting_user")
        .put("version", 3).put("updatedAt", 4).put("dueAt", 12345))
      .put("presentation", org.json.JSONObject().put("status", "waiting_user"))
      .put("allowedCommands", org.json.JSONArray(listOf("resume", "complete", "cancel")))
      .put("waits", org.json.JSONArray("""[{"id":"wait","kind":"paused","status":"active"}]"""))
      .put("runs", org.json.JSONArray("""[{"id":"run","status":"running","version":2}]"""))
      .put("receipts", org.json.JSONArray("""[{"runId":"run","summary":"Result","finalizedAt":9,"remainingWork":["Gap"]}]"""))
    val task = ProgressRepository.parseTaskDetail("task-1", raw.toString())
    assertEquals(title, task.title)
    assertEquals(body, task.body)
    assertEquals(12345L, task.dueAt)
    assertEquals("waiting_user", task.displayStatus)
    assertEquals("wait", task.pausedWaitId)
    assertEquals("run", task.activeRunId)
    assertEquals(2, task.activeRunVersion)
    assertEquals("Result", task.latestResult)
    assertEquals(listOf("Gap"), task.remainingWork)
    assertTrue(task.canResume)
  }
}
