package ai.xopc.mobile.gateway

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.time.Instant
import java.util.Base64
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
  val rawJson: JSONObject? = null,
) {
  fun toClarificationRequest(sideChatId: String, clockOffsetMs: Long = 0L): ClarificationRequest? {
    val source = rawJson ?: return null
    val normalized = JSONObject(source.toString()).apply {
      if (!has("id") && has("requestId")) put("id", optString("requestId"))
      if (!has("version")) put("version", 1)
      if (!has("interactionMode")) put("interactionMode", if (kind == "approval") "approval" else "text")
    }
    return runCatching { ClarificationRepository.parse(normalized, sideChatId, clockOffsetMs) }.getOrNull()
  }
}

data class SideChatDraftAttachment(
  val id: String,
  val type: String,
  val name: String,
  val mimeType: String,
  val size: Int,
  val bytes: ByteArray,
) {
  fun toWireJson(): JSONObject = JSONObject()
    .put("type", type)
    .put("name", name)
    .put("mimeType", mimeType)
    .put("size", size)
    .put("data", Base64.getEncoder().encodeToString(bytes))
}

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
          rawJson = JSONObject(it.toString()),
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

    internal fun parseMessages(arr: JSONArray): List<ConversationMessage> =
      ConversationRepository.parseMessages(arr)

    internal fun importAttachment(context: Context, uri: Uri): SideChatDraftAttachment {
      require(uri.scheme == "content") { "INVALID_ATTACHMENT_URI" }
      val resolver = context.applicationContext.contentResolver
      val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
      }?.substringAfterLast('/')?.substringAfterLast('\\')?.filter { it.code >= 32 }
        ?.take(255)?.ifBlank { null } ?: "attachment"
      val mime = resolver.getType(uri)?.takeIf { it.length <= 127 && it.contains('/') }
        ?: guessMimeType(name)
      val canOptimize = ImageUploadOptimizer.isOptimizableRasterImage(mime, name)
      val readLimit = if (canOptimize) ImageUploadOptimizer.MAX_SOURCE_BYTES else ChatAttachmentStore.MAX_BYTES
      val rawBytes = resolver.openInputStream(uri)?.use { stream ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
          val n = stream.read(buf)
          if (n < 0) break
          require(out.size() + n <= readLimit) { "ATTACHMENT_LIMIT_20_MB" }
          out.write(buf, 0, n)
        }
        out.toByteArray()
      } ?: throw IllegalArgumentException("ATTACHMENT_UNAVAILABLE")
      val prepared = if (canOptimize) {
        ImageUploadOptimizer.optimizeUriForQuality(
          resolver = resolver,
          uri = uri,
          name = name,
          mimeType = mime,
          rawBytes = rawBytes,
          hardMaxBytes = ChatAttachmentStore.MAX_BYTES,
        )
      } else {
        OptimizedImageUpload(name, mime, rawBytes, optimized = false)
      }
      require(prepared.bytes.isNotEmpty()) { "EMPTY_ATTACHMENT" }
      require(prepared.bytes.size <= ChatAttachmentStore.MAX_BYTES) { "ATTACHMENT_LIMIT_20_MB" }
      return SideChatDraftAttachment(
        id = UUID.randomUUID().toString(),
        type = if (prepared.mimeType.startsWith("image/")) "image" else "document",
        name = prepared.name,
        mimeType = prepared.mimeType,
        size = prepared.bytes.size,
        bytes = prepared.bytes,
      )
    }

    private fun guessMimeType(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
      "jpg", "jpeg" -> "image/jpeg"
      "png" -> "image/png"
      "gif" -> "image/gif"
      "webp" -> "image/webp"
      "pdf" -> "application/pdf"
      "txt" -> "text/plain"
      "md" -> "text/markdown"
      "csv" -> "text/csv"
      "json" -> "application/json"
      else -> "application/octet-stream"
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

  fun getMessages(sideChatId: String): List<ConversationMessage> {
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/messages", "GET", "", headers())
    val arr = JSONObject(raw).optJSONArray("messages") ?: JSONArray()
    return parseMessages(arr)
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

  fun sendInput(
    sideChatId: String,
    content: String,
    delivery: String,
    clientMessageId: String,
    attachments: List<SideChatDraftAttachment> = emptyList(),
  ): SideChatInputResult {
    val body = JSONObject()
      .put("clientInstanceId", clientInstanceId())
      .put("content", content)
      .put("delivery", delivery)
      .put("clientMessageId", clientMessageId)
    if (attachments.isNotEmpty()) {
      body.put("attachments", JSONArray().apply { attachments.forEach { put(it.toWireJson()) } })
    }
    val raw = session.request("/api/side-chats/${encode(sideChatId)}/inputs", "POST", body.toString(), headers())
    val payload = JSONObject(raw).getJSONObject("payload")
    return SideChatInputResult(
      runId = payload.getString("runId"),
      delivery = payload.optString("delivery", "next"),
    )
  }

  fun answerClarification(sideChatId: String, requestId: String, command: ClarificationCommand) {
    val body = JSONObject().put("action", command.action)
    if (command.schemaVersion == 2) {
      body.put("schemaVersion", 2)
      if (command.action == "answer" && !command.answers.isNullOrEmpty()) {
        body.put("answers", JSONArray(command.answers.map { it.json() }))
      }
    } else if (command.action == "answer") {
      if (command.decision != null) {
        body.put("decision", command.decision)
        command.text?.trim()?.takeIf(String::isNotEmpty)?.let {
          body.put("response", JSONObject().put("text", it))
        }
      } else {
        val response = JSONObject()
        command.choiceId?.let { response.put("choiceId", it) }
        command.text?.trim()?.takeIf(String::isNotEmpty)?.let { response.put("text", it) }
        body.put("response", response)
      }
    }
    session.request(
      "/api/side-chats/${encode(sideChatId)}/clarify/${encode(requestId)}",
      "POST",
      body.toString(),
      headers(),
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
