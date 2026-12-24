package ai.xopc.mobile.gateway

import android.content.Context
import java.net.URLEncoder
import java.time.Instant
import java.util.UUID
import kotlin.math.ceil
import org.json.JSONArray
import org.json.JSONObject

enum class SideChatEndedReason {
  IDLE, WAITING, UNAVAILABLE, PROMOTED
}

data class SideChatSelection(
  val id: String,
  val type: String,
  val messageId: String? = null,
  val role: String? = null,
  val content: String? = null,
  val text: String? = null,
  val sourceMessageId: String? = null,
  val label: String? = null,
) {
  val summaryText: String
    get() = (text ?: content ?: label ?: "").replace(Regex("\\s+"), " ").trim()

  fun toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("type", type)
    if (!messageId.isNullOrBlank()) put("messageId", messageId)
    if (!role.isNullOrBlank()) put("role", role)
    if (!content.isNullOrBlank()) put("content", content)
    if (!text.isNullOrBlank()) put("text", text)
    if (!sourceMessageId.isNullOrBlank()) put("sourceMessageId", sourceMessageId)
    if (!label.isNullOrBlank()) put("label", label)
  }
}

data class SideChatConfig(
  val agentId: String,
  val modelRef: String,
  val thinkingLevel: String,
  val serviceTier: String? = null,
)

data class SideChatClarification(
  val requestId: String,
  val kind: String,
  val question: String,
  val expiresAt: Long? = null,
)

data class SideChatView(
  val id: String,
  val parentConversationId: String,
  val parentTitle: String? = null,
  val preview: String? = null,
  val clientInstanceId: String,
  val status: String,
  val createdAt: String,
  val lastActiveAt: String,
  val lastSeenAt: String,
  val expiresAt: String? = null,
  val serverNow: String? = null,
  val runId: String? = null,
  val clarification: SideChatClarification? = null,
  val messageCount: Int = 0,
  val selections: List<SideChatSelection> = emptyList(),
  val config: SideChatConfig,
) {
  val needsAttention: Boolean
    get() = status == "waiting-input" || status == "waiting-approval" || clarification != null

  val isRunning: Boolean
    get() = status == "running" || !runId.isNullOrBlank()
}

data class SideChatListResult(
  val sideChats: List<SideChatView>,
  val limit: Int,
  val serverNow: String?,
)

data class SideChatMessageRow(
  val id: String,
  val role: String,
  val text: String,
  val isStreaming: Boolean = false,
  val timestampMs: Long = System.currentTimeMillis(),
)

data class SideChatInputResult(
  val runId: String,
  val delivery: String,
)

data class SideChatPromoteResult(
  val conversationId: String,
  val created: Boolean,
)

data class SideChatErrorInfo(
  val status: Int,
  val code: String,
  val reason: String? = null,
  val message: String,
)

object SideChatPresentation {
  const val WARNING_WINDOW_MS = 5L * 60L * 1000L
  const val MAX_READING_MESSAGES = 20

  fun pillTitle(item: SideChatView, isZh: Boolean, emptyOrdinal: Int = 1, maxChars: Int = 10): String {
    val raw = item.preview?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
      .ifEmpty { item.selections.firstOrNull()?.summaryText.orEmpty() }
    if (raw.isNotEmpty()) {
      return if (raw.length <= maxChars) raw else raw.take((maxChars - 1).coerceAtLeast(4)).trimEnd() + "…"
    }
    val base = if (isZh) "侧边对话" else "Side chat"
    return if (emptyOrdinal > 1) "$base $emptyOrdinal" else base
  }

  fun sortForCollar(items: List<SideChatView>, unreadIds: Set<String>): List<SideChatView> =
    items.sortedWith(
      compareByDescending<SideChatView> {
        when {
          it.needsAttention -> 4
          it.isRunning -> 3
          it.id in unreadIds -> 2
          else -> 1
        }
      }.thenByDescending { it.lastActiveAt },
    )

