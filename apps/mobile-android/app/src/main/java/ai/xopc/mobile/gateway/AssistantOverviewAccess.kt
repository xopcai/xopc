package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

internal data class AssistantWork(
  val id: String, val title: String, val status: String,
  val presentationStatus: String, val needsAttention: Boolean, val updatedAt: Long,
) {
  val displayStatus: String get() = presentationStatus.ifBlank { status }
  val ended: Boolean get() = status in setOf("completed", "cancelled")
  val isWorking: Boolean get() = !ended && !needsAttention && displayStatus in setOf("queued", "running")
}
internal data class AssistantWorkPage(val current: List<AssistantWork>, val history: List<AssistantWork>, val total: Int,
  val inboxPendingCount: Int = 0)
internal data class AssistantDelivery(
  val id: String, val title: String, val taskTitle: String?, val conversationId: String?,
  val target: ConversationTarget?, val media: ConversationMedia?, val musicJob: String?,
)
internal data class AssistantDeliveryPage(val items: List<AssistantDelivery>, val nextOffset: Int?)
internal data class AssistantPendingItem(val id: String, val title: String, val summary: String,
  val draft: String?, val proposal: String?, val requiresApproval: Boolean)

class AssistantOverviewAccess internal constructor(private val gateway: GatewaySession, private val automations: AutomationRepository) {
  private val proactivity = ProactivityRepository(gateway)
  internal val taskExternalActions = TaskExternalActionsAccess(gateway)

  internal fun pending(gatewayId: String): List<AssistantPendingItem> = gateway.withActiveGateway(gatewayId) {
    payload("/api/proactive/inbox?limit=100").getJSONArray("items").objects().map { row ->
      val draft = row.optJSONObject("preparedPayload")?.text("preparedDraft")
      val proposal = row.optJSONObject("proposedAction")
      AssistantPendingItem(row.getString("id"), row.getString("title"), row.getString("summary"), draft,
        proposal?.text("label"), draft != null || (proposal != null && proposal.optString("kind") != "acknowledge"))
    }
  }

  internal fun resolvePending(gatewayId: String, id: String, action: String): Unit = gateway.withActiveGateway(gatewayId) {
    val segment = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
    val body = JSONObject().put("action", action).put("idempotencyKey", "ada-inbox:$action:$id").toString()
    gateway.request("/api/proactive/inbox/$segment/act", "POST", body)
  }

  internal fun work(offset: Int, limit: Int = 10): AssistantWorkPage {
    val data = payload("/api/assistant/activity?view=work&limit=$limit&offset=$offset")
    return AssistantWorkPage(tasks(data.getJSONArray("current")), tasks(data.getJSONArray("items")), data.getInt("total"),
      data.optInt("inboxPendingCount"))
  }

  internal fun deliveries(offset: Int, assistantConversationId: String): AssistantDeliveryPage {
    val data = payload("/api/assistant/activity?view=deliverables&limit=15&offset=$offset")
    val nextOffset = data.optInt("nextOffset", -1).takeIf { it > offset }
    val items = data.getJSONArray("items").objects().map { row ->
      val task = row.optJSONObject("task")
      val ref = row.optJSONObject("reference")
      val artifact = row.optJSONObject("artifact")
      val title = artifact?.text("title") ?: ref?.text("title") ?: task?.text("title") ?: row.getString("id")
      val conversationId = task?.text("conversationId")
      val target = ref?.let {
        val kind = it.text("kind")
        val id = it.text("id")
        if (kind in setOf("note", "task", "automation", "project", "session") && id != null)
          ConversationTarget(kind!!, id, title) else null
      }
      val uri = artifact?.text("uri")
      val path = artifact?.text("workspaceRelativePath")
      val artifactId = artifact?.text("artifactId")
      val mime = artifact?.text("mimeType").orEmpty()
      val available = artifact?.text("availability") == "available"
      val source = conversationId ?: assistantConversationId
      val musicId = artifactId?.takeIf { available &&
        uri == "/api/music-generation/sessions/${URLEncoder.encode(source, "UTF-8")}/jobs/${URLEncoder.encode(it, "UTF-8")}/audio" }
      val media = if (available && (path != null || uri?.let {
          it.startsWith("xopc-file:") || it.startsWith("xopc-file-version:") || it.startsWith("media://")
        } == true)) ConversationMedia(artifactId ?: row.getString("id"), title,
        when {
          mime.startsWith("image/") -> "image"
          mime.startsWith("audio/") -> "audio"
          mime.startsWith("video/") -> "video"
          else -> "file"
        }, mime, artifact.optLong("sizeBytes"), uri.orEmpty(), path) else null
      AssistantDelivery(row.getString("id"), title, task?.text("title"), conversationId, target, media, musicId)
    }
    return AssistantDeliveryPage(items, nextOffset)
  }

  internal fun schedules(): List<AutomationSummary> = automations.userAutomations()

  internal fun projectNames(): Map<String, String> = runCatching {
    val root = JSONObject(gateway.request("/api/projects?limit=100"))
    val rows = root.optJSONArray("items") ?: root.optJSONArray("projects") ?: return@runCatching emptyMap()
    rows.objects().mapNotNull { row ->
      val id = row.text("id") ?: return@mapNotNull null
      val name = row.text("name") ?: return@mapNotNull null
      id to name
    }.toMap()
  }.getOrDefault(emptyMap())

  internal fun setScheduleEnabled(item: AutomationSummary, enabled: Boolean) =
    automations.setEnabled(item, enabled)

  internal fun runScheduleNow(item: AutomationSummary) = automations.runNow(item)

  internal fun following(): ProactiveFollowingSnapshot = proactivity.following()

  internal fun pendingPromotions(): List<AutonomyPromotion> = proactivity.pendingPromotions()

  internal fun acceptPromotion(id: String) = proactivity.acceptPromotion(id)

  internal fun dismissPromotion(id: String) = proactivity.dismissPromotion(id)

  internal fun patchAttentionStatus(id: String, revision: Int, status: String) =
    proactivity.patchAttentionStatus(id, revision, status)

  internal fun focusRules(): List<ProactiveFocusRule> = proactivity.focusRules()

  internal fun setFocusRuleEnabled(id: String, enabled: Boolean, expectedRevision: Int): ProactiveFocusRule? =
    proactivity.setFocusRuleEnabled(id, enabled, expectedRevision)

  internal fun deleteFocusRule(id: String) = proactivity.deleteFocusRule(id)

  private fun payload(path: String): JSONObject = JSONObject(gateway.request(path)).getJSONObject("payload")

  private fun tasks(rows: JSONArray) = rows.objects().map { row ->
    val status = row.optString("status")
    val presentationStatus = row.optJSONObject("presentation")?.optString("status").orEmpty()
    val effective = presentationStatus.ifBlank { status }
    AssistantWork(
      id = row.getString("id"),
      title = row.getString("title"),
      status = status,
      presentationStatus = presentationStatus,
      needsAttention = row.optJSONObject("attention") != null || effective in setOf("waiting_user", "failed"),
      updatedAt = row.optLong("updatedAt"),
    )
  }

  private fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).takeIf(String::isNotBlank)
  private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)
}
