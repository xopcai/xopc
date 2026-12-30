package ai.xopc.mobile.gateway

import org.json.JSONObject

const val HIGGS_REALTIME_REF = "boson/higgs-realtime"
val HIGGS_REALTIME_VOICES = listOf("default", "chloe", "oliver")

data class AssistantRecord(
  val agentId: String,
  val conversationId: String,
  val state: String,
  val displayName: String,
  val appearance: String,
  val errorMessage: String?,
  val revision: Int = 0,
  val userCallName: String? = null,
  val naturalModel: String? = null,
  val higgsVoice: String? = null,
  val messageReactionsEnabled: Boolean? = null,
  val messageReactionsAvailable: Boolean = false,
  val transcriptId: String? = null,
)

data class NaturalVoiceModelOption(
  val id: String,
  val name: String,
  val tools: Boolean? = null,
)

data class BosonVoiceSettings(
  val credentialSource: String? = null,
  val defaultForNatural: Boolean = false,
  val voice: String = "default",
  val legacyModel: String? = null,
  val legacyModelLabel: String? = null,
  val naturalModels: List<NaturalVoiceModelOption> = emptyList(),
) {
  val defaultModel: String?
    get() = if (defaultForNatural) HIGGS_REALTIME_REF else legacyModel

  val resolvedModels: List<NaturalVoiceModelOption>
    get() = if (naturalModels.isNotEmpty()) naturalModels
      else legacyModel?.let { listOf(NaturalVoiceModelOption(it, legacyModelLabel ?: it, null)) }.orEmpty()
}

internal data class AssistantUnreadSnapshot(val conversationId: String, val transcriptId: String,
  val lastSeq: Long, val unreadCount: Int)

data class ConversationUnreadItem(
  val conversationId: String,
  val transcriptId: String,
  val lastSeq: Long,
  val unreadCount: Int,
  val hasActiveRun: Boolean = false,
)

data class ConversationUnreadSummary(
  val assistant: ConversationUnreadItem?,
  val totalUnreadCount: Int,
  val unreadConversationCount: Int,
  val activeRunCount: Int,
  val byConversation: Map<String, ConversationUnreadItem>,
)

data class ProactivitySettings(val revision: Int, val mode: String, val timezone: String,
  val quietStart: Int, val quietEnd: Int, val dailyMessages: Int, val dailyModelCalls: Int) {
  fun json(): JSONObject = JSONObject().put("revision", revision).put("mode", mode).put("timezone", timezone)
    .put("quietStart", quietStart).put("quietEnd", quietEnd).put("dailyMessages", dailyMessages)
    .put("dailyModelCalls", dailyModelCalls)
}

class AssistantRepository(private val gateway: GatewaySession) {
  fun get(): AssistantRecord? = parse(gateway.request("/api/assistant"))

  internal fun unread(gatewayId: String): AssistantUnreadSnapshot? =
    parseUnread(gateway.request("/api/assistant/unread", expectedGatewayId = gatewayId))

  internal fun unreadSummary(gatewayId: String): ConversationUnreadSummary =
    parseUnreadSummary(gateway.request("/api/sessions/unread-summary", expectedGatewayId = gatewayId))

  internal fun markRead(gatewayId: String, transcriptId: String, lastSeq: Long): AssistantUnreadSnapshot? {
    val body = JSONObject().put("transcriptId", transcriptId).put("lastSeq", lastSeq)
    return parseUnread(gateway.request("/api/assistant/read", "POST", body.toString(),
      expectedGatewayId = gatewayId))
  }

  internal fun markConversationRead(
    gatewayId: String,
    conversationId: String,
    transcriptId: String,
    lastSeq: Long,
  ): AssistantUnreadSnapshot? {
    val body = JSONObject().put("transcriptId", transcriptId).put("lastSeq", lastSeq)
    val encoded = java.net.URLEncoder.encode(conversationId, "UTF-8")
    return parseUnread(gateway.request("/api/sessions/$encoded/read", "POST", body.toString(),
      expectedGatewayId = gatewayId))
  }

