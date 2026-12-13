package ai.xopc.mobile.gateway

import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

data class ProactiveMatter(
  val id: String,
  val title: String,
  val goal: String,
  val notifyWhen: String,
  val status: String,
  val nextCheckAt: Long?,
  val lastCheckedAt: Long?,
  val lastSummary: String,
  val revision: Int,
)

data class ProactiveOneShotFollowUp(
  val id: String,
  val taskId: String?,
  val taskTitle: String?,
  val subject: String,
  val summary: String,
  val waitSummary: String?,
  val status: String,
  val displayState: String,
  val checkAt: Long?,
  val revision: Int,
) {
  val displayTitle: String
    get() = taskTitle?.takeIf(String::isNotBlank) ?: subject.ifBlank { id }
}

data class ProactiveRecurringFollowUp(
  val id: String,
  val subject: String,
  val summary: String,
  val status: String,
  val nextCheckAt: Long?,
  val revision: Int,
)

data class ProactiveFollowingSnapshot(
  val matters: List<ProactiveMatter> = emptyList(),
  val oneShot: List<ProactiveOneShotFollowUp> = emptyList(),
  val recurring: List<ProactiveRecurringFollowUp> = emptyList(),
  val waitingMatterCount: Int = 0,
  val inboxPendingCount: Int = 0,
  val digestBufferedCount: Int = 0,
  val activeCount: Int = 0,
) {
  val hasItems: Boolean
    get() = matters.isNotEmpty() || oneShot.isNotEmpty() || recurring.isNotEmpty()
}

data class ProactiveFocusRule(
  val id: String,
  val title: String,
  val instruction: String,
  val mode: String,
  val enabled: Boolean,
  val revision: Int,
)

data class AutonomyPromotion(
  val id: String,
  val title: String,
  val summary: String,
  val safetyBoundary: String,
  val consecutiveApprovals: Int,
  val status: String,
)

class ProactivityRepository(private val gateway: GatewaySession) {

  fun following(): ProactiveFollowingSnapshot =
    parseFollowingResponse(gateway.request("/api/proactivity/following"))

  fun pendingPromotions(): List<AutonomyPromotion> =
    parseAutonomyPromotionsResponse(gateway.request("/api/proactivity/autonomy-promotions?status=pending"))

  fun acceptPromotion(id: String) {
    requireValidId(id)
    gateway.request("/api/proactivity/autonomy-promotions/${encodeSegment(id)}/accept", "POST", "{}")
  }

  fun dismissPromotion(id: String) {
    requireValidId(id)
    gateway.request("/api/proactivity/autonomy-promotions/${encodeSegment(id)}/dismiss", "POST", "{}")
  }

  fun patchAttentionStatus(id: String, revision: Int, status: String) {
    requireValidId(id)
    val body = buildAttentionPatchBody(revision, status)
    gateway.request("/api/proactivity/attention/${encodeSegment(id)}", "PATCH", body)
  }

  fun focusRules(): List<ProactiveFocusRule> =
    parseFocusRulesResponse(gateway.request("/api/proactivity/focus-rules"))

  fun setFocusRuleEnabled(id: String, enabled: Boolean, expectedRevision: Int): ProactiveFocusRule? {
    requireValidId(id)
    val body = buildFocusRulePatchBody(enabled, expectedRevision)
    val raw = gateway.request("/api/proactivity/focus-rules/${encodeSegment(id)}", "PATCH", body)
    return parseSingleFocusRuleResponse(raw)
  }

  fun deleteFocusRule(id: String) {
    requireValidId(id)
    gateway.request("/api/proactivity/focus-rules/${encodeSegment(id)}", "DELETE")
  }

  fun setAssistantScheduleEnabled(id: String, enabled: Boolean, expectedRevision: Long) {
    requireValidId(id)
    val body = buildScheduleEnabledPatchBody(enabled, expectedRevision)
    gateway.request("/api/assistant/schedules/${encodeSegment(id)}", "PATCH", body)
  }

  fun runAssistantScheduleNow(id: String) {
    requireValidId(id)
    gateway.request("/api/assistant/schedules/${encodeSegment(id)}/run", "POST", "{}")
  }

