package ai.xopc.mobile.gateway

import java.net.URLEncoder
import java.util.TimeZone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import org.json.JSONArray
import org.json.JSONObject

data class AutomationIdeaDraft(
  val name: String,
  val description: String? = null,
  val cron: String,
  val tz: String? = null,
  val cadenceLabel: String = "",
  val instruction: String,
  val projectId: String? = null,
)

data class AutomationIdeaRequiredCapability(
  val id: String,
  val label: String,
  val connected: Boolean,
  val setupHref: String? = null,
)

data class AutomationIdeaItem(
  val id: String,
  val intentKey: String,
  val source: String,
  val category: String,
  val icon: String,
  val title: String,
  val summary: String,
  val cadenceLabel: String,
  val reason: String? = null,
  val prompt: String,
  val activationMode: String,
  val draft: AutomationIdeaDraft? = null,
  val requiredCapabilities: List<AutomationIdeaRequiredCapability> = emptyList(),
  val projectId: String? = null,
  val projectName: String? = null,
  val graduated: Boolean = false,
  val score: Double = 0.0,
) {
  val isPersonalized: Boolean
    get() = source == "personalized" || source == "autonomy_promotion"
}

data class AutomationIdeaCategoryOption(
  val id: String,
  val label: String,
  val count: Int,
)

data class AutomationIdeasResponse(
  val scopeKind: String = "workspace",
  val projectId: String? = null,
  val projectName: String? = null,
  val catalogSource: String = "builtin",
  val featured: List<AutomationIdeaItem> = emptyList(),
  val catalog: List<AutomationIdeaItem> = emptyList(),
  val categories: List<AutomationIdeaCategoryOption> = emptyList(),
  val personalizedCount: Int = 0,
  val generatedAt: Long = 0L,
)

data class AutomationIdeasUiState(
  val scopeKey: String = "",
  val response: AutomationIdeasResponse? = null,
  val loading: Boolean = false,
  val refreshing: Boolean = false,
  val dismissedIds: Set<String> = emptySet(),
)

private val IDEA_PROJECT_ID_PATTERN = Regex("[A-Za-z0-9_.:-]{1,128}")

internal fun normalizeAutomationIdeasLocale(locale: String): String =
  if (locale.trim().lowercase().startsWith("zh")) "zh" else "en"

internal fun buildAutomationIdeasPath(
  locale: String,
  projectId: String? = null,
  limit: Int = 3,
  refresh: Boolean = false,
): String {
  val normalizedLocale = normalizeAutomationIdeasLocale(locale)
  val boundedLimit = limit.coerceIn(1, 6)
  val cleanProjectId = projectId?.trim()?.takeIf { it.isNotEmpty() && it.matches(IDEA_PROJECT_ID_PATTERN) }
  val basePath = if (refresh) "/api/automations/ideas/refresh" else "/api/automations/ideas"
  val builder = StringBuilder(basePath)
    .append("?locale=").append(URLEncoder.encode(normalizedLocale, "UTF-8"))
    .append("&limit=").append(boundedLimit)
  if (cleanProjectId != null) {
    builder.append("&projectId=").append(URLEncoder.encode(cleanProjectId, "UTF-8"))
  }
  return builder.toString()
}

private fun JSONObject.optCleanString(key: String): String? {
  if (!has(key) || isNull(key)) return null
  return optString(key, "").trim().takeIf { it.isNotEmpty() }
}