  internal fun markAllOrdinaryConversationsRead(gatewayId: String): ConversationUnreadSummary {
    val body = JSONObject().put("scope", "conversations")
    return parseUnreadSummary(gateway.request("/api/sessions/read-all", "POST", body.toString(),
      expectedGatewayId = gatewayId))
  }

  private fun parseUnread(raw: String): AssistantUnreadSnapshot? {
    val response = JSONObject(raw)
    require(response.optBoolean("ok")) { "ASSISTANT_UNREAD_UNAVAILABLE" }
    val payload = response.optJSONObject("payload") ?: return null
    return AssistantUnreadSnapshot(payload.getString("conversationId"), payload.getString("transcriptId"),
      payload.getLong("lastSeq"), payload.getInt("unreadCount"))
  }

  private fun parseUnreadSummary(raw: String): ConversationUnreadSummary {
    val response = JSONObject(raw)
    require(response.optBoolean("ok")) { "UNREAD_SUMMARY_UNAVAILABLE" }
    val payload = response.getJSONObject("payload")
    val assistantObj = payload.optJSONObject("assistant")
    val assistant = assistantObj?.let {
      ConversationUnreadItem(
        conversationId = it.getString("conversationId"),
        transcriptId = it.optString("transcriptId"),
        lastSeq = it.optLong("lastSeq", 0L),
        unreadCount = it.optInt("unreadCount", 0),
        hasActiveRun = it.optBoolean("hasActiveRun", false),
      )
    }
    val convObj = payload.getJSONObject("conversations")
    val rows = convObj.optJSONArray("byConversation")
    val map = linkedMapOf<String, ConversationUnreadItem>()
    if (rows != null) {
      for (i in 0 until rows.length()) {
        val row = rows.optJSONObject(i) ?: continue
        val cid = row.optString("conversationId")
        if (cid.isBlank()) continue
        map[cid] = ConversationUnreadItem(
          conversationId = cid,
          transcriptId = row.optString("transcriptId"),
          lastSeq = row.optLong("lastSeq", 0L),
          unreadCount = row.optInt("unreadCount", 0),
          hasActiveRun = row.optBoolean("hasActiveRun", false),
        )
      }
    }
    return ConversationUnreadSummary(
      assistant = assistant,
      totalUnreadCount = convObj.optInt("totalUnreadCount", 0),
      unreadConversationCount = convObj.optInt("unreadConversationCount", 0),
      activeRunCount = convObj.optInt("activeRunCount", 0),
      byConversation = map,
    )
  }

  fun avatar(agent: AssistantRecord): ByteArray? {
    if (agent.appearance != "custom") return null
    val id = java.net.URLEncoder.encode(agent.agentId, "UTF-8")
    val bytes = gateway.requestBytes("/api/agents/$id/avatar")
    require(bytes.size in 1..(512 * 1024)) { "INVALID_ASSISTANT_AVATAR" }
    val valid = bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() ||
      bytes.size >= 3 && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() &&
        bytes[2] == 0xff.toByte() ||
      bytes.size >= 12 && String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF" &&
        String(bytes, 8, 4, Charsets.US_ASCII) == "WEBP"
    require(valid) { "INVALID_ASSISTANT_AVATAR" }
    return bytes
  }

  fun openOrCreate(): AssistantRecord {
    val existing = get()
    if (existing?.state == "ready") return existing
    val created = parse(gateway.request("/api/assistant", "POST", "{}"))
    require(created?.state == "ready") { created?.errorMessage ?: "ASSISTANT_UNAVAILABLE" }
    return created
  }

  fun updateProfile(
    record: AssistantRecord,
    name: String,
    appearance: String,
    naturalModel: String? = record.naturalModel,
    higgsVoice: String? = record.higgsVoice,
    messageReactionsEnabled: Boolean? = null,
  ): AssistantRecord {
    val body = buildProfilePatchBody(record, name, appearance, naturalModel, higgsVoice, messageReactionsEnabled)
    return requireNotNull(parse(gateway.request("/api/assistant/profile", "PATCH", body.toString()))) {
      "ASSISTANT_UNAVAILABLE"
    }
  }

