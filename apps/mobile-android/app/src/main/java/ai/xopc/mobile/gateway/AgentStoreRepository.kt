package ai.xopc.mobile.gateway

import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

data class StoreAgentPlaybook(
  val name: String,
  val title: String,
  val summary: String,
)

data class StoreAgentRoutine(
  val id: String,
  val name: String,
  val scheduleSummary: String,
)

data class StoreAgentDependencyStatus(
  val kind: String,
  val name: String,
  val displayName: String,
  val required: Boolean,
  val reason: String,
  val status: String,
)

data class StoreAgentCategory(
  val id: String,
  val label: String,
)

data class StoreAgentCatalogItem(
  val id: String,
  val name: String,
  val title: String,
  val description: String,
  val categoryId: String,
  val iconUrl: String?,
  val emoji: String?,
  val version: String?,
  val downloads: Int,
  val author: String?,
  val verified: Boolean,
  val installed: Boolean,
  val installedAgentId: String?,
  val oneJob: String?,
  val antiJobs: List<String>,
  val playbooks: List<StoreAgentPlaybook>,
  val routines: List<StoreAgentRoutine>,
) {
  fun markingInstalled(agentId: String): StoreAgentCatalogItem = copy(
    installed = true,
    installedAgentId = agentId,
  )
}

data class StoreAgentCatalogPage(
  val items: List<StoreAgentCatalogItem>,
  val categories: List<StoreAgentCategory>,
  val page: Int = 1,
  val totalPages: Int = 1,
  val origin: String? = null,
) {
  companion object {
    fun merge(current: StoreAgentCatalogPage?, incoming: StoreAgentCatalogPage, page: Int): StoreAgentCatalogPage {
      val seen = HashSet<String>()
      val merged = ArrayList<StoreAgentCatalogItem>()
      if (page > 1 && current != null) {
        for (item in current.items) {
          if (seen.add(item.name)) merged += item
        }
      }
      for (item in incoming.items) {
        if (seen.add(item.name)) merged += item
      }
      val categories = incoming.categories.ifEmpty { current?.categories.orEmpty() }
      return StoreAgentCatalogPage(
        items = merged,
        categories = categories,
        page = page,
        totalPages = incoming.totalPages.coerceAtLeast(1),
        origin = incoming.origin ?: current?.origin,
      )
    }

    fun hasMore(incoming: StoreAgentCatalogPage, page: Int): Boolean =
      incoming.items.isNotEmpty() && page < incoming.totalPages
  }
}

data class StoreAgentDetail(
  val item: StoreAgentCatalogItem,
  val dependencyStatus: List<StoreAgentDependencyStatus>,
)

data class StoreAgentInstallResult(
  val agentId: String,
  val alreadyInstalled: Boolean,
)

internal class AgentStoreRepository(private val gateway: GatewaySession) {
  fun list(query: String, page: Int, locale: String, pageSize: Int = 50): StoreAgentCatalogPage {
    val params = StringBuilder("?page=$page&pageSize=$pageSize&locale=${URLEncoder.encode(locale, "UTF-8")}")
    val trimmed = query.trim()
    if (trimmed.isNotEmpty()) {
      params.append("&q=").append(URLEncoder.encode(trimmed, "UTF-8"))
    }
    val response = JSONObject(gateway.request("/api/agents/store$params"))
    check(response.optBoolean("ok")) { response.optJSONObject("error")?.optString("message").orEmpty().ifBlank { "AGENT_STORE_FAILED" } }
    val payload = response.getJSONObject("payload")
    val categoriesArr = payload.optJSONArray("categories") ?: JSONArray()
    val categories = (0 until categoriesArr.length()).mapNotNull { idx ->
      val obj = categoriesArr.optJSONObject(idx) ?: return@mapNotNull null
      val id = obj.optString("id").trim()
      val label = obj.optString("label").trim()
      if (id.isEmpty()) null else StoreAgentCategory(id, label.ifEmpty { id })
    }
    val itemsArr = payload.optJSONArray("items") ?: JSONArray()
    val isZh = locale.lowercase().startsWith("zh")
    val items = (0 until itemsArr.length()).mapNotNull { idx ->
      itemsArr.optJSONObject(idx)?.let { parseItem(it, isZh) }
    }.distinctBy { it.name }
    val meta = payload.optJSONObject("meta")
    val totalPages = meta?.optInt("totalPages", 1)?.coerceAtLeast(1) ?: 1
    val origin = runCatching { gateway.activeVerifiedOrigin() }.getOrElse {
      gateway.currentProfile()?.let { profile ->
        profile.routes.firstOrNull { it.id == profile.activeRouteId }?.url
      }
    }
    return StoreAgentCatalogPage(items = items, categories = categories, page = page, totalPages = totalPages, origin = origin)
  }

  fun detail(packageName: String, locale: String): StoreAgentDetail {
    val encoded = URLEncoder.encode(packageName.trim(), "UTF-8")
    val response = JSONObject(gateway.request("/api/agents/store/$encoded"))
    check(response.optBoolean("ok")) { response.optJSONObject("error")?.optString("message").orEmpty().ifBlank { "AGENT_STORE_DETAIL_FAILED" } }
    val agentObj = response.getJSONObject("payload").getJSONObject("agent")
    val isZh = locale.lowercase().startsWith("zh")
    val item = parseItem(agentObj, isZh)
    val depsArr = agentObj.optJSONArray("dependencyStatus") ?: JSONArray()
    val deps = (0 until depsArr.length()).mapNotNull { idx ->
      val dep = depsArr.optJSONObject(idx) ?: return@mapNotNull null
      val name = dep.optString("name").trim()
      if (name.isEmpty()) return@mapNotNull null
      StoreAgentDependencyStatus(
        kind = dep.optString("kind").ifBlank { "connector" },
        name = name,
        displayName = dep.optString("displayName").trim().ifEmpty { name },
        required = dep.optBoolean("required", false),
        reason = dep.optString("reason").trim(),
        status = dep.optString("status").ifBlank { "missing" },
      )
    }
    return StoreAgentDetail(item = item, dependencyStatus = deps)
  }

