package ai.xopc.mobile.gateway

import org.json.JSONObject
import java.net.URLEncoder

data class ProgressAction(val label: String, val href: String)
data class ProgressHomeAction(val type: String, val label: String, val approvalId: String? = null,
  val decision: String? = null, val subjectKind: String? = null, val runId: String? = null,
  val taskId: String? = null) {
  val reviewTaskId: String? get() = taskId?.takeIf {
    type == "task_review" && it.matches(Regex("[A-Za-z0-9_-]{1,128}"))
  }
}
data class ProgressItem(val id: String, val title: String, val summary: String,
  val statusLabel: String?, val recommendation: String?, val openAction: ProgressAction?,
  val reviewDetail: String? = null, val primaryAction: ProgressHomeAction? = null,
  val secondaryActions: List<ProgressHomeAction> = emptyList(), val kind: String = "",
  val projectId: String? = null)
data class ProgressDelivery(val id: String, val kind: String, val subjectId: String, val title: String, val summary: String,
  val projectId: String? = null)
data class ProgressHome(val needsUser: List<ProgressItem>, val background: List<ProgressItem>,
  val deliveries: List<ProgressDelivery> = emptyList())
data class ProgressTask(val id: String, val title: String, val body: String, val phase: String,
  val resolution: String?, val updatedAt: Long, val closedAt: Long?, val projectId: String?,
  val priority: String? = null, val version: Int = 0,
  val allowedCommands: List<String> = emptyList(),
  val objective: String = "", val criteria: List<TaskCriterion> = emptyList(),
  val dueAt: Long? = null, val operationalState: String = "idle", val hasActiveExecution: Boolean = false,
  val activeWaitCount: Int = 0, val latestResult: String = "", val remainingWork: List<String> = emptyList(),
  val phaseChanges: List<TaskPhaseChange> = emptyList(),
  val attention: List<String> = emptyList(), val expectedOutputs: List<String> = emptyList(),
  val latestContractVersion: Int = 0, val acceptanceResultId: String? = null, val signoffResultId: String? = null, val presentationReason: String? = null,
  val presentationStatus: String? = null, val runCount: Int = 0,
  val pausedWaitId: String? = null, val activeRunId: String? = null, val activeRunVersion: Int = 0,
  val deliverables: List<TaskDeliverableItem> = emptyList(),
  val evidence: List<TaskEvidenceItem> = emptyList()) {
  val displayStatus: String get() = presentationStatus?.takeIf { it.isNotBlank() }
    ?: operationalState.takeIf { it != "idle" && it.isNotBlank() }
    ?: resolution?.takeIf { it.isNotBlank() }
    ?: phase
  val needsUserAttention: Boolean get() = attention.isNotEmpty() || displayStatus in setOf("needsUser", "review", "blocked", "failed", "paused")
  fun reviewAction(check: TaskCriterion): String? = acceptanceResultId?.takeIf {
    phase != "closed" && activeWaitCount == 0 && check.id.isNotBlank()
  }?.let { "review:$it|${check.id}|${if (check.status == "passed") "unverified" else "passed"}" }
  fun phaseAction(target: String): String? {
    if (target == phase || target !in setOf("backlog", "ready", "active", "review", "closed")) return null
    val action = "move"
    return "$action:$target".takeIf { action in allowedCommands }
  }
  val completionBlock: String? get() = when {
    hasActiveExecution || activeWaitCount > 0 -> "execution"
    criteria.isEmpty() -> "criteria"
    criteria.any { it.status != "passed" } -> "acceptance"
    else -> null
  }
}
data class TaskPhaseChange(val id: String, val fromPhase: String, val toPhase: String,
  val actor: String, val source: String, val createdAt: Long, val resolution: String?, val fromResolution: String? = null)
data class TaskDeliverableItem(val id: String, val title: String, val uri: String? = null)
data class TaskEvidenceItem(val kind: String, val title: String, val summary: String,
  val strength: String = "observed", val provenance: String? = null, val uri: String? = null)

data class ProgressTaskEdit(val title: String, val body: String, val projectId: String,
  val priority: String, val dueAt: Long?)
data class TaskCriterion(val text: String, val status: String, val humanReviewed: Boolean, val id: String = "")
data class ProgressTaskPage(val items: List<ProgressTask>, val total: Int)
data class ProgressProject(val id: String, val name: String, val description: String, val status: String,
  val brief: String, val defaultAgentId: String? = null, val workspaceRoot: String? = null,
  val executionMode: String = "local_checkout", val version: Int = 0, val pinnedAt: Long? = null)
