package ai.xopc.mobile.gateway

import org.json.JSONObject

sealed class ChatProjectScope {
  data object None : ChatProjectScope()
  data class Project(val projectId: String) : ChatProjectScope()

  val projectIdOrNull: String?
    get() = (this as? Project)?.projectId
}

sealed class NewSessionProjectIntent {
  data class Project(val projectId: String) : NewSessionProjectIntent()
  data object None : NewSessionProjectIntent()
  data object InheritCurrent : NewSessionProjectIntent()
  data object RememberLast : NewSessionProjectIntent()
}

data class AgentModelPreference(
  val modelRef: String,
  val thinkingLevel: String? = null,
  val thinkingByModel: Map<String, String> = emptyMap(),
) {
  fun thinkingLevelFor(modelId: String): String? {
    val remembered = thinkingByModel[modelId]?.trim()?.takeIf(String::isNotBlank)
    if (remembered != null) return remembered
    if (modelRef == modelId) return thinkingLevel?.trim()?.takeIf(String::isNotBlank)
    return null
  }
}

enum class LastChatTab(val wireValue: String) {
  Conversations("conversations"),
  Ada("ada");

  companion object {
    fun fromWire(raw: String?): LastChatTab? = when (raw?.trim()?.lowercase()) {
      "conversations" -> Conversations
      "ada" -> Ada
      else -> null
    }
  }
}

data class LastConversationReference(
  val id: String,
  val title: String? = null,
  val agentId: String? = null,
  val projectId: String? = null,
) {
  fun sanitized(): LastConversationReference? {
    val normalizedId = NewSessionPreferences.normalized(id) ?: return null
    return LastConversationReference(
      id = normalizedId,
      title = NewSessionPreferences.normalized(title),
      agentId = NewSessionPreferences.normalizedAgentId(agentId),
      projectId = NewSessionPreferences.normalized(projectId),
    )
  }
}