  fun install(packageName: String, locale: String, includeRoutines: Boolean = false): StoreAgentInstallResult {
    val body = JSONObject()
      .put("packageName", packageName.trim())
      .put("locale", locale)
      .put("includeRoutines", includeRoutines)
    val response = JSONObject(gateway.request("/api/agents/store/install", "POST", body.toString()))
    if (!response.optBoolean("ok")) {
      val msg = response.optJSONObject("error")?.optString("message").orEmpty().ifBlank { "AGENT_STORE_INSTALL_FAILED" }
      throw IllegalStateException(msg)
    }
    val payload = response.getJSONObject("payload")
    val agentId = payload.getJSONObject("agent").getString("id")
    return StoreAgentInstallResult(agentId = agentId, alreadyInstalled = payload.optBoolean("alreadyInstalled", false))
  }

  private fun parseItem(obj: JSONObject, isZh: Boolean): StoreAgentCatalogItem {
    val slug = obj.optString("name").trim()
    val locObj = obj.optJSONObject("localizations")
    val preferredKeys = if (isZh) listOf("zh-CN", "zh", "en") else listOf("en", "zh-CN", "zh")
    var localizedTitle = ""
    var localizedDesc = ""
    if (locObj != null) {
      for (key in preferredKeys) {
        val entry = locObj.optJSONObject(key) ?: continue
        if (localizedTitle.isEmpty()) localizedTitle = entry.optString("displayName").trim()
        if (localizedDesc.isEmpty()) localizedDesc = entry.optString("description").trim()
      }
    }
    val title = localizedTitle.ifEmpty { slug }
    val desc = localizedDesc.ifEmpty { obj.optString("description").trim() }
    val directCategory = obj.optString("category").trim()
    val categoriesArr = obj.optJSONArray("categories")
    val firstCategory = if (categoriesArr != null && categoriesArr.length() > 0) categoriesArr.optString(0).trim() else ""
    val categoryId = directCategory.ifEmpty { firstCategory }
    val branding = obj.optJSONObject("branding")
    val iconUrl = branding?.optString("iconUrl")?.trim()?.takeIf { it.isNotEmpty() }
    val meta = obj.optJSONObject("agentMeta")
    val emoji = meta?.optString("emoji")?.trim()?.takeIf { it.isNotEmpty() }
    val oneJob = meta?.optString("oneJob")?.trim()?.takeIf { it.isNotEmpty() }
    val antiJobsArr = meta?.optJSONArray("antiJobs") ?: JSONArray()
    val antiJobs = (0 until antiJobsArr.length()).mapNotNull { i ->
      antiJobsArr.optString(i).trim().takeIf { it.isNotEmpty() }
    }
    val playbooksArr = meta?.optJSONArray("playbooks") ?: JSONArray()
    val playbooks = (0 until playbooksArr.length()).mapNotNull { i ->
      val pb = playbooksArr.optJSONObject(i) ?: return@mapNotNull null
      val pbName = pb.optString("name").trim()
      if (pbName.isEmpty()) return@mapNotNull null
      StoreAgentPlaybook(
        name = pbName,
        title = pb.optString("title").trim().ifEmpty { pbName },
        summary = pb.optString("summary").trim(),
      )
    }
    val routinesArr = meta?.optJSONArray("routines") ?: JSONArray()
    val routines = (0 until routinesArr.length()).mapNotNull { i ->
      val rt = routinesArr.optJSONObject(i) ?: return@mapNotNull null
      val rtId = rt.optString("id").trim()
      val rtName = rt.optString("name").trim()
      if (rtId.isEmpty() && rtName.isEmpty()) return@mapNotNull null
      StoreAgentRoutine(
        id = rtId.ifEmpty { rtName },
        name = rtName.ifEmpty { rtId },
        scheduleSummary = rt.optString("scheduleSummary").trim(),
      )
    }
    val latestVersionRaw = obj.opt("latestVersion")
    val version = when (latestVersionRaw) {
      is String -> latestVersionRaw.trim().takeIf { it.isNotEmpty() }
      is JSONObject -> latestVersionRaw.optString("version").trim().takeIf { it.isNotEmpty() }
      else -> null
    } ?: obj.optString("installedVersion").trim().takeIf { it.isNotEmpty() }
    val author = obj.optJSONObject("author")?.optString("username")?.trim()?.takeIf { it.isNotEmpty() }

    return StoreAgentCatalogItem(
      id = obj.optString("id").ifBlank { slug },
      name = slug,
      title = title,
      description = desc,
      categoryId = categoryId,
      iconUrl = iconUrl,
      emoji = emoji,
      version = version,
      downloads = obj.optInt("downloads", 0),
      author = author,
      verified = obj.optBoolean("verified", false),
      installed = obj.optBoolean("installed", false),
      installedAgentId = obj.optString("installedAgentId").trim().takeIf { it.isNotEmpty() },
      oneJob = oneJob,
      antiJobs = antiJobs,
      playbooks = playbooks,
      routines = routines,
    )
  }
}
