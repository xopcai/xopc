package ai.xopc.mobile.gateway

import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import org.json.JSONArray
import org.json.JSONObject

const val DEFAULT_CHAT_SCHEDULE_MAX_RUNS = 50
const val DEFAULT_CHAT_SCHEDULE_MAX_FAILURES = 3
const val DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS = 24

sealed interface ChatScheduleRule {
  data class Interval(
    val everyMs: Long,
    val anchorMs: Long? = null,
  ) : ChatScheduleRule

  data class Cron(
    val expr: String,
    val tz: String? = null,
  ) : ChatScheduleRule
}

data class ChatSchedule(
  val id: String,
  val conversationId: String,
  val transcriptId: String?,
  val mode: String,
  val status: String,
  val prompt: String,
  val watchPrompt: String? = null,
  val watcherState: String? = null,
  val watcherAgentId: String? = null,
  val watcherModel: String? = null,
  val schedule: ChatScheduleRule,
  val stopCondition: String? = null,
  val busyPolicy: String = "skip",
  val maxRuns: Int? = null,
  val runCount: Int = 0,
  val skipCount: Int = 0,
  val consecutiveFailures: Int = 0,
  val maxConsecutiveFailures: Int = DEFAULT_CHAT_SCHEDULE_MAX_FAILURES,
  val expiresAtMs: Long? = null,
  val nextRunAtMs: Long? = null,
  val lastRunAtMs: Long? = null,
  val lastRunStatus: String? = null,
  val stoppedReason: String? = null,
  val stoppedEvidence: String? = null,
  val stoppedBy: String? = null,
  val stoppedAtMs: Long? = null,
  val createdAtMs: Long = 0L,
  val updatedAtMs: Long = 0L,
) {
  val isWatch: Boolean get() = mode == "watch"
  val isDraft: Boolean get() = status == "draft"
  val isActive: Boolean get() = status == "active"
  val isPaused: Boolean get() = status == "paused"
  val isTerminal: Boolean get() = status in setOf("completed", "expired", "failed")
}

data class ChatScheduleRun(
  val id: String,
  val scheduleId: String,
  val conversationId: String,
  val roundNumber: Int,
  val status: String,
  val decision: String? = null,
  val skipReason: String? = null,
  val sessionInputId: String? = null,
  val agentRunId: String? = null,
  val stoppedSchedule: Boolean = false,
  val stopReason: String? = null,
  val stopEvidence: String? = null,
  val watcherSummary: String? = null,
  val summary: String? = null,
  val error: String? = null,
  val triggeredAtMs: Long = 0L,
  val finishedAtMs: Long? = null,
)

data class ChatScheduleState(
  val conversationId: String,
  val schedule: ChatSchedule? = null,
  val draft: ChatSchedule? = null,
  val runs: List<ChatScheduleRun> = emptyList(),
)

data class ChatScheduleProposal(
  val scheduleId: String,
  val conversationId: String,
  val mode: String,
  val prompt: String,
  val watchPrompt: String? = null,
  val watcherAgentId: String? = null,
  val watcherModel: String? = null,
  val schedule: ChatScheduleRule,
  val stopCondition: String? = null,
  val maxRuns: Int? = null,
  val expiresInHours: Double? = null,
  val missingDetails: List<String> = emptyList(),
  val hasBaseline: Boolean = false,
)

data class ChatScheduleTriggerResult(
  val triggered: Boolean,
  val skipReason: String? = null,
  val run: ChatScheduleRun? = null,
  val state: ChatScheduleState? = null,
)

data class ChatScheduleMutationInput(
  val mode: String? = null,
  val prompt: String? = null,
  val watchPrompt: String? = null,
  val clearWatchPrompt: Boolean = false,
  val watcherAgentId: String? = null,
  val clearWatcherAgentId: Boolean = false,
  val watcherModel: String? = null,
  val clearWatcherModel: Boolean = false,
  val schedule: ChatScheduleRule? = null,
  val stopCondition: String? = null,
  val clearStopCondition: Boolean = false,
  val maxRuns: Int? = null,
  val clearMaxRuns: Boolean = false,
  val maxConsecutiveFailures: Int? = null,
  val expiresInHours: Double? = null,
  val clearExpiresInHours: Boolean = false,
  val status: String? = null,
  val stoppedReason: String? = null,
)

