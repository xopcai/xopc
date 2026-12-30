package ai.xopc.mobile.gateway

import org.json.JSONObject
import java.net.URLEncoder

data class ProgressTask(val id: String, val title: String, val body: String, val status: String,
  val updatedAt: Long, val closedAt: Long?, val projectId: String?,
  val priority: String? = null, val version: Int = 0,
  val allowedCommands: List<String> = emptyList(),
  val objective: String = "",
  val dueAt: Long? = null, val hasActiveExecution: Boolean = false,
  val activeWaitCount: Int = 0, val latestResult: String = "", val remainingWork: List<String> = emptyList(),
  val attention: List<String> = emptyList(), val expectedOutputs: List<String> = emptyList(),
  val latestContractVersion: Int = 0, val presentationReason: String? = null,
  val presentationStatus: String? = null, val runCount: Int = 0,
  val pausedWaitId: String? = null, val activeRunId: String? = null, val activeRunVersion: Int = 0,
  val deliverables: List<TaskDeliverableItem> = emptyList(),
  val evidence: List<TaskEvidenceItem> = emptyList()) {
  val displayStatus: String get() = presentationStatus?.takeIf { it.isNotBlank() } ?: status
  val isTerminal: Boolean get() = status in setOf("completed", "failed", "cancelled")
  val isClosed: Boolean get() = status in setOf("completed", "cancelled")
  val needsUserAttention: Boolean get() = attention.isNotEmpty() || displayStatus in setOf("waiting_user", "failed")
  val canResume: Boolean get() = "resume" in allowedCommands || (pausedWaitId != null && "resolve_wait" in allowedCommands)
}
data class TaskDeliverableItem(val id: String, val title: String, val uri: String? = null)
data class TaskEvidenceItem(val kind: String, val title: String, val summary: String,
  val strength: String = "observed", val provenance: String? = null, val uri: String? = null)

data class ProgressTaskEdit(val title: String, val body: String, val projectId: String,
  val priority: String, val dueAt: Long?)
data class ProgressTaskPage(val items: List<ProgressTask>, val total: Int)
data class ProgressProject(val id: String, val name: String, val description: String, val status: String,
  val brief: String, val defaultAgentId: String? = null, val workspaceRoot: String? = null,
  val executionMode: String = "local_checkout", val version: Int = 0, val pinnedAt: Long? = null,
  val sessionCount: Int = 0, val taskCount: Int = 0, val activeTaskCount: Int = 0) {
  val resolvedDescription: String get() = description.trim().ifEmpty { brief.trim() }
}
sealed interface ProjectMutation {
  data class Save(val project: ProgressProject?, val name: String, val description: String, val key: String) : ProjectMutation
  data class SetArchived(val project: ProgressProject, val archived: Boolean) : ProjectMutation
  data class SetPinned(val project: ProgressProject, val pinned: Boolean) : ProjectMutation
}
data class ProgressProjectSession(val id: String, val title: String, val messageCount: Int,
  val isLocalDraft: Boolean = false)

/** Tasks and projects repository backed by the authenticated Gateway session. */
class ProgressRepository(private val gateway: GatewaySession) {
  fun tasks(limit: Int = 50, offset: Int = 0, search: String = ""): ProgressTaskPage {
    require(limit in 1..200 && offset >= 0 && search.length <= 4096) { "INVALID_TASK_PAGE" }
    val query = if (search.isBlank()) "" else "&search=${URLEncoder.encode(search, "UTF-8")}"
    return parseTasks(gateway.request("/api/tasks?limit=$limit&offset=$offset$query"))
  }