data class NewSessionPreferences(
  val version: Int = VERSION,
  val selectedAgentId: String? = null,
  val modelByAgent: Map<String, AgentModelPreference> = emptyMap(),
  val lastChatScope: ChatProjectScope = ChatProjectScope.None,
  val lastConversation: LastConversationReference? = null,
  val lastChatTab: LastChatTab? = null,
) {
  fun withSelectedAgent(agentId: String?): NewSessionPreferences =
    copy(selectedAgentId = normalizedAgentId(agentId))

  fun withLastChatScope(projectId: String?): NewSessionPreferences {
    val normalized = normalized(projectId)
    return copy(lastChatScope = if (normalized != null) ChatProjectScope.Project(normalized) else ChatProjectScope.None)
  }

  fun withLastConversation(reference: LastConversationReference?): NewSessionPreferences =
    copy(lastConversation = reference?.sanitized())

  fun withUpdatedLastConversationTitle(id: String, title: String?): NewSessionPreferences {
    val normalizedId = normalized(id) ?: return this
    val existing = lastConversation ?: return this
    if (existing.id != normalizedId) return this
    return copy(lastConversation = existing.copy(title = normalized(title)))
  }

  fun clearingLastConversation(matchingId: String): NewSessionPreferences {
    val normalizedId = normalized(matchingId) ?: return this
    if (lastConversation?.id != normalizedId) return this
    return copy(lastConversation = null)
  }

  fun withLastChatTab(tab: LastChatTab?): NewSessionPreferences =
    copy(lastChatTab = tab)

  fun withAgentModelPreference(
    agentId: String,
    modelRef: String?,
    thinkingLevel: String?,
  ): NewSessionPreferences {
    val agentKey = normalizedAgentId(agentId) ?: return this
    val updated = modelByAgent.toMutableMap()
    val normalizedModel = normalized(modelRef)
    if (normalizedModel == null) {
      updated.remove(agentKey)
    } else {
      val existing = updated[agentKey]
      val normalizedThinking = normalized(thinkingLevel)
      val thinkingByModel = existing?.thinkingByModel.orEmpty().toMutableMap()
      existing?.thinkingLevel?.let(::normalized)?.let { prevThinking ->
        thinkingByModel[existing.modelRef] = prevThinking
      }
      if (normalizedThinking != null) {
        thinkingByModel[normalizedModel] = normalizedThinking
      }
      updated[agentKey] = AgentModelPreference(
        modelRef = normalizedModel,
        thinkingLevel = normalizedThinking,
        thinkingByModel = thinkingByModel,
      )
    }
    return copy(modelByAgent = updated)
  }

  fun modelPreferenceForAgent(agentId: String): AgentModelPreference? {
    val key = normalizedAgentId(agentId) ?: return null
    return modelByAgent[key]
  }

  fun toJson(): JSONObject = JSONObject().apply {
    put("version", VERSION)
    if (selectedAgentId != null) put("selectedAgentId", selectedAgentId)
    put("modelByAgent", JSONObject().apply {
      modelByAgent.forEach { (agentId, pref) ->
        put(agentId, JSONObject().apply {
          put("modelRef", pref.modelRef)
          if (pref.thinkingLevel != null) put("thinkingLevel", pref.thinkingLevel)
          if (pref.thinkingByModel.isNotEmpty()) {
            put("thinkingByModel", JSONObject().apply {
              pref.thinkingByModel.forEach { (model, level) -> put(model, level) }
            })
          }
        })
      }
    })
    put("lastChatScope", JSONObject().apply {
      when (val scope = lastChatScope) {
        ChatProjectScope.None -> put("kind", "none")
        is ChatProjectScope.Project -> {
          put("kind", "project")
          put("projectId", scope.projectId)
        }
      }
    })
    lastConversation?.sanitized()?.let { ref ->
      put("lastConversation", JSONObject().apply {
        put("id", ref.id)
        if (ref.title != null) put("title", ref.title)
        if (ref.agentId != null) put("agentId", ref.agentId)
        if (ref.projectId != null) put("projectId", ref.projectId)
      })
    }
    if (lastChatTab != null) put("lastChatTab", lastChatTab.wireValue)
  }

  companion object {
    const val VERSION = 1

    fun normalized(value: String?): String? = value?.trim()?.takeIf(String::isNotEmpty)

    fun normalizedAgentId(value: String?): String? = normalized(value)?.lowercase()

    fun parse(raw: String?): NewSessionPreferences {
      if (raw.isNullOrBlank()) return NewSessionPreferences()
      return runCatching {
        val root = JSONObject(raw)
        if (root.optInt("version", -1) != VERSION) return NewSessionPreferences()
        val selectedAgentId = normalizedAgentId(root.optString("selectedAgentId"))
        val modelByAgent = mutableMapOf<String, AgentModelPreference>()
        val modelsObj = root.optJSONObject("modelByAgent")
        if (modelsObj != null) {
          for (rawAgent in modelsObj.keys()) {
            val agentKey = normalizedAgentId(rawAgent) ?: continue
            val entry = modelsObj.optJSONObject(rawAgent) ?: continue
            val modelRef = normalized(entry.optString("modelRef")) ?: continue
            val thinkingLevel = normalized(entry.optString("thinkingLevel"))
            val byModelObj = entry.optJSONObject("thinkingByModel")
            val byModel = mutableMapOf<String, String>()
            if (byModelObj != null) {
              for (rawModel in byModelObj.keys()) {
                val modelKey = normalized(rawModel) ?: continue
                val level = normalized(byModelObj.optString(rawModel)) ?: continue
                byModel[modelKey] = level
              }
            }
            modelByAgent[agentKey] = AgentModelPreference(modelRef, thinkingLevel, byModel)
          }
        }
        val scopeObj = root.optJSONObject("lastChatScope")
        val scope = if (scopeObj?.optString("kind") == "project") {
          normalized(scopeObj.optString("projectId"))?.let(ChatProjectScope::Project) ?: ChatProjectScope.None
        } else {
          ChatProjectScope.None
        }
        val lastConvObj = root.optJSONObject("lastConversation")
        val lastConversation = lastConvObj?.let { obj ->
          normalized(obj.optString("id"))?.let { id ->
            LastConversationReference(
              id = id,
              title = normalized(obj.optString("title")),
              agentId = normalizedAgentId(obj.optString("agentId")),
              projectId = normalized(obj.optString("projectId")),
            )
          }
        }
        val lastChatTab = LastChatTab.fromWire(root.optString("lastChatTab"))
        NewSessionPreferences(
          version = VERSION,
          selectedAgentId = selectedAgentId,
          modelByAgent = modelByAgent,
          lastChatScope = scope,
          lastConversation = lastConversation,
          lastChatTab = lastChatTab,
        )
      }.getOrDefault(NewSessionPreferences())
    }

    fun resolveProjectScope(
      intent: NewSessionProjectIntent,
      currentProjectId: String? = null,
      lastChatScope: ChatProjectScope? = null,
    ): ChatProjectScope = when (intent) {
      is NewSessionProjectIntent.Project ->
        normalized(intent.projectId)?.let(ChatProjectScope::Project) ?: ChatProjectScope.None
      NewSessionProjectIntent.None -> ChatProjectScope.None
      NewSessionProjectIntent.InheritCurrent ->
        normalized(currentProjectId)?.let(ChatProjectScope::Project) ?: ChatProjectScope.None
      NewSessionProjectIntent.RememberLast -> lastChatScope ?: ChatProjectScope.None
    }

    fun resolveAgentId(
      intentProject: NewSessionProjectIntent,
      explicitAgentId: String? = null,
      currentAgentId: String? = null,
      projectDefaultAgentId: String? = null,
      selectedAgentId: String? = null,
      defaultAgentId: String? = null,
    ): String = normalizedAgentId(explicitAgentId)
      ?: (if (intentProject == NewSessionProjectIntent.InheritCurrent) normalizedAgentId(currentAgentId) else null)
      ?: normalizedAgentId(projectDefaultAgentId)
      ?: normalizedAgentId(selectedAgentId)
      ?: normalizedAgentId(defaultAgentId)
      ?: "main"

    fun chooseModelThinking(
      options: List<String>,
      initialValue: String?,
      current: String? = null,
      remembered: String? = null,
    ): String {
      for (candidate in listOf(normalized(remembered), normalized(current))) {
        if (candidate != null && candidate in options) return candidate
      }
      val initial = normalized(initialValue)
      if (initial != null && (options.isEmpty() || initial in options)) return initial
      return options.firstOrNull() ?: "off"
    }
  }
}

