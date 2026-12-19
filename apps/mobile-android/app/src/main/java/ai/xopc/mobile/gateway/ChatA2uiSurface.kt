package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject

data class ChatA2uiSubmissionReceipt(
  val actionId: String,
  val actionName: String,
  val sourceComponentId: String,
  val summaryText: String? = null,
  val submittedAtMs: Long,
) {
  companion object {
    internal fun parse(json: JSONObject?): ChatA2uiSubmissionReceipt? {
      if (json == null) return null
      val actionId = json.optNonNullString("actionId") ?: return null
      val actionName = json.optNonNullString("actionName") ?: return null
      val sourceComponentId = json.optNonNullString("sourceComponentId") ?: return null
      val submittedAtMs = (json.opt("submittedAtMs") as? Number)?.toLong()?.takeIf { it >= 0L } ?: 0L
      val summaryText = json.optNonNullString("summaryText")
      return ChatA2uiSubmissionReceipt(
        actionId = actionId,
        actionName = actionName,
        sourceComponentId = sourceComponentId,
        summaryText = summaryText,
        submittedAtMs = submittedAtMs,
      )
    }
  }
}

data class ChatA2uiSurface(
  val id: String,
  val fallback: String = "",
  val messages: List<String> = emptyList(),
  val revision: Int = 0,
  val status: String? = null,
  val title: String? = null,
  val preferredDisplayMode: String? = null,
  val closeReason: String? = null,
  val lastSubmission: ChatA2uiSubmissionReceipt? = null,
) {
  fun merge(next: ChatA2uiSurface): ChatA2uiSurface {
    val preferNext = next.revision >= revision
    val latest = if (preferNext) next else this
    val older = if (preferNext) this else next
    val resolvedStatus = latest.status ?: older.status
    return latest.copy(
      fallback = latest.fallback.ifBlank { older.fallback },
      messages = latest.messages.ifEmpty { older.messages },
      status = resolvedStatus,
      title = latest.title?.takeIf(String::isNotBlank) ?: older.title?.takeIf(String::isNotBlank),
      preferredDisplayMode = latest.preferredDisplayMode ?: older.preferredDisplayMode,
      closeReason = if (resolvedStatus == "active") null else (latest.closeReason ?: older.closeReason),
      lastSubmission = latest.lastSubmission ?: older.lastSubmission,
    )
  }

  companion object {
    internal val validId = Regex("[a-zA-Z0-9._:-]{1,128}")
    internal fun isValidId(value: String): Boolean =
      validId.matches(value) && value != "." && value != ".."
    private val validDisplayModes = setOf("inline", "sidepane", "modal")
    private val validStatuses = setOf("active", "submitted", "closed")
    private val validCloseReasons = setOf("superseded", "agent_closed")

    internal fun deliveries(rows: JSONArray?): List<ChatA2uiSurface> =
      (0 until (rows?.length() ?: 0)).mapNotNull { index ->
        val presentation = rows?.optJSONObject(index)?.optJSONObject("presentation") ?: return@mapNotNull null
        if (presentation.optString("kind") != "a2ui_surface") return@mapNotNull null
        val id = presentation.optNonNullString("surfaceId")?.takeIf(::isValidId) ?: return@mapNotNull null
        ChatA2uiSurface(
          id = id,
          fallback = presentation.optNonNullString("fallbackMarkdown").orEmpty(),
          messages = packets(presentation.optJSONArray("messagesV09")),
          status = presentation.optNonNullString("status")?.takeIf(validStatuses::contains),
          title = presentation.optNonNullString("title"),
          preferredDisplayMode = presentation.optNonNullString("preferredDisplayMode")?.takeIf(validDisplayModes::contains),
          closeReason = presentation.optNonNullString("closeReason")?.takeIf(validCloseReasons::contains),
          lastSubmission = ChatA2uiSubmissionReceipt.parse(presentation.optJSONObject("lastSubmission")),
        )
      }

    internal fun stream(payload: JSONObject): ChatA2uiSurface? {
      if (payload.optString("kind") != "a2ui_surface") return null
      val id = payload.optNonNullString("surfaceId")?.takeIf(::isValidId) ?: return null
      val revision = payload.optInt("revision").takeIf { it > 0 } ?: return null
      val operation = payload.optString("operation")
      val status = if (operation == "close") {
        "closed"
      } else {
        payload.optNonNullString("status")?.takeIf(validStatuses::contains)
      }
      return ChatA2uiSurface(
        id = id,
        messages = if (operation == "open") packets(payload.optJSONArray("messagesV09")) else emptyList(),
        revision = revision,
        status = status,
        title = payload.optNonNullString("title"),
        preferredDisplayMode = payload.optNonNullString("preferredDisplayMode")?.takeIf(validDisplayModes::contains),
        closeReason = payload.optNonNullString("closeReason")?.takeIf(validCloseReasons::contains),
        lastSubmission = ChatA2uiSubmissionReceipt.parse(payload.optJSONObject("lastSubmission")),
      )
    }

    /**
     * Parses a surface state snapshot from:
     * - `GET /api/ui-surfaces/:id?version=v0.9` (`surface` object)
     * - `POST /api/ui-surfaces/:id/actions` (200 response or 409 `surfaceSnapshot` lock payload)
     * - `ui_surface.updated` realtime events
     */
    internal fun fromSnapshot(json: JSONObject): ChatA2uiSurface? {
      val source = json.optJSONObject("surface") ?: json.optJSONObject("surfaceSnapshot") ?: json
      val id = source.optNonNullString("surfaceId")?.takeIf(::isValidId) ?: return null
      val revision = source.optInt("revision", 0).coerceAtLeast(0)
      val status = source.optNonNullString("status")?.takeIf(validStatuses::contains)
      return ChatA2uiSurface(
        id = id,
        fallback = source.optNonNullString("fallbackMarkdown").orEmpty(),
        messages = packets(source.optJSONArray("messagesV09")),
        revision = revision,
        status = status,
        title = source.optNonNullString("title"),
        preferredDisplayMode = source.optNonNullString("preferredDisplayMode")?.takeIf(validDisplayModes::contains),
        closeReason = source.optNonNullString("closeReason")?.takeIf(validCloseReasons::contains),
        lastSubmission = ChatA2uiSubmissionReceipt.parse(source.optJSONObject("lastSubmission")),
      )
    }

    internal fun packets(rows: JSONArray?): List<String> =
      (0 until (rows?.length() ?: 0)).mapNotNull { rows?.optJSONObject(it)?.toString() }
  }
}

internal fun JSONObject.optNonNullString(key: String): String? =
  (opt(key) as? String)?.trim()?.takeIf(String::isNotEmpty)

internal fun mergeChatA2uiSurfaces(previous: List<ChatA2uiSurface>, incoming: List<ChatA2uiSurface>): List<ChatA2uiSurface> =
  (previous + incoming).groupBy { it.id }.values.map { list -> list.reduce(ChatA2uiSurface::merge) }
