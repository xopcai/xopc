package ai.xopc.mobile.gateway

import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

data class QueuedChatInput(
  val conversationId: String,
  val transcriptId: String,
  val input: PendingInput,
  val failed: Boolean = false,
  val attempted: Boolean = false,
  val startsConversation: Boolean = false,
)

internal class ChatOutbox(
  private val read: (String) -> String?,
  private val write: (String, String) -> Unit,
) {
  private fun key(profile: GatewayProfile) = "outbox." + profile.gatewayId + "." + profile.deviceId

  @Synchronized
  fun list(profile: GatewayProfile): List<QueuedChatInput> {
    val rows = read(key(profile))?.let(::JSONArray) ?: return emptyList()
    return List(rows.length()) { index ->
      val row = rows.getJSONObject(index)
      QueuedChatInput(row.getString("conversationId"), row.getString("transcriptId"),
        ConversationRepository.parsePendingInput(row.toString()), row.optBoolean("failed"), row.optBoolean("attempted"), row.optBoolean("startsConversation"))
    }
  }

  @Synchronized
  fun enqueue(profile: GatewayProfile, entry: QueuedChatInput) {
    require(if (entry.startsConversation) entry.transcriptId.isEmpty() && entry.input.taskId == null else entry.transcriptId.isNotBlank())
    val rows = list(profile)
    if (rows.none { it.input.clientMessageId == entry.input.clientMessageId }) save(profile, rows + entry)
  }

  @Synchronized
  fun markAttempted(profile: GatewayProfile, id: String) {
    save(profile, list(profile).map { if (it.input.clientMessageId == id) it.copy(attempted = true) else it })
  }

  @Synchronized
  fun retry(profile: GatewayProfile, id: String) {
    save(profile, list(profile).map { if (it.input.clientMessageId == id) it.copy(failed = false) else it })
  }

  @Synchronized
  fun finish(profile: GatewayProfile, id: String, failed: Boolean = false, transcript: String? = null) {
    val rows = list(profile)
    val start = rows.firstOrNull { it.input.clientMessageId == id && it.startsConversation }
    save(profile, rows.mapNotNull {
      when {
        it.input.clientMessageId == id -> if (failed) it.copy(failed = true) else null
        start != null && it.conversationId == start.conversationId && it.startsConversation && !transcript.isNullOrBlank() ->
          it.copy(startsConversation = false, transcriptId = transcript)
        else -> it
      }
    })
  }

  private fun save(profile: GatewayProfile, items: List<QueuedChatInput>) {
    val rows = JSONArray()
    items.forEach { item ->
      val input = item.input
      rows.put(JSONObject().put("conversationId", item.conversationId).put("transcriptId", item.transcriptId)
        .put("startsConversation", item.startsConversation).putOpt("taskId", input.taskId)
        .put("kind", if (input.taskId != null) "task" else "append").put("clientMessageId", input.clientMessageId).put("failed", item.failed).put("attempted", item.attempted)
        .put("localAttachments", ConversationRepository.attachmentsJson(input.attachments))
        .apply { input.replyTo?.let { put("localReplyTo", ConversationRepository.replyToSnapshotJson(it)) } }
        .put("input", JSONObject().put("content", input.content)
          .put("contextRefs", ConversationRepository.contextRefsJson(input.contextRefs))
          .apply { ConversationRepository.replyToWireJson(input.replyTo)?.let { put("replyTo", it) } }))
    }
    write(key(profile), rows.toString())
  }

  companion object {
    fun next(rows: List<QueuedChatInput>): QueuedChatInput? =
      rows.distinctBy { it.conversationId }.firstOrNull { !it.failed }

    fun interrupted(error: Throwable): Boolean = when (error) {
      is GatewayHttpException -> error.status in setOf(408, 429) || error.status >= 500
      is IOException -> true
      else -> error.message in setOf("REALTIME_NOT_READY", "NO_VERIFIED_ROUTE", "INPUT_NOT_CONFIRMED")
    }
  }
}