  fun parseIsoMs(value: String?): Long? {
    if (value.isNullOrBlank()) return null
    return runCatching { Instant.parse(value).toEpochMilli() }.getOrNull()
  }

  fun remainingMs(item: SideChatView, nowMs: Long, clockOffsetMs: Long): Long? {
    if (item.isRunning) return null
    val exp = parseIsoMs(item.expiresAt) ?: return null
    return exp - (nowMs + clockOffsetMs)
  }

  fun isExpiringSoon(item: SideChatView, nowMs: Long, clockOffsetMs: Long): Boolean {
    val remaining = remainingMs(item, nowMs, clockOffsetMs) ?: return false
    return remaining <= WARNING_WINDOW_MS
  }

  fun formatRemaining(remainingMs: Long?, isZh: Boolean): String {
    if (remainingMs == null) {
      return if (isZh) "运行中（暂停空闲计时）" else "Active (idle timer paused)"
    }
    if (remainingMs <= 0L) {
      return if (isZh) "即将结束" else "Ending soon"
    }
    val totalMinutes = ceil(remainingMs / 60_000.0).toLong().coerceAtLeast(1L)
    if (totalMinutes < 60L) {
      return if (isZh) "约 ${totalMinutes} 分钟后结束" else "Ends in ~${totalMinutes}m"
    }
    val hours = totalMinutes / 60L
    val mins = totalMinutes % 60L
    return when {
      mins == 0L -> if (isZh) "约 ${hours} 小时后结束" else "Ends in ~${hours}h"
      else -> if (isZh) "约 ${hours} 小时 ${mins} 分钟后结束" else "Ends in ~${hours}h ${mins}m"
    }
  }

  fun formatQuoteForMainChat(rawText: String, existingDraft: String): String {
    val trimmed = rawText.trim()
    if (trimmed.isEmpty()) return existingDraft
    val quoted = trimmed.lines().joinToString("\n") { "> $it" }
    val current = existingDraft.trim()
    return if (current.isEmpty()) "$quoted\n\n" else "$current\n\n$quoted\n\n"
  }

  fun parseHttpError(error: Throwable): SideChatErrorInfo {
    if (error is GatewayHttpException) {
      val parsed = error.body?.let { runCatching { JSONObject(it) }.getOrNull() }
      val code = parsed?.optString("code")?.takeIf(String::isNotBlank)
        ?: error.code
        ?: when (error.status) {
          410 -> "EXPIRED"
          429 -> "LIMIT_REACHED"
          503 -> "CAPACITY_REACHED"
          404 -> "NOT_FOUND"
          409 -> "CONFLICT"
          else -> "UNKNOWN"
        }
      val reason = parsed?.optString("reason")?.takeIf(String::isNotBlank)
      val message = parsed?.optString("error")?.takeIf(String::isNotBlank)
        ?: error.detail
        ?: error.message
        ?: "Request failed"
      return SideChatErrorInfo(error.status, code, reason, message)
    }
    return SideChatErrorInfo(0, "UNKNOWN", null, error.message ?: "Request failed")
  }
}