sealed interface SchedulePromptSegment {
  data class Text(val text: String) : SchedulePromptSegment
  data class Skill(val canonicalName: String) : SchedulePromptSegment
}

class ChatScheduleRepository(private val gateway: GatewaySession) {

  fun getState(conversationId: String, limit: Int = 25): ChatScheduleState {
    validateConversationId(conversationId)
    val clamped = limit.coerceIn(1, 100)
    val raw = gateway.request("/api/sessions/${encode(conversationId)}/schedules?limit=$clamped")
    return parseStateResponse(raw, conversationId)
  }

  fun create(conversationId: String, input: ChatScheduleMutationInput): ChatScheduleState {
    validateConversationId(conversationId)
    val body = buildCreateJson(input).toString()
    val raw = gateway.request("/api/sessions/${encode(conversationId)}/schedules", "POST", body)
    return parseMutationStateResponse(raw, conversationId)
  }

  fun update(conversationId: String, scheduleId: String, input: ChatScheduleMutationInput): ChatScheduleState {
    validateConversationId(conversationId)
    validateScheduleId(scheduleId)
    val body = buildPatchJson(input).toString()
    val raw = gateway.request(
      "/api/sessions/${encode(conversationId)}/schedules/${encode(scheduleId)}",
      "PATCH",
      body,
    )
    return parseMutationStateResponse(raw, conversationId)
  }

  fun delete(conversationId: String, scheduleId: String): ChatScheduleState {
    validateConversationId(conversationId)
    validateScheduleId(scheduleId)
    val raw = gateway.request(
      "/api/sessions/${encode(conversationId)}/schedules/${encode(scheduleId)}",
      "DELETE",
    )
    return parseMutationStateResponse(raw, conversationId)
  }

  fun activateDraft(conversationId: String, scheduleId: String): ChatScheduleState {
    validateConversationId(conversationId)
    validateScheduleId(scheduleId)
    val raw = gateway.request(
      "/api/sessions/${encode(conversationId)}/schedules/${encode(scheduleId)}/activate",
      "POST",
      "{}",
    )
    return parseMutationStateResponse(raw, conversationId)
  }

  fun cancelDraft(conversationId: String, scheduleId: String): ChatScheduleState {
    validateConversationId(conversationId)
    validateScheduleId(scheduleId)
    val raw = gateway.request(
      "/api/sessions/${encode(conversationId)}/schedules/${encode(scheduleId)}/cancel-draft",
      "POST",
      "{}",
    )
    return parseMutationStateResponse(raw, conversationId)
  }

  fun triggerNow(conversationId: String, scheduleId: String): ChatScheduleTriggerResult {
    validateConversationId(conversationId)
    validateScheduleId(scheduleId)
    return triggerNowWith(conversationId, scheduleId) { path ->
      gateway.request(path, "POST", "{}")
    }
  }