  fun resetConversation(expectedTranscriptId: String? = null): AssistantRecord? {
    val body = JSONObject().apply {
      if (!expectedTranscriptId.isNullOrBlank()) put("expectedTranscriptId", expectedTranscriptId)
    }
    val response = JSONObject(gateway.request("/api/assistant/conversation/reset", "POST", body.toString()))
    require(response.optBoolean("ok")) { response.optString("error", "ASSISTANT_RESET_FAILED") }
    val payload = response.optJSONObject("payload") ?: return null
    val profile = payload.optJSONObject("profile") ?: return null
    return parsePayload(profile)
  }

  fun bosonVoiceSettings(): BosonVoiceSettings =
    parseBosonVoiceSettings(gateway.request("/api/voice/boson"))

  fun proactivity(): ProactivitySettings = parseProactivity(gateway.request("/api/proactivity/settings"))

  fun updateProactivity(settings: ProactivitySettings): ProactivitySettings {
    require(settings.revision > 0 && settings.mode in setOf("off", "follow_up", "balanced") &&
      settings.quietStart in 0..23 && settings.quietEnd in 0..23 && settings.timezone.isNotBlank()) { "INVALID_PROACTIVITY_SETTINGS" }
    java.time.ZoneId.of(settings.timezone)
    return parseProactivity(gateway.request("/api/proactivity/settings", "PATCH", settings.json().toString()))
  }