class NewSessionPreferencesStore(
  private val readRaw: (String) -> String?,
  private val writeRaw: (String, String) -> Unit,
  private val removeRaw: (String) -> Unit,
) {
  private val cache = mutableMapOf<String, NewSessionPreferences>()

  @Synchronized
  fun read(gatewayId: String): NewSessionPreferences {
    val scope = gatewayId.trim()
    if (scope.isEmpty()) return NewSessionPreferences()
    cache[scope]?.let { return it }
    val loaded = NewSessionPreferences.parse(readRaw(storageKey(scope)))
    cache[scope] = loaded
    return loaded
  }

  @Synchronized
  fun rememberSelectedAgent(gatewayId: String, agentId: String?): NewSessionPreferences =
    update(gatewayId) { it.withSelectedAgent(agentId) }

  @Synchronized
  fun rememberLastChatScope(gatewayId: String, projectId: String?): NewSessionPreferences =
    update(gatewayId) { it.withLastChatScope(projectId) }

  @Synchronized
  fun rememberLastConversation(gatewayId: String, reference: LastConversationReference?): NewSessionPreferences =
    update(gatewayId) { it.withLastConversation(reference) }

  @Synchronized
  fun updateLastConversationTitle(gatewayId: String, id: String, title: String?): NewSessionPreferences =
    update(gatewayId) { it.withUpdatedLastConversationTitle(id, title) }

  @Synchronized
  fun clearLastConversation(gatewayId: String, matchingId: String): NewSessionPreferences =
    update(gatewayId) { it.clearingLastConversation(matchingId) }

  @Synchronized
  fun rememberLastChatTab(gatewayId: String, tab: LastChatTab?): NewSessionPreferences =
    update(gatewayId) { it.withLastChatTab(tab) }

  @Synchronized
  fun rememberAgentModel(
    gatewayId: String,
    agentId: String,
    modelRef: String?,
    thinkingLevel: String?,
  ): NewSessionPreferences = update(gatewayId) {
    it.withAgentModelPreference(agentId, modelRef, thinkingLevel)
  }

  @Synchronized
  fun modelPreference(gatewayId: String, agentId: String): AgentModelPreference? =
    read(gatewayId).modelPreferenceForAgent(agentId)

  @Synchronized
  fun removeGateway(gatewayId: String) {
    val scope = gatewayId.trim()
    if (scope.isEmpty()) return
    cache.remove(scope)
    removeRaw(storageKey(scope))
  }

  private fun update(
    gatewayId: String,
    mutate: (NewSessionPreferences) -> NewSessionPreferences,
  ): NewSessionPreferences {
    val scope = gatewayId.trim()
    if (scope.isEmpty()) return NewSessionPreferences()
    val updated = mutate(read(scope))
    cache[scope] = updated
    runCatching { writeRaw(storageKey(scope), updated.toJson().toString()) }
    return updated
  }

  private fun storageKey(gatewayId: String) = "new-session-prefs.$gatewayId"
}