private fun parseIdeaItem(obj: JSONObject): AutomationIdeaItem? {
  val id = obj.optCleanString("id") ?: return null
  val title = obj.optCleanString("title") ?: return null
  val prompt = obj.optCleanString("prompt") ?: return null
  val draftObj = obj.optJSONObject("draft")
  val draft = draftObj?.let { d ->
    val name = d.optCleanString("name")
    val cron = d.optCleanString("cron")
    val instruction = d.optCleanString("instruction")
    if (name != null && cron != null && instruction != null) {
      AutomationIdeaDraft(
        name = name,
        description = d.optCleanString("description"),
        cron = cron,
        tz = d.optCleanString("tz"),
        cadenceLabel = d.optCleanString("cadenceLabel") ?: "",
        instruction = instruction,
        projectId = d.optCleanString("projectId"),
      )
    } else null
  }
  val capsArr = obj.optJSONArray("requiredCapabilities")
  val caps = buildList {
    if (capsArr != null) {
      for (i in 0 until capsArr.length()) {
        val c = capsArr.optJSONObject(i) ?: continue
        val capId = c.optCleanString("id") ?: continue
        val label = c.optCleanString("label") ?: capId
        add(
          AutomationIdeaRequiredCapability(
            id = capId,
            label = label,
            connected = c.optBoolean("connected", false),
            setupHref = c.optCleanString("setupHref"),
          ),
        )
      }
    }
  }
  return AutomationIdeaItem(
    id = id,
    intentKey = obj.optCleanString("intentKey") ?: id,
    source = obj.optCleanString("source") ?: "builtin",
    category = obj.optCleanString("category") ?: "daily",
    icon = obj.optCleanString("icon") ?: "sparkles",
    title = title,
    summary = obj.optCleanString("summary") ?: prompt,
    cadenceLabel = obj.optCleanString("cadenceLabel") ?: "",
    reason = obj.optCleanString("reason"),
    prompt = prompt,
    activationMode = obj.optCleanString("activationMode") ?: "chat_setup",
    draft = draft,
    requiredCapabilities = caps,
    projectId = obj.optCleanString("projectId"),
    projectName = obj.optCleanString("projectName"),
    graduated = obj.optBoolean("graduated", false),
    score = obj.optDouble("score", 0.0),
  )
}

internal fun parseAutomationIdeasResponse(rawJson: String): AutomationIdeasResponse {
  val root = JSONObject(rawJson)
  val payload = root.optJSONObject("payload") ?: root
  val scope = payload.optJSONObject("scope")
  val featuredArr = payload.optJSONArray("featured") ?: JSONArray()
  val catalogArr = payload.optJSONArray("catalog") ?: JSONArray()
  val categoriesArr = payload.optJSONArray("categories") ?: JSONArray()

  val featured = buildList {
    for (i in 0 until featuredArr.length()) {
      featuredArr.optJSONObject(i)?.let(::parseIdeaItem)?.let(::add)
    }
  }
  val catalog = buildList {
    for (i in 0 until catalogArr.length()) {
      catalogArr.optJSONObject(i)?.let(::parseIdeaItem)?.let(::add)
    }
  }
  val categories = buildList {
    for (i in 0 until categoriesArr.length()) {
      val cat = categoriesArr.optJSONObject(i) ?: continue
      val id = cat.optCleanString("id") ?: continue
      val label = cat.optCleanString("label") ?: id
      add(AutomationIdeaCategoryOption(id = id, label = label, count = cat.optInt("count", 0)))
    }
  }
  return AutomationIdeasResponse(
    scopeKind = scope?.optCleanString("kind") ?: "workspace",
    projectId = scope?.optCleanString("projectId"),
    projectName = scope?.optCleanString("projectName"),
    catalogSource = payload.optCleanString("catalogSource") ?: "builtin",
    featured = featured,
    catalog = catalog,
    categories = categories,
    personalizedCount = payload.optInt("personalizedCount", 0),
    generatedAt = payload.optLong("generatedAt", 0L),
  )
}

class AutomationIdeasRepository(private val gateway: GatewaySession) {
  fun fetch(locale: String, projectId: String? = null, limit: Int = 3): AutomationIdeasResponse =
    parseAutomationIdeasResponse(gateway.request(buildAutomationIdeasPath(locale, projectId, limit, refresh = false)))

  fun refresh(locale: String, projectId: String? = null, limit: Int = 3): AutomationIdeasResponse =
    parseAutomationIdeasResponse(gateway.request(buildAutomationIdeasPath(locale, projectId, limit, refresh = true), "POST", "{}"))

  fun submitFeedback(ideaId: String, intentKey: String?, action: String) {
    val body = JSONObject().apply {
      put("ideaId", ideaId)
      if (!intentKey.isNullOrBlank()) put("intentKey", intentKey)
      put("action", action)
    }
    gateway.request("/api/automations/ideas/feedback", "POST", body.toString())
  }