  fun uploadAvatar(bytes: ByteArray) {
    require(bytes.size in 1..(512 * 1024)) { "INVALID_ASSISTANT_AVATAR" }
    val body = JSONObject().put("base64", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
      .put("mimeType", "image/jpeg")
    val response = JSONObject(gateway.request("/api/assistant/avatar", "PUT", body.toString()))
    require(response.optBoolean("ok")) { "ASSISTANT_AVATAR_UPLOAD_FAILED" }
  }

  companion object {
    fun parseProactivity(raw: String): ProactivitySettings {
      val response = JSONObject(raw)
      require(response.optBoolean("ok")) { response.optString("error", "ASSISTANT_UNAVAILABLE") }
      val value = response.getJSONObject("payload")
      return ProactivitySettings(value.getInt("revision"), value.getString("mode"), value.getString("timezone"),
        value.getInt("quietStart"), value.getInt("quietEnd"), value.getInt("dailyMessages"), value.getInt("dailyModelCalls"))
    }

    fun buildProfilePatchBody(
      record: AssistantRecord,
      name: String,
      appearance: String,
      naturalModel: String? = record.naturalModel,
      higgsVoice: String? = record.higgsVoice,
      messageReactionsEnabled: Boolean? = null,
    ): JSONObject {
      val trimmedName = name.trim()
      require(record.revision > 0 && trimmedName.isNotEmpty() && trimmedName.length <= 60) {
        "INVALID_ASSISTANT_PROFILE"
      }
      val normalizedNatural = naturalModel?.trim()?.takeIf { it.isNotEmpty() }
      val normalizedHiggs = higgsVoice?.trim()?.takeIf { it.isNotEmpty() }
      require(normalizedNatural == null || normalizedNatural.length <= 300) { "INVALID_ASSISTANT_PROFILE" }
      require(normalizedHiggs == null || normalizedHiggs in HIGGS_REALTIME_VOICES) { "INVALID_ASSISTANT_PROFILE" }
      val callPreferences = JSONObject()
      if (normalizedNatural != record.naturalModel) {
        callPreferences.put("naturalModel", normalizedNatural ?: JSONObject.NULL)
      }
      if (normalizedHiggs != record.higgsVoice) {
        callPreferences.put("higgsVoice", normalizedHiggs ?: JSONObject.NULL)
      }
      return JSONObject()
        .put("revision", record.revision)
        .put("displayName", trimmedName)
        .put("appearance", appearance)
        .apply {
          if (callPreferences.length() > 0) put("voiceCallPreferences", callPreferences)
          if (messageReactionsEnabled != null) put("messageReactionsEnabled", messageReactionsEnabled)
        }
    }

    fun parseBosonVoiceSettings(raw: String): BosonVoiceSettings {
      val response = JSONObject(raw)
      require(response.optBoolean("ok")) { "BOSON_VOICE_UNAVAILABLE" }
      val payload = response.getJSONObject("payload")
      val credentialSource = payload.optString("credentialSource")
        .takeIf { !payload.isNull("credentialSource") && it.isNotBlank() }
      val defaultForNatural = payload.optBoolean("defaultForNatural", false)
      val voice = payload.optString("voice").takeIf { it in HIGGS_REALTIME_VOICES } ?: "default"
      val legacyModel = payload.optString("legacyModel")
        .takeIf { !payload.isNull("legacyModel") && it.isNotBlank() }
      val legacyModelLabel = payload.optString("legacyModelLabel")
        .takeIf { !payload.isNull("legacyModelLabel") && it.isNotBlank() }
      val modelsArray = payload.optJSONArray("naturalModels")
      val naturalModels = (0 until (modelsArray?.length() ?: 0)).mapNotNull { index ->
        modelsArray?.optJSONObject(index)?.let { item ->
          val id = item.optString("id").takeIf { !item.isNull("id") }?.trim().orEmpty()
          if (id.isEmpty()) null else NaturalVoiceModelOption(
            id = id,
            name = item.optString("name").takeIf { !item.isNull("name") }?.trim().orEmpty().ifBlank { id },
            tools = if (item.has("tools") && !item.isNull("tools")) item.optBoolean("tools") else null,
          )
        }
      }
      return BosonVoiceSettings(
        credentialSource = credentialSource,
        defaultForNatural = defaultForNatural,
        voice = voice,
        legacyModel = legacyModel,
        legacyModelLabel = legacyModelLabel,
        naturalModels = naturalModels,
      )
    }

    fun parse(raw: String): AssistantRecord? {
      val response = JSONObject(raw)
      require(response.optBoolean("ok")) { response.optString("error", "ASSISTANT_UNAVAILABLE") }
      val payload = response.optJSONObject("payload") ?: return null
      return parsePayload(payload)
    }

    private fun parsePayload(payload: JSONObject): AssistantRecord {
      val state = payload.getString("state")
      val agentId = payload.getString("agentId")
      val conversationId = payload.getString("conversationId")
      require(state in setOf("provisioning", "ready", "error") && agentId.isNotBlank() &&
        conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_ASSISTANT" }
      val call = payload.optJSONObject("voiceCallPreferences")
      val naturalModel = call?.optString("naturalModel")
        ?.takeIf { !call.isNull("naturalModel") && it.isNotBlank() }
      val higgsVoice = call?.optString("higgsVoice")
        ?.takeIf { !call.isNull("higgsVoice") && it in HIGGS_REALTIME_VOICES }
      val reactionsEnabled = if (payload.has("messageReactionsEnabled") && !payload.isNull("messageReactionsEnabled")) {
        payload.optBoolean("messageReactionsEnabled")
      } else null
      val reactionsAvailable = payload.optBoolean("messageReactionsAvailable", false)
      val transcriptId = payload.optString("transcriptId")
        .takeIf { !payload.isNull("transcriptId") && it.isNotBlank() }
      return AssistantRecord(
        agentId = agentId,
        conversationId = conversationId,
        state = state,
        displayName = payload.optString("displayName").ifBlank { "Ada" },
        appearance = payload.optString("appearance").ifBlank { "loopi" },
        errorMessage = payload.optString("errorMessage").takeIf { !payload.isNull("errorMessage") && it.isNotBlank() },
        revision = payload.optInt("revision"),
        userCallName = payload.optString("userCallName").takeIf { !payload.isNull("userCallName") && it.isNotBlank() },
        naturalModel = naturalModel,
        higgsVoice = higgsVoice,
        messageReactionsEnabled = reactionsEnabled,
        messageReactionsAvailable = reactionsAvailable,
        transcriptId = transcriptId,
      )
    }
  }
}
