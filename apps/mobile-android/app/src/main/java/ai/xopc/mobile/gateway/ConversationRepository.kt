package ai.xopc.mobile.gateway

import android.content.Context
import android.net.Uri
import android.graphics.Bitmap
import android.util.Base64
import java.net.URLEncoder
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import org.json.JSONArray
import org.json.JSONObject

private const val MIN_SIDEBAR_PAGE_ROWS = 8

internal fun sidebarChannelIconPath(sourceChannel: String?): String? = when (val channel = sourceChannel?.trim()?.lowercase()) {
  "feishu", "lark", "telegram", "wechat", "weixin" -> "/channel-icons/$channel.svg"
  "discord", "slack", "wecom" -> "/connector-icons/$channel.svg"
  "dingtalk" -> "/connector-icons/dingtalk-mark.svg"
  else -> null
}

sealed interface ConversationHistoryScope {
  data object Recent : ConversationHistoryScope
  data object Unassigned : ConversationHistoryScope
  data class Project(val id: String) : ConversationHistoryScope
  data class Expert(val id: String) : ConversationHistoryScope
}

data class ConversationSummary(
  val id: String,
  val title: String,
  val updatedAt: String,
  val messageCount: Int,
  val agentId: String?,
  val isLocalDraft: Boolean = false,
  val status: String = "active",
  val agentSetup: Boolean = false,
  val transcriptId: String? = null,
  val unreadCount: Int = 0,
  val lastSeq: Long = 0L,
  val hasActiveRun: Boolean = false,
  val lastMessagePreview: String? = null,
  val projectId: String? = null,
  val sourceChannel: String? = null,
  val isAutomationRun: Boolean = false,
  val isAutomationSetup: Boolean = false,
  val activeScheduleMode: String? = null,
  val sessionType: String? = null,
  val createdSurface: String? = null,
) {
  internal val channelIconPath: String? get() =
    if (isAutomationRun || isAutomationSetup || sessionType in setOf("cron", "heartbeat", "subagent") || createdSurface == "browser_extension") null
    else sidebarChannelIconPath(sourceChannel)

  internal val isRecentSidebarCandidate: Boolean get() = !isLocalDraft && status != "archived" && messageCount > 0

  internal fun matchesSidebarFilter(filter: ai.xopc.mobile.ui.main.SidebarSessionFilter): Boolean = when (filter) {
    ai.xopc.mobile.ui.main.SidebarSessionFilter.All -> true
    ai.xopc.mobile.ui.main.SidebarSessionFilter.Chat -> !isAutomationRun && !isAutomationSetup
    ai.xopc.mobile.ui.main.SidebarSessionFilter.Channel -> channelIconPath != null
    ai.xopc.mobile.ui.main.SidebarSessionFilter.Automation ->
      isAutomationRun || isAutomationSetup || !activeScheduleMode.isNullOrBlank()
  }
}
data class ConversationTaskChild(val taskId: String, val title: String, val status: String,
  val runStatus: String?, val activeConversationId: String?)
data class ConversationTaskGroup(val total: Int, val activeCount: Int, val items: List<ConversationTaskChild>)
data class ConversationPage(val items: List<ConversationSummary>, val remoteCount: Int, val hasMore: Boolean,
  val taskGroups: Map<String, ConversationTaskGroup> = emptyMap(), val mobileView: Boolean = false,
  val nextCursor: String? = null)
internal data class RecentConversationPage(val items: List<ConversationSummary>, val nextOffset: Int?,
  val nextCursor: String? = null)
data class ConversationShareMessage(val id: String, val role: String, val markdown: String)
data class ConversationShareAttachment(val id: String, val fileName: String)
data class ConversationSharePreview(val conversationId: String, val transcriptId: String,
  val cutoffSeq: Long, val metadataUpdatedAt: String, val title: String,
  val messageCount: Int, val attachmentCount: Int,
  val messages: List<ConversationShareMessage> = emptyList(),
  val attachments: List<ConversationShareAttachment> = emptyList())
data class ConversationShare(val conversationId: String, val id: String, val title: String,
  val url: String, val reachability: String, val hint: String, val expiresAt: String,
  val messageCount: Int = 0, val attachmentCount: Int = 0)
data class ContextWorkItem(val id: String, val title: String, val status: String? = null)
data class ContextDelegatedTask(val id: String, val title: String, val status: String, val runStatus: String? = null)
data class ContextSource(val id: String, val title: String, val unavailable: Boolean)
data class ContextEnvironment(val kind: String, val rootPath: String, val available: Boolean, val branch: String?)
data class ConversationContext(val conversationId: String, val project: ContextWorkItem?, val task: ContextWorkItem?,
  val environment: ContextEnvironment?, val sources: List<ContextSource>, val sourcesHasMore: Boolean,
  val unavailableSections: List<String>, val workingDirectoryLocked: Boolean,
  val effectiveWorkspacePath: String = "",
  val delegatedTasks: List<ContextDelegatedTask> = emptyList(),
  val delegatedTaskCount: Int = 0)
data class ContextEnvironmentOptions(val localAvailable: Boolean, val worktreeUnavailableReason: String?)
data class ContextDirectory(val name: String, val absolutePath: String, val isDirectory: Boolean)
data class ContextDirectoryPage(val currentPath: String, val parentPath: String?, val entries: List<ContextDirectory>)
data class TaskWelcomeInfo(val taskTitle: String, val status: String,
  val attentionSummary: String?, val recentFailure: String?, val nextAction: String?)
data class ProjectWelcomeInfo(val projectName: String, val blockedReason: String?,
  val recentFailure: String?, val recommendedAction: String?)

data class ConversationMedia(val id: String, val name: String, val type: String, val mimeType: String,
  val size: Long, val uri: String, val workspaceRelativePath: String? = null,
  val durationSeconds: Double? = null, val fileId: String? = null)
data class ConversationReference(val kind: String, val sourceId: String, val version: String,
  val title: String, val url: String? = null)
data class ConversationTarget(val kind: String, val id: String, val title: String,
  val summary: String? = null, val status: String? = null, val capabilities: List<String> = emptyList(),
  val searchResult: Boolean = false, val projectTitle: String? = null, val operation: String? = null)
data class ConversationArtifact(val artifactId: String, val title: String, val kind: String,
  val mimeType: String?, val sizeBytes: Long?, val availability: String, val location: String,
  val capabilities: List<String>, val uri: String?, val workspaceRelativePath: String?, val shareUrl: String?)
data class ConversationOutcome(val status: String, val summary: String?,
  val artifacts: List<ConversationArtifact>)
data class VoiceCallSummaryTask(
  val taskId: String,
  val title: String? = null,
  val status: String,
  val tools: List<String> = emptyList(),
)
data class VoiceCallSummaryApproval(
  val requestId: String,
  val title: String,
  val decision: String,
  val riskLevel: String? = null,
)
data class VoiceCallSummaryArtifact(
  val artifactId: String,
  val kind: String,
  val title: String,
)
data class VoiceCallSummary(
  val callId: String,
  val durationMs: Long,
  val language: String? = null,
  val tasks: List<VoiceCallSummaryTask> = emptyList(),
  val approvals: List<VoiceCallSummaryApproval> = emptyList(),
  val artifacts: List<VoiceCallSummaryArtifact> = emptyList(),
  val attachmentsCount: Int = 0,
)
data class AgentMessageReaction(val emoji: String, val actorName: String)
data class MessageReplyTo(
  val messageId: String,
  val role: String,
  val authorName: String? = null,
  val preview: String,
  val mediaSummary: String? = null,
  val unavailable: Boolean = false,
  val clientMessageId: String? = null,
)
data class ConversationMessage(val id: String, val role: String, val text: String, val turnId: String? = null,
  val hasNonTextContent: Boolean = false, val media: List<ConversationMedia> = emptyList(),
  val references: List<ConversationReference> = emptyList(),
  val targets: List<ConversationTarget> = emptyList(), val outcome: ConversationOutcome? = null,
  val sourceIds: Set<String> = setOf(id), val renderId: String = id, val answerConfirmed: Boolean = true,
  val narrations: List<ConversationNarration> = emptyList(), val generatedMediaIds: List<String> = emptyList(),
  val agentReaction: AgentMessageReaction? = null, val timestampMs: Long? = null,
  val conversationSurface: Boolean = false, val executionStepCount: Int = 0,
  val scheduleProposals: List<ChatScheduleProposal> = emptyList(),
  val a2uiSurfaces: List<ChatA2uiSurface> = emptyList(),
  val chatPreviews: List<ChatPreviewSurface> = emptyList(),
  val mcpAppSurfaces: List<ChatMcpAppSurface> = emptyList(),
  val transcriptEntryId: String? = null,
  val replyTo: MessageReplyTo? = null,
  val clientMessageId: String? = null,
  val memoryReceipts: List<MemoryReceipt> = emptyList(),
  val voiceCallSummary: VoiceCallSummary? = null) {
  fun isVisibleInTimeline(streaming: Boolean = !answerConfirmed): Boolean {
    if (role != "assistant") return true
    if (answerConfirmed) return true
    if (!conversationSurface) return false
    val trimmed = text.trim()
    if (trimmed.isEmpty() || trimmed == "NO_REPLY") return false
    return !(streaming && "NO_REPLY".startsWith(trimmed))
  }
}
data class ConversationNarration(val id: String, val text: String)
data class SessionHandoffFromMeta(
  val conversationId: String,
  val agentId: String,
  val agentName: String? = null,
  val name: String? = null,
  val contextPreview: String? = null,
  val createdAt: String = "",
  val selectedCount: Int = 0,
  val omittedCount: Int = 0,
)
data class SessionHandoffLinkMeta(
  val conversationId: String,
  val targetAgentId: String,
  val targetAgentName: String? = null,
  val createdAt: String = "",
)
data class SessionHandoffResult(
  val conversationId: String,
  val sourceConversationId: String,
  val sourceAgentId: String,
  val targetAgentId: String,
  val selectedCount: Int,
  val omittedCount: Int,
)
data class ConversationHistory(val conversationId: String, val transcriptId: String?, val messages: List<ConversationMessage>,
  val agentId: String? = null, val nextBeforeCursor: String? = null, val lastSeq: Long? = null,
  val handoffFrom: SessionHandoffFromMeta? = null, val handoffs: List<SessionHandoffLinkMeta> = emptyList(),
  val syncMode: String? = null, val syncToken: String? = null)
data class ConversationContextRef(val kind: String, val sourceId: String,
  val expectedVersion: String, val title: String)
data class PendingInput(val clientMessageId: String, val content: String, val taskId: String? = null,
  val contextRefs: List<ConversationContextRef> = emptyList(),
  val attachments: List<ChatAttachment> = emptyList(),
  val replyTo: MessageReplyTo? = null)
data class ConversationAgent(val id: String, val name: String, val description: String, val avatar: String = "",
  val purpose: String? = null, val externalRuntimeKind: String? = null) {
  val isExternalRuntime: Boolean get() = !externalRuntimeKind.isNullOrBlank()
  val externalRuntimeBadge: String? get() = when (externalRuntimeKind?.trim()?.lowercase()) {
    "codex" -> "Codex"
    "claude" -> "Claude"
    "agy" -> "AGY"
    else -> null
  }
}
data class AgentCatalog(val agents: List<ConversationAgent>, val defaultId: String)
data class ConversationServiceTier(val id: String, val label: String, val description: String = "")
data class SessionApprovalGrant(
  val id: String,
  val signature: String,
  val label: String,
  val grantedAt: Long? = null,
  val toolName: String? = null,
)
data class SessionInteractionPolicy(
  val approvalTier: String = "auto",
  val mode: String = "default",
  val grants: List<SessionApprovalGrant> = emptyList(),
)
data class ConversationModel(val id: String, val name: String, val initialThinkingLevel: String,
  val thinkingMode: String = "none", val thinkingOptions: List<String> = emptyList(),
  val displayNames: Map<String, String> = emptyMap(),
  val serviceTiers: List<ConversationServiceTier> = emptyList()) {
  fun localizedName(language: String): String = displayNames[if (language == "zh") "zh-CN" else "en"] ?: name
  fun fastServiceTier(): ConversationServiceTier? = serviceTiers.firstOrNull { tier ->
    tier.id == "priority" || tier.id == "fast" || tier.label.equals("fast", ignoreCase = true)
  } ?: serviceTiers.firstOrNull()
}

internal fun JSONObject.modelDisplayNames(): Map<String, String> {
  val names = optJSONObject("displayNames") ?: return emptyMap()
  return names.keys().asSequence().mapNotNull { key ->
    names.optString(key).takeIf(String::isNotBlank)?.let { key to it }
  }.toMap()
}
data class ModelSelection(val models: List<ConversationModel>, val selectedId: String,
  val configVersion: Long?, val thinkingLevel: String = "off", val serviceTier: String = "default")
data class LocalConversationDraft(
  val conversationId: String,
  val agentId: String,
  val model: String,
  val thinkingLevel: String,
  val createdAt: String,
  val projectId: String? = null,
  val executionMode: String? = null,
  val agentSetupLanguage: String? = null,
  val serviceTier: String? = null,
)

private const val RECENT_CACHE_AGE = 72 * 60 * 60 * 1000L
private const val MODEL_CACHE_AGE = 7 * 24 * 60 * 60 * 1000L
private const val MODEL_CACHE_MAX_AGENTS = 16
private const val MODEL_CACHE_MAX_CONVERSATIONS = 64

internal class ChatModelSelectionCache(
  private val readRaw: (String) -> String? = { null },
  private val writeRaw: (String, String) -> Unit = { _, _ -> },
  private val removeRaw: (String) -> Unit = {},
  private val clock: () -> Long = System::currentTimeMillis,
) {
  private data class CachedCatalog(val defaultId: String, val models: List<ConversationModel>, val savedAt: Long)
  private data class CachedConversation(val modelId: String, val thinkingLevel: String, val serviceTier: String, val savedAt: Long)
  private class Bucket(
    val agents: LinkedHashMap<String, CachedCatalog> = LinkedHashMap(),
    val conversations: LinkedHashMap<String, CachedConversation> = LinkedHashMap(),
  )

  private val buckets = HashMap<String, Bucket>()
  private val loadedGateways = HashSet<String>()

  @Synchronized
  fun peek(gatewayId: String, conversationId: String, agentId: String?): ModelSelection? {
    val gw = gatewayId.trim()
    if (gw.isEmpty()) return null
    val bucket = bucketFor(gw)
    val agentKey = agentId?.trim().orEmpty().ifEmpty { "main" }
    val catalog = bucket.agents[agentKey]?.takeIf { isFresh(it.savedAt) }
    val conv = bucket.conversations[conversationId.trim()]?.takeIf { isFresh(it.savedAt) }
    val models = catalog?.models.orEmpty()
    val selectedId = conv?.modelId?.takeIf(String::isNotBlank)
      ?: catalog?.defaultId?.takeIf(String::isNotBlank)
      ?: models.firstOrNull()?.id.orEmpty()
    if (selectedId.isBlank() && models.isEmpty()) return null
    return ModelSelection(
      models = models,
      selectedId = selectedId,
      configVersion = null,
      thinkingLevel = conv?.thinkingLevel?.takeIf(String::isNotBlank) ?: "off",
      serviceTier = conv?.serviceTier?.takeIf(String::isNotBlank) ?: "default",
    )
  }

  @Synchronized
  fun saveCatalog(gatewayId: String, agentId: String?, selection: ModelSelection) {
    val gw = gatewayId.trim()
    if (gw.isEmpty()) return
    val bucket = bucketFor(gw)
    val agentKey = agentId?.trim().orEmpty().ifEmpty { "main" }
    bucket.agents.remove(agentKey)
    bucket.agents[agentKey] = CachedCatalog(
      defaultId = selection.selectedId.trim(),
      models = selection.models,
      savedAt = clock(),
    )
    prune(bucket)
    persist(gw, bucket)
  }

  @Synchronized
  fun saveConversation(
    gatewayId: String,
    conversationId: String,
    modelId: String,
    thinkingLevel: String,
    serviceTier: String,
  ) {
    val gw = gatewayId.trim()
    val cid = conversationId.trim()
    val model = modelId.trim()
    if (gw.isEmpty() || cid.isEmpty() || model.isEmpty()) return
    val bucket = bucketFor(gw)
    bucket.conversations.remove(cid)
    bucket.conversations[cid] = CachedConversation(
      modelId = model,
      thinkingLevel = thinkingLevel.trim().ifBlank { "off" },
      serviceTier = serviceTier.trim().ifBlank { "default" },
      savedAt = clock(),
    )
    prune(bucket)
    persist(gw, bucket)
  }

  @Synchronized
  fun removeGateway(gatewayId: String) {
    val gw = gatewayId.trim()
    if (gw.isEmpty()) return
    buckets.remove(gw)
    loadedGateways.remove(gw)
    runCatching { removeRaw(storageKey(gw)) }
  }

  @Synchronized
  fun clearAll() {
    buckets.clear()
    loadedGateways.clear()
  }

  @Synchronized
  fun hasMemoryEntries(): Boolean =
    buckets.values.any { it.agents.isNotEmpty() || it.conversations.isNotEmpty() }

  private fun storageKey(gatewayId: String): String = "model-cache.$gatewayId"

  private fun isFresh(savedAt: Long): Boolean {
    val elapsed = clock() - savedAt
    return elapsed in 0..MODEL_CACHE_AGE
  }

  private fun bucketFor(gatewayId: String): Bucket {
    buckets[gatewayId]?.let { return it }
    val bucket = Bucket()
    if (loadedGateways.add(gatewayId)) {
      runCatching {
        val raw = readRaw(storageKey(gatewayId)) ?: return@runCatching
        val root = JSONObject(raw)
        val agentsObj = root.optJSONObject("agents")
        agentsObj?.keys()?.forEach { key ->
          val item = agentsObj.optJSONObject(key) ?: return@forEach
          val savedAt = item.optLong("savedAt", 0L)
          if (!isFresh(savedAt)) return@forEach
          val modelsArray = item.optJSONArray("models") ?: JSONArray()
          val models = (0 until modelsArray.length()).mapNotNull { idx ->
            val m = modelsArray.optJSONObject(idx) ?: return@mapNotNull null
            val id = m.optString("id").trim().takeIf(String::isNotBlank) ?: return@mapNotNull null
            val opts = m.optJSONArray("thinkingOptions")
            val tiersArr = m.optJSONArray("serviceTiers")
            val tiers = (0 until (tiersArr?.length() ?: 0)).mapNotNull { tIdx ->
              val tObj = tiersArr?.optJSONObject(tIdx) ?: return@mapNotNull null
              val tId = tObj.optString("id").trim().takeIf(String::isNotBlank) ?: return@mapNotNull null
              ConversationServiceTier(tId, tObj.optString("label").ifBlank { tId }, tObj.optString("description"))
            }
            ConversationModel(
              id = id,
              name = m.optString("name").ifBlank { id },
              initialThinkingLevel = m.optString("initialThinkingLevel").ifBlank { "off" },
              thinkingMode = m.optString("thinkingMode").ifBlank { "none" },
              thinkingOptions = (0 until (opts?.length() ?: 0)).map { opts!!.getString(it) },
              displayNames = m.modelDisplayNames(),
              serviceTiers = tiers,
            )
          }
          bucket.agents[key] = CachedCatalog(item.optString("defaultId").trim(), models, savedAt)
        }
        val convObj = root.optJSONObject("conversations")
        convObj?.keys()?.forEach { cid ->
          val item = convObj.optJSONObject(cid) ?: return@forEach
          val savedAt = item.optLong("savedAt", 0L)
          val modelId = item.optString("modelId").trim()
          if (!isFresh(savedAt) || modelId.isEmpty()) return@forEach
          bucket.conversations[cid] = CachedConversation(
            modelId = modelId,
            thinkingLevel = item.optString("thinkingLevel").ifBlank { "off" },
            serviceTier = item.optString("serviceTier").ifBlank { "default" },
            savedAt = savedAt,
          )
        }
      }
    }
    buckets[gatewayId] = bucket
    return bucket
  }

  private fun prune(bucket: Bucket) {
    bucket.agents.entries.removeAll { !isFresh(it.value.savedAt) }
    bucket.conversations.entries.removeAll { !isFresh(it.value.savedAt) }
    while (bucket.agents.size > MODEL_CACHE_MAX_AGENTS) {
      val oldest = bucket.agents.keys.firstOrNull() ?: break
      bucket.agents.remove(oldest)
    }
    while (bucket.conversations.size > MODEL_CACHE_MAX_CONVERSATIONS) {
      val oldest = bucket.conversations.keys.firstOrNull() ?: break
      bucket.conversations.remove(oldest)
    }
  }

  private fun persist(gatewayId: String, bucket: Bucket) {
    runCatching {
      val agentsJson = JSONObject()
      bucket.agents.forEach { (agentKey, entry) ->
        val modelsArr = JSONArray()
        entry.models.forEach { model ->
          val obj = JSONObject()
            .put("id", model.id)
            .put("name", model.name)
            .put("initialThinkingLevel", model.initialThinkingLevel)
            .put("thinkingMode", model.thinkingMode)
            .put("thinkingOptions", JSONArray(model.thinkingOptions))
          if (model.displayNames.isNotEmpty()) {
            val names = JSONObject()
            model.displayNames.forEach { (k, v) -> names.put(k, v) }
            obj.put("displayNames", names)
          }
          if (model.serviceTiers.isNotEmpty()) {
            val tiers = JSONArray()
            model.serviceTiers.forEach { tier ->
              tiers.put(JSONObject().put("id", tier.id).put("label", tier.label).put("description", tier.description))
            }
            obj.put("serviceTiers", tiers)
          }
          modelsArr.put(obj)
        }
        agentsJson.put(agentKey, JSONObject()
          .put("defaultId", entry.defaultId)
          .put("savedAt", entry.savedAt)
          .put("models", modelsArr))
      }
      val convJson = JSONObject()
      bucket.conversations.forEach { (cid, entry) ->
        convJson.put(cid, JSONObject()
          .put("modelId", entry.modelId)
          .put("thinkingLevel", entry.thinkingLevel)
          .put("serviceTier", entry.serviceTier)
          .put("savedAt", entry.savedAt))
      }
      val encoded = JSONObject().put("agents", agentsJson).put("conversations", convJson).toString()
      if (encoded.toByteArray(Charsets.UTF_8).size <= 120 * 1024) {
        writeRaw(storageKey(gatewayId), encoded)
      }
    }
  }
}

