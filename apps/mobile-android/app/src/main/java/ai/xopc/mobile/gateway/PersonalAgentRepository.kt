package ai.xopc.mobile.gateway

import org.json.JSONObject

data class PersonalAgentRecord(val agentId: String, val conversationId: String,
  val state: String, val displayName: String, val appearance: String, val errorMessage: String?,
  val revision: Int = 0,
  val voicePreference: PersonalVoicePreference? = null, val userCallName: String? = null, val openingGreetingEnabled: Boolean = true, val supportsOpeningGreeting: Boolean = false, val callEngine: String? = null)

data class PersonalVoicePreference(val provider: String, val model: String, val voice: String)
data class PersonalVoiceOption(val id: String, val name: String, val displayNames: Map<String, String> = emptyMap())
internal data class PersonalUnreadSnapshot(val conversationId: String, val transcriptId: String,
  val lastSeq: Long, val unreadCount: Int)

data class ConversationUnreadItem(
  val conversationId: String,
  val transcriptId: String,
  val lastSeq: Long,
  val unreadCount: Int,
  val hasActiveRun: Boolean = false,
)

data class ConversationUnreadSummary(
  val ada: ConversationUnreadItem?,
  val totalUnreadCount: Int,
  val unreadConversationCount: Int,
  val activeRunCount: Int,
  val byConversation: Map<String, ConversationUnreadItem>,
)

data class InAppMessageBannerItem(
  val id: String,
  val conversationId: String,
  val domain: String,
  val title: String,
  val previewText: String,
  val unreadCount: Int,
)

data class PersonalVoiceChoices(val provider: String, val model: String,
  val voices: List<PersonalVoiceOption>)

data class PersonalProactivitySettings(val revision: Int, val mode: String, val timezone: String,
  val quietStart: Int, val quietEnd: Int, val dailyMessages: Int, val dailyModelCalls: Int) {
  fun json(): JSONObject = JSONObject().put("revision", revision).put("mode", mode).put("timezone", timezone)
    .put("quietStart", quietStart).put("quietEnd", quietEnd).put("dailyMessages", dailyMessages)
    .put("dailyModelCalls", dailyModelCalls)
}

class PersonalAgentRepository(private val gateway: GatewaySession) {
  fun get(): PersonalAgentRecord? = parse(gateway.request("/api/personal-agent"))

  internal fun unread(gatewayId: String): PersonalUnreadSnapshot? =
    parseUnread(gateway.request("/api/personal-agent/unread", expectedGatewayId = gatewayId))

  internal fun unreadSummary(gatewayId: String): ConversationUnreadSummary =
    parseUnreadSummary(gateway.request("/api/sessions/unread-summary", expectedGatewayId = gatewayId))

  internal fun markRead(gatewayId: String, transcriptId: String, lastSeq: Long): PersonalUnreadSnapshot? {
    val body = JSONObject().put("transcriptId", transcriptId).put("lastSeq", lastSeq)
    return parseUnread(gateway.request("/api/personal-agent/read", "POST", body.toString(),
      expectedGatewayId = gatewayId))
  }