  companion object {
    private val idPattern = Regex("[A-Za-z0-9_.:-]{1,128}")
    private val allowedAttentionStatuses = setOf("active", "paused", "completed")

    private fun requireValidId(id: String) {
      require(id.matches(idPattern)) { "INVALID_PROACTIVITY_ID" }
    }

    private fun encodeSegment(value: String): String =
      URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    fun buildAttentionPatchBody(revision: Int, status: String): String {
      require(revision > 0) { "INVALID_ATTENTION_REVISION" }
      require(status in allowedAttentionStatuses) { "INVALID_ATTENTION_STATUS" }
      return JSONObject()
        .put("revision", revision)
        .put("status", status)
        .toString()
    }

    fun buildFocusRulePatchBody(enabled: Boolean, expectedRevision: Int): String {
      require(expectedRevision > 0) { "INVALID_FOCUS_RULE_REVISION" }
      return JSONObject()
        .put("enabled", enabled)
        .put("expectedRevision", expectedRevision)
        .toString()
    }

    fun buildScheduleEnabledPatchBody(enabled: Boolean, expectedRevision: Long): String {
      require(expectedRevision > 0L) { "INVALID_SCHEDULE_REVISION" }
      return JSONObject()
        .put("enabled", enabled)
        .put("expectedRevision", expectedRevision)
        .toString()
    }

    fun parseFollowingResponse(raw: String): ProactiveFollowingSnapshot {
      val root = JSONObject(raw)
      require(root.optBoolean("ok", true)) { "INVALID_PROACTIVITY_FOLLOWING" }
      val payload = root.optJSONObject("payload") ?: return ProactiveFollowingSnapshot()
      val matters = payload.optJSONArray("matters").mapObjectsNotNull(::parseMatter)
      val oneShot = payload.optJSONArray("oneShot").mapObjectsNotNull(::parseOneShot)
      val recurring = payload.optJSONArray("recurring").mapObjectsNotNull(::parseRecurring)
      val defaultActiveCount = matters.count { it.status == "active" || it.status == "waiting_user" } +
        oneShot.size +
        recurring.count { it.status == "active" }
      return ProactiveFollowingSnapshot(
        matters = matters,
        oneShot = oneShot,
        recurring = recurring,
        waitingMatterCount = payload.optInt("waitingMatterCount", matters.count { it.status == "waiting_user" }).coerceAtLeast(0),
        inboxPendingCount = payload.optInt("inboxPendingCount", 0).coerceAtLeast(0),
        digestBufferedCount = payload.optInt("digestBufferedCount", 0).coerceAtLeast(0),
        activeCount = payload.optInt("activeCount", defaultActiveCount).coerceAtLeast(0),
      )
    }

    fun parseAutonomyPromotionsResponse(raw: String): List<AutonomyPromotion> {
      val root = JSONObject(raw)
      require(root.optBoolean("ok", true)) { "INVALID_AUTONOMY_PROMOTIONS" }
      val payload = root.optJSONObject("payload") ?: return emptyList()
      return payload.optJSONArray("items").mapObjectsNotNull(::parsePromotion)
    }

    fun parseFocusRulesResponse(raw: String): List<ProactiveFocusRule> {
      val root = JSONObject(raw)
      require(root.optBoolean("ok", true)) { "INVALID_FOCUS_RULES" }
      val payload = root.optJSONObject("payload") ?: return emptyList()
      return payload.optJSONArray("rules").mapObjectsNotNull(::parseFocusRule)
    }

    fun parseSingleFocusRuleResponse(raw: String): ProactiveFocusRule? {
      val root = JSONObject(raw)
      if (!root.optBoolean("ok", true)) return null
      val payload = root.optJSONObject("payload") ?: return null
      return parseFocusRule(payload)
    }

    fun followingBadgeCount(
      following: ProactiveFollowingSnapshot?,
      promotions: List<AutonomyPromotion>?,
      schedules: List<AutomationSummary>?,
    ): Int {
      val activeFollowing = following?.activeCount ?: 0
      val pendingPromotions = promotions.orEmpty().count { it.status == "pending" }
      val enabledSchedules = schedules.orEmpty().count { it.enabled }
      return activeFollowing + pendingPromotions + enabledSchedules
    }

    fun isFollowingEmpty(
      following: ProactiveFollowingSnapshot?,
      promotions: List<AutonomyPromotion>?,
      schedules: List<AutomationSummary>?,
      focusRules: List<ProactiveFocusRule>?,
    ): Boolean {
      val hasFollowing = following?.hasItems == true
      val hasPendingPromotions = promotions.orEmpty().any { it.status == "pending" }
      val hasSchedules = schedules.orEmpty().isNotEmpty()
      val hasFocusRules = focusRules.orEmpty().isNotEmpty()
      return !hasFollowing && !hasPendingPromotions && !hasSchedules && !hasFocusRules
    }

    fun prefillCursorOffset(prompt: String): Int = when {
      prompt.contains("「」") -> prompt.indexOf("「」") + 1
      prompt.contains("\"\"") -> prompt.indexOf("\"\"") + 1
      else -> prompt.length
    }

    private fun parseMatter(row: JSONObject): ProactiveMatter? {
      val id = row.optStringOrNull("id") ?: return null
      val title = row.optStringOrNull("title") ?: return null
      return ProactiveMatter(
        id = id,
        title = title,
        goal = row.optString("goal").trim(),
        notifyWhen = row.optString("notifyWhen").trim(),
        status = row.optString("status", "active").ifBlank { "active" },
        nextCheckAt = row.optLongOrNull("nextCheckAt"),
        lastCheckedAt = row.optLongOrNull("lastCheckedAt"),
        lastSummary = row.optString("lastSummary").trim(),
        revision = row.optInt("revision", 1).coerceAtLeast(1),
      )
    }

    private fun parseOneShot(row: JSONObject): ProactiveOneShotFollowUp? {
      val id = row.optStringOrNull("followUpId") ?: row.optStringOrNull("id") ?: return null
      return ProactiveOneShotFollowUp(
        id = id,
        taskId = row.optStringOrNull("taskId"),
        taskTitle = row.optStringOrNull("taskTitle"),
        subject = row.optString("subject").trim(),
        summary = row.optString("summary").trim(),
        waitSummary = row.optStringOrNull("waitSummary"),
        status = row.optString("status", "active").ifBlank { "active" },
        displayState = row.optString("displayState", "scheduled").ifBlank { "scheduled" },
        checkAt = row.optLongOrNull("checkAt"),
        revision = row.optInt("revision", 1).coerceAtLeast(1),
      )
    }

    private fun parseRecurring(row: JSONObject): ProactiveRecurringFollowUp? {
      val id = row.optStringOrNull("id") ?: return null
      return ProactiveRecurringFollowUp(
        id = id,
        subject = row.optString("subject").trim().ifBlank { id },
        summary = row.optString("summary").trim(),
        status = row.optString("status", "active").ifBlank { "active" },
        nextCheckAt = row.optLongOrNull("nextCheckAt"),
        revision = row.optInt("revision", 1).coerceAtLeast(1),
      )
    }

    private fun parsePromotion(row: JSONObject): AutonomyPromotion? {
      val id = row.optStringOrNull("id") ?: return null
      val title = row.optStringOrNull("title") ?: return null
      return AutonomyPromotion(
        id = id,
        title = title,
        summary = row.optString("summary").trim(),
        safetyBoundary = row.optString("safetyBoundary").trim(),
        consecutiveApprovals = row.optInt("consecutiveApprovals", 1).coerceAtLeast(1),
        status = row.optString("status", "pending").ifBlank { "pending" },
      )
    }

    private fun parseFocusRule(row: JSONObject): ProactiveFocusRule? {
      val id = row.optStringOrNull("id") ?: return null
      val title = row.optStringOrNull("title") ?: return null
      val rawMode = row.optString("mode", "watch")
      val mode = if (rawMode in setOf("watch", "mute", "briefing_topic")) rawMode else "watch"
      return ProactiveFocusRule(
        id = id,
        title = title,
        instruction = row.optString("instruction").trim(),
        mode = mode,
        enabled = row.optBoolean("enabled", true),
        revision = row.optInt("revision", 1).coerceAtLeast(1),
      )
    }

    private fun JSONObject.optStringOrNull(key: String): String? =
      if (has(key) && !isNull(key)) optString(key).trim().takeIf(String::isNotEmpty) else null

    private fun JSONObject.optLongOrNull(key: String): Long? =
      if (has(key) && !isNull(key)) {
        runCatching { getLong(key) }.getOrNull()?.takeIf { it > 0L }
      } else null

    private inline fun <T> JSONArray?.mapObjectsNotNull(transform: (JSONObject) -> T?): List<T> {
      if (this == null) return emptyList()
      return (0 until length()).mapNotNull { index ->
        optJSONObject(index)?.let(transform)
      }
    }
  }
}