  companion object {
    private val conversationIdRegex = Regex("[0-9a-fA-F-]{36}")
    private val scheduleIdRegex = Regex("[A-Za-z0-9_.:-]{1,128}")
    private val skillTokenRegex = Regex("""(?<=^|\s)/skill:([A-Za-z0-9._-]+)(?=$|\s)""")
    private val busyReasonInMessageRegex = Regex("""\(([a-z_]+)\)""")

    internal fun triggerNowWith(
      conversationId: String,
      scheduleId: String,
      post: (String) -> String,
    ): ChatScheduleTriggerResult {
      validateConversationId(conversationId)
      validateScheduleId(scheduleId)
      val path = "/api/sessions/${encode(conversationId)}/schedules/${encode(scheduleId)}/trigger"
      return try {
        parseTriggerResponse(post(path), conversationId)
      } catch (error: GatewayHttpException) {
        if (error.status == 409) {
          parseTriggerConflict(error, conversationId)
        } else {
          throw error
        }
      }
    }

    fun parseStateResponse(raw: String, fallbackConversationId: String? = null): ChatScheduleState {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_CHAT_SCHEDULE_STATE" }
      val payload = root.getJSONObject("payload")
      return parseStatePayload(payload, fallbackConversationId)
    }

    fun parseMutationStateResponse(raw: String, fallbackConversationId: String? = null): ChatScheduleState {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_CHAT_SCHEDULE_MUTATION" }
      val payload = root.getJSONObject("payload")
      val stateObj = payload.optJSONObject("state") ?: payload
      return parseStatePayload(stateObj, fallbackConversationId)
    }

    fun parseTriggerResponse(raw: String, fallbackConversationId: String? = null): ChatScheduleTriggerResult {
      val root = JSONObject(raw)
      val payload = root.optJSONObject("payload") ?: JSONObject()
      val triggered = payload.optBoolean("triggered", root.optBoolean("ok"))
      val skipReason = payload.optStringOrNull("skipReason")
      val run = payload.optJSONObject("run")?.let(::parseRun)
      val state = payload.optJSONObject("state")?.let { parseStatePayload(it, fallbackConversationId) }
      return ChatScheduleTriggerResult(
        triggered = triggered,
        skipReason = skipReason,
        run = run,
        state = state,
      )
    }

    fun parseTriggerConflict(
      error: GatewayHttpException,
      fallbackConversationId: String? = null,
    ): ChatScheduleTriggerResult {
      val rawBody = error.body?.takeIf(String::isNotBlank)
      if (rawBody != null) {
        val parsed = runCatching { parseTriggerResponse(rawBody, fallbackConversationId) }.getOrNull()
        if (parsed != null) return parsed.copy(triggered = false)
      }
      val inferredSkip = error.detail?.let { detail ->
        busyReasonInMessageRegex.find(detail)?.groupValues?.getOrNull(1)
      } ?: if (error.code == "SESSION_BUSY") "session_blocked" else null
      return ChatScheduleTriggerResult(
        triggered = false,
        skipReason = inferredSkip,
        run = null,
        state = null,
      )
    }

    fun parseStatePayload(payload: JSONObject, fallbackConversationId: String? = null): ChatScheduleState {
      val conversationId = payload.optStringOrNull("conversationId")
        ?: fallbackConversationId
        ?: error("MISSING_CONVERSATION_ID")
      val schedule = payload.optJSONObject("schedule")?.let(::parseSchedule)
      val draft = payload.optJSONObject("draft")?.let(::parseSchedule)
      val runsArray = payload.optJSONArray("runs")
      val runs = if (runsArray != null) {
        (0 until runsArray.length()).mapNotNull { idx ->
          runsArray.optJSONObject(idx)?.let(::parseRun)
        }
      } else emptyList()
      return ChatScheduleState(
        conversationId = conversationId,
        schedule = schedule,
        draft = draft,
        runs = runs,
      )
    }

    fun parseRealtimeUpdate(
      data: JSONObject,
      currentState: ChatScheduleState?,
    ): ChatScheduleState? {
      val conversationId = data.optStringOrNull("conversationId") ?: return null
      val hasSchedule = data.has("schedule")
      val hasDraft = data.has("draft")
      val schedule = if (hasSchedule) {
        if (data.isNull("schedule")) null else data.optJSONObject("schedule")?.let(::parseSchedule)
      } else {
        currentState?.takeIf { it.conversationId == conversationId }?.schedule
      }
      val draft = if (hasDraft) {
        if (data.isNull("draft")) null else data.optJSONObject("draft")?.let(::parseSchedule)
      } else {
        currentState?.takeIf { it.conversationId == conversationId }?.draft
      }
      val latestRun = if (data.has("latestRun") && !data.isNull("latestRun")) {
        data.optJSONObject("latestRun")?.let(::parseRun)
      } else null
      val priorRuns = currentState?.takeIf { it.conversationId == conversationId }?.runs.orEmpty()
      val mergedRuns = if (latestRun != null) {
        (listOf(latestRun) + priorRuns.filterNot { it.id == latestRun.id }).take(25)
      } else {
        priorRuns
      }
      return ChatScheduleState(
        conversationId = conversationId,
        schedule = schedule,
        draft = draft,
        runs = mergedRuns,
      )
    }

    fun parseScheduleRule(obj: JSONObject): ChatScheduleRule {
      return when (val kind = obj.optString("kind")) {
        "cron" -> ChatScheduleRule.Cron(
          expr = obj.optString("expr").trim(),
          tz = obj.optStringOrNull("tz"),
        )
        "interval" -> ChatScheduleRule.Interval(
          everyMs = obj.optLong("everyMs", 15L * 60_000L).coerceAtLeast(60_000L),
          anchorMs = obj.optLongOrNull("anchorMs"),
        )
        else -> {
          val expr = obj.optStringOrNull("expr")
          if (expr != null) {
            ChatScheduleRule.Cron(expr = expr, tz = obj.optStringOrNull("tz"))
          } else {
            ChatScheduleRule.Interval(
              everyMs = obj.optLong("everyMs", 15L * 60_000L).coerceAtLeast(60_000L),
              anchorMs = obj.optLongOrNull("anchorMs"),
            )
          }
        }
      }
    }

    fun parseSchedule(obj: JSONObject): ChatSchedule {
      val ruleObj = obj.optJSONObject("schedule") ?: JSONObject().put("kind", "interval").put("everyMs", 15L * 60_000L)
      return ChatSchedule(
        id = obj.getString("id"),
        conversationId = obj.getString("conversationId"),
        transcriptId = obj.optStringOrNull("transcriptId"),
        mode = obj.optStringOrNull("mode") ?: "watch",
        status = obj.optStringOrNull("status") ?: "draft",
        prompt = obj.optString("prompt"),
        watchPrompt = obj.optStringOrNull("watchPrompt"),
        watcherState = obj.optStringOrNull("watcherState"),
        watcherAgentId = obj.optStringOrNull("watcherAgentId"),
        watcherModel = obj.optStringOrNull("watcherModel"),
        schedule = parseScheduleRule(ruleObj),
        stopCondition = obj.optStringOrNull("stopCondition"),
        busyPolicy = obj.optStringOrNull("busyPolicy") ?: "skip",
        maxRuns = obj.optIntOrNull("maxRuns"),
        runCount = obj.optInt("runCount", 0).coerceAtLeast(0),
        skipCount = obj.optInt("skipCount", 0).coerceAtLeast(0),
        consecutiveFailures = obj.optInt("consecutiveFailures", 0).coerceAtLeast(0),
        maxConsecutiveFailures = obj.optInt("maxConsecutiveFailures", DEFAULT_CHAT_SCHEDULE_MAX_FAILURES).coerceAtLeast(1),
        expiresAtMs = obj.optLongOrNull("expiresAtMs"),
        nextRunAtMs = obj.optLongOrNull("nextRunAtMs"),
        lastRunAtMs = obj.optLongOrNull("lastRunAtMs"),
        lastRunStatus = obj.optStringOrNull("lastRunStatus"),
        stoppedReason = obj.optStringOrNull("stoppedReason"),
        stoppedEvidence = obj.optStringOrNull("stoppedEvidence"),
        stoppedBy = obj.optStringOrNull("stoppedBy"),
        stoppedAtMs = obj.optLongOrNull("stoppedAtMs"),
        createdAtMs = obj.optLong("createdAtMs", 0L),
        updatedAtMs = obj.optLong("updatedAtMs", 0L),
      )
    }

    fun parseRun(obj: JSONObject): ChatScheduleRun {
      return ChatScheduleRun(
        id = obj.getString("id"),
        scheduleId = obj.getString("scheduleId"),
        conversationId = obj.getString("conversationId"),
        roundNumber = obj.optInt("roundNumber", 0).coerceAtLeast(0),
        status = obj.optStringOrNull("status") ?: "running",
        decision = obj.optStringOrNull("decision"),
        skipReason = obj.optStringOrNull("skipReason"),
        sessionInputId = obj.optStringOrNull("sessionInputId"),
        agentRunId = obj.optStringOrNull("agentRunId"),
        stoppedSchedule = obj.optBoolean("stoppedSchedule", false),
        stopReason = obj.optStringOrNull("stopReason"),
        stopEvidence = obj.optStringOrNull("stopEvidence"),
        watcherSummary = obj.optStringOrNull("watcherSummary"),
        summary = obj.optStringOrNull("summary"),
        error = obj.optStringOrNull("error"),
        triggeredAtMs = obj.optLong("triggeredAtMs", 0L),
        finishedAtMs = obj.optLongOrNull("finishedAtMs"),
      )
    }

    fun parseScheduleProposal(deliveryObj: JSONObject): ChatScheduleProposal? {
      val presentation = deliveryObj.optJSONObject("presentation")
        ?.takeIf { it.optString("kind") == "chat_schedule_proposal" }
        ?: deliveryObj.takeIf { it.optString("kind") == "chat_schedule_proposal" }
        ?: return null
      val scheduleId = presentation.optStringOrNull("scheduleId") ?: return null
      val conversationId = presentation.optStringOrNull("conversationId") ?: return null
      val ruleObj = presentation.optJSONObject("schedule") ?: return null
      val missingArray = presentation.optJSONArray("missingDetails")
      val missingDetails = if (missingArray != null) {
        (0 until minOf(missingArray.length(), 20)).mapNotNull { idx ->
          if (missingArray.isNull(idx)) null else missingArray.optString(idx).trim().takeIf(String::isNotBlank)
        }
      } else emptyList()
      return ChatScheduleProposal(
        scheduleId = scheduleId,
        conversationId = conversationId,
        mode = presentation.optStringOrNull("mode") ?: "watch",
        prompt = presentation.optString("prompt"),
        watchPrompt = presentation.optStringOrNull("watchPrompt"),
        watcherAgentId = presentation.optStringOrNull("watcherAgentId"),
        watcherModel = presentation.optStringOrNull("watcherModel"),
        schedule = parseScheduleRule(ruleObj),
        stopCondition = presentation.optStringOrNull("stopCondition"),
        maxRuns = presentation.optIntOrNull("maxRuns"),
        expiresInHours = presentation.optDoubleOrNull("expiresInHours"),
        missingDetails = missingDetails,
        hasBaseline = presentation.optBoolean("hasBaseline", false),
      )
    }

    fun parseScheduleProposals(deliveries: JSONArray?): List<ChatScheduleProposal> {
      if (deliveries == null) return emptyList()
      val out = mutableListOf<ChatScheduleProposal>()
      for (index in 0 until minOf(deliveries.length(), 20)) {
        val delivery = deliveries.optJSONObject(index) ?: continue
        parseScheduleProposal(delivery)?.let(out::add)
      }
      return out.distinctBy { it.scheduleId }
    }

    fun buildCreateJson(input: ChatScheduleMutationInput): JSONObject {
      val obj = JSONObject()
      obj.put("mode", input.mode ?: "watch")
      obj.put("prompt", input.prompt.orEmpty())
      if (!input.watchPrompt.isNullOrBlank()) obj.put("watchPrompt", input.watchPrompt.trim())
      if (!input.watcherAgentId.isNullOrBlank()) obj.put("watcherAgentId", input.watcherAgentId.trim())
      if (!input.watcherModel.isNullOrBlank()) obj.put("watcherModel", input.watcherModel.trim())
      input.schedule?.let { obj.put("schedule", ruleToJson(it)) }
      if (!input.stopCondition.isNullOrBlank()) obj.put("stopCondition", input.stopCondition.trim())
      if (input.clearMaxRuns) {
        obj.put("maxRuns", JSONObject.NULL)
      } else if (input.maxRuns != null) {
        obj.put("maxRuns", input.maxRuns)
      }
      input.maxConsecutiveFailures?.let { obj.put("maxConsecutiveFailures", it) }
      if (input.clearExpiresInHours) {
        obj.put("expiresInHours", JSONObject.NULL)
      } else if (input.expiresInHours != null) {
        obj.put("expiresInHours", input.expiresInHours)
      }
      return obj
    }

    fun buildPatchJson(input: ChatScheduleMutationInput): JSONObject {
      val obj = JSONObject()
      input.mode?.let { obj.put("mode", it) }
      input.prompt?.let { obj.put("prompt", it) }
      when {
        input.clearWatchPrompt -> obj.put("watchPrompt", JSONObject.NULL)
        input.watchPrompt != null -> obj.put("watchPrompt", input.watchPrompt)
      }
      when {
        input.clearWatcherAgentId -> obj.put("watcherAgentId", JSONObject.NULL)
        input.watcherAgentId != null -> obj.put("watcherAgentId", input.watcherAgentId)
      }
      when {
        input.clearWatcherModel -> obj.put("watcherModel", JSONObject.NULL)
        input.watcherModel != null -> obj.put("watcherModel", input.watcherModel)
      }
      input.schedule?.let { obj.put("schedule", ruleToJson(it)) }
      when {
        input.clearStopCondition -> obj.put("stopCondition", JSONObject.NULL)
        input.stopCondition != null -> obj.put("stopCondition", input.stopCondition)
      }
      when {
        input.clearMaxRuns -> obj.put("maxRuns", JSONObject.NULL)
        input.maxRuns != null -> obj.put("maxRuns", input.maxRuns)
      }
      input.maxConsecutiveFailures?.let { obj.put("maxConsecutiveFailures", it) }
      when {
        input.clearExpiresInHours -> obj.put("expiresInHours", JSONObject.NULL)
        input.expiresInHours != null -> obj.put("expiresInHours", input.expiresInHours)
      }
      input.status?.let { obj.put("status", it) }
      input.stoppedReason?.let { obj.put("stoppedReason", it) }
      return obj
    }

    fun ruleToJson(rule: ChatScheduleRule): JSONObject = when (rule) {
      is ChatScheduleRule.Interval -> JSONObject()
        .put("kind", "interval")
        .put("everyMs", rule.everyMs)
        .apply { rule.anchorMs?.let { put("anchorMs", it) } }
      is ChatScheduleRule.Cron -> JSONObject()
        .put("kind", "cron")
        .put("expr", rule.expr)
        .apply { rule.tz?.takeIf(String::isNotBlank)?.let { put("tz", it) } }
    }

    fun formatWatcherStateSummary(raw: String): String {
      val trimmed = raw.trim()
      if (!trimmed.startsWith("{")) return trimmed
      return runCatching {
        val parsed = JSONObject(trimmed)
        val parts = mutableListOf<String>()
        val keys = parsed.keys()
        while (keys.hasNext() && parts.size < 6) {
          val key = keys.next()
          if (parsed.isNull(key)) continue
          val value = parsed.opt(key) ?: continue
          when (value) {
            is JSONArray -> parts += "$key: ${value.length()}"
            is JSONObject -> Unit
            is String -> if (value.isNotEmpty()) parts += "$key: $value"
            else -> parts += "$key: $value"
          }
        }
        if (parts.isNotEmpty()) parts.joinToString(" · ") else trimmed
      }.getOrDefault(trimmed)
    }

    fun parseSkillPromptSegments(text: String): List<SchedulePromptSegment> {
      if (text.isEmpty()) return emptyList()
      val segments = mutableListOf<SchedulePromptSegment>()
      var cursor = 0
      for (match in skillTokenRegex.findAll(text)) {
        val start = match.range.first
        val end = match.range.last + 1
        if (start > cursor) {
          segments += SchedulePromptSegment.Text(text.substring(cursor, start))
        }
        val skillName = match.groupValues[1]
        segments += SchedulePromptSegment.Skill(skillName)
        cursor = end
      }
      if (cursor < text.length) {
        segments += SchedulePromptSegment.Text(text.substring(cursor))
      }
      return segments
    }

    fun formatScheduleCadence(rule: ChatScheduleRule, isZh: Boolean): String = when (rule) {
      is ChatScheduleRule.Cron -> "Cron (${rule.expr})"
      is ChatScheduleRule.Interval -> {
        val minutes = kotlin.math.round(rule.everyMs.toDouble() / 60_000.0).toLong().coerceAtLeast(1L)
        if (minutes >= 60L && minutes % 60L == 0L) {
          val hours = minutes / 60L
          if (isZh) "每 $hours 小时" else "Every ${hours}h"
        } else {
          if (isZh) "每 $minutes 分钟" else "Every ${minutes}m"
        }
      }
    }

    fun formatSkipReason(reason: String?, isZh: Boolean): String = when (reason) {
      "active_run" -> if (isZh) "对话正在执行中" else "Chat is currently running"
      "queued_inputs" -> if (isZh) "队列中有待处理消息" else "Queued messages pending"
      "awaiting_clarification" -> if (isZh) "等待用户确认或澄清" else "Waiting for user clarification"
      "awaiting_secret" -> if (isZh) "等待用户输入密钥" else "Waiting for secret input"
      "session_blocked" -> if (isZh) "会话暂时忙碌" else "Session is currently busy"
      else -> if (isZh) "对话忙碌" else "Session busy"
    }

    fun formatScheduleTimeShort(
      ms: Long?,
      nowMs: Long = System.currentTimeMillis(),
      zoneId: ZoneId = ZoneId.systemDefault(),
    ): String {
      if (ms == null || ms <= 0L) return "—"
      val target = Instant.ofEpochMilli(ms).atZone(zoneId)
      val now = Instant.ofEpochMilli(nowMs).atZone(zoneId)
      val hh = target.hour.toString().padStart(2, '0')
      val mm = target.minute.toString().padStart(2, '0')
      return if (target.year == now.year && target.dayOfYear == now.dayOfYear) {
        "$hh:$mm"
      } else {
        "${target.monthValue}/${target.dayOfMonth} $hh:$mm"
      }
    }

    private fun validateConversationId(conversationId: String) {
      require(conversationIdRegex.matches(conversationId)) { "INVALID_CONVERSATION_ID" }
    }

    private fun validateScheduleId(scheduleId: String) {
      require(scheduleIdRegex.matches(scheduleId)) { "INVALID_SCHEDULE_ID" }
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    private fun JSONObject.optStringOrNull(key: String): String? {
      if (!has(key) || isNull(key)) return null
      val value = opt(key) as? String ?: return null
      return value.takeIf(String::isNotBlank)
    }

    private fun JSONObject.optLongOrNull(key: String): Long? {
      if (!has(key) || isNull(key)) return null
      val value = opt(key) as? Number ?: return null
      return value.toLong()
    }

    private fun JSONObject.optIntOrNull(key: String): Int? {
      if (!has(key) || isNull(key)) return null
      val value = opt(key) as? Number ?: return null
      return value.toInt()
    }

    private fun JSONObject.optDoubleOrNull(key: String): Double? {
      if (!has(key) || isNull(key)) return null
      val value = opt(key) as? Number ?: return null
      return value.toDouble().takeIf { it.isFinite() }
    }
  }
}
