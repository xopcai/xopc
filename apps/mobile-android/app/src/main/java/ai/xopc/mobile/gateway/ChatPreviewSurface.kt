package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject

data class ChatPreviewSurface(
  val id: String,
  val title: String,
  val sourceHash: String,
  val preferredHeight: Int = 480,
) {
  fun merge(next: ChatPreviewSurface): ChatPreviewSurface = ChatPreviewSurface(
    id = id,
    title = next.title.ifBlank { title },
    sourceHash = next.sourceHash.ifBlank { sourceHash },
    preferredHeight = next.preferredHeight.coerceIn(MIN_HEIGHT, MAX_HEIGHT),
  )

  companion object {
    const val MIN_HEIGHT = 240
    const val MAX_HEIGHT = 720
    private val validId = Regex("[a-zA-Z0-9._:-]{1,128}")
    private val validHash = Regex("[a-fA-F0-9]{64}")
    private val previewKinds = setOf("inline_preview", "inline_chat_preview")

    internal fun deliveries(rows: JSONArray?): List<ChatPreviewSurface> =
      (0 until (rows?.length() ?: 0)).mapNotNull { index ->
        val delivery = rows?.optJSONObject(index) ?: return@mapNotNull null
        val presentation = delivery.optJSONObject("presentation") ?: return@mapNotNull null
        if (presentation.optString("kind") !in previewKinds) return@mapNotNull null
        val reference = presentation.optJSONObject("reference") ?: delivery.optJSONObject("primary")
        val id = (reference?.optNonNullString("id") ?: presentation.optNonNullString("id"))
          ?.takeIf { validId.matches(it) && it != "." && it != ".." } ?: return@mapNotNull null
        val sourceHash = presentation.optNonNullString("sourceHash")
          ?.takeIf(validHash::matches) ?: return@mapNotNull null
        val title = reference?.optNonNullString("title")
          ?: presentation.optNonNullString("title")
          ?: ""
        val preferredHeight = presentation.optInt("preferredHeight", 480).coerceIn(MIN_HEIGHT, MAX_HEIGHT)
        ChatPreviewSurface(
          id = id,
          title = title,
          sourceHash = sourceHash.lowercase(),
          preferredHeight = preferredHeight,
        )
      }
  }
}

data class ChatPreviewRevision(
  val previewId: String,
  val sourceHash: String,
  val markup: String,
  val styles: String = "",
  val script: String = "",
  val createdAt: Long = 0L,
) {
  companion object {
    fun parseResponse(raw: String): ChatPreviewRevision {
      val root = JSONObject(raw)
      val rev = root.optJSONObject("revision") ?: root
      return ChatPreviewRevision(
        previewId = rev.getString("previewId"),
        sourceHash = rev.getString("sourceHash"),
        markup = if (rev.isNull("markup")) "" else rev.optString("markup", ""),
        styles = if (rev.isNull("styles")) "" else rev.optString("styles", ""),
        script = if (rev.isNull("script")) "" else rev.optString("script", ""),
        createdAt = rev.optLong("createdAt", 0L),
      )
    }
  }
}

internal fun mergeChatPreviewSurfaces(
  previous: List<ChatPreviewSurface>,
  incoming: List<ChatPreviewSurface>,
): List<ChatPreviewSurface> =
  (previous + incoming).groupBy { it.id }.values.map { list -> list.reduce(ChatPreviewSurface::merge) }