data class NextTurnSuggestion(
  val id: String, val conversationId: String, val transcriptId: String, val agentId: String,
  val locale: String, val prompt: String, val expiresAt: Long,
)

/** Assistant and Conversations read the same Gateway-backed conversation data. */
class ConversationRepository(private val gateway: GatewaySession, context: Context? = null,
  private val pendingStore: AndroidSecureStore? = context?.let(::AndroidSecureStore),
  private val attachmentStore: ChatAttachmentStore? = context?.let(::ChatAttachmentStore),
  private val historyCache: ChatHistoryCache? = context?.let(::ChatHistoryCacheStore)) {

  private data class CachedAppendConfig(val transcriptId: String, val configVersion: Long)
  private val appendConfigCache = java.util.concurrent.ConcurrentHashMap<String, CachedAppendConfig>()

  private fun appendConfigCacheKey(gatewayId: String, conversationId: String): String =
    "$gatewayId:$conversationId"

  private fun rememberAppendConfig(gatewayId: String?, conversationId: String, transcriptId: String?, configVersion: Long?) {
    if (gatewayId.isNullOrBlank() || transcriptId.isNullOrBlank() || configVersion == null || configVersion < 0L) return
    appendConfigCache[appendConfigCacheKey(gatewayId, conversationId)] = CachedAppendConfig(transcriptId, configVersion)
  }

  private fun invalidateAppendConfig(gatewayId: String?, conversationId: String) {
    if (gatewayId.isNullOrBlank()) return
    appendConfigCache.remove(appendConfigCacheKey(gatewayId, conversationId))
  }

  private val modelCache = ChatModelSelectionCache(
    readRaw = { key -> pendingStore?.read(key) },
    writeRaw = { key, value -> pendingStore?.write(key, value) },
    removeRaw = { key -> pendingStore?.remove(key) },
  )

  private val newSessionPrefs = NewSessionPreferencesStore(
    readRaw = { key -> pendingStore?.read(key) },
    writeRaw = { key, value -> pendingStore?.write(key, value) },
    removeRaw = { key -> pendingStore?.remove(key) },
  )

  fun newSessionPreferences(): NewSessionPreferences {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return NewSessionPreferences()
    return newSessionPrefs.read(gatewayId)
  }

  fun rememberSelectedAgent(agentId: String?) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.rememberSelectedAgent(gatewayId, agentId)
  }

  fun rememberLastChatScope(projectId: String?) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.rememberLastChatScope(gatewayId, projectId)
  }

  fun rememberLastConversation(reference: LastConversationReference?) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.rememberLastConversation(gatewayId, reference)
  }

  fun updateLastConversationTitle(id: String, title: String?) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.updateLastConversationTitle(gatewayId, id, title)
  }

  fun clearLastConversation(matchingId: String) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.clearLastConversation(gatewayId, matchingId)
  }

  fun rememberLastChatTab(tab: LastChatTab?) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.rememberLastChatTab(gatewayId, tab)
  }

  fun rememberAgentModel(agentId: String, modelRef: String?, thinkingLevel: String?) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return
    newSessionPrefs.rememberAgentModel(gatewayId, agentId, modelRef, thinkingLevel)
  }

  fun cachedModelSelection(conversationId: String, agentId: String? = null): ModelSelection? {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val local = runCatching { draft(conversationId) }.getOrNull()
    val effectiveAgent = local?.agentId ?: agentId
    val cached = modelCache.peek(gatewayId, conversationId, effectiveAgent)
    if (local == null) return cached
    val remembered = effectiveAgent?.let { newSessionPrefs.modelPreference(gatewayId, it) }
    val selectedModel = local.model.trim().ifBlank { remembered?.modelRef ?: cached?.selectedId.orEmpty() }
    val selectedThinking = local.thinkingLevel.takeIf { local.model.isNotBlank() && it.isNotBlank() }
      ?: remembered?.thinkingLevelFor(selectedModel)
      ?: cached?.thinkingLevel
      ?: "off"
    val selectedTier = local.serviceTier?.trim()?.takeIf(String::isNotBlank) ?: "default"
    if (selectedModel.isBlank() && cached == null) return null
    return ModelSelection(
      models = cached?.models.orEmpty(),
      selectedId = selectedModel,
      configVersion = null,
      thinkingLevel = selectedThinking,
      serviceTier = selectedTier,
    )
  }

  @Synchronized
  fun removeGatewayLocal(gatewayId: String) {
    UUID.fromString(gatewayId)
    val cachePrefix = "$gatewayId:"
    appendConfigCache.keys.removeIf { it.startsWith(cachePrefix) }
    modelCache.removeGateway(gatewayId)
    newSessionPrefs.removeGateway(gatewayId)
    val store = pendingStore ?: return
    listOf("composer.$gatewayId.", "composer-refs.$gatewayId.", "composer-reply.$gatewayId.",
      "pending-input.$gatewayId.", "outbox.$gatewayId.", "draft.$gatewayId.").forEach(store::removeMatchingPrefix)
    store.remove("draft-index.$gatewayId")
    store.remove("quick-composer.$gatewayId")
    store.remove("quick-handoff.$gatewayId")
    store.remove("recent-sessions.$gatewayId")
    attachmentStore?.removeGateway(gatewayId)
    historyCache?.removeGateway(gatewayId)
  }

  @Synchronized
  fun historyCacheDiskUsageBytes(): Long = historyCache?.diskUsageBytes() ?: 0L

  @Synchronized
  fun clearHistoryCache() {
    historyCache?.clearAll()
  }

  /**
   * Clears ONLY regenerable cache keys (`model-cache.*`, `recent-sessions.*`) and in-memory model buckets.
   * Never clears auth credentials, gateway profiles, pairing state, new-session preferences, or unsent drafts.
   */
  @Synchronized
  fun clearMetadataCaches() {
    modelCache.clearAll()
    val store = pendingStore ?: return
    store.removeMatchingPrefix("model-cache.")
    store.removeMatchingPrefix("recent-sessions.")
  }

  @Synchronized
  fun hasMetadataCacheEntries(): Boolean {
    if (modelCache.hasMemoryEntries()) return true
    val store = pendingStore ?: return false
    return runCatching {
      store.hasMatchingPrefix("model-cache.") || store.hasMatchingPrefix("recent-sessions.")
    }.getOrDefault(false)
  }

  @Synchronized
  fun cachedRecent(profile: GatewayProfile): List<ConversationSummary>? = runCatching {
    val raw = pendingStore?.read("recent-sessions.${profile.gatewayId}") ?: return null
    val record = JSONObject(raw)
    val elapsed = System.currentTimeMillis() - record.getLong("savedAt")
    if (record.getString("deviceId") != profile.deviceId || elapsed !in 0..RECENT_CACHE_AGE) return null
    parseList(raw).items
  }.getOrNull()

  @Synchronized
  fun cacheRecent(profile: GatewayProfile, rows: List<ConversationSummary>, requestedAt: Long) {
    val current = gateway.currentProfile()
    if (current?.gatewayId != profile.gatewayId || current.deviceId != profile.deviceId) return
    val store = pendingStore ?: return
    val key = "recent-sessions.${profile.gatewayId}"
    runCatching {
      val previous = runCatching { store.read(key)?.let(::JSONObject) }.getOrNull()
      if (previous?.optString("deviceId") == profile.deviceId && previous.optLong("savedAt") > requestedAt) return
      val items = rows.asSequence().filterNot { it.isLocalDraft }.take(20).map {
        JSONObject().put("key", it.id).put("displayName", it.title).put("updatedAt", it.updatedAt)
          .put("messageCount", it.messageCount).put("agentId", it.agentId).put("status", it.status).apply {
            it.projectId?.let { pid -> put("projectId", pid) }
            it.sourceChannel?.let { ch -> put("sourceChannel", ch) }
            if (it.isAutomationRun || it.isAutomationSetup) {
              put("customData", JSONObject().apply {
                if (it.isAutomationRun) put("origin", "automation")
                if (it.isAutomationSetup) put("automationSetup", JSONObject())
              })
            }
            it.activeScheduleMode?.let { mode ->
              put("activeSchedule", JSONObject().put("mode", mode))
            }
          }
      }.toList()
      store.write(key, JSONObject().put("deviceId", profile.deviceId).put("savedAt", requestedAt)
        .put("items", JSONArray(items)).put("hasMore", false).toString())
    }
  }

  internal val outbox = pendingStore?.let { ChatOutbox(it::read, it::write) }

  fun composerAttachments(conversationId: String): List<ChatAttachment> {
    val profile = gateway.currentProfile() ?: return emptyList()
    val reserved = outbox?.list(profile).orEmpty().filter { it.conversationId == conversationId }
      .flatMap { it.input.attachments }.mapTo(hashSetOf()) { it.id }
    return attachmentStore?.list(profile.gatewayId, conversationId)?.filterNot { it.id in reserved } ?: emptyList()
  }

  fun composerImagePreview(conversationId: String, item: ChatAttachment): Bitmap? {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    return attachmentStore?.previewImage(gatewayId, conversationId, item)
  }

  fun composerFilePreview(conversationId: String, item: ChatAttachment): ByteArray? {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    return attachmentStore?.previewFile(gatewayId, conversationId, item)
  }

  fun addComposerAttachment(gatewayId: String, conversationId: String, uri: Uri): ChatAttachment {
    require(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    return (attachmentStore ?: throw IllegalStateException("NO_ATTACHMENT_STORE"))
      .import(gatewayId, conversationId, uri)
  }

  fun addComposerVoice(gatewayId: String, conversationId: String, bytes: ByteArray,
    durationSeconds: Int): ChatAttachment {
    require(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    return (attachmentStore ?: throw IllegalStateException("NO_ATTACHMENT_STORE"))
      .addVoiceBytes(gatewayId, conversationId, bytes, durationSeconds)
  }

  fun addComposerFile(gatewayId: String, conversationId: String, file: ManagedFile): ChatAttachment {
    require(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    return (attachmentStore ?: throw IllegalStateException("NO_ATTACHMENT_STORE"))
      .addWorkspaceFile(gatewayId, conversationId, file)
  }

  fun addComposerFileBytes(gatewayId: String, conversationId: String, name: String, mimeType: String, bytes: ByteArray) {
    require(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    checkNotNull(attachmentStore).addBytes(gatewayId, conversationId, name, mimeType, bytes)
  }

  fun removeComposerAttachment(gatewayId: String, conversationId: String, attachmentId: String) {
    require(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    attachmentStore?.remove(gatewayId, conversationId, attachmentId)
  }

  fun composerDraft(conversationId: String): String {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return ""
    return pendingStore?.read("composer.$gatewayId.$conversationId") ?: ""
  }

  fun composerRefs(conversationId: String): List<ConversationContextRef> {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return emptyList()
    val raw = pendingStore?.read("composer-refs.$gatewayId.$conversationId") ?: return emptyList()
    return parseContextRefs(JSONArray(raw))
  }

  fun saveComposerRefs(conversationId: String, refs: List<ConversationContextRef>) {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    val key = "composer-refs.$gatewayId.$conversationId"
    val array = contextRefsJson(refs)
    if (refs.isEmpty()) pendingStore?.remove(key) else pendingStore?.write(key, array.toString())
  }

  fun composerReplyTo(conversationId: String): MessageReplyTo? {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val raw = pendingStore?.read("composer-reply.$gatewayId.$conversationId") ?: return null
    return runCatching { parseMessageReplyTo(JSONObject(raw)) }.getOrNull()
  }

  fun saveComposerReplyTo(conversationId: String, replyTo: MessageReplyTo?) {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    val key = "composer-reply.$gatewayId.$conversationId"
    if (replyTo == null) pendingStore?.remove(key)
    else pendingStore?.write(key, replyToSnapshotJson(replyTo).toString())
  }

  private fun quickDraft(): String {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return ""
    return pendingStore?.read("quick-composer.$gatewayId") ?: ""
  }

  private fun quickAttachments(): List<ChatAttachment> {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return emptyList()
    return attachmentStore?.list(gatewayId, QUICK_ATTACHMENT_SCOPE) ?: emptyList()
  }

  private fun recoverQuickHandoff(): LocalConversationDraft? {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val store = pendingStore ?: return null
    val key = "quick-handoff.$gatewayId"
    val raw = store.read(key) ?: return null
    val record = JSONObject(raw)
    val id = record.getString("conversationId")
    val content = record.getString("content")
    require(runCatching { UUID.fromString(id) }.isSuccess && content.length <= 4_000) {
      "INVALID_QUICK_HANDOFF"
    }
    val draft = draft(id) ?: if (record.optBoolean("migration")) {
      LocalConversationDraft(id, "main", "", "off", Instant.now().toString(), null, null).also {
        persistLocalDraft(gatewayId, it)
      }
    } else {
      store.remove(key)
      return null
    }
    if (id !in draftIds(gatewayId)) persistLocalDraft(gatewayId, draft)
    saveComposerDraft(id, content)
    (attachmentStore ?: throw IllegalStateException("NO_ATTACHMENT_STORE"))
      .moveAll(gatewayId, QUICK_ATTACHMENT_SCOPE, id)
    store.remove("quick-composer.$gatewayId")
    store.remove(key)
    return draft
  }

  /** Moves retired quick-composer text and attachment snapshots into an ordinary local draft. */
  @Synchronized
  fun migrateQuickComposerDraft(): LocalConversationDraft? {
    recoverQuickHandoff()?.let { return it }
    val content = quickDraft()
    if (content.isBlank() && quickAttachments().isEmpty()) return null
    require(content.length <= 4_000) { "INVALID_QUICK_HANDOFF" }
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val store = pendingStore ?: return null
    val id = UUID.randomUUID().toString()
    store.write("quick-handoff.$gatewayId", JSONObject().put("conversationId", id).put("migration", true)
      .put("content", content).toString())
    return recoverQuickHandoff() ?: throw IllegalStateException("QUICK_HANDOFF_FAILED")
  }

  fun pendingInput(conversationId: String, includeQueued: Boolean = true): PendingInput? {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val raw = pendingStore?.read("pending-input.$gatewayId.$conversationId") ?: return null
    val pending = parsePendingInput(raw)
    if (includeQueued) return pending
    val profile = gateway.currentProfile() ?: return null
    return pending.takeUnless { outbox?.list(profile)?.any { it.input.clientMessageId == pending.clientMessageId } == true }
  }

  fun saveComposerDraft(conversationId: String, content: String) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    val key = "composer.$gatewayId.$conversationId"
    if (content.isEmpty()) pendingStore?.remove(key) else pendingStore?.write(key, content)
  }

  fun createDraft(agentId: String = "main", projectId: String? = null,
    executionMode: String? = null, agentSetupLanguage: String? = null,
    lookupProject: Boolean = true): LocalConversationDraft {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    require(agentId.isNotBlank()) { "INVALID_AGENT_ID" }
    require(projectId == null || projectId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PROJECT_ID" }
    require(executionMode == null || projectId != null &&
      executionMode in setOf("local_checkout", "managed_worktree")) { "INVALID_EXECUTION_MODE" }
    // First send resolves a missing mode for drafts created without a connection.
    val resolvedMode = if (lookupProject && projectId != null && executionMode == null) {
      when (val lookup = lookupProjectForNewSession(projectId)) {
        is RememberedProjectLookup.Active -> "local_checkout".takeIf { !lookup.project.workspaceRoot.isNullOrBlank() }
        RememberedProjectLookup.TransientFailure -> null
        RememberedProjectLookup.UnavailableOrArchived -> throw IllegalArgumentException("INVALID_PROJECT")
      }
    } else executionMode
    val rememberedModel = newSessionPrefs.modelPreference(gatewayId, agentId)
    val initialModel = rememberedModel?.modelRef.orEmpty()
    val initialThinking = rememberedModel?.thinkingLevelFor(initialModel) ?: "off"
    val draft = LocalConversationDraft(UUID.randomUUID().toString(), agentId, initialModel, initialThinking, Instant.now().toString(),
      projectId, resolvedMode, agentSetupLanguage)
    synchronized(this) {
      check(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
      persistLocalDraft(gatewayId, draft)
    }
    return draft
  }

  data class ResolvedProjectForNewSession(
    val id: String,
    val status: String,
    val defaultAgentId: String?,
    val workspaceRoot: String?,
  )

  sealed class RememberedProjectLookup {
    data class Active(val project: ResolvedProjectForNewSession) : RememberedProjectLookup()
    data object UnavailableOrArchived : RememberedProjectLookup()
    data object TransientFailure : RememberedProjectLookup()
  }

  fun lookupProjectForNewSession(projectId: String): RememberedProjectLookup {
    return try {
      val result = JSONObject(gateway.request("/api/projects/${encode(projectId)}"))
      if (!result.optBoolean("ok")) return RememberedProjectLookup.UnavailableOrArchived
      val project = result.optJSONObject("project") ?: return RememberedProjectLookup.UnavailableOrArchived
      val id = project.optString("id").trim()
      val status = project.optString("status").trim()
      if (id != projectId || status == "archived") return RememberedProjectLookup.UnavailableOrArchived
      val defaultAgentId = if (project.isNull("defaultAgentId")) null else project.optString("defaultAgentId").trim().takeIf(String::isNotBlank)
      val workspaceRoot = if (project.isNull("workspaceRoot")) null else project.optString("workspaceRoot").trim().takeIf(String::isNotBlank)
      RememberedProjectLookup.Active(ResolvedProjectForNewSession(id, status, defaultAgentId, workspaceRoot))
    } catch (error: GatewayHttpException) {
      if (error.status == 404) RememberedProjectLookup.UnavailableOrArchived else RememberedProjectLookup.TransientFailure
    } catch (_: Exception) {
      RememberedProjectLookup.TransientFailure
    }
  }

  private fun persistLocalDraft(gatewayId: String, draft: LocalConversationDraft) {
    val store = pendingStore ?: throw IllegalStateException("NO_SECURE_STORE")
    store.write(draftKey(gatewayId, draft.conversationId), draftJson(draft).toString())
    val ids = draftIds(gatewayId).filterNot { it == draft.conversationId }
    store.write("draft-index.$gatewayId", JSONArray(listOf(draft.conversationId) + ids).toString())
  }

  fun draft(conversationId: String): LocalConversationDraft? {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val raw = pendingStore?.read(draftKey(gatewayId, conversationId)) ?: return null
    val json = JSONObject(raw)
    require(json.getString("conversationId") == conversationId) { "INVALID_DRAFT" }
    return LocalConversationDraft(conversationId, json.getString("agentId"), json.getString("model"),
      json.getString("thinkingLevel"), json.getString("createdAt"),
      if (json.isNull("projectId")) null else json.optString("projectId").takeIf(String::isNotBlank),
      if (json.isNull("executionMode")) null else json.optString("executionMode").takeIf(String::isNotBlank),
      json.optString("agentSetupLanguage").takeIf { it in setOf("zh-CN", "en") },
      if (json.isNull("serviceTier")) null else json.optString("serviceTier").takeIf(String::isNotBlank))
  }

  fun projectDrafts(projectId: String): List<LocalConversationDraft> {
    require(projectId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PROJECT_ID" }
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return emptyList()
    return draftIds(gatewayId).mapNotNull(::draft).filter { it.projectId == projectId }
  }

  fun materializeForVoice(conversationId: String) = materialize(conversationId, "voice")

  fun materialize(conversationId: String, purpose: String) {
    require(purpose in setOf("voice", "session_resources")) { "INVALID_MATERIALIZATION_PURPOSE" }
    val existing = draft(conversationId) ?: return
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    val ready = if (existing.model.isBlank()) prepareDraftModel(conversationId) else existing
    val creation = creationJson(ready)
    val body = JSONObject().put("commandId", conversationId).put("purpose", purpose)
      .put("creation", creation)
    val raw = gateway.request("/api/sessions/$conversationId/materialize", "POST", body.toString())
    val receipt = JSONObject(raw).getJSONObject("payload").getJSONObject("receipt")
    require(receipt.getString("conversationId") == conversationId &&
      receipt.getString("clientMessageId") == conversationId &&
      receipt.getString("lifecycle") == "ready") { "INVALID_VOICE_MATERIALIZATION" }
    removeDraft(conversationId, gatewayId)
  }

  fun prepareDraftModel(conversationId: String): LocalConversationDraft {
    val current = draft(conversationId) ?: throw IllegalStateException("DRAFT_NOT_FOUND")
    if (current.model.isNotBlank()) return current
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    val remembered = newSessionPrefs.modelPreference(gatewayId, current.agentId)
    val raw = gateway.request("/api/models?agentId=${encode(current.agentId)}")
    val payload = JSONObject(raw).getJSONObject("payload")
    val models = payload.optJSONArray("models") ?: payload.optJSONArray("items") ?: JSONArray()
    val chosen = remembered?.modelRef?.takeIf(String::isNotBlank)
      ?: payload.optString("defaultId").takeIf(String::isNotBlank)
      ?: models.optJSONObject(0)?.optString("id")?.takeIf(String::isNotBlank)
      ?: throw IllegalStateException("MODEL_UNAVAILABLE")
    val selected = (0 until models.length()).mapNotNull(models::optJSONObject).firstOrNull { it.optString("id") == chosen }
    val thinkingObj = selected?.optJSONObject("thinking")
    val optionsArray = thinkingObj?.optJSONArray("options")
    val options = if (optionsArray != null) {
      (0 until optionsArray.length()).mapNotNull { optionsArray.optString(it).takeIf(String::isNotBlank) }
    } else emptyList()
    val initial = thinkingObj?.optString("initialValue")?.takeIf(String::isNotBlank) ?: "off"
    val thinking = NewSessionPreferences.chooseModelThinking(
      options = options,
      initialValue = initial,
      current = current.thinkingLevel.takeIf { current.model.isNotBlank() },
      remembered = remembered?.thinkingLevelFor(chosen),
    )
    // Keep the network wait outside the draft lock. A selection or discard may have won the race.
    return synchronized(this) {
      check(gateway.currentProfile()?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
      val latest = draft(conversationId) ?: throw IllegalStateException("DRAFT_NOT_FOUND")
      if (latest.model.isNotBlank()) return@synchronized latest
      val updated = latest.copy(model = chosen, thinkingLevel = thinking)
      pendingStore?.write(draftKey(gatewayId, conversationId), draftJson(updated).toString())
      updated
    }
  }

  fun localDrafts(search: String = ""): List<ConversationSummary> {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return emptyList()
    val title = "New conversation"
    if (search.isNotBlank() && !title.contains(search.trim(), ignoreCase = true)) return emptyList()
    return draftIds(gatewayId).mapNotNull { id -> draft(id) }
      .map { ConversationSummary(it.conversationId, title, it.createdAt, 0, it.agentId, isLocalDraft = true) }
  }

  @Synchronized
  fun discardDraft(conversationId: String) {
    val gatewayId = gateway.currentProfile()?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    require(draft(conversationId) != null) { "DRAFT_NOT_FOUND" }
    require(pendingInput(conversationId) == null) { "INPUT_PENDING" }
    val store = pendingStore ?: throw IllegalStateException("NO_SECURE_STORE")
    removeDraft(conversationId, gatewayId)
    store.remove("composer.$gatewayId.$conversationId")
    store.remove("composer-refs.$gatewayId.$conversationId")
    store.remove("composer-reply.$gatewayId.$conversationId")
    attachmentStore?.removeConversation(gatewayId, conversationId)
  }

  @Synchronized
  private fun removeDraft(conversationId: String, gatewayId: String) {
    val store = pendingStore ?: return
    store.remove(draftKey(gatewayId, conversationId))
    store.write("draft-index.$gatewayId", JSONArray(draftIds(gatewayId).filterNot { it == conversationId }).toString())
  }

  private fun draftIds(gatewayId: String): List<String> {
    val json = pendingStore?.read("draft-index.$gatewayId")?.let(::JSONArray) ?: return emptyList()
    return (0 until json.length()).mapNotNull { json.optString(it).takeIf { id -> id.matches(Regex("[0-9a-fA-F-]{36}")) } }
  }

  private fun draftKey(gatewayId: String, conversationId: String) = "draft.$gatewayId.$conversationId"

  private fun draftJson(draft: LocalConversationDraft) = JSONObject()
    .put("conversationId", draft.conversationId).put("agentId", draft.agentId).put("model", draft.model)
    .put("thinkingLevel", draft.thinkingLevel).put("createdAt", draft.createdAt)
    .put("projectId", draft.projectId ?: JSONObject.NULL)
    .put("executionMode", draft.executionMode ?: JSONObject.NULL)
    .putOpt("agentSetupLanguage", draft.agentSetupLanguage)
    .putOpt("serviceTier", draft.serviceTier)

  private fun creationJson(draft: LocalConversationDraft) = JSONObject()
    .put("agentId", draft.agentId).put("projectId", draft.projectId ?: JSONObject.NULL)
    .put("execution", draft.executionMode?.let { JSONObject().put("mode", it) } ?: JSONObject.NULL)
    .put("temporary", false).put("model", draft.model).put("thinkingLevel", draft.thinkingLevel)
    .apply {
      draft.serviceTier?.takeIf(String::isNotBlank)?.let { put("serviceTier", it) }
      draft.agentSetupLanguage?.let { put("agentSetup", true).put("agentSetupLanguage", it) }
    }

  private fun defaultProjectExecutionMode(projectId: String): String? {
    val result = JSONObject(gateway.request("/api/projects/${encode(projectId)}"))
    require(result.optBoolean("ok")) { "INVALID_PROJECT" }
    val project = result.getJSONObject("project")
    require(project.getString("id") == projectId && project.getString("name").isNotBlank()) {
      "INVALID_PROJECT"
    }
    return "local_checkout".takeIf { !project.isNull("workspaceRoot") && project.optString("workspaceRoot").isNotBlank() }
  }

  fun list(search: String = "", offset: Int = 0, limit: Int = 20,
    scope: ConversationHistoryScope? = null, pinnedOnly: Boolean = false, mobileView: Boolean = false,
    cursor: String? = null, sidebar: Boolean = false, excludedId: String? = null,
    sidebarFilter: ai.xopc.mobile.ui.main.SidebarSessionFilter = ai.xopc.mobile.ui.main.SidebarSessionFilter.All): ConversationPage {
    require(offset >= 0 && limit in 1..100)
    val roots = if (search.isBlank() || scope is ConversationHistoryScope.Expert) "&rootConversationsOnly=true" else ""
    val filterQuery = if (sidebarFilter != ai.xopc.mobile.ui.main.SidebarSessionFilter.All) "&sidebarFilter=${sidebarFilter.key}" else ""
    val filters = when (scope) {
      null -> "&channel=webchat"
      ConversationHistoryScope.Recent -> "&excludeArchived=true$filterQuery"
      ConversationHistoryScope.Unassigned -> "&excludeArchived=true$filterQuery&unassigned=true"
      is ConversationHistoryScope.Project -> "&excludeArchived=true$filterQuery&projectId=" + encode(scope.id)
      is ConversationHistoryScope.Expert -> "&excludeArchived=true&sources=workbench&purposes=chat&activity=manual&agentId=" + encode(scope.id)
    }
    val status = if (pinnedOnly) "&status=pinned" else ""
    val query = buildString {
      append("?limit=$limit&offset=$offset$filters$roots$status&sortBy=updatedAt&sortOrder=desc&search=${encode(search.trim())}")
      if (mobileView) {
        append("&view=mobile")
        if (sidebar) append("&sidebar=true")
        cursor?.let { append("&cursor=").append(encode(it)) }
        excludedId?.let { append("&excludeConversationId=").append(encode(it)) }
      }
    }
    val remote = parseList(gateway.request("/api/sessions$query"))
    require(cursor == null || (remote.mobileView && cursor != remote.nextCursor)) { "INVALID_SESSION_LIST_CURSOR" }
    val items = if (scope is ConversationHistoryScope.Expert) remote.items.filterNot { it.agentSetup }
    else if (scope != null) remote.items.filter { it.matchesSidebarFilter(sidebarFilter) }
    else remote.items
    return remote.copy(items = (if (offset == 0 && scope == null) localDrafts(search) else emptyList()) + items)
  }

  internal suspend fun recent(
    startOffset: Int = 0,
    cursor: String? = null,
    excludedId: String? = null,
    sidebarFilter: ai.xopc.mobile.ui.main.SidebarSessionFilter = ai.xopc.mobile.ui.main.SidebarSessionFilter.All,
  ): RecentConversationPage {
    val recent = mutableListOf<ConversationSummary>()
    val seen = mutableSetOf<String>()
    var offset = startOffset
    var hasMore: Boolean
    do {
      val page = runInterruptible(Dispatchers.IO) {
        list(offset = offset, scope = ConversationHistoryScope.Recent, mobileView = offset == 0 || cursor != null,
          cursor = cursor, sidebar = true, excludedId = excludedId, sidebarFilter = sidebarFilter)
      }
      if (page.mobileView) {
        return RecentConversationPage(page.items, (offset + page.remoteCount).takeIf { page.hasMore }, page.nextCursor)
      }
      recent += page.items.filter { it.isRecentSidebarCandidate && seen.add(it.id) }
      offset += page.remoteCount
      hasMore = page.hasMore && page.remoteCount > 0
    } while (recent.size < MIN_SIDEBAR_PAGE_ROWS && hasMore)
    val pinned = if (startOffset == 0) pinnedRecents(sidebarFilter) else emptyList()
    return RecentConversationPage((pinned + recent).distinctBy { it.id }, offset.takeIf { hasMore })
  }

  fun pinnedHistory(scope: ConversationHistoryScope? = null): ConversationPage {
    val pinned = mutableListOf<ConversationSummary>()
    val seen = mutableSetOf<String>()
    val taskGroups = mutableMapOf<String, ConversationTaskGroup>()
    var offset = 0
    do {
      val page = list(offset = offset, scope = scope, pinnedOnly = true)
      pinned += page.items.filter { it.status == "pinned" && seen.add(it.id) }
      taskGroups.putAll(page.taskGroups)
      offset += page.remoteCount
    } while (page.hasMore && page.remoteCount > 0)
    return ConversationPage(pinned, pinned.size, hasMore = false, taskGroups = taskGroups)
  }

  private suspend fun pinnedRecents(
    sidebarFilter: ai.xopc.mobile.ui.main.SidebarSessionFilter = ai.xopc.mobile.ui.main.SidebarSessionFilter.All,
  ): List<ConversationSummary> {
    val pinned = mutableListOf<ConversationSummary>()
    var offset = 0
    do {
      val page = runInterruptible(Dispatchers.IO) {
        list(offset = offset, scope = ConversationHistoryScope.Recent, pinnedOnly = true, sidebarFilter = sidebarFilter)
      }
      pinned += page.items.filter { it.isRecentSidebarCandidate && it.status == "pinned" }
      offset += page.remoteCount
    } while (page.hasMore && page.remoteCount > 0)
    return pinned
  }

  fun sharePreview(conversationId: String): ConversationSharePreview {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    return parseSharePreview(conversationId,
      gateway.request("/api/sessions/$conversationId/share-preview"))
  }

  fun activeShare(conversationId: String): ConversationShare? {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val envelope = JSONObject(gateway.request("/api/sessions/$conversationId/hosted-shares"))
    require(envelope.getBoolean("ok")) { "INVALID_SESSION_SHARE_LIST" }
    val items = envelope.getJSONObject("payload").getJSONArray("shares")
    return (0 until items.length()).asSequence().map(items::getJSONObject)
      .firstOrNull { !it.getBoolean("revoked") && !it.getBoolean("expired") }
      ?.let { parseShareResult(conversationId, it.optString("fileName"), it) }
  }

  fun share(preview: ConversationSharePreview, ttlMs: Long = 86_400_000,
    attachmentIds: List<String> = emptyList()): ConversationShare {
    require(preview.conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val body = JSONObject().put("expectedTranscriptId", preview.transcriptId)
      .put("expectedCutoffSeq", preview.cutoffSeq)
      .put("expectedMetadataUpdatedAt", preview.metadataUpdatedAt)
      .put("ttlMs", ttlMs).put("maxViews", JSONObject.NULL)
      .put("includeToolActivities", false).put("attachmentIds", JSONArray(attachmentIds))
    return parseConversationShare(preview,
      gateway.request("/api/sessions/${preview.conversationId}/hosted-shares", "POST", body.toString()))
  }

  fun cachedHistory(conversationId: String): ConversationHistory? {
    if (!conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) return null
    val gatewayId = gateway.currentProfile()?.gatewayId ?: return null
    val raw = historyCache?.readHead(gatewayId, conversationId) ?: return null
    return runCatching { parseHistory(conversationId, raw) }.getOrNull()
  }

  fun history(conversationId: String, before: String? = null): ConversationHistory {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    require(before == null || before.matches(Regex("[1-9][0-9]{0,15}"))) { "INVALID_HISTORY_CURSOR" }
    val gatewayId = gateway.currentProfile()?.gatewayId
    if (before != null) {
      val cachedHead = if (gatewayId != null) historyCache?.readHead(gatewayId, conversationId) else null
      val cachedTranscriptId = cachedHead?.let { extractWireTranscriptId(it) }
      if (gatewayId != null && cachedTranscriptId != null) {
        val cachedPage = historyCache?.readPage(gatewayId, conversationId, cachedTranscriptId, before)
        if (cachedPage != null) {
          runCatching { parseHistory(conversationId, cachedPage) }.getOrNull()?.let { return it }
        }
      }
      val path = "/api/sessions/$conversationId/history?view=compact&limit=20&before=$before"
      val raw = gateway.request(path)
      val parsed = parseHistory(conversationId, raw)
      if (gatewayId != null && !parsed.transcriptId.isNullOrBlank()) {
        historyCache?.writePage(gatewayId, conversationId, parsed.transcriptId, before, raw)
      }
      return parsed
    }

    val cachedHeadRaw = if (gatewayId != null) historyCache?.readHead(gatewayId, conversationId) else null
    val cachedToken = cachedHeadRaw?.let { extractWireSyncToken(it) }
    val basePath = "/api/sessions/$conversationId/history?view=compact&limit=20"
    val path = basePath + (cachedToken?.let { "&syncToken=${encode(it)}" } ?: "")
    val raw = gateway.request(path)
    val mergedRaw = if (cachedHeadRaw != null) mergeIncrementalHistoryWireOrNull(cachedHeadRaw, raw) else raw
    val (finalRaw, parsed) = if (mergedRaw != null) {
      val attempt = runCatching { parseHistory(conversationId, mergedRaw) }
      if (attempt.isSuccess) {
        mergedRaw to attempt.getOrThrow()
      } else if (cachedToken != null) {
        if (gatewayId != null) historyCache?.removeConversation(gatewayId, conversationId)
        val freshRaw = gateway.request(basePath)
        freshRaw to parseHistory(conversationId, freshRaw)
      } else {
        throw attempt.exceptionOrNull()!!
      }
    } else {
      if (gatewayId != null) historyCache?.removeConversation(gatewayId, conversationId)
      val freshRaw = gateway.request(basePath)
      freshRaw to parseHistory(conversationId, freshRaw)
    }
    if (gatewayId != null && parsed.transcriptId != null) {
      historyCache?.writeHead(gatewayId, conversationId, finalRaw)
    }
    return parsed
  }

  fun readMessageMedia(conversationId: String, media: ConversationMedia): ByteArray {
    val validConversationId = conversationId.matches(Regex("[0-9a-fA-F-]{36}"))
    require(validConversationId || conversationId.isEmpty()) { "INVALID_CONVERSATION_ID" }
    val uri = media.uri
    if (uri.startsWith("data:")) {
      require(validConversationId) { "INVALID_CONVERSATION_ID" }
      val match = Regex("^data:([A-Za-z0-9.+/-]+);base64,([A-Za-z0-9+/=_-]+)$").matchEntire(uri)
        ?: throw IllegalArgumentException("INVALID_MEDIA")
      require(match.groupValues[1] == media.mimeType && match.groupValues[2].length <= 22_369_624) {
        "INVALID_MEDIA"
      }
      return Base64.decode(match.groupValues[2], Base64.DEFAULT).also {
        require(it.size <= 16 * 1024 * 1024) { "INVALID_MEDIA" }
      }
    }
    return gateway.requestBytes(messageMediaPath(conversationId, media))
  }

  fun messageMediaPlaybackUrl(conversationId: String, media: ConversationMedia): String? {
    if (media.uri.startsWith("data:")) return null
    return try {
      gateway.mediaPlaybackUrl(messageMediaPath(conversationId, media))
    } catch (error: GatewayHttpException) {
      if (error.status in setOf(403, 404) && media.size in 0..(16L * 1024 * 1024)) null else throw error
    }
  }

  fun downloadMessageMedia(conversationId: String, media: ConversationMedia, destination: java.io.File) {
    gateway.downloadGeneratedMedia(messageMediaPath(conversationId, media), destination)
  }

  private fun messageMediaPath(conversationId: String, media: ConversationMedia): String {
    val validConversationId = conversationId.matches(Regex("[0-9a-fA-F-]{36}"))
    require(validConversationId || conversationId.isEmpty()) { "INVALID_CONVERSATION_ID" }
    val uri = media.uri.ifBlank { media.fileId?.let { "xopc-file:${encode(it)}" }.orEmpty() }
    fun validResourceSegment(value: String): Boolean =
      value.isNotEmpty() && value.length <= 512 && value != "." && value != ".." &&
        value.none { it.code < 0x20 || it.code == 0x7f || it == '\\' }
    return when {
      uri.isBlank() && !media.workspaceRelativePath.isNullOrBlank() -> {
        require(validConversationId) { "INVALID_CONVERSATION_ID" }
        val relative = requireNotNull(media.workspaceRelativePath)
        require(ai.xopc.mobile.ui.main.isValidResolvableFilePath(relative)) { "INVALID_MEDIA" }
        val space = JSONObject(gateway.request("/api/files/contexts/session/$conversationId")).getJSONObject("space").getString("id")
        val body = JSONObject().put("spaceId", space).put("path", relative).toString()
        val resource = JSONObject(gateway.request("/api/files/resolve", "POST", body)).getJSONObject("resource").getString("id").trim()
        require(validResourceSegment(resource)) { "INVALID_MEDIA" }
        "/api/files/${encode(resource)}/content"
      }
      uri.startsWith("xopc-file:") -> {
        val raw = uri.removePrefix("xopc-file:")
        require(!raw.contains('?') && !raw.contains('#')) { "INVALID_MEDIA" }
        val id = Uri.decode(raw).trim()
        require(validResourceSegment(id)) { "INVALID_MEDIA" }
        "/api/files/${encode(id)}/content"
      }
      uri.startsWith("xopc-file-version:") -> {
        val parts = uri.removePrefix("xopc-file-version:").split('/')
        require(parts.size == 2 && parts[1].matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_MEDIA" }
        val id = Uri.decode(parts[0]).trim()
        require(validResourceSegment(id)) { "INVALID_MEDIA" }
        "/api/files/${encode(id)}/versions/${parts[1]}/content"
      }
      uri.startsWith("xopc-space:") -> {
        val parts = uri.removePrefix("xopc-space:").split('/')
        require(parts.size == 2 && parts.all { it.matches(Regex("[0-9a-fA-F-]{36}")) }) { "INVALID_MEDIA" }
        "/api/spaces/items/${parts[0]}/versions/${parts[1]}/content"
      }
      uri.startsWith("xopc-attachment://notes/") -> {
        val match = Regex("^xopc-attachment://notes/([^/?#]+)/([^/?#]+)$", RegexOption.IGNORE_CASE)
          .matchEntire(uri) ?: throw IllegalArgumentException("INVALID_MEDIA")
        val noteId = Uri.decode(match.groupValues[1]).trim()
        val attachmentId = Uri.decode(match.groupValues[2]).trim()
        require(validResourceSegment(noteId) && !noteId.contains('/') &&
          validResourceSegment(attachmentId) && !attachmentId.contains('/')) { "INVALID_MEDIA" }
        "/api/notes/${encode(noteId)}/media/${encode(attachmentId)}"
      }
      uri.startsWith("media://") -> {
        require(validConversationId) { "INVALID_CONVERSATION_ID" }
        "/api/media/read?uri=${encode(uri)}&conversationId=${encode(conversationId)}"
      }
      else -> throw IllegalArgumentException("INVALID_MEDIA")
    }
  }

  private fun isUuidConversationId(conversationId: String): Boolean =
    conversationId.matches(Regex("[0-9a-fA-F-]{36}"))

  private fun encodedSessionKey(conversationId: String): String {
    require(
      conversationId.isNotEmpty() && conversationId.length <= 512 &&
        conversationId != "." && conversationId != ".." &&
        conversationId.none { it.code < 0x20 || it.code == 0x7f || it == '\\' || it == '/' }
    ) { "INVALID_CONVERSATION_ID" }
    return encode(conversationId)
  }

  fun rename(conversationId: String, name: String) {
    val encodedKey = encodedSessionKey(conversationId)
    val normalized = name.trim()
    require(normalized.isNotEmpty() && normalized.length <= 200) { "INVALID_NAME" }
    if (isUuidConversationId(conversationId)) require(draft(conversationId) == null) { "LOCAL_DRAFT" }
    val response = JSONObject(gateway.request("/api/sessions/$encodedKey/rename", "POST",
      JSONObject().put("name", normalized).toString()))
    require(response.optBoolean("renamed")) { "RENAME_FAILED" }
  }

  fun setPinned(conversationId: String, pinned: Boolean) {
    val encodedKey = encodedSessionKey(conversationId)
    if (isUuidConversationId(conversationId)) require(draft(conversationId) == null) { "LOCAL_DRAFT" }
    val action = if (pinned) "pin" else "unpin"
    val response = JSONObject(gateway.request("/api/sessions/$encodedKey/$action", "POST"))
    require(response.optBoolean(if (pinned) "pinned" else "unpinned")) { "PIN_FAILED" }
  }

  fun setArchived(conversationId: String, archived: Boolean) {
    val encodedKey = encodedSessionKey(conversationId)
    if (isUuidConversationId(conversationId)) require(draft(conversationId) == null) { "LOCAL_DRAFT" }
    val action = if (archived) "archive" else "unarchive"
    val response = JSONObject(gateway.request("/api/sessions/$encodedKey/$action", "POST"))
    require(response.optBoolean(if (archived) "archived" else "unarchived")) { "ARCHIVE_FAILED" }
  }

  internal fun archivedConversations(
    offset: Int = 0,
    limit: Int = 20,
    sidebarFilter: ai.xopc.mobile.ui.main.SidebarSessionFilter = ai.xopc.mobile.ui.main.SidebarSessionFilter.All,
  ): ConversationPage {
    val filterQuery = if (sidebarFilter != ai.xopc.mobile.ui.main.SidebarSessionFilter.All) "&sidebarFilter=${sidebarFilter.key}" else ""
    val path = "/api/sessions?status=archived&limit=$limit&offset=$offset&rootConversationsOnly=true$filterQuery"
    val page = parseList(gateway.request(path))
    return page.copy(items = page.items.filter { it.matchesSidebarFilter(sidebarFilter) })
  }

  internal fun projectConversations(
    projectId: String,
    sidebarFilter: ai.xopc.mobile.ui.main.SidebarSessionFilter = ai.xopc.mobile.ui.main.SidebarSessionFilter.All,
  ): List<ConversationSummary> {
    val filterQuery = if (sidebarFilter != ai.xopc.mobile.ui.main.SidebarSessionFilter.All) "&sidebarFilter=${sidebarFilter.key}" else ""
    val root = JSONObject(gateway.request("/api/projects/${encode(projectId)}/sessions?limit=100$filterQuery"))
    val items = root.optJSONArray("sessions") ?: return emptyList()
    return List(items.length()) { index -> parseSummaryObject(items.getJSONObject(index)) }
      .filter { it.matchesSidebarFilter(sidebarFilter) }
  }

  internal fun sidebarChatList(
    includeConversationId: String? = null,
    sidebarFilter: ai.xopc.mobile.ui.main.SidebarSessionFilter = ai.xopc.mobile.ui.main.SidebarSessionFilter.All,
  ): ai.xopc.mobile.ui.main.SidebarChatListPayload {
    val query = buildString {
      append("/api/sidebar/chat-list?projectLimit=12&projectOffset=0&sessionPreviewLimit=5&inboxLimit=20&inboxOffset=0&staleDays=60")
      if (!includeConversationId.isNullOrBlank()) {
        append("&includeConversationId=").append(encode(includeConversationId))
      }
      if (sidebarFilter != ai.xopc.mobile.ui.main.SidebarSessionFilter.All) {
        append("&sidebarFilter=").append(sidebarFilter.key)
      }
    }
    val root = JSONObject(gateway.request(query))
    val projectsArray = root.optJSONObject("projects")?.optJSONArray("items") ?: JSONArray()
    val projectGroups = (0 until projectsArray.length()).mapNotNull { idx ->
      val entry = projectsArray.optJSONObject(idx) ?: return@mapNotNull null
      val proj = entry.optJSONObject("project") ?: return@mapNotNull null
      val projId = proj.optString("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
      val projName = proj.optString("name").ifBlank { projId }
      val sessionsArr = entry.optJSONArray("sessions") ?: JSONArray()
      val sessions = (0 until sessionsArr.length()).mapNotNull { sIdx ->
        sessionsArr.optJSONObject(sIdx)?.let { runCatching { parseSummaryObject(it) }.getOrNull() }
      }
      val total = entry.optInt("sessionTotal", sessions.size).coerceAtLeast(sessions.size)
      val hasMore = entry.optBoolean("sessionHasMore", false)
      val pinnedAt = if (proj.has("pinnedAt") && !proj.isNull("pinnedAt")) proj.optLong("pinnedAt") else null
      ai.xopc.mobile.ui.main.SidebarProjectGroup(
        project = ai.xopc.mobile.ui.main.SidebarProjectInfo(
          id = projId,
          name = projName,
          status = proj.optString("status").ifBlank { "active" },
          updatedAt = proj.optLong("updatedAt", 0L),
          pinnedAt = pinnedAt,
        ),
        sessions = sessions,
        sessionTotal = total,
        sessionHasMore = hasMore,
      )
    }
    val inboxArr = root.optJSONObject("inbox")?.optJSONArray("items") ?: JSONArray()
    val inbox = (0 until inboxArr.length()).mapNotNull { idx ->
      inboxArr.optJSONObject(idx)?.let { runCatching { parseSummaryObject(it) }.getOrNull() }
    }
    val pinnedArr = root.optJSONArray("pinned") ?: JSONArray()
    val pinned = (0 until pinnedArr.length()).mapNotNull { idx ->
      pinnedArr.optJSONObject(idx)?.let { runCatching { parseSummaryObject(it) }.getOrNull() }
    }
    val layoutsObj = root.optJSONObject("layouts")
    val layouts = mutableMapOf<String, List<String>>()
    if (layoutsObj != null) {
      for (key in layoutsObj.keys()) {
        val arr = layoutsObj.optJSONObject(key)?.optJSONArray("itemIds") ?: continue
        layouts[key] = (0 until arr.length()).mapNotNull { i -> arr.optString(i).takeIf(String::isNotBlank) }
      }
    }
    return ai.xopc.mobile.ui.main.SidebarChatListPayload(projectGroups, inbox, pinned, layouts)
  }

  fun delete(conversationId: String) {
    val encodedKey = encodedSessionKey(conversationId)
    if (isUuidConversationId(conversationId)) {
      require(draft(conversationId) == null) { "LOCAL_DRAFT" }
      require(pendingInput(conversationId) == null) { "INPUT_PENDING" }
    }
    val response = JSONObject(gateway.request("/api/sessions/$encodedKey", "DELETE"))
    require(response.optBoolean("deleted")) { "DELETE_FAILED" }
    gateway.currentProfile()?.gatewayId?.let {
      invalidateAppendConfig(it, conversationId)
      historyCache?.removeConversation(it, conversationId)
    }
  }

  fun handoffToAgent(
    conversationId: String,
    targetAgentId: String,
    confirmRestrictedContext: Boolean = true,
  ): SessionHandoffResult {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    require(targetAgentId.isNotBlank()) { "INVALID_AGENT_ID" }
    require(draft(conversationId) == null) { "LOCAL_DRAFT" }
    val body = JSONObject()
      .put("targetAgentId", targetAgentId.trim())
      .put("confirmRestrictedContext", confirmRestrictedContext)
    val response = JSONObject(gateway.request("/api/sessions/$conversationId/handoff", "POST", body.toString()))
    require(response.optBoolean("ok")) { response.optString("error").ifBlank { "HANDOFF_FAILED" } }
    val targetConversationId = response.getString("conversationId")
    require(targetConversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_HANDOFF_RESPONSE" }
    return SessionHandoffResult(
      conversationId = targetConversationId,
      sourceConversationId = response.optString("sourceConversationId").ifBlank { conversationId },
      sourceAgentId = response.optString("sourceAgentId"),
      targetAgentId = response.optString("targetAgentId").ifBlank { targetAgentId.trim() },
      selectedCount = response.optInt("selectedCount", 0),
      omittedCount = response.optInt("omittedCount", 0),
    )
  }

  fun listSecretRequests(conversationId: String): List<SecretRequestView> =
    listSecretRequestsWith(conversationId, isDraft = { draft(it) != null }) { path ->
      gateway.request(path)
    }

  fun respondToSecretRequest(requestId: String, submission: SecretSubmission): SecretRequestView =
    respondToSecretRequestWith(requestId, submission) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun listBrowserInteractions(conversationId: String): ConversationBrowserInteractionsPayload =
    listBrowserInteractionsWith(conversationId, isDraft = { draft(it) != null }) { path ->
      gateway.request(path)
    }

  fun peekBrowserInputForm(formId: String): BrowserInputFormStartData =
    peekBrowserInputFormWith(formId) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun startBrowserInputForm(formId: String): BrowserInputFormStartData =
    startBrowserInputFormWith(formId) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun stageBrowserInputFormPage(
    formId: String,
    pageId: String,
    values: Map<String, String>,
    saveToVault: Boolean,
  ): BrowserInputStageResponse =
    stageBrowserInputFormPageWith(formId, pageId, values, saveToVault) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun submitBrowserInputForm(
    formId: String,
    payload: BrowserInputSubmitPayload,
    idempotencyKey: String = java.util.UUID.randomUUID().toString(),
  ): BrowserInputSubmitResponse =
    submitBrowserInputFormWith(formId, payload, idempotencyKey) { path, method, body, headers ->
      gateway.request(path, method, body, headers)
    }

  fun openBrowserTakeover(
    assistanceId: String,
    conversationId: String,
    clientId: String? = null,
    autoAcquireControl: Boolean = false,
  ): BrowserTakeoverView =
    openBrowserTakeoverWith(assistanceId, conversationId, clientId, autoAcquireControl) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun dismissBrowserTakeover(
    assistanceId: String,
    conversationId: String,
    clientId: String? = null,
  ): BrowserTakeoverView? =
    dismissBrowserTakeoverWith(assistanceId, conversationId, clientId) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun completeBrowserTakeover(
    assistanceId: String,
    conversationId: String,
    clientId: String? = null,
  ): BrowserTakeoverView =
    completeBrowserTakeoverWith(assistanceId, conversationId, clientId) { path, method, body ->
      gateway.request(path, method, body)
    }

  fun context(conversationId: String): ConversationContext {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    draft(conversationId)?.let { local ->
      val project = local.projectId?.let { id ->
        val response = JSONObject(gateway.request("/api/projects/${encode(id)}"))
        val item = response.getJSONObject("project")
        require(item.getString("id") == id) { "INVALID_PROJECT" }
        ContextWorkItem(id, item.getString("name")) to item.optString("workspaceRoot")
      }
      val environment = local.executionMode?.let { mode ->
        ContextEnvironment(mode, project?.second.orEmpty(), !project?.second.isNullOrBlank(), null)
      }
      return ConversationContext(conversationId, project?.first, null, environment,
        emptyList(), false, emptyList(), true)
    }
    val summary = gateway.request("/api/sessions/$conversationId/context-summary")
    val config = gateway.request("/api/sessions/$conversationId/agent-config")
    rememberAppendConfig(
      gateway.currentProfile()?.gatewayId,
      conversationId,
      runCatching { parseConfigTranscriptId(config) }.getOrNull(),
      runCatching { parseConfigVersion(config) }.getOrNull(),
    )
    return parseContext(conversationId, summary, config)
  }

  fun contextEnvironmentOptions(projectId: String): ContextEnvironmentOptions {
    require(projectId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PROJECT_ID" }
    val root = JSONObject(gateway.request("/api/projects/${encode(projectId)}/environment-options"))
    require(root.optBoolean("ok")) { "INVALID_ENVIRONMENT_OPTIONS" }
    val options = root.getJSONObject("options")
    return ContextEnvironmentOptions(options.optBoolean("localAvailable"),
      options.optString("worktreeUnavailableReason").takeIf(String::isNotBlank))
  }

  fun contextDirectories(path: String): ContextDirectoryPage {
    require(path.length <= 4096) { "INVALID_DIRECTORY" }
    val root = JSONObject(gateway.request("/api/host/fs/list" +
      if (path.isBlank()) "" else "?path=${encode(path)}"))
    require(root.optBoolean("ok")) { "INVALID_DIRECTORIES" }
    val payload = root.getJSONObject("payload")
    val rows = payload.getJSONArray("entries")
    require(rows.length() <= 2000) { "INVALID_DIRECTORIES" }
    return ContextDirectoryPage(payload.optString("currentPath"),
      payload.optString("parentPath").takeIf(String::isNotBlank),
      (0 until rows.length()).map { index ->
        val item = rows.getJSONObject(index)
        ContextDirectory(item.getString("name"), item.getString("absolutePath"), item.optBoolean("isDirectory"))
      })
  }

  fun setContextDirectory(conversationId: String, path: String) {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}")) && path.isNotBlank() && path.length <= 4096) {
      "INVALID_DIRECTORY"
    }
    require(draft(conversationId) == null) { "LOCAL_DRAFT" }
    val response = JSONObject(gateway.request("/api/sessions/$conversationId/agent-config", "PATCH",
      JSONObject().put("workingDirectory", path).toString()))
    require(response.optBoolean("ok")) { "DIRECTORY_UPDATE_FAILED" }
    invalidateAppendConfig(gateway.currentProfile()?.gatewayId, conversationId)
  }

  fun taskWelcome(task: ContextWorkItem): TaskWelcomeInfo =
    parseTaskWelcome(task.id, gateway.request("/api/tasks/${encode(task.id)}"))

  fun ensureTaskConversation(taskId: String): String {
    require(taskId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_TASK_ID" }
    val root = JSONObject(gateway.request("/api/tasks/$taskId/conversation", "POST"))
    require(root.optBoolean("ok")) { "INVALID_TASK_CONVERSATION" }
    val id = root.getString("conversationId")
    require(runCatching { UUID.fromString(id) }.isSuccess) { "INVALID_TASK_CONVERSATION" }
    return id
  }

  fun projectWelcome(project: ContextWorkItem): ProjectWelcomeInfo {
    val path = "/api/projects/${encode(project.id)}"
    return parseProjectWelcome(project.id, gateway.request(path), gateway.request("$path/operating-view"))
  }

  fun activeRun(conversationId: String): String? {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    if (draft(conversationId) != null) return null
    return parseActiveRun(conversationId, gateway.request("/api/sessions/$conversationId/input-state"))
  }

  fun modelSelection(conversationId: String, agentId: String? = null): ModelSelection {
    val local = draft(conversationId)
    val effectiveAgent = local?.agentId ?: agentId
    val query = effectiveAgent?.takeIf(String::isNotBlank)?.let { "?agentId=${encode(it)}" } ?: ""
    val models = parseModels(gateway.request("/api/models$query"))
    val gatewayId = gateway.currentProfile()?.gatewayId
    if (gatewayId != null) {
      modelCache.saveCatalog(gatewayId, effectiveAgent, models)
    }
    if (local != null) {
      val remembered = if (gatewayId != null) newSessionPrefs.modelPreference(gatewayId, local.agentId) else null
      val resolvedModelId = local.model.trim().ifBlank { remembered?.modelRef ?: models.selectedId }
      val matchedModel = models.models.firstOrNull { it.id == resolvedModelId }
      val resolvedThinking = if (matchedModel != null) {
        NewSessionPreferences.chooseModelThinking(
          options = matchedModel.thinkingOptions,
          initialValue = matchedModel.initialThinkingLevel,
          current = local.thinkingLevel.takeIf { local.model.isNotBlank() },
          remembered = remembered?.thinkingLevelFor(resolvedModelId),
        )
      } else {
        local.thinkingLevel.takeIf { local.model.isNotBlank() && it.isNotBlank() }
          ?: remembered?.thinkingLevelFor(resolvedModelId)
          ?: "off"
      }
      if (gatewayId != null && (local.model != resolvedModelId || local.thinkingLevel != resolvedThinking) && resolvedModelId.isNotBlank()) {
        pendingStore?.write(
          draftKey(gatewayId, conversationId),
          draftJson(local.copy(model = resolvedModelId, thinkingLevel = resolvedThinking)).toString(),
        )
      }
      return models.copy(
        selectedId = resolvedModelId,
        thinkingLevel = resolvedThinking,
        serviceTier = local.serviceTier?.ifBlank { "default" } ?: "default",
      )
    }
    val resolved = runCatching {
      val raw = gateway.request("/api/sessions/$conversationId/agent-config")
      rememberAppendConfig(
        gatewayId,
        conversationId,
        runCatching { parseConfigTranscriptId(raw) }.getOrNull(),
        runCatching { parseConfigVersion(raw) }.getOrNull(),
      )
      applyAgentConfig(models, raw)
    }.getOrElse { models }
    if (gatewayId != null && resolved.selectedId.isNotBlank()) {
      modelCache.saveConversation(gatewayId, conversationId, resolved.selectedId, resolved.thinkingLevel, resolved.serviceTier)
    }
    return resolved
  }

  fun agentAvatar(agent: ConversationAgent): ByteArray? {
    if (agent.avatar.startsWith("xopc:loopi:")) return null
    val bytes = if (agent.avatar.startsWith("https://")) {
      val connection = java.net.URI(agent.avatar).toURL().openConnection() as java.net.HttpURLConnection
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 8_000
      connection.readTimeout = 12_000
      try {
        if (connection.responseCode != 200) return null
        connection.inputStream.use { input ->
          val output = java.io.ByteArrayOutputStream()
          val chunk = ByteArray(8192)
          while (true) {
            val count = input.read(chunk)
            if (count < 0) break
            require(output.size() + count <= 512 * 1024) { "AVATAR_TOO_LARGE" }
            output.write(chunk, 0, count)
          }
          output.toByteArray()
        }
      } finally { connection.disconnect() }
    } else {
      val id = java.net.URLEncoder.encode(agent.id, "UTF-8")
      gateway.requestBytes("/api/agents/$id/avatar?resolve=1")
    }
    require(bytes.size in 1..512 * 1024) { "INVALID_AVATAR" }
    return bytes
  }

  fun agents(): AgentCatalog = parseAgents(gateway.request("/api/agents"))

  @Synchronized
  fun setModel(
    conversationId: String,
    model: ConversationModel,
    configVersion: Long?,
    currentThinkingLevel: String? = null,
    agentId: String? = null,
  ): ModelSelection {
    require(model.id.isNotBlank()) { "INVALID_MODEL" }
    val profile = gateway.currentProfile() ?: throw IllegalStateException("NOT_PAIRED")
    require(pendingInput(conversationId) == null) { "INPUT_PENDING" }
    val local = draft(conversationId)
    val effectiveAgentId = local?.agentId ?: agentId?.takeIf(String::isNotBlank) ?: "main"
    val rememberedThinking = newSessionPrefs.modelPreference(profile.gatewayId, effectiveAgentId)?.thinkingLevelFor(model.id)
    val chosenThinking = NewSessionPreferences.chooseModelThinking(
      options = model.thinkingOptions,
      initialValue = model.initialThinkingLevel,
      current = currentThinkingLevel ?: local?.thinkingLevel,
      remembered = rememberedThinking,
    )
    if (local != null) {
      val updated = local.copy(model = model.id, thinkingLevel = chosenThinking)
      pendingStore?.write(draftKey(profile.gatewayId, conversationId), draftJson(updated).toString())
      newSessionPrefs.rememberAgentModel(profile.gatewayId, local.agentId, model.id, chosenThinking)
      return ModelSelection(emptyList(), model.id, null, chosenThinking)
    }
    val body = JSONObject().put("model", model.id).put("thinkingLevel", chosenThinking)
    if (configVersion != null) body.put("configVersion", configVersion)
    val response = JSONObject(gateway.request("/api/sessions/$conversationId/agent-config", "PATCH", body.toString()))
    require(response.optBoolean("ok")) { "MODEL_UPDATE_FAILED" }
    val payload = response.getJSONObject("payload")
    val selectedModel = payload.getString("model")
    val selectedThinking = payload.optString("thinkingLevel", chosenThinking)
    val selectedTier = payload.optString("serviceTier").ifBlank { "default" }
    val nextVersion = payload.getLong("configVersion")
    val payloadTranscript = payload.optString("transcriptId").takeIf(String::isNotBlank)
    if (payloadTranscript != null) rememberAppendConfig(profile.gatewayId, conversationId, payloadTranscript, nextVersion)
    else invalidateAppendConfig(profile.gatewayId, conversationId)
    modelCache.saveConversation(profile.gatewayId, conversationId, selectedModel, selectedThinking, selectedTier)
    newSessionPrefs.rememberAgentModel(profile.gatewayId, effectiveAgentId, selectedModel, selectedThinking)
    return ModelSelection(emptyList(), selectedModel, nextVersion,
      selectedThinking, selectedTier)
  }

  @Synchronized
  fun setThinking(
    conversationId: String,
    level: String,
    configVersion: Long?,
    agentId: String? = null,
  ): ModelSelection {
    require(level in setOf("off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")) {
      "INVALID_THINKING_LEVEL"
    }
    require(pendingInput(conversationId) == null) { "INPUT_PENDING" }
    val local = draft(conversationId)
    if (local != null) {
      val profile = gateway.currentProfile() ?: throw IllegalStateException("NOT_PAIRED")
      pendingStore?.write(draftKey(profile.gatewayId, conversationId),
        draftJson(local.copy(thinkingLevel = level)).toString())
      if (local.model.isNotBlank()) {
        newSessionPrefs.rememberAgentModel(profile.gatewayId, local.agentId, local.model, level)
      }
      return ModelSelection(emptyList(), local.model, null, level)
    }
    val body = JSONObject().put("thinkingLevel", level)
    if (configVersion != null) body.put("configVersion", configVersion)
    val response = JSONObject(gateway.request("/api/sessions/$conversationId/agent-config", "PATCH", body.toString()))
    require(response.optBoolean("ok")) { "THINKING_UPDATE_FAILED" }
    val payload = response.getJSONObject("payload")
    val selectedModel = payload.getString("model")
    val selectedThinking = payload.getString("thinkingLevel")
    val selectedTier = payload.optString("serviceTier").ifBlank { "default" }
    val nextVersion = payload.getLong("configVersion")
    val payloadTranscript = payload.optString("transcriptId").takeIf(String::isNotBlank)
    gateway.currentProfile()?.gatewayId?.let { gw ->
      if (payloadTranscript != null) rememberAppendConfig(gw, conversationId, payloadTranscript, nextVersion)
      else invalidateAppendConfig(gw, conversationId)
      modelCache.saveConversation(gw, conversationId, selectedModel, selectedThinking, selectedTier)
      val effectiveAgentId = agentId?.takeIf(String::isNotBlank) ?: "main"
      newSessionPrefs.rememberAgentModel(gw, effectiveAgentId, selectedModel, selectedThinking)
    }
    return ModelSelection(emptyList(), selectedModel, nextVersion,
      selectedThinking, selectedTier)
  }

  @Synchronized
  fun setServiceTier(conversationId: String, serviceTier: String): ModelSelection {
    val normalized = serviceTier.trim().ifBlank { "default" }
    require(normalized.length <= 64) { "INVALID_SERVICE_TIER" }
    require(pendingInput(conversationId) == null) { "INPUT_PENDING" }
    val local = draft(conversationId)
    if (local != null) {
      val profile = gateway.currentProfile() ?: throw IllegalStateException("NOT_PAIRED")
      val updated = local.copy(serviceTier = normalized)
      pendingStore?.write(draftKey(profile.gatewayId, conversationId), draftJson(updated).toString())
      return ModelSelection(emptyList(), local.model, null, local.thinkingLevel, normalized)
    }
    val body = JSONObject().put("serviceTier", normalized)
    val response = JSONObject(gateway.request("/api/sessions/$conversationId/agent-config", "PATCH", body.toString()))
    require(response.optBoolean("ok")) { "SERVICE_TIER_UPDATE_FAILED" }
    val payload = response.getJSONObject("payload")
    val selectedModel = payload.getString("model")
    val selectedThinking = payload.optString("thinkingLevel", "off")
    val selectedTier = payload.optString("serviceTier").ifBlank { normalized }
    val nextVersion = payload.getLong("configVersion")
    val payloadTranscript = payload.optString("transcriptId").takeIf(String::isNotBlank)
    gateway.currentProfile()?.gatewayId?.let { gw ->
      if (payloadTranscript != null) rememberAppendConfig(gw, conversationId, payloadTranscript, nextVersion)
      else invalidateAppendConfig(gw, conversationId)
      modelCache.saveConversation(gw, conversationId, selectedModel, selectedThinking, selectedTier)
    }
    return ModelSelection(emptyList(), selectedModel, nextVersion,
      selectedThinking, selectedTier)
  }

  private fun parseApprovalGrants(array: JSONArray?): List<SessionApprovalGrant> {
    if (array == null) return emptyList()
    return buildList {
      for (i in 0 until array.length()) {
        val item = array.optJSONObject(i) ?: continue
        val id = item.optString("id").trim()
        val label = item.optString("label").trim()
        if (id.isNotEmpty() && label.isNotEmpty()) {
          add(
            SessionApprovalGrant(
              id = id,
              signature = item.optString("signature"),
              label = label,
              grantedAt = if (item.has("grantedAt") && !item.isNull("grantedAt")) item.optLong("grantedAt") else null,
              toolName = item.optString("toolName").takeIf(String::isNotBlank),
            ),
          )
        }
      }
    }
  }

  private fun parseInteractionPolicyPayload(payload: JSONObject): SessionInteractionPolicy {
    val tier = payload.optString("approvalTier").ifBlank { "auto" }
    val mode = payload.optJSONObject("policy")?.optString("mode")?.ifBlank { "default" } ?: "default"
    val grants = parseApprovalGrants(payload.optJSONArray("grants"))
    return SessionInteractionPolicy(approvalTier = tier, mode = mode, grants = grants)
  }

  fun interactionPolicy(conversationId: String): SessionInteractionPolicy {
    val response = JSONObject(gateway.request("/api/sessions/${encode(conversationId)}/interaction-policy"))
    require(response.optBoolean("ok")) { "INTERACTION_POLICY_LOAD_FAILED" }
    val payload = response.getJSONObject("payload")
    return parseInteractionPolicyPayload(payload)
  }

  fun updateInteractionPolicy(
    conversationId: String,
    approvalTier: String? = null,
    mode: String? = null,
  ): SessionInteractionPolicy {
    val body = JSONObject()
    if (approvalTier != null) body.put("approvalTier", approvalTier)
    if (mode != null) body.put("mode", mode)
    val response = JSONObject(
      gateway.request("/api/sessions/${encode(conversationId)}/interaction-policy", "PATCH", body.toString()),
    )
    require(response.optBoolean("ok")) { "INTERACTION_POLICY_UPDATE_FAILED" }
    val payload = response.getJSONObject("payload")
    return parseInteractionPolicyPayload(payload)
  }

  fun revokeApprovalGrant(conversationId: String, grantId: String): List<SessionApprovalGrant> {
    if (draft(conversationId) != null) return emptyList()
    val response = JSONObject(
      gateway.request("/api/sessions/${encode(conversationId)}/approvals/${encode(grantId)}", "DELETE"),
    )
    require(response.optBoolean("ok")) { "APPROVAL_REVOKE_FAILED" }
    val payload = response.optJSONObject("payload") ?: JSONObject()
    return parseApprovalGrants(payload.optJSONArray("grants"))
  }

  fun nextTurnSuggestion(conversationId: String, locale: String): Pair<String, NextTurnSuggestion?> {
    val response = JSONObject(gateway.request("/api/sessions/${encode(conversationId)}/next-turn-suggestion?locale=${encode(locale)}"))
    val status = response.getString("status")
    val item = response.optJSONObject("suggestion")
    return status to item?.let {
      NextTurnSuggestion(it.getString("id"), it.getString("conversationId"), it.getString("transcriptId"),
        it.getString("agentId"), it.getString("locale"), it.getString("prompt"), it.getLong("expiresAt"))
    }
  }

  fun abortRun(runId: String): Boolean {
    require(runId.isNotBlank()) { "INVALID_RUN_ID" }
    val response = JSONObject(gateway.request("/api/agent/abort", "POST", JSONObject().put("runId", runId).toString()))
    require(response.optBoolean("ok") && response.has("payload")) { "RUN_ABORT_FAILED" }
    return response.optJSONObject("payload")?.optBoolean("idle", true) ?: true
  }

  /** Clears a single-slot pending-input record once handed off to durable outbox or confirmed. */
  fun clearPendingInput(profile: GatewayProfile, conversationId: String, clientMessageId: String? = null) {
    val key = "pending-input.${profile.gatewayId}.$conversationId"
    val saved = pendingStore?.read(key) ?: return
    if (clientMessageId == null || runCatching { parsePendingInput(saved).clientMessageId == clientMessageId }.getOrDefault(false)) {
      pendingStore.remove(key)
    }
  }

  /** Silently promotes an unconfirmed crash-recovered pending-input into background outbox reconciliation. */
  fun migratePendingInputToOutbox(profile: GatewayProfile, conversationId: String): QueuedChatInput? {
    val queue = outbox ?: return null
    val key = "pending-input.${profile.gatewayId}.$conversationId"
    val raw = pendingStore?.read(key) ?: return null
    val json = runCatching { JSONObject(raw) }.getOrNull() ?: return null
    val pending = runCatching { parsePendingInput(raw) }.getOrNull() ?: return null
    val startsConversation = json.optString("kind") == "start"
    val transcriptId = if (startsConversation) "" else json.optString("expectedTranscriptId").trim()
    if (!startsConversation && transcriptId.isEmpty()) return null
    val entry = QueuedChatInput(
      conversationId = conversationId,
      transcriptId = transcriptId,
      input = pending,
      failed = false,
      attempted = true,
      startsConversation = startsConversation,
    )
    queue.enqueue(profile, entry)
    pendingStore.remove(key)
    return entry
  }

  fun sendQueued(profile: GatewayProfile, entry: QueuedChatInput, claim: TurnClaim): String {
    val id = entry.conversationId
    val input = entry.input
    return gateway.withActiveGateway(profile.gatewayId) {
      check(gateway.currentProfile()?.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
      if (pendingInput(id) == null && entry.attempted) {
        try {
          val raw = gateway.request("/api/sessions/$id/input-receipts/" + input.clientMessageId)
          val receipt = JSONObject(raw).getJSONObject("payload").getJSONObject("receipt")
          require(receipt.getString("conversationId") == id && receipt.getString("clientMessageId") == input.clientMessageId &&
            (entry.startsConversation || receipt.getString("transcriptId") == entry.transcriptId)) { "INVALID_INPUT_RESPONSE" }
          val transcript = receipt.getString("transcriptId")
          require(transcript.isNotBlank())
          if (entry.startsConversation) removeDraft(id, profile.gatewayId)
          return@withActiveGateway transcript
        } catch (error: GatewayHttpException) {
          if (error.status != 404) throw error
        }
      }
      if (entry.startsConversation && draft(id)?.model?.isBlank() == true) prepareDraftModel(id)
      send(id, input.content, claim, input.contextRefs, input.attachments, input.clientMessageId,
        entry.transcriptId, input.taskId, input.replyTo)
    }
  }

  fun send(conversationId: String, content: String, claim: TurnClaim,
    refs: List<ConversationContextRef> = emptyList(),
    attachments: List<ChatAttachment> = emptyList(), clientMessageId: String = UUID.randomUUID().toString(),
    queuedTranscript: String? = null, taskId: String? = null, replyTo: MessageReplyTo? = null): String {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    require(content.isNotBlank() || refs.isNotEmpty() || attachments.isNotEmpty()) { "EMPTY_INPUT" }
    require(taskId == null || taskId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_TASK_INPUT" }
    val contextRefs = contextRefsJson(refs, includeTitle = false)
    val localAttachments = attachmentsJson(attachments)
    val wireReplyTo = replyToWireJson(replyTo)
    val localReplyTo = replyTo?.let(::replyToSnapshotJson)
    val profile = gateway.currentProfile() ?: throw IllegalStateException("NOT_PAIRED")
    val key = "pending-input.${profile.gatewayId}.$conversationId"
    var saved = pendingStore?.read(key)?.let(::JSONObject)
    if (saved != null && saved.optString("clientMessageId") != clientMessageId &&
      outbox?.list(profile)?.any { it.input.clientMessageId == saved.optString("clientMessageId") } == true) {
      pendingStore?.remove(key)
      saved = null
    }
    require(saved == null || saved.getJSONObject("input").getString("content") == content) { "INPUT_PENDING" }
    if (saved != null) {
      val savedPending = parsePendingInput(saved.toString())
      require(savedPending.taskId == taskId) { "TASK_INPUT_PENDING" }
      require(savedPending.contextRefs == refs.map { it.copy(title = "") }) {
        "INPUT_PENDING"
      }
      require(savedPending.attachments == attachments) { "INPUT_PENDING" }
      require(replyToWireJson(savedPending.replyTo)?.toString() == wireReplyTo?.toString()) { "INPUT_PENDING" }
    }
    if (queuedTranscript != null) {
      require(saved == null || (saved.optString("clientMessageId") == clientMessageId &&
        saved.optString("expectedTranscriptId") == queuedTranscript &&
        (saved.optString("kind") == "start") == queuedTranscript.isEmpty())) { "INPUT_PENDING" }
      require((draft(conversationId) != null) == queuedTranscript.isEmpty()) { "SESSION_CHANGED" }
    }
    fun buildAppendCommand(allowCached: Boolean): Pair<JSONObject, Boolean> {
      val cached = if (allowCached) appendConfigCache[appendConfigCacheKey(profile.gatewayId, conversationId)] else null
      val usableCached = cached?.takeIf { queuedTranscript == null || it.transcriptId == queuedTranscript }
      val transcriptId: String
      val configVersion: Long
      val usedCached: Boolean
      if (usableCached != null) {
        transcriptId = usableCached.transcriptId
        configVersion = usableCached.configVersion
        usedCached = true
      } else {
        val configRaw = gateway.request("/api/sessions/$conversationId/agent-config")
        configVersion = parseConfigVersion(configRaw)
        transcriptId = parseConfigTranscriptId(configRaw)
          ?: history(conversationId).transcriptId
          ?: throw IllegalStateException("SESSION_IDENTITY_UNAVAILABLE")
        rememberAppendConfig(profile.gatewayId, conversationId, transcriptId, configVersion)
        require(queuedTranscript == null || transcriptId == queuedTranscript) { "SESSION_CHANGED" }
        usedCached = false
      }
      val built = JSONObject().put("kind", if (taskId == null) "append" else "task").putOpt("taskId", taskId)
        .put("clientMessageId", clientMessageId).put("localAttachments", localAttachments)
        .apply { if (localReplyTo != null) put("localReplyTo", localReplyTo) }
        .put("expectedTranscriptId", transcriptId).put("configVersion", configVersion)
        .put("delivery", "steer").put("interrupt", false).put("input", JSONObject().put("content", content)
          .apply {
            if (refs.isNotEmpty()) put("contextRefs", contextRefs)
            if (wireReplyTo != null) put("replyTo", wireReplyTo)
          })
      if (claim.supportsClarificationV2) {
        built.getJSONObject("input").put("interactionCapabilities", JSONObject().put("clarificationVersions", JSONArray(listOf(1, 2))))
      }
      return built to usedCached
    }
    var usedCachedConfig = false
    var command = saved ?: (draft(conversationId)?.let { existing ->
      require(taskId == null) { "SESSION_CHANGED" }
      val local = if (existing.projectId != null && existing.executionMode == null) {
        existing.copy(executionMode = defaultProjectExecutionMode(existing.projectId)).also {
          pendingStore?.write(draftKey(profile.gatewayId, conversationId), draftJson(it).toString())
        }
      } else existing
      require(local.model.isNotBlank()) { "MODEL_UNAVAILABLE" }
      JSONObject().put("kind", "start").put("clientMessageId", clientMessageId)
        .put("localAttachments", localAttachments)
        .apply { if (localReplyTo != null) put("localReplyTo", localReplyTo) }
        .put("creation", creationJson(local))
        .put("input", JSONObject().put("content", content)
          .apply {
            if (refs.isNotEmpty()) put("contextRefs", contextRefs)
            if (wireReplyTo != null) put("replyTo", wireReplyTo)
          })
    } ?: run {
      val (built, cachedHit) = buildAppendCommand(allowCached = true)
      usedCachedConfig = cachedHit
      built
    }).also {
      if (claim.supportsClarificationV2) it.getJSONObject("input").put("interactionCapabilities", JSONObject().put("clarificationVersions", JSONArray(listOf(1, 2))))
      pendingStore?.write(key, it.toString())
    }
    val messageId = command.getString("clientMessageId")
    val path = "/api/sessions/$conversationId"
    val postPath = if (taskId == null) "$path/inputs" else "/api/tasks/$taskId/inputs"
    val headers = if (taskId == null) emptyMap() else mapOf("X-Xopc-Expected-Session-Key" to conversationId)
    var result: String? = null
    if (saved != null) {
      try {
        result = gateway.request("$path/input-receipts/$messageId")
      } catch (error: GatewayHttpException) {
        if (error.status == 410) pendingStore?.remove(key)
        if (error.status != 404) throw error
      }
    }
    var attempt = 0
    while (attempt <= 1) {
      if (result != null) break
      val wire = JSONObject(command.toString()).apply {
        remove("localAttachments")
        remove("localReplyTo")
        if (taskId != null) {
          remove("taskId")
          put("kind", "append")
          put("interrupt", false)
        }
        put("origin", claim.json())
        if (attachments.isNotEmpty()) getJSONObject("input").put("attachments",
          attachmentPayloads(profile.gatewayId, conversationId, attachments))
      }
      try {
        result = gateway.request(postPath, "POST", wire.toString(), headers)
        break
      } catch (error: GatewayHttpException) {
        if (error.status == 409 && usedCachedConfig) {
          invalidateAppendConfig(profile.gatewayId, conversationId)
          val (refreshed, _) = buildAppendCommand(allowCached = false)
          command = refreshed
          pendingStore?.write(key, command.toString())
          usedCachedConfig = false
          continue
        }
        if (error.status in setOf(400, 409, 410)) {
          invalidateAppendConfig(profile.gatewayId, conversationId)
          pendingStore?.remove(key)
        }
        if (error.status !in setOf(408) && error.status < 500) throw error
        try {
          result = gateway.request("$path/input-receipts/$messageId")
          break
        } catch (receiptError: GatewayHttpException) {
          if (receiptError.status != 404 || attempt == 1) throw error
        }
      } catch (error: Exception) {
        try {
          result = gateway.request("$path/input-receipts/$messageId")
          break
        } catch (receiptError: GatewayHttpException) {
          if (receiptError.status != 404 || attempt == 1) throw error
        }
      }
      attempt++
    }
    val payload = JSONObject(result ?: throw IllegalStateException("INPUT_NOT_CONFIRMED")).getJSONObject("payload")
    val receipt = payload.getJSONObject("receipt")
    require(receipt.getString("conversationId") == conversationId && receipt.getString("clientMessageId") == messageId &&
      receipt.getString("transcriptId") == payload.getJSONObject("session").getString("transcriptId") &&
      (queuedTranscript.isNullOrEmpty() || receipt.getString("transcriptId") == queuedTranscript)) { "INVALID_INPUT_RESPONSE" }
    rememberAppendConfig(
      profile.gatewayId,
      conversationId,
      receipt.getString("transcriptId"),
      payload.optJSONObject("agentConfig")?.optLong("configVersion", -1L)?.takeIf { it >= 0L },
    )
    if (queuedTranscript == null && composerDraft(conversationId) == content) saveComposerDraft(conversationId, "")
    if (queuedTranscript == null && composerRefs(conversationId).map { it.copy(title = "") } == parsePendingInput(command.toString()).contextRefs)
      saveComposerRefs(conversationId, emptyList())
    if (queuedTranscript == null && wireReplyTo != null &&
      replyToWireJson(composerReplyTo(conversationId))?.toString() == wireReplyTo.toString()) {
      saveComposerReplyTo(conversationId, null)
    }
    attachments.forEach { attachmentStore?.remove(profile.gatewayId, conversationId, it.id) }
    pendingStore?.remove(key)
    if (command.getString("kind") == "start") removeDraft(conversationId, profile.gatewayId)
    return if (queuedTranscript != null) receipt.getString("transcriptId")
      else payload.getJSONObject("inputState").optString("activeRunId")
  }

  /** Task input uses the active Task conversation and replays one durable client message ID on retry. */
  fun sendTask(taskId: String, conversationId: String, content: String, claim: TurnClaim,
    refs: List<ConversationContextRef> = emptyList(),
    attachments: List<ChatAttachment> = emptyList(), clientMessageId: String = UUID.randomUUID().toString(),
    replyTo: MessageReplyTo? = null): String {
    return send(conversationId, content, claim, refs, attachments, clientMessageId, taskId = taskId, replyTo = replyTo)
  }

  private fun attachmentPayloads(gatewayId: String, conversationId: String,
    attachments: List<ChatAttachment>): JSONArray =
    (attachmentStore ?: throw IllegalStateException("NO_ATTACHMENT_STORE"))
      .wirePayloads(gatewayId, conversationId, attachments)

  companion object {
    const val QUICK_ATTACHMENT_SCOPE = "00000000-0000-0000-0000-000000000000"
    fun parseAgents(raw: String): AgentCatalog {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_AGENTS" }
      val payload = root.getJSONObject("payload")
      val items = payload.getJSONArray("agents")
      require(items.length() <= 200) { "INVALID_AGENTS" }
      val agents = (0 until items.length()).map { index ->
        val item = items.getJSONObject(index)
        val id = item.getString("id")
        require(id.matches(Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,63}"))) { "INVALID_AGENTS" }
        val overrideObj = item.optJSONObject("override")
        val externalKind = overrideObj?.optJSONObject("execution")?.optString("kind")?.takeIf(String::isNotBlank)
          ?: item.optJSONObject("execution")?.optString("kind")?.takeIf(String::isNotBlank)
        ConversationAgent(id, item.optString("name").ifBlank { id }, item.optString("description"), item.optString("avatar"),
          overrideObj?.optString("purpose"), externalKind)
      }
      val rawDefaultId = payload.optString("defaultId").trim()
      val defaultId = when {
        rawDefaultId.isNotEmpty() && agents.any { it.id == rawDefaultId } -> rawDefaultId
        agents.isNotEmpty() -> agents.first().id
        else -> throw IllegalArgumentException("INVALID_AGENTS")
      }
      return AgentCatalog(agents, defaultId)
    }

    fun parseModels(raw: String): ModelSelection {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_MODELS" }
      val payload = root.getJSONObject("payload")
      val array = payload.optJSONArray("models") ?: payload.optJSONArray("items") ?: throw IllegalArgumentException("INVALID_MODELS")
      require(array.length() <= 1_000) { "INVALID_MODELS" }
      val models = (0 until array.length()).map { index ->
        val item = array.getJSONObject(index)
        val id = item.getString("id")
        require(id.isNotBlank()) { "INVALID_MODELS" }
        val thinking = item.optJSONObject("thinking")
        val options = thinking?.optJSONArray("options")
        val rawTiers = item.optJSONArray("serviceTiers")
        val tiers = (0 until (rawTiers?.length() ?: 0)).mapNotNull { tierIdx ->
          val tierObj = rawTiers?.optJSONObject(tierIdx) ?: return@mapNotNull null
          val tierId = tierObj.optString("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
          ConversationServiceTier(
            tierId,
            tierObj.optString("label").ifBlank { tierId },
            tierObj.optString("description"),
          )
        }
        ConversationModel(id, item.optString("name").ifBlank { id },
          thinking?.optString("initialValue")?.takeIf(String::isNotBlank) ?: "off",
          thinking?.optString("mode") ?: "none",
          (0 until (options?.length() ?: 0)).map { options!!.getString(it) }, item.modelDisplayNames(), tiers)
      }
      return ModelSelection(models, payload.optString("defaultId").ifBlank { models.firstOrNull()?.id.orEmpty() }, null)
    }

    fun parseModelConfig(raw: String): Pair<String, Long> {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_AGENT_CONFIG" }
      val payload = root.getJSONObject("payload")
      val model = payload.optString("model").trim()
      val version = payload.getLong("configVersion")
      require(model.isNotBlank() && version >= 0) { "INVALID_AGENT_CONFIG" }
      return model to version
    }

    fun applyAgentConfig(models: ModelSelection, raw: String): ModelSelection {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_AGENT_CONFIG" }
      val payload = root.getJSONObject("payload")
      val version = payload.optLong("configVersion", -1L).takeIf { it >= 0L }
      val model = payload.optString("model").trim().ifBlank { models.selectedId }
      return models.copy(
        selectedId = model,
        configVersion = version,
        thinkingLevel = payload.optString("thinkingLevel").trim().ifBlank { "off" },
        serviceTier = payload.optString("serviceTier").trim().ifBlank { "default" },
      )
    }

    fun parsePendingInput(raw: String): PendingInput {
      val command = JSONObject(raw)
      require(command.optString("kind") in setOf("start", "append", "task")) { "INVALID_PENDING_INPUT" }
      val id = command.getString("clientMessageId")
      val inputObj = command.getJSONObject("input")
      val content = inputObj.getString("content")
      val taskId = if (command.optString("kind") == "task") command.getString("taskId") else null
      val refs = parseContextRefs(inputObj.optJSONArray("contextRefs"))
      val attachments = parseAttachments(command.optJSONArray("localAttachments"))
      val replyTo = parseMessageReplyTo(command.optJSONObject("localReplyTo"))
        ?: parseWireReplyToFallback(inputObj.optJSONObject("replyTo"))
      require(runCatching { UUID.fromString(id) }.isSuccess &&
        (content.isNotBlank() || refs.isNotEmpty() || attachments.isNotEmpty())) { "INVALID_PENDING_INPUT" }
      require(taskId == null || taskId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_PENDING_INPUT" }
      return PendingInput(id, content, taskId, refs, attachments, replyTo)
    }

    fun replyToWireJson(replyTo: MessageReplyTo?): JSONObject? {
      if (replyTo == null) return null
      val msgId = replyTo.messageId.trim().take(128)
      val clientId = replyTo.clientMessageId?.trim()?.take(128).orEmpty()
      if (msgId.isEmpty() && clientId.isEmpty()) return null
      return JSONObject().apply {
        if (msgId.isNotEmpty()) put("messageId", msgId)
        if (clientId.isNotEmpty()) put("clientMessageId", clientId)
      }
    }

    fun replyToSnapshotJson(replyTo: MessageReplyTo): JSONObject = JSONObject().apply {
      put("messageId", replyTo.messageId.trim().take(128))
      put("role", if (replyTo.role == "user") "user" else "assistant")
      replyTo.authorName?.trim()?.takeIf(String::isNotEmpty)?.take(120)?.let { put("authorName", it) }
      put("preview", replyTo.preview.take(240))
      replyTo.mediaSummary?.trim()?.takeIf(String::isNotEmpty)?.take(160)?.let { put("mediaSummary", it) }
      if (replyTo.unavailable) put("unavailable", true)
      replyTo.clientMessageId?.trim()?.takeIf(String::isNotEmpty)?.take(128)?.let { put("clientMessageId", it) }
    }

    fun parseMessageReplyTo(json: JSONObject?): MessageReplyTo? {
      if (json == null) return null
      val messageId = json.optString("messageId").trim().take(128)
      val clientMessageId = if (json.isNull("clientMessageId")) null
      else json.optString("clientMessageId").trim().takeIf(String::isNotEmpty)?.take(128)
      if (messageId.isEmpty() && clientMessageId == null) return null
      val role = json.optString("role").trim()
      if (role !in setOf("user", "assistant")) return null
      val authorName = if (json.isNull("authorName")) null
      else json.optString("authorName").trim().takeIf(String::isNotEmpty)?.take(120)
      val preview = json.optString("preview").take(240)
      val mediaSummary = if (json.isNull("mediaSummary")) null
      else json.optString("mediaSummary").trim().takeIf(String::isNotEmpty)?.take(160)
      val unavailable = json.optBoolean("unavailable", false)
      return MessageReplyTo(
        messageId = messageId,
        role = role,
        authorName = authorName,
        preview = preview,
        mediaSummary = mediaSummary,
        unavailable = unavailable,
        clientMessageId = clientMessageId,
      )
    }

    private fun parseWireReplyToFallback(json: JSONObject?): MessageReplyTo? {
      if (json == null) return null
      val messageId = json.optString("messageId").trim().take(128)
      val clientMessageId = if (json.isNull("clientMessageId")) null
      else json.optString("clientMessageId").trim().takeIf(String::isNotEmpty)?.take(128)
      if (messageId.isEmpty() && clientMessageId == null) return null
      return MessageReplyTo(
        messageId = messageId,
        role = if (clientMessageId != null) "user" else "assistant",
        preview = "",
        clientMessageId = clientMessageId,
      )
    }

    fun parseAttachments(array: JSONArray?): List<ChatAttachment> {
      if (array == null) return emptyList()
      require(array.length() <= ChatAttachmentStore.MAX_ATTACHMENTS) { "INVALID_ATTACHMENTS" }
      val items = (0 until array.length()).map { ChatAttachmentStore.parseMetadata(array.getJSONObject(it)) }
      require(items.map { it.id }.distinct().size == items.size &&
        items.sumOf { it.size } <= ChatAttachmentStore.MAX_TOTAL_BYTES) { "INVALID_ATTACHMENTS" }
      return items
    }

    fun attachmentsJson(items: List<ChatAttachment>): JSONArray = JSONArray().also { array ->
      items.forEach { array.put(ChatAttachmentStore.metadataJson(it)) }
      parseAttachments(array)
    }

    fun parseContextRefs(array: JSONArray?): List<ConversationContextRef> {
      if (array == null) return emptyList()
      require(array.length() <= 5) { "INVALID_CONTEXT_REFS" }
      val refs = (0 until array.length()).map { index ->
        val item = array.getJSONObject(index)
        val kind = item.getString("kind")
        val sourceId = item.getString("sourceId")
        val version = item.optString("expectedVersion")
        val title = item.optString("title")
        require(kind in setOf("note", "task", "user_assertion") &&
          sourceId.isNotBlank() && sourceId.length <= 256 &&
          (kind != "user_assertion" || version.isNotBlank()) &&
          version.length <= 64 && title.length <= 300) { "INVALID_CONTEXT_REFS" }
        ConversationContextRef(kind, sourceId, version, title)
      }
      require(refs.map { it.kind to it.sourceId }.distinct().size == refs.size) { "INVALID_CONTEXT_REFS" }
      return refs
    }

    fun contextRefsJson(refs: List<ConversationContextRef>, includeTitle: Boolean = true): JSONArray {
      val array = JSONArray()
      refs.forEach { ref -> array.put(JSONObject().put("kind", ref.kind).put("sourceId", ref.sourceId)
        .put("expectedVersion", ref.expectedVersion).apply { if (includeTitle) put("title", ref.title) }) }
      parseContextRefs(array)
      return array
    }

    fun parseActiveRun(conversationId: String, raw: String): String? {
      val root = JSONObject(raw)
      require(root.optBoolean("ok")) { "INVALID_INPUT_STATE" }
      val payload = root.getJSONObject("payload")
      require(payload.getString("conversationId") == conversationId) { "INVALID_INPUT_STATE" }
      return (payload.opt("activeRunId") as? String)?.takeIf(String::isNotBlank)
    }

    fun parseConfigVersion(raw: String): Long = JSONObject(raw).getJSONObject("payload").getLong("configVersion")

    fun parseConfigTranscriptId(raw: String): String? =
      JSONObject(raw).getJSONObject("payload").optString("transcriptId").takeIf(String::isNotBlank)

    private fun parseSummaryObject(item: JSONObject): ConversationSummary {
      val id = item.getString("key")
      require(id.isNotBlank() && item.getInt("messageCount") >= 0) { "INVALID_SESSION_LIST" }
      val title = sequenceOf("displayName", "title", "name").mapNotNull { item.optString(it).takeIf(String::isNotBlank) }
        .firstOrNull() ?: id
      val status = item.optString("status").ifBlank { "active" }
      require(status in setOf("active", "idle", "pinned", "archived")) { "INVALID_SESSION_LIST" }
      val customData = item.optJSONObject("customData")
      val sourceChannel = item.optString("sourceChannel").takeIf(String::isNotBlank)
      val normalizedChannel = sourceChannel?.trim()?.lowercase()
      val isAutomationRun = normalizedChannel == "automation" || normalizedChannel == "cron"
        || customData?.optString("origin") == "automation"
        || customData?.optString("triggerSource") == "automation"
      val isAutomationSetup = customData?.optJSONObject("automationSetup") != null
      val activeScheduleMode = item.optJSONObject("activeSchedule")?.optString("mode")?.takeIf(String::isNotBlank)
      return ConversationSummary(id, title, item.getString("updatedAt"), item.getInt("messageCount"),
        item.optString("agentId").takeIf(String::isNotBlank), status = status,
        agentSetup = customData?.optBoolean("agentSetup") == true,
        transcriptId = item.optString("transcriptId").takeIf(String::isNotBlank),
        unreadCount = item.optInt("unreadCount", 0).coerceAtLeast(0),
        lastSeq = item.optLong("lastSeq", 0L).coerceAtLeast(0L),
        hasActiveRun = item.optBoolean("hasActiveRun", false),
        lastMessagePreview = item.optString("lastMessagePreview").takeIf(String::isNotBlank),
        projectId = item.optString("projectId").takeIf(String::isNotBlank),
        sourceChannel = sourceChannel,
        isAutomationRun = isAutomationRun,
        isAutomationSetup = isAutomationSetup,
        activeScheduleMode = activeScheduleMode,
        sessionType = item.optString("sessionType").takeIf(String::isNotBlank),
        createdSurface = customData?.optString("createdSurface")?.takeIf(String::isNotBlank))
    }

    fun parseList(raw: String): ConversationPage {
      val root = JSONObject(raw)
      val items = root.getJSONArray("items")
      require(root.has("hasMore") && items.length() <= 100) { "INVALID_SESSION_LIST" }
      val parsed = (0 until items.length()).map { index -> parseSummaryObject(items.getJSONObject(index)) }
      val groups = root.optJSONObject("childrenByConversationId")
      require(!root.has("childrenByConversationId") || groups != null) { "INVALID_SESSION_LIST" }
      val ids = parsed.mapTo(mutableSetOf()) { it.id }
      val taskGroups = mutableMapOf<String, ConversationTaskGroup>()
      if (groups != null) for (id in groups.keys()) {
        if (id !in ids) continue
        val group = groups.getJSONObject(id)
        val rows = group.getJSONArray("items")
        val total = group.getInt("total")
        val activeCount = group.getInt("activeCount")
        require(total >= 0 && activeCount in 0..total && rows.length() <= 500 && rows.length() <= total) {
          "INVALID_SESSION_LIST"
        }
        val children = (0 until rows.length()).map { index ->
          val row = rows.getJSONObject(index)
          val taskId = row.getString("taskId")
          val title = row.getString("title")
          require(taskId.isNotBlank() && title.isNotBlank()) { "INVALID_SESSION_LIST" }
          ConversationTaskChild(taskId, title, row.getString("status"),
            row.optString("runStatus").takeIf(String::isNotBlank),
            row.optString("activeConversationId").takeIf(String::isNotBlank))
        }
        taskGroups[id] = ConversationTaskGroup(total, activeCount, children)
      }
      val mobileView = root.optString("view") == "mobile"
      val rawNextCursor = (root.opt("nextCursor") as? String)?.takeIf(String::isNotBlank)
      val hasMore = root.getBoolean("hasMore") && parsed.isNotEmpty()
      val nextCursor = if (hasMore) rawNextCursor else null
      require(!mobileView || hasMore == (nextCursor != null)) { "INVALID_SESSION_LIST" }
      return ConversationPage(parsed, parsed.size, hasMore, taskGroups, mobileView, nextCursor)
    }

    fun parseSharePreview(conversationId: String, raw: String): ConversationSharePreview {
      val envelope = JSONObject(raw)
      require(envelope.optBoolean("ok")) { "INVALID_SESSION_SHARE_PREVIEW" }
      val payload = envelope.getJSONObject("payload")
      val transcriptId = payload.getString("transcriptId")
      val cutoffSeq = payload.getLong("cutoffSeq")
      val updatedAt = payload.getString("metadataUpdatedAt")
      val title = payload.optString("title").ifBlank { "Conversation" }
      val messageCount = payload.getInt("messageCount")
      val attachments = payload.getJSONArray("attachmentCandidates")
      require(transcriptId.isNotBlank() && transcriptId.length <= 256 && cutoffSeq >= 0 &&
        updatedAt.isNotBlank() && updatedAt.length <= 100 && title.length <= 1000 &&
        messageCount >= 0 && attachments.length() <= 1000) { "INVALID_SESSION_SHARE_PREVIEW" }
      val messages = payload.optJSONArray("messages") ?: JSONArray()
      return ConversationSharePreview(conversationId, transcriptId, cutoffSeq, updatedAt,
        title, messageCount, attachments.length(),
        List(messages.length()) { index -> messages.getJSONObject(index).let {
          ConversationShareMessage(it.getString("id"), it.getString("role"), it.getString("markdown"))
        } }, List(attachments.length()) { index -> attachments.getJSONObject(index).let {
          ConversationShareAttachment(it.getString("id"), it.getString("fileName"))
        } })
    }

    fun parseConversationShare(preview: ConversationSharePreview, raw: String): ConversationShare {
      val envelope = JSONObject(raw)
      require(envelope.optBoolean("ok")) { "INVALID_SESSION_SHARE" }
      return parseShareResult(preview.conversationId, preview.title, envelope.getJSONObject("payload"))
    }

    private fun parseShareResult(conversationId: String, title: String, payload: JSONObject): ConversationShare {
      val id = payload.getString("id")
      val url = payload.getString("shareUrl")
      val reachability = payload.getString("reachability")
      val expiresAt = payload.getString("expiresAt")
      val uri = java.net.URI(url)
      require(id.matches(Regex("[A-Za-z0-9_-]{1,128}")) && payload.getString("kind") == "session" &&
        uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null &&
        url.length <= 4096 && reachability in setOf("public", "tailnet", "lan", "local-only") &&
        expiresAt.length in 1..100) { "INVALID_SESSION_SHARE" }
      return ConversationShare(conversationId, id,
        payload.optString("title").ifBlank { title }.take(1000), url,
        reachability, payload.optString("reachabilityHint").take(500), expiresAt,
        payload.optInt("messageCount"), payload.optInt("attachmentCount"))
    }

    fun parseContext(conversationId: String, raw: String, configRaw: String): ConversationContext {
      val summary = JSONObject(raw).getJSONObject("summary")
      require(summary.getString("conversationId") == conversationId) { "INVALID_CONTEXT" }
      val work = summary.getJSONObject("work")
      fun workItem(key: String): ContextWorkItem? = work.optJSONObject(key)?.let { item ->
        ContextWorkItem(
          item.getString("id"),
          item.getString("title"),
          item.optString("status").takeIf(String::isNotBlank),
        )
      }
      val delegatedArray = work.optJSONArray("delegatedTasks")
      val delegatedTasks = if (delegatedArray != null) {
        (0 until minOf(delegatedArray.length(), 20)).mapNotNull { index ->
          val item = delegatedArray.optJSONObject(index) ?: return@mapNotNull null
          val id = item.optString("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
          ContextDelegatedTask(
            id = id,
            title = item.optString("title"),
            status = item.optString("status"),
            runStatus = item.optString("runStatus").takeIf(String::isNotBlank),
          )
        }
      } else emptyList()
      val delegatedTaskCount = maxOf(work.optInt("delegatedTaskCount", 0), delegatedTasks.size)
      val environment = summary.optJSONObject("environment")?.let {
        ContextEnvironment(it.getString("kind"), it.getString("rootPath"), it.getBoolean("available"),
          it.optString("branch").takeIf(String::isNotBlank))
      }
      val sourceRows = summary.getJSONArray("sources")
      val cappedSources = minOf(sourceRows.length(), 200)
      val sources = (0 until cappedSources).mapNotNull { index ->
        val item = sourceRows.optJSONObject(index) ?: return@mapNotNull null
        val sourceId = item.optString("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
        ContextSource(sourceId, item.optString("title"), item.optBoolean("unavailable"))
      }
      val sections = summary.getJSONArray("unavailableSections")
      val unavailable = (0 until sections.length()).map { sections.getString(it) }
      val config = JSONObject(configRaw).getJSONObject("payload")
      return ConversationContext(conversationId, workItem("project"), workItem("task"), environment,
        sources, summary.getBoolean("sourcesHasMore"), unavailable, config.optBoolean("workingDirectoryLocked"),
        config.optString("effectiveWorkspacePath"), delegatedTasks, delegatedTaskCount)
    }

    fun parseTaskWelcome(taskId: String, raw: String): TaskWelcomeInfo {
      val response = JSONObject(raw)
      require(response.getBoolean("ok")) { "INVALID_TASK_WELCOME" }
      val task = response.getJSONObject("task")
      require(task.getString("id") == taskId) { "INVALID_TASK_WELCOME" }
      val status = response.optString("status").ifBlank { task.optString("status") }
      require(status in setOf("queued", "running", "waiting_user", "completed", "failed", "cancelled")) {
        "INVALID_TASK_WELCOME"
      }
      val attention = response.optJSONArray("attention")?.optJSONObject(0)?.optString("summary")
        ?.takeIf(String::isNotBlank)?.take(240)
      val receipt = response.optJSONArray("receipts")?.optJSONObject(0)
      val failure = receipt?.optJSONObject("failure")?.optString("recoveryAction")
        ?.takeIf(String::isNotBlank)?.take(240)
      val next = receipt?.optString("nextAction")?.takeIf(String::isNotBlank)?.take(240)
      return TaskWelcomeInfo(task.getString("title").take(120), status, attention, failure, next)
    }

    fun parseProjectWelcome(projectId: String, detailRaw: String, viewRaw: String): ProjectWelcomeInfo {
      val detail = JSONObject(detailRaw)
      require(detail.getBoolean("ok")) { "INVALID_PROJECT_WELCOME" }
      val project = detail.getJSONObject("project")
      require(project.getString("id") == projectId) { "INVALID_PROJECT_WELCOME" }
      val response = JSONObject(viewRaw)
      require(response.getBoolean("ok")) { "INVALID_PROJECT_WELCOME" }
      val view = response.getJSONObject("view")
      require(view.getJSONObject("project").getString("id") == projectId) { "INVALID_PROJECT_WELCOME" }
      val digest = view.getJSONObject("digest")
      val health = digest.getString("health")
      require(health in setOf("healthy", "attention", "idle", "empty")) { "INVALID_PROJECT_WELCOME" }
      val blockers = view.getJSONArray("blockers")
      val firstBlocker = if (blockers.length() > 0) blockers.getJSONObject(0) else null
      val blockedReason = firstBlocker?.optString("detail")?.takeIf(String::isNotBlank)
        ?: firstBlocker?.optString("title")?.takeIf(String::isNotBlank)
      val results = view.getJSONArray("recentResults")
      require(blockers.length() <= 100 && results.length() <= 100) { "INVALID_PROJECT_WELCOME" }
      val failed = if (health == "attention") (0 until results.length()).firstNotNullOfOrNull { index ->
        val receipt = results.getJSONObject(index).getJSONObject("receipt")
        if (receipt.optString("status") == "failed" ||
          receipt.optJSONObject("verification")?.optString("status") == "failed") receipt else null
      } else null
      val recentFailure = failed?.optJSONObject("failure")?.optString("recoveryAction")
        ?.takeIf(String::isNotBlank) ?: failed?.optString("summary")?.takeIf(String::isNotBlank)
      return ProjectWelcomeInfo(project.getString("name").take(120), blockedReason?.take(240),
        recentFailure?.take(240), digest.optString("recommendedAction").takeIf(String::isNotBlank)?.take(240))
    }

    private const val MAX_HISTORY_MESSAGES = 2_000
    private const val MAX_CACHED_HEAD_MESSAGES = 500

    fun parseHistory(conversationId: String, raw: String): ConversationHistory {
      val root = JSONObject(raw)
      val session = root.getJSONObject("session")
      require(session.getString("key") == conversationId) { "INVALID_SESSION_HISTORY" }
      val messages = session.getJSONArray("messages")
      require(messages.length() <= MAX_HISTORY_MESSAGES) { "INVALID_SESSION_HISTORY" }
      val pagination = root.optJSONObject("pagination")
      val hasMore = pagination?.optBoolean("hasMore") == true
      val cursor = pagination?.optString("nextBeforeCursor")?.takeIf(String::isNotBlank)
      require(!hasMore || cursor?.matches(Regex("[1-9][0-9]{0,15}")) == true) {
        "INVALID_SESSION_HISTORY_CURSOR"
      }
      val customData = session.optJSONObject("customData")
      val handoffFrom = customData?.optJSONObject("handoffFrom")?.let { hf ->
        val srcId = hf.optString("conversationId").trim()
        val srcAgent = hf.optString("agentId").trim()
        if (srcId.isNotEmpty() && srcAgent.isNotEmpty()) {
          SessionHandoffFromMeta(
            conversationId = srcId,
            agentId = srcAgent,
            agentName = hf.optString("agentName").takeIf(String::isNotBlank),
            name = hf.optString("name").takeIf(String::isNotBlank),
            contextPreview = hf.optString("contextPreview").takeIf(String::isNotBlank),
            createdAt = hf.optString("createdAt"),
            selectedCount = hf.optInt("selectedCount", 0),
            omittedCount = hf.optInt("omittedCount", 0),
          )
        } else null
      }
      val handoffsArray = customData?.optJSONArray("handoffs")
      val handoffs = if (handoffsArray != null) {
        (0 until handoffsArray.length()).mapNotNull { idx ->
          val item = handoffsArray.optJSONObject(idx) ?: return@mapNotNull null
          val targetId = item.optString("conversationId").trim()
          val targetAgent = item.optString("targetAgentId").trim()
          if (targetId.isEmpty() || targetAgent.isEmpty()) null else SessionHandoffLinkMeta(
            conversationId = targetId,
            targetAgentId = targetAgent,
            targetAgentName = item.optString("targetAgentName").takeIf(String::isNotBlank),
            createdAt = item.optString("createdAt"),
          )
        }
      } else emptyList()
      val syncMode = pagination?.optString("syncMode")?.takeIf(String::isNotBlank)
      val syncToken = pagination?.optString("syncToken")?.takeIf(String::isNotBlank)
      return ConversationHistory(conversationId, session.optString("transcriptId").takeIf(String::isNotBlank),
        parseMessages(messages), session.optString("agentId").takeIf(String::isNotBlank),
        if (hasMore) cursor else null, pagination?.optLong("revision", -1)?.takeIf { it >= 0 },
        handoffFrom = handoffFrom, handoffs = handoffs, syncMode = syncMode, syncToken = syncToken)
    }

    internal fun extractWireTranscriptId(raw: String): String? = runCatching {
      JSONObject(raw).optJSONObject("session")?.optString("transcriptId")?.takeIf(String::isNotBlank)
    }.getOrNull()

    internal fun extractWireSyncToken(raw: String): String? = runCatching {
      val root = JSONObject(raw)
      val messages = root.optJSONObject("session")?.optJSONArray("messages")
      if (messages == null || messages.length() == 0) return@runCatching null
      root.optJSONObject("pagination")?.optString("syncToken")?.takeIf(String::isNotBlank)
    }.getOrNull()

    internal fun mergeIncrementalHistoryWire(cachedRaw: String, incomingRaw: String): String =
      mergeIncrementalHistoryWireOrNull(cachedRaw, incomingRaw) ?: incomingRaw

    internal fun mergeIncrementalHistoryWireOrNull(cachedRaw: String, incomingRaw: String): String? = runCatching {
      val incoming = JSONObject(incomingRaw)
      val incomingPagination = incoming.optJSONObject("pagination") ?: return incomingRaw
      val syncMode = incomingPagination.optString("syncMode")
      if (syncMode != "unchanged" && syncMode != "delta") return incomingRaw
      val incomingSession = incoming.optJSONObject("session") ?: return null
      val cached = JSONObject(cachedRaw)
      val cachedSession = cached.optJSONObject("session") ?: return null
      val cachedPagination = cached.optJSONObject("pagination")
      val cachedTranscript = cachedSession.optString("transcriptId")
      val incomingTranscript = incomingSession.optString("transcriptId")
      if (cachedTranscript.isBlank() || cachedTranscript != incomingTranscript) return null

      val cachedMessages = cachedSession.optJSONArray("messages") ?: return null
      val mergedMessages = JSONArray()
      val indexById = HashMap<String, Int>(cachedMessages.length())
      for (i in 0 until cachedMessages.length()) {
        val item = cachedMessages.optJSONObject(i) ?: continue
        val id = item.optString("id").ifBlank { item.optString("messageId") }
        if (id.isNotBlank()) indexById[id] = mergedMessages.length()
        mergedMessages.put(item)
      }
      if (syncMode == "delta") {
        val deltaMessages = incomingSession.optJSONArray("messages") ?: JSONArray()
        for (i in 0 until deltaMessages.length()) {
          val item = deltaMessages.optJSONObject(i) ?: continue
          val id = item.optString("id").ifBlank { item.optString("messageId") }
          val existingIndex = if (id.isNotBlank()) indexById[id] else null
          if (existingIndex != null) {
            mergedMessages.put(existingIndex, item)
          } else {
            if (id.isNotBlank()) indexById[id] = mergedMessages.length()
            mergedMessages.put(item)
          }
        }
      }
      if (mergedMessages.length() > MAX_CACHED_HEAD_MESSAGES) return null

      val mergedSession = JSONObject(incomingSession.toString())
      mergedSession.put("messages", mergedMessages)
      val mergedPagination = JSONObject(incomingPagination.toString())
      if (cachedPagination != null) {
        mergedPagination.put("hasMore", cachedPagination.optBoolean("hasMore", false))
        val prevBefore = cachedPagination.optString("nextBeforeCursor")
        if (prevBefore.isNotBlank()) mergedPagination.put("nextBeforeCursor", prevBefore)
        else mergedPagination.remove("nextBeforeCursor")
      }
      mergedPagination.put("syncMode", "snapshot")
      JSONObject()
        .put("session", mergedSession)
        .put("pagination", mergedPagination)
        .toString()
    }.getOrNull()

    internal fun parseMessages(messages: JSONArray): List<ConversationMessage> {
      val startsNewBubbleFlags = mutableListOf<Boolean>()
      val parsed = (0 until messages.length()).mapNotNull { index ->
        runCatching {
        val item = messages.optJSONObject(index) ?: return@mapNotNull null
        if (item.optBoolean("display", true) == false || item.optJSONObject("metadata")?.optBoolean("hiddenFromClient") == true) return@mapNotNull null
        val role = when (val wireRole = item.optString("role")) {
          "user-with-attachments" -> "user"
          else -> wireRole
        }
        if (role !in setOf("user", "assistant")) return@mapNotNull null
        val content = item.opt("content")
        val raw = item.optJSONArray("rawContent")?.takeIf { it.length() > 0 }
        val textContent = raw ?: (content as? JSONArray)
        val directToolCount = item.optJSONArray("toolCalls")?.length() ?: 0
        val blockToolCount = (0 until (textContent?.length() ?: 0)).count { part ->
          textContent?.optJSONObject(part)?.optString("type") in setOf("toolCall", "tool_use", "tool_call")
        }
        val toolCallCount = if (directToolCount > 0) directToolCount else blockToolCount
        val hasToolCall = toolCallCount > 0
        val narration = role == "assistant" && (0 until (textContent?.length() ?: 0)).any { part ->
          textContent?.optJSONObject(part)?.optString("presentation") == "narration"
        }
        val text = when {
          role == "assistant" && textContent != null -> (0 until textContent.length()).mapNotNull { part ->
            textContent.optJSONObject(part)?.takeIf { block ->
              val presentation = block.optString("presentation")
              block.optString("type") == "text" && (presentation == "answer" || presentation == "final" ||
                ((block.isNull("presentation") || presentation.isEmpty()) && !hasToolCall))
            }?.optString("text")
          }.joinToString("\n")
          role == "assistant" && hasToolCall -> ""
          content is String -> content
          content is JSONArray -> (0 until content.length()).mapNotNull { part ->
            content.optJSONObject(part)?.takeIf { it.optString("type") == "text" }?.optString("text")
          }.joinToString("\n")
          else -> ""
        }
        val media = (parseMessageMedia(item.optJSONArray("media")) + parseMessageMedia(item.optJSONArray("attachments")))
          .distinctBy { it.id to it.uri }.take(20)
        val metadata = item.optJSONObject("metadata")
        val transcriptEntryId = item.optString("transcriptEntryId").trim().takeIf(String::isNotEmpty)
        val clientMessageId = metadata?.optString("clientMessageId")?.trim()?.takeIf { role == "user" && it.isNotEmpty() }
        val replyTo = parseMessageReplyTo(metadata?.optJSONObject("replyTo"))
        val references = parseMessageReferences(metadata?.optJSONArray("sourceContexts"))
        val outcome = parseMessageOutcome(metadata?.optJSONObject("turnOutcome"))
        val voiceCallSummary = parseVoiceCallSummary(metadata?.optJSONObject("voiceCallSummary"))
        val deliveries = item.optJSONArray("deliveries")
        val targets = parseMessageTargets(deliveries)
        val scheduleProposals = ChatScheduleRepository.parseScheduleProposals(deliveries)
        val surfaces = ChatA2uiSurface.deliveries(deliveries)
        val chatPreviews = ChatPreviewSurface.deliveries(deliveries)
        val mcpAppSurfaces = ChatMcpAppSurface.deliveries(deliveries)
        val ids = item.optJSONArray("generatedMediaIds")
        val generatedMediaIds = (0 until (ids?.length() ?: 0)).mapNotNull { part -> ids?.optString(part)?.takeIf(String::isNotBlank) }
        val memoryReceipts = if (role == "assistant") {
          MemoryRepository.extractReceiptsFromWireMessage(item, textContent)
        } else {
          emptyList()
        }
        val hasNonTextContent = narration || hasToolCall || generatedMediaIds.isNotEmpty() || media.isNotEmpty() || (item.optJSONArray("media")?.length() ?: 0) > 0 ||
          (metadata?.optJSONArray("sourceContexts")?.length() ?: 0) > 0 ||
          outcome != null || voiceCallSummary != null || targets.isNotEmpty() || scheduleProposals.isNotEmpty() || surfaces.isNotEmpty() ||
          chatPreviews.isNotEmpty() || mcpAppSurfaces.isNotEmpty() || memoryReceipts.isNotEmpty() ||
          (raw != null && (0 until raw.length()).any { part ->
            raw.optJSONObject(part)?.optString("type")?.let { it != "text" } == true
          })
        val messageId = item.optString("id").ifBlank { item.optString("messageId").ifBlank { "$index" } }
        val narrations = if (role != "assistant") emptyList() else (0 until (textContent?.length() ?: 0)).mapNotNull { part ->
          textContent?.optJSONObject(part)?.takeIf {
            it.optString("type") == "text" && it.optString("presentation") == "narration"
          }?.let { block -> ConversationNarration(block.optString("segmentId").ifBlank { messageId },
            block.optString("text").replace(Regex("\\s+"), " ").trim().take(160)) }?.takeIf { it.text.isNotBlank() }
        }
        if (text.isBlank() && !hasNonTextContent) null else {
          startsNewBubbleFlags += item.optBoolean("startsNewBubble", false)
          ConversationMessage(messageId, role, text,
            item.optString("turnId").takeIf(String::isNotBlank), hasNonTextContent, media, references, targets, outcome,
            renderId = clientMessageId ?: messageId,
            narrations = narrations, generatedMediaIds = generatedMediaIds,
            a2uiSurfaces = surfaces,
            chatPreviews = chatPreviews,
            mcpAppSurfaces = mcpAppSurfaces,
            agentReaction = item.optJSONObject("agentReaction")?.takeIf { role == "user" &&
              it.optString("entryId") == item.optString("transcriptEntryId") }?.let {
              val emoji = it.optString("emoji")
              if (emoji.isBlank()) null else AgentMessageReaction(emoji, it.optString("actorName"))
            },
            timestampMs = parseMessageTimestamp(item.opt("timestamp")),
            executionStepCount = if (role == "assistant") toolCallCount else 0,
            scheduleProposals = scheduleProposals,
            transcriptEntryId = transcriptEntryId,
            replyTo = replyTo,
            clientMessageId = clientMessageId,
            memoryReceipts = memoryReceipts,
            voiceCallSummary = voiceCallSummary)
        }
        }.getOrNull()
      }
      val grouped = mutableListOf<ConversationMessage>()
      parsed.forEachIndexed { idx, message ->
        val previous = grouped.lastOrNull()
        val startsNew = startsNewBubbleFlags.getOrElse(idx) { false }
        if (startsNew || message.role != "assistant" || previous?.role != "assistant" ||
          message.voiceCallSummary != null || previous.voiceCallSummary != null ||
          (message.turnId != null && previous.turnId != null && message.turnId != previous.turnId)) {
          grouped += message
        } else {
          grouped[grouped.lastIndex] = previous.copy(
            id = message.id,
            sourceIds = previous.sourceIds + message.sourceIds,
            renderId = message.id,
            text = listOf(previous.text, message.text).filter(String::isNotBlank).joinToString("\n"),
            turnId = message.turnId ?: previous.turnId,
            hasNonTextContent = previous.hasNonTextContent || message.hasNonTextContent,
            media = (previous.media + message.media).distinctBy { it.id to it.uri },
            references = (previous.references + message.references).distinctBy { it.kind to it.sourceId },
            targets = (previous.targets + message.targets).distinctBy { it.kind to it.id },
            a2uiSurfaces = mergeChatA2uiSurfaces(previous.a2uiSurfaces, message.a2uiSurfaces),
            chatPreviews = mergeChatPreviewSurfaces(previous.chatPreviews, message.chatPreviews),
            mcpAppSurfaces = mergeChatMcpAppSurfaces(previous.mcpAppSurfaces, message.mcpAppSurfaces),
            outcome = message.outcome ?: previous.outcome,
            narrations = (previous.narrations + message.narrations).distinctBy { it.id },
            generatedMediaIds = (previous.generatedMediaIds + message.generatedMediaIds).distinct(),
            timestampMs = previous.timestampMs ?: message.timestampMs,
            executionStepCount = previous.executionStepCount + message.executionStepCount,
            scheduleProposals = (previous.scheduleProposals + message.scheduleProposals).distinctBy { it.scheduleId },
            transcriptEntryId = message.transcriptEntryId ?: previous.transcriptEntryId,
            replyTo = previous.replyTo ?: message.replyTo,
            memoryReceipts = (previous.memoryReceipts + message.memoryReceipts)
              .distinctBy { it.revisionId ?: "${it.docId}:${it.summary}" },
            voiceCallSummary = message.voiceCallSummary ?: previous.voiceCallSummary,
          )
        }
      }
      val usedRenderIds = HashSet<String>(grouped.size)
      return grouped.mapIndexed { index, message ->
        val candidate = message.renderId.ifBlank { message.id.ifBlank { "parsed-$index" } }
        if (usedRenderIds.add(candidate)) {
          if (candidate == message.renderId) message else message.copy(renderId = candidate)
        } else {
          val fallback = message.id.takeIf { it.isNotBlank() && usedRenderIds.add(it) } ?: run {
            var suffix = 1
            var next = "$candidate#$suffix"
            while (!usedRenderIds.add(next)) {
              suffix++
              next = "$candidate#$suffix"
            }
            next
          }
          message.copy(renderId = fallback)
        }
      }
    }

    internal fun parseMessageTimestamp(raw: Any?): Long? {
      if (raw == null || raw == JSONObject.NULL) return null
      return when (raw) {
        is Number -> normalizeTimestampDouble(raw.toDouble())
        is String -> {
          val trimmed = raw.trim()
          if (trimmed.isEmpty()) null
          else trimmed.toDoubleOrNull()?.let(::normalizeTimestampDouble)
            ?: runCatching { Instant.parse(trimmed).toEpochMilli() }.getOrNull()?.takeIf { it > 0L }
            ?: runCatching { java.time.OffsetDateTime.parse(trimmed).toInstant().toEpochMilli() }.getOrNull()?.takeIf { it > 0L }
        }
        else -> null
      }
    }

    private fun normalizeTimestampDouble(value: Double): Long? {
      if (!value.isFinite() || value <= 0.0) return null
      val scaled = if (value < 1_000_000_000_000.0) value * 1000.0 else value
      if (scaled >= Long.MAX_VALUE.toDouble()) return null
      return Math.round(scaled).takeIf { it > 0L }
    }

    internal fun parseMessageMedia(rows: JSONArray?): List<ConversationMedia> {
      if (rows == null) return emptyList()
      return (0 until minOf(rows.length(), 20)).mapNotNull { index ->
        val row = rows.optJSONObject(index) ?: return@mapNotNull null
        val name = row.optString("name").ifBlank { row.optString("fileName") }.take(240)
        val uri = row.optString("uri").take(16_384)
        val workspaceRelativePath = row.optString("workspaceRelativePath").takeIf(String::isNotBlank)?.take(2_048)
        val fileId = row.optString("fileId").takeIf(String::isNotBlank)?.take(512)
        if (name.isBlank() || (uri.isBlank() && fileId == null && workspaceRelativePath == null)) return@mapNotNull null
        ConversationMedia(row.optString("id").ifBlank { "media-$index" }.take(256), name,
          row.optString("type", "file").take(40), row.optString("mimeType").take(160),
          row.optLong("size").coerceAtLeast(0), uri,
          workspaceRelativePath,
          row.optDouble("duration", row.optDouble("durationSeconds", Double.NaN))
            .takeIf { it.isFinite() && it > 0 },
          fileId)
      }
    }

    private fun parseMessageReferences(rows: JSONArray?): List<ConversationReference> {
      if (rows == null) return emptyList()
      val allowed = setOf("note", "task", "file", "session", "browser_tab", "browser_page",
        "mcp_resource", "user_assertion")
      return (0 until minOf(rows.length(), 20)).mapNotNull { index ->
        val row = rows.optJSONObject(index) ?: return@mapNotNull null
        val kind = row.optString("kind")
        val id = row.optString("sourceId").take(512)
        if (kind !in allowed || id.isBlank()) return@mapNotNull null
        ConversationReference(kind, id, row.optString("version").take(256),
          row.optString("title").ifBlank { id }.take(240),
          row.optString("url").takeIf { it.startsWith("https://") }?.take(4_096))
      }.distinctBy { "${it.kind}:${it.sourceId}" }
    }

    private fun parseMessageTargets(deliveries: JSONArray?): List<ConversationTarget> {
      if (deliveries == null) return emptyList()
      val out = mutableListOf<ConversationTarget>()
      fun add(row: JSONObject?, searchResult: Boolean = false, operation: String? = null) {
        row ?: return
        val kind = row.optString("kind").take(80)
        val id = row.optString("id").take(1_024)
        val title = row.optString("title").take(240)
        if (kind.isBlank() || id.isBlank() || title.isBlank()) return
        val capabilities = row.optJSONArray("capabilities")?.let { values ->
          (0 until minOf(values.length(), 20)).mapNotNull { values.optString(it).takeIf(String::isNotBlank)?.take(80) }
        } ?: emptyList()
        out += ConversationTarget(kind, id, title,
          row.optString("summary").takeIf(String::isNotBlank)?.take(500),
          row.optString("status").takeIf(String::isNotBlank)?.take(120), capabilities, searchResult,
          row.optString("projectTitle").takeIf(String::isNotBlank)?.take(240), operation)
      }
      for (index in 0 until minOf(deliveries.length(), 20)) {
        val delivery = deliveries.optJSONObject(index) ?: continue
        val operation = delivery.optString("operation").takeIf(String::isNotBlank)?.take(80)
        add(delivery.optJSONObject("primary"), operation = operation)
        delivery.optJSONArray("related")?.let { related ->
          for (relatedIndex in 0 until minOf(related.length(), 50)) add(related.optJSONObject(relatedIndex))
        }
        val table = delivery.optJSONObject("presentation")?.takeIf { it.optString("kind") == "table" }
        table?.optJSONArray("items")?.let { items ->
          val searchResult = table.optString("query").isNotBlank()
          for (itemIndex in 0 until minOf(items.length(), 50)) add(items.optJSONObject(itemIndex), searchResult)
        }
      }
      return out.distinctBy { "${it.kind}:${it.id}" }.take(50)
    }

    private fun parseMessageOutcome(row: JSONObject?): ConversationOutcome? {
      if (row == null) return null
      val status = row.optString("status")
      if (status !in setOf("succeeded", "partial", "failed")) return null
      val artifacts = row.optJSONArray("deliverables")?.let { values ->
        (0 until minOf(values.length(), 50)).mapNotNull { index ->
          val item = values.optJSONObject(index) ?: return@mapNotNull null
          val id = item.optString("artifactId").take(1_024)
          val title = item.optString("title").take(240)
          val availability = item.optString("availability")
          if (id.isBlank() || title.isBlank() || availability !in
            setOf("materializing", "available", "expired", "missing", "failed")) return@mapNotNull null
          val capabilities = item.optJSONArray("capabilities")?.let { caps ->
            (0 until minOf(caps.length(), 20)).mapNotNull { caps.optString(it).takeIf(String::isNotBlank)?.take(80) }
          } ?: emptyList()
          ConversationArtifact(id, title, item.optString("kind", "file").take(80),
            item.optString("mimeType").takeIf(String::isNotBlank)?.take(160),
            item.optLong("sizeBytes").takeIf { item.has("sizeBytes") && it >= 0 }, availability,
            item.optString("location").take(80), capabilities,
            item.optString("uri").takeIf(String::isNotBlank)?.take(16_384),
            item.optString("workspaceRelativePath").takeIf(String::isNotBlank)?.take(2_048),
            item.optString("shareUrl").takeIf { it.startsWith("https://") }?.take(4_096))
        }
      } ?: emptyList()
      return ConversationOutcome(status, row.optString("summary").takeIf(String::isNotBlank)?.take(1_000), artifacts)
    }

    internal fun parseVoiceCallSummary(row: JSONObject?): VoiceCallSummary? {
      if (row == null) return null
      val callId = row.optString("callId").trim().take(256)
      if (callId.isBlank()) return null
      val durationMs = row.optLong("durationMs", 0L).coerceAtLeast(0L)
      val language = row.optString("language").trim().lowercase().takeIf { it == "zh" || it == "en" }
      val allowedTaskStatuses = setOf("running", "completed", "failed", "cancelled", "suspended", "queued", "waiting_user")
      val tasks = row.optJSONArray("tasks")?.let { arr ->
        (0 until minOf(arr.length(), 50)).mapNotNull { idx ->
          val item = arr.optJSONObject(idx) ?: return@mapNotNull null
          val taskId = item.optString("taskId").trim().take(256)
          if (taskId.isBlank()) return@mapNotNull null
          val title = item.optString("title")
            .takeIf { !item.isNull("title") && it.isNotBlank() }
            ?.trim()?.take(240)
          val rawStatus = item.optString("status").trim().lowercase()
          val status = rawStatus.takeIf { it in allowedTaskStatuses } ?: "running"
          val tools = item.optJSONArray("tools")?.let { toolArr ->
            (0 until minOf(toolArr.length(), 20)).mapNotNull { tIdx ->
              toolArr.optString(tIdx).trim().takeIf(String::isNotBlank)?.take(120)
            }
          } ?: emptyList()
          VoiceCallSummaryTask(taskId = taskId, title = title, status = status, tools = tools)
        }
      } ?: emptyList()
      val allowedDecisions = setOf("approved", "rejected", "expired", "pending")
      val allowedRiskLevels = setOf("low", "medium", "high")
      val approvals = row.optJSONArray("approvals")?.let { arr ->
        (0 until minOf(arr.length(), 50)).mapNotNull { idx ->
          val item = arr.optJSONObject(idx) ?: return@mapNotNull null
          val requestId = item.optString("requestId").trim().ifBlank { "approval-$idx" }.take(256)
          val title = item.optString("title").trim().take(240)
          val rawDecision = item.optString("decision").trim().lowercase()
          val decision = rawDecision.takeIf { it in allowedDecisions } ?: "pending"
          val riskLevel = item.optString("riskLevel").trim().lowercase().takeIf { it in allowedRiskLevels }
          VoiceCallSummaryApproval(requestId = requestId, title = title, decision = decision, riskLevel = riskLevel)
        }
      } ?: emptyList()
      val artifacts = row.optJSONArray("artifacts")?.let { arr ->
        (0 until minOf(arr.length(), 50)).mapNotNull { idx ->
          val item = arr.optJSONObject(idx) ?: return@mapNotNull null
          val artifactId = item.optString("artifactId").trim().ifBlank { "artifact-$idx" }.take(256)
          val kind = item.optString("kind").trim().take(80)
          val title = item.optString("title").trim().take(240)
          if (title.isBlank() && kind.isBlank()) return@mapNotNull null
          VoiceCallSummaryArtifact(artifactId = artifactId, kind = kind, title = title)
        }
      } ?: emptyList()
      val attachmentsCount = row.optInt("attachmentsCount", 0).coerceAtLeast(0)
      return VoiceCallSummary(
        callId = callId,
        durationMs = durationMs,
        language = language,
        tasks = tasks,
        approvals = approvals,
        artifacts = artifacts,
        attachmentsCount = attachmentsCount,
      )
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20").replace("*", "%2A")
  }
}
