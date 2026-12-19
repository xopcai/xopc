package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject

data class ChatMcpAppSurface(
  val surfaceId: String,
  val serverName: String = "",
  val toolName: String = "",
  val resourceUri: String = "",
  val title: String = "",
  val preferredDisplayMode: String = "inline",
  val preferredHeight: Int = 440,
  val status: String = "active",
  val fallbackMarkdown: String = "",
  val revision: Int = 0,
  val mcpAppStateJson: String? = null,
) {
  fun merge(next: ChatMcpAppSurface): ChatMcpAppSurface {
    val preferNext = next.revision >= revision
    val latest = if (preferNext) next else this
    val older = if (preferNext) this else next
    return latest.copy(
      serverName = latest.serverName.ifBlank { older.serverName },
      toolName = latest.toolName.ifBlank { older.toolName },
      resourceUri = latest.resourceUri.ifBlank { older.resourceUri },
      title = latest.title.ifBlank { older.title },
      preferredDisplayMode = latest.preferredDisplayMode.ifBlank { older.preferredDisplayMode }.ifBlank { "inline" },
      preferredHeight = when {
        latest.preferredHeight in MIN_HEIGHT..MAX_HEIGHT -> latest.preferredHeight
        older.preferredHeight in MIN_HEIGHT..MAX_HEIGHT -> older.preferredHeight
        else -> DEFAULT_HEIGHT
      },
      status = latest.status.ifBlank { older.status }.ifBlank { "active" },
      fallbackMarkdown = latest.fallbackMarkdown.ifBlank { older.fallbackMarkdown },
      mcpAppStateJson = latest.mcpAppStateJson ?: older.mcpAppStateJson,
    )
  }

  companion object {
    const val MIN_HEIGHT = 200
    const val MAX_HEIGHT = 960
    const val DEFAULT_HEIGHT = 440
    private val validDisplayModes = setOf("inline", "sidepane", "modal")
    private val validStatuses = setOf("active", "submitted", "closed")

    internal fun deliveries(rows: JSONArray?): List<ChatMcpAppSurface> =
      (0 until (rows?.length() ?: 0)).mapNotNull { index ->
        val presentation = rows?.optJSONObject(index)?.optJSONObject("presentation") ?: return@mapNotNull null
        if (presentation.optString("kind") != "mcp_app") return@mapNotNull null
        val surfaceId = presentation.optNonNullString("surfaceId")
          ?.takeIf(ChatA2uiSurface::isValidId) ?: return@mapNotNull null
        val resourceUri = presentation.optNonNullString("resourceUri")
          ?.takeIf { it.startsWith("ui://") } ?: return@mapNotNull null
        val serverName = presentation.optNonNullString("serverName").orEmpty()
        val toolName = presentation.optNonNullString("toolName").orEmpty()
        val title = presentation.optNonNullString("title").orEmpty()
        val preferredDisplayMode = presentation.optNonNullString("preferredDisplayMode")
          ?.takeIf(validDisplayModes::contains) ?: "inline"
        val preferredHeight = presentation.optInt("preferredHeight", DEFAULT_HEIGHT).coerceIn(MIN_HEIGHT, MAX_HEIGHT)
        val status = presentation.optNonNullString("status")?.takeIf(validStatuses::contains) ?: "active"
        val fallbackMarkdown = presentation.optNonNullString("fallbackMarkdown").orEmpty()
        ChatMcpAppSurface(
          surfaceId = surfaceId,
          serverName = serverName,
          toolName = toolName,
          resourceUri = resourceUri,
          title = title,
          preferredDisplayMode = preferredDisplayMode,
          preferredHeight = preferredHeight,
          status = status,
          fallbackMarkdown = fallbackMarkdown,
        )
      }

    internal fun stream(payload: JSONObject): ChatMcpAppSurface? {
      if (payload.optString("kind") != "mcp_app") return null
      val surfaceId = payload.optNonNullString("surfaceId")
        ?.takeIf(ChatA2uiSurface::isValidId) ?: return null
      val revision = payload.optInt("revision").takeIf { it > 0 } ?: return null
      val operation = payload.optString("operation")
      val status = if (operation == "close") {
        "closed"
      } else {
        payload.optNonNullString("status")?.takeIf(validStatuses::contains).orEmpty()
      }
      val preferredDisplayMode = payload.optNonNullString("preferredDisplayMode")
        ?.takeIf(validDisplayModes::contains).orEmpty()
      val preferredHeight = if (payload.has("preferredHeight") && !payload.isNull("preferredHeight")) {
        payload.optInt("preferredHeight", 0).takeIf { it in MIN_HEIGHT..MAX_HEIGHT } ?: 0
      } else {
        0
      }
      val stateJson = payload.optJSONObject("mcpAppState")?.toString()
      return ChatMcpAppSurface(
        surfaceId = surfaceId,
        title = payload.optNonNullString("title").orEmpty(),
        preferredDisplayMode = preferredDisplayMode,
        preferredHeight = preferredHeight,
        status = status,
        revision = revision,
        mcpAppStateJson = stateJson,
      )
    }

    internal fun fromSnapshot(json: JSONObject): ChatMcpAppSurface? {
      val source = json.optJSONObject("surface") ?: json.optJSONObject("surfaceSnapshot") ?: json
      val surfaceId = source.optNonNullString("surfaceId")
        ?.takeIf(ChatA2uiSurface::isValidId) ?: return null
      val revision = source.optInt("revision", 0).coerceAtLeast(0)
      val status = source.optNonNullString("status")?.takeIf(validStatuses::contains).orEmpty()
      val preferredDisplayMode = source.optNonNullString("preferredDisplayMode")
        ?.takeIf(validDisplayModes::contains).orEmpty()
      return ChatMcpAppSurface(
        surfaceId = surfaceId,
        title = source.optNonNullString("title").orEmpty(),
        preferredDisplayMode = preferredDisplayMode,
        preferredHeight = 0,
        status = status,
        fallbackMarkdown = source.optNonNullString("fallbackMarkdown").orEmpty(),
        revision = revision,
      )
    }
  }
}

internal fun mergeChatMcpAppSurfaces(
  previous: List<ChatMcpAppSurface>,
  incoming: List<ChatMcpAppSurface>,
): List<ChatMcpAppSurface> =
  (previous + incoming).groupBy { it.surfaceId }.values.map { list -> list.reduce(ChatMcpAppSurface::merge) }
