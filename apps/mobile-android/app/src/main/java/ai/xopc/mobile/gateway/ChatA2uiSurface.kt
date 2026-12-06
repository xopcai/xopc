package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject

data class ChatA2uiSurface(
  val id: String,
  val fallback: String = "",
  val messages: List<String> = emptyList(),
  val revision: Int = 0,
  val status: String? = null,
) {
  fun merge(next: ChatA2uiSurface): ChatA2uiSurface {
    val latest = if (next.revision >= revision) next else this
    return latest.copy(
      fallback = next.fallback.ifBlank { fallback },
      messages = if (next.messages.isEmpty()) messages else if (next.revision == 0 && messages.isNotEmpty()) messages else next.messages,
      status = latest.status ?: status ?: next.status,
    )
  }

  companion object {
    private val validId = Regex("[a-zA-Z0-9._:-]{1,128}")

    internal fun deliveries(rows: JSONArray?): List<ChatA2uiSurface> =
      (0 until (rows?.length() ?: 0)).mapNotNull { index ->
        val presentation = rows?.optJSONObject(index)?.optJSONObject("presentation") ?: return@mapNotNull null
        if (presentation.optString("kind") != "a2ui_surface") return@mapNotNull null
        val id = presentation.optString("surfaceId").takeIf(validId::matches) ?: return@mapNotNull null
        ChatA2uiSurface(id, presentation.optString("fallbackMarkdown"), packets(presentation.optJSONArray("messagesV09")),
          status = presentation.optString("status").takeIf(String::isNotEmpty))
      }

    internal fun stream(payload: JSONObject): ChatA2uiSurface? {
      if (payload.optString("kind") != "a2ui_surface") return null
      val id = payload.optString("surfaceId").takeIf(validId::matches) ?: return null
      val revision = payload.optInt("revision").takeIf { it > 0 } ?: return null
      val operation = payload.optString("operation")
      return ChatA2uiSurface(id, messages = if (operation == "open") packets(payload.optJSONArray("messagesV09")) else emptyList(),
        revision = revision, status = if (operation == "close") "closed" else payload.optString("status").takeIf(String::isNotEmpty))
    }

    internal fun packets(rows: JSONArray?): List<String> =
      (0 until (rows?.length() ?: 0)).mapNotNull { rows?.optJSONObject(it)?.toString() }
  }
}

internal fun mergeChatA2uiSurfaces(previous: List<ChatA2uiSurface>, incoming: List<ChatA2uiSurface>): List<ChatA2uiSurface> =
  (previous + incoming).groupBy { it.id }.values.map { list -> list.reduce(ChatA2uiSurface::merge) }