  fun task(id: String): ProgressTask {
    require(id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_TASK_ID" }
    return parseTaskDetail(id, gateway.request("/api/tasks/$id"))
  }

  fun projects(): List<ProgressProject> = parseProjects(gateway.request(
    "/api/projects?limit=100&sortBy=updatedAt&sortOrder=desc&includeOperating=true"))

  fun project(id: String): ProgressProject {
    require(id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PROJECT_ID" }
    return parseProjectDetail(id, gateway.request("/api/projects/$id"))
  }

  fun writeProject(mutation: ProjectMutation): ProgressProject {
    val root: JSONObject
    val expectedId = when (mutation) {
      is ProjectMutation.Save -> {
        val name = mutation.name.trim()
        require(name.isNotEmpty() && name.length <= 160 && mutation.description.length <= 4000)
        val project = mutation.project
        val body = JSONObject().put("name", name).put("description", mutation.description)
        root = if (project == null) JSONObject(gateway.request("/api/projects", "POST", body.toString(),
          mapOf("Idempotency-Key" to mutation.key))) else {
          require(project.id.matches(ENTITY_ID)) { "INVALID_PROJECT_ID" }
          body.put("brief", JSONObject.NULL)
          if (project.version > 0) body.put("expectedVersion", project.version)
          JSONObject(gateway.request("/api/projects/${project.id}", "PATCH", body.toString()))
        }
        project?.id
      }
      is ProjectMutation.SetArchived -> {
        require(mutation.project.id.matches(ENTITY_ID)) { "INVALID_PROJECT_ID" }
        val body = JSONObject().put("status", if (mutation.archived) "archived" else "active")
        if (mutation.project.version > 0) body.put("expectedVersion", mutation.project.version)
        root = JSONObject(gateway.request("/api/projects/${mutation.project.id}", "PATCH", body.toString()))
        mutation.project.id
      }
      is ProjectMutation.SetPinned -> {
        require(mutation.project.id.matches(ENTITY_ID)) { "INVALID_PROJECT_ID" }
        val body = JSONObject()
        if (mutation.project.version > 0) body.put("expectedVersion", mutation.project.version)
        val action = if (mutation.pinned) "pin" else "unpin"
        root = JSONObject(gateway.request("/api/projects/${mutation.project.id}/$action", "POST", body.toString()))
        mutation.project.id
      }
    }
    require(root.getBoolean("ok")) { "INVALID_PROGRESS_PROJECT" }
    return parseProject(root.getJSONObject("project")).also {
      require(expectedId == null || expectedId == it.id) { "MISMATCHED_PROGRESS_PROJECT" }
    }
  }

  fun projectTasks(id: String): ProgressTaskPage {
    require(id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PROJECT_ID" }
    return parseTasks(gateway.request("/api/tasks?projectId=$id&limit=30&offset=0"))
  }

  fun projectSessions(id: String): List<ProgressProjectSession> {
    require(id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PROJECT_ID" }
    return parseProjectSessions(gateway.request("/api/projects/$id/sessions?limit=100"))
  }

  fun createTask(title: String, body: String, projectId: String, idempotencyKey: String,
    priority: String = "normal", dueAt: Long? = null): ProgressTask {
    val cleanTitle = title.trim()
    val cleanProject = projectId.trim()
    require(cleanTitle.isNotEmpty() && cleanTitle.length <= 500 && body.length <= 50_000 &&
      (cleanProject.isEmpty() || cleanProject.matches(Regex("[A-Za-z0-9_-]{1,128}"))) &&
      priority in setOf("low", "normal", "high", "critical") &&
      idempotencyKey.matches(Regex("[A-Za-z0-9_-]{1,200}"))) { "INVALID_TASK_CREATE" }
    val contract = JSONObject().put("objective", body.trim().ifBlank { cleanTitle })
      .put("expectedOutputs", org.json.JSONArray())
      .put("constraints", org.json.JSONArray())
      .put("outputDestinations", org.json.JSONArray())
    val request = JSONObject().put("idempotencyKey", idempotencyKey).put("title", cleanTitle)
      .put("body", body).put("contract", contract).put("priority", priority)
      .apply {
        if (cleanProject.isNotEmpty()) put("projectId", cleanProject)
        if (dueAt != null) put("dueAt", dueAt)
      }
      .put("activation", JSONObject().put("mode", "capture"))
    return parseTaskCreate(gateway.request("/api/tasks", "POST", request.toString()))
  }

  fun resumeTask(task: ProgressTask, idempotencyKey: String): ProgressTask {
    require(task.id.matches(ENTITY_ID) && task.version > 0) { "INVALID_TASK_COMMAND" }
    val body = JSONObject().put("idempotencyKey", idempotencyKey).put("reason", "Resumed from mobile")
    return postAndReloadTask(task.id, task.version, "/api/tasks/${task.id}/resume", body.toString()) { path, method, payload ->
      gateway.request(path, method, payload)
    }
  }

  fun command(task: ProgressTask, action: String, idempotencyKey: String, agentId: String = ""): ProgressTask {
    require(task.id.matches(Regex("[A-Za-z0-9_-]{1,128}")) && task.version > 0) { "INVALID_TASK_COMMAND" }
    if (action == "stop_run") {
      val runId = task.activeRunId
      require(runId != null && runId.matches(Regex("[A-Za-z0-9_-]{1,200}")) && task.activeRunVersion > 0) { "INVALID_TASK_RUN" }
      val body = JSONObject().put("expectedVersion", task.activeRunVersion).put("reason", "Cancelled from mobile")
      val response = JSONObject(gateway.request("/api/task-runs/$runId/cancel", "POST", body.toString()))
      require(response.getBoolean("ok")) { "INVALID_TASK_RUN_CANCEL" }
      return parseTaskDetail(task.id, gateway.request("/api/tasks/${task.id}"), minimumVersion = task.version)
    }
    if (action == "resume_task" || action == "resume") {
      require(task.canResume) { "INVALID_TASK_COMMAND" }
      if ("resume" in task.allowedCommands) {
        val body = JSONObject().put("idempotencyKey", idempotencyKey).put("reason", "Resumed from mobile")
        return postAndReloadTask(task.id, task.version, "/api/tasks/${task.id}/resume", body.toString()) { path, method, payload ->
          gateway.request(path, method, payload)
        }
      }
      val waitId = task.pausedWaitId
      require(!waitId.isNullOrBlank()) { "INVALID_TASK_WAIT" }
      val command = JSONObject().put("type", "resolve_wait").put("waitId", waitId)
      val body = JSONObject().put("idempotencyKey", idempotencyKey)
        .put("expectedVersion", task.version).put("source", "mobile").put("command", command)
      return commandAndReloadTask(task.id, task.version, body.toString()) { path, method, payload ->
        gateway.request(path, method, payload)
      }
    }
    if (action == "cancel_task" || action == "cancel") {
      require("cancel" in task.allowedCommands) { "INVALID_TASK_COMMAND" }
      val body = JSONObject().put("idempotencyKey", idempotencyKey).put("reason", "Cancelled from mobile")
      return postAndReloadTask(task.id, task.version, "/api/tasks/${task.id}/cancel", body.toString()) { path, method, payload ->
        gateway.request(path, method, payload)
      }
    }
    val kind = when (action) {
      "pause_task" -> "add_wait"
      else -> action
    }
    require(kind in task.allowedCommands && kind in setOf("complete", "reopen", "start", "add_wait")) {
      "INVALID_TASK_COMMAND"
    }
    val selectedAgent = agentId.trim()
    require(kind != "start" || selectedAgent.isNotEmpty() && selectedAgent.length <= 128) { "INVALID_TASK_AGENT" }
    val command = JSONObject().put("type", kind)
    if (kind == "add_wait") {
      command.put("wait", JSONObject().put("kind", "paused").put("reason", "Paused from mobile").put("condition", JSONObject()))
    }
    if (kind == "start") command.put("executor", JSONObject().put("kind", "agent").put("agentId", selectedAgent))
    val body = JSONObject().put("idempotencyKey", idempotencyKey)
      .put("expectedVersion", task.version).put("source", "mobile").put("command", command)
    return commandAndReloadTask(task.id, task.version, body.toString()) { path, method, payload ->
      gateway.request(path, method, payload)
    }
  }

  fun updateTask(task: ProgressTask, title: String, body: String, projectId: String,
    priority: String = task.priority ?: "normal", dueAt: Long? = task.dueAt): ProgressTask {
    require(task.id.matches(ENTITY_ID) && task.version > 0) { "INVALID_TASK_ID" }
    val cleanTitle = title.trim()
    val cleanProject = projectId.trim()
    require(cleanTitle.isNotEmpty() && cleanTitle.length <= 500 && body.length <= 50_000 &&
      (cleanProject.isEmpty() || cleanProject.matches(ENTITY_ID)) &&
      priority in setOf("low", "normal", "high", "critical") &&
      (dueAt == null || dueAt >= 0)) { "INVALID_TASK_EDIT" }
    val patch = JSONObject().put("expectedVersion", task.version).put("title", cleanTitle)
      .put("body", body).put("projectId", if (cleanProject.isBlank()) JSONObject.NULL else cleanProject)
      .put("priority", priority).put("dueAt", dueAt ?: JSONObject.NULL)
    return parseTaskUpdate(task.id, task.version, gateway.request("/api/tasks/${task.id}", "PATCH", patch.toString()))
  }

  companion object {
    private val ENTITY_ID = Regex("[A-Za-z0-9_-]{1,128}")
    private val CANONICAL_STATUSES = setOf("queued", "running", "waiting_user", "completed", "failed", "cancelled")

    /** A command acknowledgement is partial; replace detail state only with the subsequent full read. */
    internal fun commandAndReloadTask(taskId: String, expectedVersion: Int, body: String,
      request: (String, String, String) -> String): ProgressTask =
      postAndReloadTask(taskId, expectedVersion, "/api/tasks/$taskId/commands", body, request)

    internal fun postAndReloadTask(taskId: String, expectedVersion: Int, path: String, body: String,
      request: (String, String, String) -> String): ProgressTask {
      val acknowledgement = JSONObject(request(path, "POST", body))
      require(acknowledgement.getBoolean("ok")) { "INVALID_TASK_COMMAND_RESPONSE" }
      val task = acknowledgement.getJSONObject("task")
      require(task.getString("id") == taskId && task.getInt("version") >= expectedVersion) { "MISMATCHED_PROGRESS_TASK" }
      return parseTaskDetail(taskId, request("/api/tasks/$taskId", "GET", ""),
        minimumVersion = task.getInt("version"))
    }

    fun parseProjects(raw: String): List<ProgressProject> {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_PROJECTS" }
      val rows = root.getJSONArray("items")
      require(rows.length() <= 100) { "INVALID_PROGRESS_PROJECTS" }
      return (0 until rows.length()).map { parseProject(rows.getJSONObject(it)) }
    }

    fun parseProjectDetail(expectedId: String, raw: String): ProgressProject {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_PROJECT" }
      return parseProject(root.getJSONObject("project")).also {
        require(it.id == expectedId) { "MISMATCHED_PROGRESS_PROJECT" }
      }
    }

    fun parseProjectSessions(raw: String): List<ProgressProjectSession> {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROJECT_SESSIONS" }
      val rows = root.getJSONArray("sessions")
      require(rows.length() <= 100) { "INVALID_PROJECT_SESSIONS" }
      return (0 until rows.length()).map { rows.getJSONObject(it) }
        .filter { it.optJSONObject("customData")?.optString("origin") != "task" }
        .map { row ->
          val id = row.getString("key")
          val count = row.getInt("messageCount")
          require(id.matches(Regex("[0-9a-fA-F-]{36}")) && count >= 0) { "INVALID_PROJECT_SESSIONS" }
          val title = sequenceOf("displayName", "name", "title")
            .mapNotNull { row.optString(it).takeIf(String::isNotBlank) }.firstOrNull() ?: id
          ProgressProjectSession(id, title.take(160), count)
        }
    }

    fun parseTaskCreate(raw: String): ProgressTask {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_TASK_CREATE" }
      val task = parseTask(root.getJSONObject("task"))
      require(task.version > 0) { "INVALID_PROGRESS_TASK_CREATE" }
      return task
    }

    private fun parseProject(row: JSONObject): ProgressProject {
      val id = row.getString("id")
      val name = row.getString("name")
      require(id.matches(Regex("[A-Za-z0-9_-]{1,128}")) && name.isNotBlank()) {
        "INVALID_PROGRESS_PROJECT"
      }
      val mode = row.optString("executionMode").ifBlank { "local_checkout" }
      require(mode in setOf("local_checkout", "managed_worktree")) { "INVALID_PROGRESS_PROJECT" }
      return ProgressProject(id, name.take(160), row.optString("description").take(4000),
        row.optString("status"), row.optString("brief").take(4000),
        row.optString("defaultAgentId").takeIf { !row.isNull("defaultAgentId") && it.isNotBlank() },
        row.optString("workspaceRoot").takeIf { !row.isNull("workspaceRoot") && it.isNotBlank() }, mode,
        row.optInt("version"), row.optLong("pinnedAt").takeIf { it > 0 },
        row.optInt("sessionCount", 0), row.optInt("taskCount", 0), row.optInt("activeTaskCount", 0))
    }

    fun parseTasks(raw: String): ProgressTaskPage {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_TASKS" }
      val rows = root.getJSONArray("items")
      require(rows.length() <= 200) { "INVALID_PROGRESS_TASKS" }
      val tasks = (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        val base = parseTask(row.getJSONObject("task"))
        val rowStatus = row.optString("status").takeIf { it in CANONICAL_STATUSES } ?: base.status
        val presentation = row.optJSONObject("presentation")
        val attention = row.optJSONArray("attention")
        base.copy(
          status = rowStatus,
          presentationStatus = presentation?.optString("status")?.takeIf { it.isNotBlank() },
          presentationReason = presentation?.optString("reason")?.takeIf { it.isNotBlank() },
          attention = (0 until (attention?.length() ?: 0))
            .map { attention!!.getJSONObject(it).optString("summary") }
            .filter { it.isNotBlank() },
        )
      }
      val total = root.optInt("total", tasks.size)
      require(total >= tasks.size) { "INVALID_PROGRESS_TASKS" }
      return ProgressTaskPage(tasks, total)
    }

    fun parseTaskDetail(expectedId: String, raw: String, minimumVersion: Int = 1): ProgressTask {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_TASK" }
      val base = parseTask(root.getJSONObject("task"))
      require(base.id == expectedId && base.version >= minimumVersion) { "MISMATCHED_PROGRESS_TASK" }
      val status = root.optString("status").takeIf { it in CANONICAL_STATUSES } ?: base.status
      val commands = root.getJSONArray("allowedCommands")
      require(commands.length() <= 30) { "INVALID_PROGRESS_TASK" }
      val runs = root.optJSONArray("runs")
      val activeRunObj = (0 until (runs?.length() ?: 0)).map { runs!!.getJSONObject(it) }.firstOrNull {
        it.isNull("parentRunId") && it.optString("status") in setOf("queued", "running", "waiting", "verifying")
      }
      val hasActiveRun = activeRunObj != null
      val waits = root.optJSONArray("waits")
      val pausedWaitId = (0 until (waits?.length() ?: 0)).map { waits!!.getJSONObject(it) }.firstOrNull {
        it.optString("status") == "active" && it.optString("kind") == "paused"
      }?.optString("id")?.takeIf { it.isNotBlank() }
      val receipts = root.optJSONArray("receipts")
      val latest = (0 until (receipts?.length() ?: 0)).map { receipts!!.getJSONObject(it) }
        .maxByOrNull { it.optLong("finalizedAt") }
      val remaining = latest?.optJSONArray("remainingWork")
      val attention = root.optJSONArray("attention")
      val outputs = root.getJSONObject("task").optJSONObject("contract")?.optJSONArray("expectedOutputs")
      val presentation = root.optJSONObject("presentation")
      val deliverables = parseTaskDeliverables(root)
      val evidenceItems = parseTaskEvidence(latest)
      return base.copy(
        status = status,
        hasActiveExecution = hasActiveRun,
        attention = (0 until (attention?.length() ?: 0)).map { attention!!.getJSONObject(it).optString("summary") }.filter { it.isNotBlank() },
        expectedOutputs = (0 until (outputs?.length() ?: 0)).map { outputs!!.getString(it) },
        activeWaitCount = (0 until (waits?.length() ?: 0)).count { waits!!.getJSONObject(it).optString("status") == "active" },
        latestResult = latest?.optString("summary").orEmpty(),
        remainingWork = (0 until (remaining?.length() ?: 0)).map { remaining!!.getString(it) },
        allowedCommands = (0 until commands.length()).map { commands.getString(it) },
        objective = root.getJSONObject("task").optJSONObject("contract")?.optString("objective").orEmpty(),
        latestContractVersion = root.getJSONObject("task").optInt("latestContractVersion"),
        presentationReason = presentation?.optString("reason")?.takeIf { it.isNotBlank() },
        presentationStatus = presentation?.optString("status")?.takeIf { it.isNotBlank() },
        runCount = runs?.length() ?: 0,
        pausedWaitId = pausedWaitId,
        activeRunId = activeRunObj?.optString("id")?.takeIf { it.isNotBlank() },
        activeRunVersion = activeRunObj?.optInt("version") ?: 0,
        deliverables = deliverables,
        evidence = evidenceItems,
      )
    }

    private fun parseTaskDeliverables(root: JSONObject): List<TaskDeliverableItem> {
      val items = mutableListOf<TaskDeliverableItem>()
      val seen = mutableSetOf<String>()
      val rawDeliverables = root.optJSONArray("deliverables")
      for (index in 0 until (rawDeliverables?.length() ?: 0)) {
        val entry = rawDeliverables!!.optJSONObject(index) ?: continue
        val id = entry.optString("id").ifBlank { "del-$index" }
        val artifact = entry.optJSONObject("artifact")
        val reference = entry.optJSONObject("reference")
        val title = listOf(
          artifact?.optString("title"),
          reference?.optString("title"),
          artifact?.optString("workspaceRelativePath"),
          id,
        ).firstOrNull { !it.isNullOrBlank() }?.trim() ?: id
        val uri = listOf(
          artifact?.optString("shareUrl"),
          artifact?.optString("uri"),
          artifact?.optString("workspaceRelativePath"),
        ).firstOrNull { !it.isNullOrBlank() }?.trim()
        val key = uri ?: title
        if (seen.add(key)) {
          items.add(TaskDeliverableItem(id = "del:$id", title = title, uri = uri))
        }
      }
      val context = root.optJSONArray("context")
      for (index in 0 until (context?.length() ?: 0)) {
        val edge = context!!.optJSONObject(index) ?: continue
        val role = edge.optString("role")
        if (role != "deliverable" && role != "evidence") continue
        val id = edge.optString("id").ifBlank { "ctx-$index" }
        val targetId = edge.optString("targetId").trim()
        val targetKind = edge.optString("targetKind").trim()
        val title = edge.optString("title").trim().ifBlank { targetId }
        val uri = targetId.takeIf { targetKind in setOf("file", "url") && it.isNotBlank() }
        val key = uri ?: title
        if (title.isNotBlank() && seen.add(key)) {
          items.add(TaskDeliverableItem(id = "ctx:$id", title = title, uri = uri))
        }
      }
      return items
    }

    private fun parseTaskEvidence(latest: JSONObject?): List<TaskEvidenceItem> {
      val raw = latest?.optJSONArray("evidence") ?: return emptyList()
      return (0 until raw.length()).mapNotNull { index ->
        val entry = raw.optJSONObject(index) ?: return@mapNotNull null
        val title = entry.optString("title").trim()
        val summary = entry.optString("summary").trim()
        if (title.isEmpty() && summary.isEmpty()) return@mapNotNull null
        TaskEvidenceItem(
          kind = entry.optString("kind", "source"),
          title = title,
          summary = summary,
          strength = entry.optString("strength", "observed"),
          provenance = entry.optString("provenance").takeIf { it.isNotBlank() },
          uri = entry.optString("uri").trim().takeIf { it.isNotBlank() },
        )
      }
    }

    fun parseTaskUpdate(expectedId: String, previousVersion: Int, raw: String): ProgressTask {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_TASK_UPDATE" }
      val task = parseTask(root.getJSONObject("task"))
      require(task.id == expectedId && task.version > previousVersion) { "MISMATCHED_PROGRESS_TASK_UPDATE" }
      return task
    }

    private fun parseTask(task: JSONObject): ProgressTask {
      val id = task.getString("id")
      val title = task.getString("title")
      val status = task.getString("status")
      require(id.isNotBlank() && title.isNotBlank() && status in CANONICAL_STATUSES) { "INVALID_PROGRESS_TASK" }
      return ProgressTask(
        id = id,
        title = title,
        body = task.optString("body"),
        status = status,
        updatedAt = task.getLong("updatedAt"),
        closedAt = if (!task.isNull("closedAt")) task.getLong("closedAt") else null,
        projectId = task.optString("projectId").takeIf(String::isNotBlank),
        priority = task.optString("priority").takeIf(String::isNotBlank),
        version = task.getInt("version"),
        dueAt = if (!task.isNull("dueAt")) task.getLong("dueAt") else null,
      )
    }
  }
}