  internal fun markConversationRead(
    gatewayId: String,
    conversationId: String,
    transcriptId: String,
    lastSeq: Long,
  ): PersonalUnreadSnapshot? {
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

  private fun parseUnread(raw: String): PersonalUnreadSnapshot? {
    val response = JSONObject(raw)
    require(response.optBoolean("ok")) { "PERSONAL_UNREAD_UNAVAILABLE" }
    val payload = response.optJSONObject("payload") ?: return null
    return PersonalUnreadSnapshot(payload.getString("conversationId"), payload.getString("transcriptId"),
      payload.getLong("lastSeq"), payload.getInt("unreadCount"))
  }

  private fun parseUnreadSummary(raw: String): ConversationUnreadSummary {
    val response = JSONObject(raw)
    require(response.optBoolean("ok")) { "UNREAD_SUMMARY_UNAVAILABLE" }
    val payload = response.getJSONObject("payload")
    val adaObj = payload.optJSONObject("ada")
    val ada = adaObj?.let {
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
      ada = ada,
      totalUnreadCount = convObj.optInt("totalUnreadCount", 0),
      unreadConversationCount = convObj.optInt("unreadConversationCount", 0),
      activeRunCount = convObj.optInt("activeRunCount", 0),
      byConversation = map,
    )
  }

  fun avatar(agent: PersonalAgentRecord): ByteArray? {
    if (agent.appearance != "custom") return null
    val id = java.net.URLEncoder.encode(agent.agentId, "UTF-8")
    val bytes = gateway.requestBytes("/api/agents/$id/avatar")
    require(bytes.size in 1..(512 * 1024)) { "INVALID_PERSONAL_AVATAR" }
    val valid = bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() ||
      bytes.size >= 3 && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() &&
        bytes[2] == 0xff.toByte() ||
      bytes.size >= 12 && String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF" &&
        String(bytes, 8, 4, Charsets.US_ASCII) == "WEBP"
    require(valid) { "INVALID_PERSONAL_AVATAR" }
    return bytes
  }

  fun openOrCreate(): PersonalAgentRecord {
    val existing = get()
    if (existing?.state == "ready") return existing
    val created = parse(gateway.request("/api/personal-agent", "POST", "{}"))
    require(created?.state == "ready") { created?.errorMessage ?: "PERSONAL_AGENT_UNAVAILABLE" }
    return created
  }

  fun updateProfile(record: PersonalAgentRecord, name: String, appearance: String,
    voice: PersonalVoicePreference? = record.voicePreference, openingGreetingEnabled: Boolean = record.openingGreetingEnabled, callEngine: String? = null): PersonalAgentRecord {
    require(record.revision > 0 && name.isNotBlank() && name.length <= 60) { "INVALID_PERSONAL_PROFILE" }
    require(callEngine == null || callEngine in listOf("auto", "natural", "assistant"))
    val callPreferences = JSONObject()
    if (record.supportsOpeningGreeting && openingGreetingEnabled != record.openingGreetingEnabled)
      callPreferences.put("openingGreetingEnabled", openingGreetingEnabled)
    if (callEngine != null && callEngine != (record.callEngine ?: "auto"))
      callPreferences.put("enginePreference", callEngine)
    val body = JSONObject().put("revision", record.revision).put("displayName", name)
      .apply { if (callPreferences.length() > 0) put("voiceCallPreferences", callPreferences) }
      .put("appearance", appearance)
      .put("voicePreference", voice?.let {
        JSONObject().put("provider", it.provider).put("model", it.model).put("voice", it.voice)
      } ?: JSONObject.NULL)
    return requireNotNull(parse(gateway.request("/api/personal-agent/profile", "PATCH", body.toString()))) {
      "PERSONAL_AGENT_UNAVAILABLE"
    }
  }

  fun voiceChoices(): PersonalVoiceChoices? {
    val status = JSONObject(gateway.request("/api/voice/realtime/status"))
    val route = status.optJSONObject("payload")?.optJSONObject("tts") ?: return null
    val provider = route.optString("provider").takeIf { it.isNotBlank() } ?: return null
    val model = route.optString("model").takeIf { it.isNotBlank() } ?: return null
    val query = "provider=${java.net.URLEncoder.encode(provider, "UTF-8")}" +
      "&model=${java.net.URLEncoder.encode(model, "UTF-8")}&purpose=realtime"
    val response = JSONObject(gateway.request("/api/voice/tts-voices?$query"))
    require(response.optBoolean("ok")) { "PERSONAL_VOICE_UNAVAILABLE" }
    val voices = response.optJSONObject("payload")?.optJSONArray("voices") ?: return PersonalVoiceChoices(
      provider, model, emptyList())
    return PersonalVoiceChoices(provider, model, (0 until voices.length()).mapNotNull { index ->
      voices.optJSONObject(index)?.let { voice ->
        val id = voice.optString("id")
        if (id.isBlank()) null else PersonalVoiceOption(id, voice.optString("name").ifBlank { id },
          voice.optJSONObject("displayNames")?.let { names -> names.keys().asSequence()
            .mapNotNull { key -> names.optString(key).takeIf { it.isNotBlank() }?.let { key to it } }.toMap() }.orEmpty())
      }
    })
  }

  fun proactivity(): PersonalProactivitySettings = parseProactivity(gateway.request("/api/personal-agent/proactivity"))

  fun updateProactivity(settings: PersonalProactivitySettings): PersonalProactivitySettings {
    require(settings.revision > 0 && settings.mode in setOf("off", "follow_up", "balanced") &&
      settings.quietStart in 0..23 && settings.quietEnd in 0..23 && settings.timezone.isNotBlank()) { "INVALID_PROACTIVITY_SETTINGS" }
    java.time.ZoneId.of(settings.timezone)
    return parseProactivity(gateway.request("/api/personal-agent/proactivity", "PATCH", settings.json().toString()))
  }

  fun uploadAvatar(bytes: ByteArray) {
    require(bytes.size in 1..(512 * 1024)) { "INVALID_PERSONAL_AVATAR" }
    val body = JSONObject().put("base64", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
      .put("mimeType", "image/jpeg")
    val response = JSONObject(gateway.request("/api/personal-agent/avatar", "PUT", body.toString()))
    require(response.optBoolean("ok")) { "PERSONAL_AVATAR_UPLOAD_FAILED" }
  }

  companion object {
    fun parseProactivity(raw: String): PersonalProactivitySettings {
      val response = JSONObject(raw)
      require(response.optBoolean("ok")) { response.optString("error", "PERSONAL_AGENT_UNAVAILABLE") }
      val value = response.getJSONObject("payload")
      return PersonalProactivitySettings(value.getInt("revision"), value.getString("mode"), value.getString("timezone"),
        value.getInt("quietStart"), value.getInt("quietEnd"), value.getInt("dailyMessages"), value.getInt("dailyModelCalls"))
    }

    fun parse(raw: String): PersonalAgentRecord? {
      val response = JSONObject(raw)
      require(response.optBoolean("ok")) { response.optString("error", "PERSONAL_AGENT_UNAVAILABLE") }
      val payload = response.optJSONObject("payload") ?: return null
      val state = payload.getString("state")
      val agentId = payload.getString("agentId")
      val conversationId = payload.getString("conversationId")
      require(state in setOf("provisioning", "ready", "error") && agentId.isNotBlank() &&
        conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_PERSONAL_AGENT" }
      val voice = payload.optJSONObject("voicePreference")?.let {
        PersonalVoicePreference(it.optString("provider"), it.optString("model"), it.optString("voice"))
      }
      val call = payload.optJSONObject("voiceCallPreferences")
      return PersonalAgentRecord(agentId, conversationId, state,
        payload.optString("displayName").ifBlank { "Ada" },
        payload.optString("appearance").ifBlank { "loopi" },
        payload.optString("errorMessage").takeIf { !payload.isNull("errorMessage") && it.isNotBlank() },
        payload.optInt("revision"), voice, payload.optString("userCallName").takeIf { !payload.isNull("userCallName") && it.isNotBlank() },
        call?.optBoolean("openingGreetingEnabled", true) ?: true, call != null,
        call?.optString("enginePreference")?.takeIf { it in listOf("auto", "natural", "assistant") })
    }
  }
}