  fun activate(
    ideaId: String,
    intentKey: String?,
    name: String,
    description: String?,
    cron: String,
    tz: String?,
    instruction: String,
    projectId: String?,
  ) {
    val draft = JSONObject().apply {
      put("name", name)
      if (!description.isNullOrBlank()) put("description", description)
      put("cron", cron)
      put("tz", tz?.takeIf { it.isNotBlank() } ?: TimeZone.getDefault().id)
      put("instruction", instruction)
      if (!projectId.isNullOrBlank()) put("projectId", projectId)
    }
    val body = JSONObject().apply {
      put("ideaId", ideaId)
      if (!intentKey.isNullOrBlank()) put("intentKey", intentKey)
      put("draft", draft)
    }
    gateway.request("/api/automations/ideas/activate", "POST", body.toString())
  }
}

class AutomationIdeasController(
  private val session: GatewaySession,
  private val scope: CoroutineScope,
  private val onAutomationActivated: () -> Unit,
) {
  private val repository = AutomationIdeasRepository(session)
  private val mutableState = MutableStateFlow(AutomationIdeasUiState())
  val state: StateFlow<AutomationIdeasUiState> = mutableState.asStateFlow()
  private var loadJob: Job? = null
  @Volatile private var lastLocale: String = "zh"
  @Volatile private var lastProjectId: String? = null
  @Volatile private var automationRevision: Int = 0

  fun invalidate(reloadIfLoaded: Boolean = true) {
    automationRevision++
    val hadResponse = mutableState.value.response != null
    mutableState.update { it.copy(scopeKey = "") }
    if (reloadIfLoaded && hadResponse) {
      load(lastLocale, lastProjectId, forceRefresh = false)
    }
  }

  fun load(locale: String, projectId: String? = null, forceRefresh: Boolean = false) {
    val normalizedLocale = normalizeAutomationIdeasLocale(locale)
    val gatewayId = session.currentProfile()?.gatewayId.orEmpty()
    val key = "$gatewayId|$normalizedLocale|${projectId.orEmpty()}|$automationRevision"
    val current = mutableState.value
    if (!forceRefresh && current.scopeKey == key && current.response != null && !current.loading) return

    lastLocale = normalizedLocale
    lastProjectId = projectId
    loadJob?.cancel()
    mutableState.update {
      it.copy(
        scopeKey = key,
        response = if (current.scopeKey.startsWith("$gatewayId|")) current.response else null,
        loading = !forceRefresh,
        refreshing = forceRefresh,
        dismissedIds = if (current.scopeKey.startsWith("$gatewayId|")) current.dismissedIds else emptySet(),
      )
    }
    loadJob = scope.launch {
      try {
        val fetched = runInterruptible(Dispatchers.IO) {
          if (forceRefresh) repository.refresh(normalizedLocale, projectId, limit = 3)
          else repository.fetch(normalizedLocale, projectId, limit = 3)
        }
        mutableState.update {
          it.copy(
            scopeKey = key,
            response = fetched,
            loading = false,
            refreshing = false,
            dismissedIds = if (forceRefresh) emptySet() else it.dismissedIds,
          )
        }
      } catch (err: CancellationException) {
        throw err
      } catch (_: Exception) {
        mutableState.update { it.copy(loading = false, refreshing = false) }
      }
    }
  }

  fun submitFeedback(idea: AutomationIdeaItem, action: String) {
    mutableState.update { it.copy(dismissedIds = it.dismissedIds + idea.id) }
    scope.launch {
      try {
        runInterruptible(Dispatchers.IO) {
          repository.submitFeedback(idea.id, idea.intentKey, action)
        }
      } catch (_: Exception) {
        // Optimistic hide already applied locally.
      }
    }
  }

  fun activate(
    idea: AutomationIdeaItem,
    name: String,
    cron: String,
    instruction: String,
    projectId: String?,
    onResult: (Boolean, String?) -> Unit,
  ) {
    scope.launch {
      try {
        runInterruptible(Dispatchers.IO) {
          repository.activate(
            ideaId = idea.id,
            intentKey = idea.intentKey,
            name = name,
            description = idea.draft?.description,
            cron = cron,
            tz = idea.draft?.tz,
            instruction = instruction,
            projectId = idea.draft?.projectId ?: projectId,
          )
        }
        mutableState.update { it.copy(dismissedIds = it.dismissedIds + idea.id) }
        onAutomationActivated()
        onResult(true, null)
      } catch (err: CancellationException) {
        throw err
      } catch (err: Exception) {
        onResult(false, err.message)
      }
    }
  }
}