class SideChatRepository(
  private val context: Context,
  private val session: GatewaySession,
) {
  companion object {
    private const val CLIENT_HEADER = "x-xopc-client-instance-id"
    private const val PREFS_NAME = "xopc_side_chat"

    internal fun parseView(json: JSONObject): SideChatView {
      val contextObj = json.optJSONObject("context")
      val selectionsArr = contextObj?.optJSONArray("selections")
      val selections = mutableListOf<SideChatSelection>()
      if (selectionsArr != null) {
        for (i in 0 until selectionsArr.length()) {
          val obj = selectionsArr.optJSONObject(i) ?: continue
          selections.add(
            SideChatSelection(
              id = obj.optString("id"),
              type = obj.optString("type"),
              messageId = obj.optString("messageId").takeIf(String::isNotBlank),
              role = obj.optString("role").takeIf(String::isNotBlank),
              content = obj.optString("content").takeIf(String::isNotBlank),
              text = obj.optString("text").takeIf(String::isNotBlank),
              sourceMessageId = obj.optString("sourceMessageId").takeIf(String::isNotBlank),
              label = obj.optString("label").takeIf(String::isNotBlank),
            ),
          )
        }
      }
      val configObj = json.optJSONObject("config") ?: JSONObject()
      val clarifyObj = json.optJSONObject("clarification")
      val clarify = clarifyObj?.let {
        SideChatClarification(
          requestId = it.optString("requestId"),
          kind = it.optString("kind", "input"),
          question = it.optString("question"),
          expiresAt = if (it.has("expiresAt") && !it.isNull("expiresAt")) it.optLong("expiresAt") else null,
        )
      }
      return SideChatView(
        id = json.getString("id"),
        parentConversationId = json.getString("parentConversationId"),
        parentTitle = json.optString("parentTitle").takeIf(String::isNotBlank),
        preview = json.optString("preview").takeIf(String::isNotBlank),
        clientInstanceId = json.optString("clientInstanceId"),
        status = json.optString("status", "idle"),
        createdAt = json.optString("createdAt"),
        lastActiveAt = json.optString("lastActiveAt"),
        lastSeenAt = json.optString("lastSeenAt"),
        expiresAt = if (json.isNull("expiresAt")) null else json.optString("expiresAt").takeIf(String::isNotBlank),
        serverNow = json.optString("serverNow").takeIf(String::isNotBlank),
        runId = json.optString("runId").takeIf(String::isNotBlank),
        clarification = clarify,
        messageCount = json.optInt("messageCount", 0),
        selections = selections,
        config = SideChatConfig(
          agentId = configObj.optString("agentId", "main"),
          modelRef = configObj.optString("modelRef"),
          thinkingLevel = configObj.optString("thinkingLevel", "off"),
          serviceTier = configObj.optString("serviceTier").takeIf(String::isNotBlank),
        ),
      )
    }

    internal fun parseMessages(arr: JSONArray, sideChatId: String): List<SideChatMessageRow> {
      val rows = mutableListOf<SideChatMessageRow>()
      for (i in 0 until arr.length()) {
        val msg = arr.optJSONObject(i) ?: continue
        if (msg.optBoolean("display", true) == false) continue
        val metadata = msg.optJSONObject("metadata")
        if (metadata?.optBoolean("hiddenFromClient", false) == true) continue
        val role = msg.optString("role")
        if (role != "user" && role != "assistant") continue
        val content = msg.opt("content")
        val text = when (content) {
          is String -> content
          is JSONArray -> buildString {
            for (j in 0 until content.length()) {
              val block = content.optJSONObject(j) ?: continue
              if (block.optString("type") == "text") {
                val part = block.optString("text")
                if (part.isNotEmpty()) {
                  if (isNotEmpty()) append('\n')
                  append(part)
                }
              }
            }
          }
          else -> ""
        }.trim()
        if (text.isEmpty()) continue
        val id = metadata?.optString("clientMessageId")?.takeIf(String::isNotBlank)
          ?: msg.optString("id").takeIf(String::isNotBlank)
          ?: msg.optString("messageId").takeIf(String::isNotBlank)
          ?: "$sideChatId:$i"
        rows.add(SideChatMessageRow(id = id, role = role, text = text, timestampMs = msg.optLong("timestamp", System.currentTimeMillis())))
      }
      return rows
    }
  }

  fun clientInstanceId(): String {
    val gatewayId = session.currentProfile()?.gatewayId?.takeIf(String::isNotBlank) ?: "default"
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val key = "client_id_$gatewayId"
    val existing = prefs.getString(key, null)
    if (!existing.isNullOrBlank()) return existing
    val created = "mobile-android-${UUID.randomUUID()}"
    prefs.edit().putString(key, created).apply()
    return created
  }

  private fun headers(): Map<String, String> = mapOf(CLIENT_HEADER to clientInstanceId())

  private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

  fun list(parentConversationId: String? = null): SideChatListResult {
    val query = if (!parentConversationId.isNullOrBlank()) "?parentConversationId=${encode(parentConversationId)}" else ""
    val raw = session.request("/api/side-chats$query", "GET", "", headers())
    val json = JSONObject(raw)
    val arr = json.optJSONArray("sideChats") ?: JSONArray()
    val items = buildList {
      for (i in 0 until arr.length()) {
        arr.optJSONObject(i)?.let { add(parseView(it)) }
      }
    }
    return SideChatListResult(
      sideChats = items,
      limit = json.optInt("limit", 100),
      serverNow = json.optString("serverNow").takeIf(String::isNotBlank),
    )
  }

  fun create(parentConversationId: String, selections: List<SideChatSelection> = emptyList()): SideChatView {
    val body = JSONObject().put("clientInstanceId", clientInstanceId())
    if (selections.isNotEmpty()) {
      body.put("selections", JSONArray().apply { selections.forEach { put(it.toJson()) } })
    }
    val raw = session.request("/api/sessions/${encode(parentConversationId)}/side-chats", "POST", body.toString(), headers())
    return parseView(JSONObject(raw).getJSONObject("sideChat"))
  }

  fun get(sideChatId: String): SideChatView {
    val raw = session.request("/api/side-chats/${encode(sideChatId)}", "GET", "", headers())
    return parseView(JSONObject(raw).getJSONObject("sideChat"))
  }

  fun getMessages(sideChatId: String): List<SideChatMessageRow> {
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/messages", "GET", "", headers())
    val arr = JSONObject(raw).optJSONArray("messages") ?: JSONArray()
    return parseMessages(arr, sideChatId)
  }

  fun patchConfig(sideChatId: String, agentId: String? = null, modelRef: String? = null, thinkingLevel: String? = null): SideChatView {
    val body = JSONObject().put("clientInstanceId", clientInstanceId())
    if (!agentId.isNullOrBlank()) body.put("agentId", agentId)
    if (!modelRef.isNullOrBlank()) body.put("modelRef", modelRef)
    if (!thinkingLevel.isNullOrBlank()) body.put("thinkingLevel", thinkingLevel)
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/config", "PATCH", body.toString(), headers())
    return parseView(JSONObject(raw).getJSONObject("sideChat"))
  }

  fun heartbeat(sideChatId: String): SideChatView {
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/heartbeat", "POST", "{}", headers())
    return parseView(JSONObject(raw).getJSONObject("sideChat"))
  }

  fun extend(sideChatId: String): SideChatView {
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/extend", "POST", "{}", headers())
    return parseView(JSONObject(raw).getJSONObject("sideChat"))
  }

  fun sendInput(sideChatId: String, content: String, delivery: String, clientMessageId: String): SideChatInputResult {
    val body = JSONObject()
      .put("clientInstanceId", clientInstanceId())
      .put("content", content)
      .put("delivery", delivery)
      .put("clientMessageId", clientMessageId)
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/inputs", "POST", body.toString(), headers())
    val payload = JSONObject(raw).getJSONObject("payload")
    return SideChatInputResult(
      runId = payload.getString("runId"),
      delivery = payload.optString("delivery", "next"),
    )
  }

  fun abort(sideChatId: String, runId: String?) {
    val body = JSONObject().put("clientInstanceId", clientInstanceId())
    if (!runId.isNullOrBlank()) body.put("runId", runId)
    session.request("/api/side-chats/${encode(sideChatId)}/abort", "POST", body.toString(), headers())
  }

  fun promote(sideChatId: String): SideChatPromoteResult {
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/promote", "POST", "{}", headers())
    val json = JSONObject(raw)
    return SideChatPromoteResult(
      conversationId = json.getString("conversationId"),
      created = json.optBoolean("created", true),
    )
  }

  fun dispose(sideChatId: String) {
    session.request("/api/side-chats/${encode(sideChatId)}", "DELETE", "", headers())
  }
}
