package ai.xopc.mobile.gateway

import org.junit.Assert.*
import org.junit.Test

class ProgressTaskManagementTest {
  private val task = ProgressTask(
    id = "task",
    title = "Task",
    body = "",
    status = "waiting_user",
    updatedAt = 1,
    closedAt = null,
    projectId = null,
    version = 3,
    allowedCommands = listOf("resume", "complete", "cancel"),
  )

  @Test fun displayStatusAndLifecycleFlagsFollowSixStateContract() {
    assertEquals("waiting_user", task.displayStatus)
    assertTrue(task.needsUserAttention)
    assertTrue(task.canResume)
    assertFalse(task.isClosed)
    assertFalse(task.isTerminal)

    val failed = task.copy(status = "failed", allowedCommands = listOf("resume", "start", "cancel"))
    assertTrue(failed.needsUserAttention)
    assertTrue(failed.canResume)
    assertTrue(failed.isTerminal)
    assertFalse(failed.isClosed)

    val completed = task.copy(status = "completed", allowedCommands = listOf("reopen"))
    assertFalse(completed.needsUserAttention)
    assertFalse(completed.canResume)
    assertTrue(completed.isTerminal)
    assertTrue(completed.isClosed)

    val pausedWithWait = task.copy(
      status = "waiting_user",
      pausedWaitId = "wait-1",
      allowedCommands = listOf("resolve_wait", "complete", "cancel"),
    )
    assertTrue(pausedWithWait.canResume)
  }

  private fun detail(version: Int = 4, status: String = "running"): String = """
    {"ok":true,"status":"$status","task":{"id":"task","title":"Task","status":"$status","updatedAt":20,"version":$version,
      "latestContractVersion":1,"contract":{"objective":"Work","expectedOutputs":[],"constraints":[],"outputDestinations":[]}},
      "presentation":{"status":"$status","reason":"Working on task"},
      "allowedCommands":["complete","cancel","add_wait"],
      "runs":[{"id":"run","status":"running","contractVersion":1}],"waits":[],
      "receipts":[{"runId":"previous","summary":"Existing result","finalizedAt":10,"remainingWork":["Next step"]}]}
  """.trimIndent()

  @Test fun commandReloadsFullDetailInsteadOfReplacingItWithPartialAcknowledgement() {
    val calls = mutableListOf<Triple<String, String, String>>()
    val partial = """{"ok":true,"task":{"id":"task","version":4}}"""
    val result = ProgressRepository.commandAndReloadTask("task", 3, "command-body") { path, method, body ->
      calls += Triple(path, method, body)
      if (method == "POST") partial else detail()
    }
    assertEquals(listOf(Triple("/api/tasks/task/commands", "POST", "command-body"),
      Triple("/api/tasks/task", "GET", "")), calls)
    assertEquals(4, result.version)
    assertEquals("running", result.status)
    assertEquals("running", result.displayStatus)
    assertEquals("Working on task", result.presentationReason)
    assertTrue(result.hasActiveExecution)
    assertEquals("Existing result", result.latestResult)
    assertEquals(listOf("Next step"), result.remainingWork)
  }

  @Test fun ergonomicResumeAndCancelReloadFullDetail() {
    val calls = mutableListOf<Triple<String, String, String>>()
    val result = ProgressRepository.postAndReloadTask("task", 3, "/api/tasks/task/resume", """{"idempotencyKey":"k1"}""") { path, method, body ->
      calls += Triple(path, method, body)
      if (method == "POST") """{"ok":true,"task":{"id":"task","version":4},"status":"running"}"""
      else detail(version = 4, status = "running")
    }
    assertEquals(listOf(
      Triple("/api/tasks/task/resume", "POST", """{"idempotencyKey":"k1"}"""),
      Triple("/api/tasks/task", "GET", ""),
    ), calls)
    assertEquals("running", result.status)
    assertEquals(4, result.version)
  }

  @Test fun commandDoesNotRepeatTheMutationWhenReloadFails() {
    val methods = mutableListOf<String>()
    val failure = runCatching {
      ProgressRepository.commandAndReloadTask("task", 3, "command-body") { _, method, _ ->
        methods += method
        if (method == "POST") """{"ok":true,"task":{"id":"task","version":4}}"""
        else throw IllegalStateException("Read unavailable")
      }
    }.exceptionOrNull()
    assertEquals("Read unavailable", failure?.message)
    assertEquals(listOf("POST", "GET"), methods)
  }

  @Test fun commandRejectsStaleOrMismatchedReadResults() {
    for (read in listOf(detail(3), detail().replace("\"id\":\"task\"", "\"id\":\"other\""))) {
      val failure = runCatching {
        ProgressRepository.commandAndReloadTask("task", 3, "command-body") { _, method, _ ->
          if (method == "POST") """{"ok":true,"task":{"id":"task","version":4}}""" else read
        }
      }.exceptionOrNull()
      assertEquals("MISMATCHED_PROGRESS_TASK", failure?.message)
    }
  }

  @Test fun failedCommandDoesNotFetchOrOverwriteDetail() {
    val methods = mutableListOf<String>()
    val failure = runCatching {
      ProgressRepository.commandAndReloadTask("task", 3, "command-body") { _, method, _ ->
        methods += method
        throw IllegalStateException("HTTP_409")
      }
    }.exceptionOrNull()
    assertEquals("HTTP_409", failure?.message)
    assertEquals(listOf("POST"), methods)
  }
}