sealed interface ProjectMutation {
  data class Save(val project: ProgressProject?, val name: String, val description: String, val key: String) : ProjectMutation
  data class SetArchived(val project: ProgressProject, val archived: Boolean) : ProjectMutation
  data class SetPinned(val project: ProgressProject, val pinned: Boolean) : ProjectMutation
}
data class ProgressProjectSession(val id: String, val title: String, val messageCount: Int,
  val isLocalDraft: Boolean = false)

/** Read-only Progress data from the same authenticated Gateway session as Assistant. */
class ProgressRepository(private val gateway: GatewaySession) {
  fun home(language: String): ProgressHome {
    require(language.matches(LOCALE_ID)) { "INVALID_HOME_LOCALE" }
    return parseHome(gateway.request("/api/home?locale=${URLEncoder.encode(language, "UTF-8")}"))
  }

  fun act(action: ProgressHomeAction) {
    val body = JSONObject()
    val path = when (action.type) {
      "connector_decision" -> {
        require(action.approvalId?.matches(Regex("[A-Za-z0-9_-]{1,200}")) == true &&
          action.decision in setOf("approve", "deny")) { "INVALID_HOME_ACTION" }
        body.put("kind", "connector_approval").put("approvalId", action.approvalId)
          .put("decision", action.decision)
        "/api/home/decisions/respond"
      }
      "retry_run", "acknowledge_run" -> {
        require(action.subjectKind in setOf("automation_run") &&
          action.runId?.matches(Regex("[A-Za-z0-9_-]{1,200}")) == true) { "INVALID_HOME_ACTION" }
        body.put("kind", action.subjectKind).put("runId", action.runId)
        if (action.type == "retry_run") "/api/home/attention/retry"
        else "/api/home/attention/acknowledge"
      }
      "retry_task" -> {
        val taskId = action.taskId
        val runId = action.runId
        require(taskId?.matches(Regex("[A-Za-z0-9_-]{1,128}")) == true &&
          runId?.matches(Regex("[A-Za-z0-9_-]{1,200}")) == true) { "INVALID_HOME_ACTION" }
        body.put("expectedRunId", runId).put("idempotencyKey", java.util.UUID.randomUUID().toString())
        "/api/tasks/${URLEncoder.encode(taskId, "UTF-8")}/retry"
      }
      else -> throw IllegalArgumentException("INVALID_HOME_ACTION")
    }
    require(JSONObject(gateway.request(path, "POST", body.toString())).getBoolean("ok")) {
      "HOME_ACTION_NOT_CONFIRMED"
    }
  }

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
      .put("expectedOutputs", org.json.JSONArray()).put("acceptanceCriteria", org.json.JSONArray())
      .put("constraints", org.json.JSONArray()).put("approvalRequired", org.json.JSONArray())
      .put("assumptions", org.json.JSONArray()).put("risks", org.json.JSONArray())
      .put("acceptancePolicy", "manual").put("outputDestinations", org.json.JSONArray())
    val request = JSONObject().put("idempotencyKey", idempotencyKey).put("title", cleanTitle)
      .put("body", body).put("contract", contract).put("priority", priority)
      .apply {
        if (cleanProject.isNotEmpty()) put("projectId", cleanProject)
        if (dueAt != null) put("dueAt", dueAt)
      }
      .put("activation", JSONObject().put("mode", "capture").put("phase", "backlog"))
    return parseTaskCreate(gateway.request("/api/tasks", "POST", request.toString()))
  }

  fun command(task: ProgressTask, action: String, idempotencyKey: String, agentId: String = ""): ProgressTask {
    val kind = when (action) {
      "cancel_task" -> "close"
      "pause_task" -> "add_wait"
      "resume_task" -> "resolve_wait"
      else -> action.substringBefore(':')
    }
    require(task.id.matches(Regex("[A-Za-z0-9_-]{1,128}")) && task.version > 0) { "INVALID_TASK_COMMAND" }
    if (action == "stop_run") {
      val runId = task.activeRunId
      require(runId != null && runId.matches(Regex("[A-Za-z0-9_-]{1,200}")) && task.activeRunVersion > 0) { "INVALID_TASK_RUN" }
      val body = JSONObject().put("expectedVersion", task.activeRunVersion).put("reason", "Cancelled from mobile")
      val response = JSONObject(gateway.request("/api/task-runs/$runId/cancel", "POST", body.toString()))
      require(response.getBoolean("ok")) { "INVALID_TASK_RUN_CANCEL" }
      return parseTaskDetail(task.id, gateway.request("/api/tasks/${task.id}"), minimumVersion = task.version)
    }
    if (kind == "review") {
      val fields = action.substringAfter(':').split('|')
      require(fields.size == 3 && task.acceptanceResultId == fields[0] && task.phase != "closed" &&
        task.activeWaitCount == 0 && fields[2] in setOf("passed", "unverified") &&
        task.criteria.any { it.id == fields[1] }) { "INVALID_TASK_REVIEW" }
      val body = JSONObject().put("expectedVersion", task.version).put("contractVersion", task.latestContractVersion)
        .put("resultId", fields[0]).put("status", fields[2])
      val check = URLEncoder.encode(fields[1], "UTF-8")
      val response = JSONObject(gateway.request("/api/tasks/${task.id}/criteria/$check/review", "PUT", body.toString()))
      require(response.getBoolean("ok")) { "INVALID_TASK_REVIEW_RESPONSE" }
      return parseTaskDetail(task.id, gateway.request("/api/tasks/${task.id}"), minimumVersion = response.getInt("version"))
    }
    require(kind == "signoff" && task.signoffResultId == action.substringAfter(':') ||
      kind in task.allowedCommands && kind in setOf("move", "mark_ready", "request_review", "close", "reopen", "start", "add_wait", "resolve_wait")) {
      "INVALID_TASK_COMMAND"
    }
    val selectedAgent = agentId.trim()
    require(kind != "start" || selectedAgent.isNotEmpty() && selectedAgent.length <= 128) { "INVALID_TASK_AGENT" }
    val command = JSONObject().put("type", kind)
    if (kind == "signoff") command.put("resultId", task.signoffResultId)
    if (kind == "add_wait") {
      command.put("wait", JSONObject().put("kind", "paused").put("reason", "Paused from mobile").put("condition", JSONObject()))
    }
    if (kind == "resolve_wait") {
      val waitId = task.pausedWaitId
      require(!waitId.isNullOrBlank()) { "INVALID_TASK_WAIT" }
      command.put("waitId", waitId)
    }
    if (kind == "close") {
      command.put("resolution", if (action == "cancel_task") "cancelled" else "done")
    }
    if (kind == "move" || kind == "reopen") {
      val target = action.substringAfter(':', if (kind == "reopen") "backlog" else "")
      require(task.phaseAction(target) != null) { "INVALID_TASK_PHASE" }
      command.put("phase", target)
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
    private val LOCALE_ID = Regex("[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{2,8})*")
    /** A command acknowledgement is partial; replace detail state only with the subsequent full read. */
    internal fun commandAndReloadTask(taskId: String, expectedVersion: Int, body: String,
      request: (String, String, String) -> String): ProgressTask {
      val acknowledgement = JSONObject(request("/api/tasks/$taskId/commands", "POST", body))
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
        row.optInt("version"), row.optLong("pinnedAt").takeIf { it > 0 })
    }

    fun parseHome(raw: String): ProgressHome {
      val root = JSONObject(raw)
      val decisions = root.optJSONArray("decisions")
      fun homeAction(row: JSONObject?): ProgressHomeAction? {
        if (row == null) return null
        val type = row.optString("type")
        val action = ProgressHomeAction(type, row.optString("label").take(80),
          row.optString("approvalId").takeIf(String::isNotBlank),
          row.optString("decision").takeIf(String::isNotBlank),
          row.optString("subjectKind").takeIf(String::isNotBlank),
          row.optString("runId").takeIf(String::isNotBlank),
          row.optString("taskId").takeIf(String::isNotBlank))
        return when (type) {
          "task_review" -> action.takeIf { it.reviewTaskId != null && it.label.isNotBlank() }
          "connector_decision" -> action.takeIf { it.approvalId?.matches(Regex("[A-Za-z0-9_-]{1,200}")) == true &&
            it.decision in setOf("approve", "deny") && it.label.isNotBlank() }
          "retry_run", "acknowledge_run" -> action.takeIf {
            it.subjectKind in setOf("automation_run") &&
              it.runId?.matches(Regex("[A-Za-z0-9_-]{1,200}")) == true && it.label.isNotBlank() }
          "retry_task" -> action.takeIf {
            it.taskId?.matches(Regex("[A-Za-z0-9_-]{1,128}")) == true &&
              it.runId?.matches(Regex("[A-Za-z0-9_-]{1,200}")) == true && it.label.isNotBlank() }
          else -> null
        }
      }
      fun items(key: String): List<ProgressItem> {
        val rows = root.getJSONArray(key)
        require(rows.length() <= 100) { "INVALID_PROGRESS_HOME" }
        return (0 until rows.length()).map { index ->
          val row = rows.getJSONObject(index)
          val id = row.getString("id")
          val title = row.getString("title")
          val summary = row.getString("summary")
          require(id.isNotBlank() && title.isNotBlank()) { "INVALID_PROGRESS_HOME" }
          val action = row.optJSONObject("openAction")?.let { candidate ->
            if (candidate.optString("type") == "open") {
              val href = candidate.getString("href")
              ProgressAction(candidate.getString("label").take(80), href)
            } else null
          }
          val primary = homeAction(row.optJSONObject("primaryAction"))
          val secondaryRows = row.optJSONArray("secondaryActions")
          val secondary = if (secondaryRows == null) emptyList() else (0 until minOf(secondaryRows.length(), 10))
            .mapNotNull { homeAction(secondaryRows.optJSONObject(it)) }
          val approvalId = (listOfNotNull(primary) + secondary).firstOrNull {
            it.type == "connector_decision" }?.approvalId
          val reviewDetail = if (approvalId == null || decisions == null) null else
            (0 until decisions.length()).mapNotNull { decisions.optJSONObject(it) }.firstOrNull {
              it.optJSONObject("response")?.optString("approvalId") == approvalId
            }?.optString("detail")?.takeIf(String::isNotBlank)?.take(4000)
          ProgressItem(id, title.take(160), summary.take(500),
            row.optString("statusLabel").takeIf(String::isNotBlank)?.take(80),
            row.optString("recommendation").takeIf(String::isNotBlank)?.take(500), action,
            reviewDetail, primary, secondary, row.optString("kind").take(80),
            row.optString("projectId").takeIf(String::isNotBlank))
        }
      }
      val deliveryRows = root.optJSONArray("recentDeliveries")
      val deliveries = if (deliveryRows == null) emptyList() else (0 until minOf(deliveryRows.length(), 100))
        .mapNotNull { index ->
          val row = deliveryRows.optJSONObject(index) ?: return@mapNotNull null
          val id = row.optString("id")
          val kind = row.optString("kind")
          val subjectId = row.optString("subjectId")
          val title = row.optString("title")
          if (id.isBlank() || kind !in setOf("task", "automation") || title.isBlank() ||
            !subjectId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return@mapNotNull null
          ProgressDelivery(id, kind, subjectId, title.take(160), row.optString("summary").take(500),
            row.optString("projectId").takeIf(String::isNotBlank))
        }
      return ProgressHome(items("needsUser"), items("background"), deliveries)
    }

    fun parseTasks(raw: String): ProgressTaskPage {
      val root = JSONObject(raw)
      require(root.getBoolean("ok")) { "INVALID_PROGRESS_TASKS" }
      val rows = root.getJSONArray("items")
      require(rows.length() <= 200) { "INVALID_PROGRESS_TASKS" }
      val tasks = (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        val base = parseTask(row.getJSONObject("task"))
        val presentation = row.optJSONObject("presentation")
        val attention = row.optJSONArray("attention")
        base.copy(
          operationalState = row.optString("operationalState", "idle"),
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
      val changes = root.optJSONArray("phaseChanges")
      val history = (0 until (changes?.length() ?: 0)).map { index ->
        val entry = changes!!.getJSONObject(index)
        val actor = entry.getJSONObject("actor")
        TaskPhaseChange(entry.getString("id"), entry.getString("fromPhase"), entry.getString("toPhase"),
          listOf(actor.getString("kind"), actor.optString("id")).filter { it.isNotEmpty() }.joinToString(" · "),
          entry.getString("source"), entry.getLong("createdAt"), entry.optString("toResolution").takeIf { it.isNotEmpty() },
          entry.optString("fromResolution").takeIf { it.isNotEmpty() })
      }
      val remaining = latest?.optJSONArray("remainingWork")
      val attention = root.optJSONArray("attention")
      val outputs = root.getJSONObject("task").optJSONObject("contract")?.optJSONArray("expectedOutputs")
      val acceptance = root.optJSONObject("acceptanceTarget")
      val presentation = root.optJSONObject("presentation")
      val primary = presentation?.optJSONObject("primaryAction")
      val resultId = acceptance?.optString("id")?.takeIf { it.isNotBlank() }
      val deliverables = parseTaskDeliverables(root)
      val evidenceItems = parseTaskEvidence(latest)
      return base.copy(operationalState = root.optString("operationalState", "idle"),
        hasActiveExecution = hasActiveRun, phaseChanges = history,
        attention = (0 until (attention?.length() ?: 0)).map { attention!!.getJSONObject(it).optString("summary") }.filter { it.isNotBlank() },
        expectedOutputs = (0 until (outputs?.length() ?: 0)).map { outputs!!.getString(it) },
        activeWaitCount = (0 until (waits?.length() ?: 0)).count { waits!!.getJSONObject(it).optString("status") == "active" },
        latestResult = latest?.optString("summary").orEmpty(),
        remainingWork = (0 until (remaining?.length() ?: 0)).map { remaining!!.getString(it) },
        allowedCommands = (0 until commands.length()).map { commands.getString(it) },
        objective = root.getJSONObject("task").optJSONObject("contract")?.optString("objective").orEmpty(),
        latestContractVersion = root.getJSONObject("task").optInt("latestContractVersion"),
        acceptanceResultId = resultId,
        signoffResultId = resultId?.takeIf { acceptance.optBoolean("canSignOff") &&
          primary?.optString("type") == "signoff" && primary.optString("resultId") == it },
        presentationReason = presentation?.optString("reason")?.takeIf { it.isNotBlank() },
        presentationStatus = presentation?.optString("status")?.takeIf { it.isNotBlank() },
        runCount = runs?.length() ?: 0,
        pausedWaitId = pausedWaitId,
        activeRunId = activeRunObj?.optString("id")?.takeIf { it.isNotBlank() },
        activeRunVersion = activeRunObj?.optInt("version") ?: 0,
        criteria = parseTaskCriteria(root),
        deliverables = deliverables,
        evidence = evidenceItems)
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

    fun parseTaskCriteria(root: JSONObject): List<TaskCriterion> {
      val contract = root.getJSONObject("task").optJSONObject("contract") ?: return emptyList()
      val criteria = root.optJSONArray("acceptanceChecks") ?: return emptyList()
      require(criteria.length() <= 100) { "INVALID_TASK_CRITERIA" }
      val policy = contract.optString("acceptancePolicy")
      val reviews = root.optJSONArray("criterionReviews")
      val runId = root.optJSONObject("acceptanceTarget")?.optString("runId")?.takeIf { it.isNotBlank() }
      val receipts = root.optJSONArray("receipts")
      val receipt = (0 until (receipts?.length() ?: 0)).map { receipts!!.getJSONObject(it) }
        .firstOrNull { it.optString("runId") == runId }
      val checks = receipt?.optJSONObject("verification")?.optJSONArray("checks")
      val evidence = receipt?.optJSONArray("evidence")
      val uniqueEvidence = (0 until (evidence?.length() ?: 0)).map { evidence!!.getJSONObject(it) }
        .groupBy { it.optString("title") }.filterValues { items ->
          items.singleOrNull()?.optString("strength") == "verified"
        }.keys
      return (0 until criteria.length()).map { index ->
        val entry = criteria.getJSONObject(index)
        val id = entry.getString("id")
        val text = entry.getString("criterion")
        val review = (0 until (reviews?.length() ?: 0)).map { reviews!!.getJSONObject(it) }
          .firstOrNull { it.optString("checkId") == id }
        val check = (0 until (checks?.length() ?: 0)).map { checks!!.getJSONObject(it) }
          .filter { it.optString("checkId") == id }.singleOrNull()
        val titles = check?.optJSONArray("evidenceTitles")
        val verified = (0 until (titles?.length() ?: 0)).any { titles!!.getString(it) in uniqueEvidence }
        val status = when {
          review != null -> review.optString("status").let { if (it == "unverified") "pending" else it }
          policy == "manual" -> "pending"
          check?.optString("status") == "failed" -> "failed"
          check?.optString("status") == "passed" && verified -> "passed"
          else -> "pending"
        }
        TaskCriterion(text, status, review != null, id)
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
      val phase = task.getString("phase")
      require(id.isNotBlank() && title.isNotBlank() &&
        phase in setOf("backlog", "ready", "active", "review", "closed")) { "INVALID_PROGRESS_TASK" }
      return ProgressTask(id, title, task.optString("body"), phase,
        task.optString("resolution").takeIf(String::isNotBlank), task.getLong("updatedAt"),
        if (task.has("closedAt")) task.getLong("closedAt") else null,
        task.optString("projectId").takeIf(String::isNotBlank),
        task.optString("priority").takeIf(String::isNotBlank), task.getInt("version"),
        dueAt = if (!task.isNull("dueAt")) task.getLong("dueAt") else null)
    }
  }
}
