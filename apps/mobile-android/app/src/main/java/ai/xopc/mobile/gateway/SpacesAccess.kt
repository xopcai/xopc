package ai.xopc.mobile.gateway

import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import org.json.JSONArray
import org.json.JSONObject

class SpacesAccess internal constructor(private val gateway: GatewaySession) {

  suspend fun listSpaces(profile: GatewayProfile): List<SpaceSummary> = scoped(profile) {
    val root = JSONObject(gateway.request("/api/local-apps"))
    val apps = root.optJSONArray("apps") ?: JSONArray()
    List(apps.length()) { parseSpaceSummary(apps.getJSONObject(it)) }
  }

  suspend fun createSpace(
    profile: GatewayProfile,
    name: String? = null,
    idea: String,
    description: String? = null,
  ): SpaceSummary = scoped(profile) {
    val body = JSONObject().put("idea", idea)
    if (!name.isNullOrBlank()) body.put("name", name.trim())
    if (!description.isNullOrBlank()) body.put("description", description)
    val root = JSONObject(gateway.request("/api/local-apps", "POST", body.toString()))
    parseSpaceSummary(root.getJSONObject("app"))
  }

  suspend fun listStoreApps(profile: GatewayProfile): List<StoreAppItem> = scoped(profile) {
    val root = JSONObject(gateway.request("/api/local-apps/store?pageSize=100"))
    val items = root.optJSONArray("items") ?: JSONArray()
    List(items.length()) { index ->
      val o = items.getJSONObject(index)
      val categories = o.optJSONArray("categories") ?: JSONArray()
      StoreAppItem(
        name = o.optString("name", ""),
        displayName = o.optString("displayName", o.optString("name", "")),
        description = o.optString("description", ""),
        category = o.optString("category", "").ifBlank { null },
        categories = List(categories.length()) { categories.optString(it) }.filter(String::isNotBlank),
        iconUrl = o.optString("iconUrl", "").ifBlank { null },
        latestVersion = o.optString("latestVersion", "1.0.0"),
        verified = o.optBoolean("verified", false),
        riskTier = o.optString("riskTier", "local-only"),
        recommendedMobilePin = o.optBoolean("recommendedMobilePin", false),
        installedAppId = o.optString("installedAppId", "").ifBlank { null },
        installedVersion = o.optString("installedVersion", "").ifBlank { null },
        updateAvailable = o.optBoolean("updateAvailable", false),
      )
    }.filter { it.name.isNotBlank() }
  }

  suspend fun installStoreApp(
    profile: GatewayProfile,
    packageName: String,
    remix: Boolean = false,
  ): SpaceSummary = scoped(profile) {
    val body = JSONObject().put("packageName", packageName)
    if (remix) body.put("remix", true)
    val root = JSONObject(gateway.request("/api/local-apps/store/install", "POST", body.toString()))
    parseSpaceSummary(root.getJSONObject("app"))
  }

  suspend fun upgradeStoreApp(profile: GatewayProfile, appId: String): SpaceSummary = scoped(profile) {
    val root = JSONObject(gateway.request("/api/local-apps/${encode(appId)}/upgrade", "POST", "{}"))
    parseSpaceSummary(root.getJSONObject("app"))
  }

  suspend fun removeStoreApp(profile: GatewayProfile, appId: String, deleteRecords: Boolean = false) = scoped(profile) {
    val suffix = if (deleteRecords) "?deleteRecords=1" else ""
    gateway.request("/api/local-apps/${encode(appId)}/store$suffix", "DELETE")
  }

  suspend fun fetchLayout(profile: GatewayProfile): SpacesLayout = scoped(profile) {
    parseLayout(JSONObject(gateway.request("/api/spaces/layout")))
  }

  suspend fun patchLayout(
    profile: GatewayProfile,
    desktopPins: List<String>? = null,
    mobilePins: List<SpaceMobilePinEntry>? = null,
    replacedMobileTabs: List<ReplaceableMobileTab>? = null,
    mobileTabOrder: List<String>? = null,
    dynamicSlotIndex: Int? = null,
    includeDynamicSlot: Boolean = false,
  ): SpacesLayout = scoped(profile) {
    fun buildBody(includeOrder: Boolean): JSONObject = JSONObject().apply {
      desktopPins?.let { pins ->
        put("desktopPins", JSONArray().apply { pins.forEach { put(it) } })
      }
      mobilePins?.let { pins ->
        put("mobilePins", JSONArray().apply {
          pins.forEach { entry ->
            put(JSONObject().put("slot", entry.slot).put("extensionId", entry.extensionId).put("mode", entry.mode))
          }
        })
      }
      replacedMobileTabs?.let { tabs ->
        put("replacedMobileTabs", JSONArray().apply { tabs.forEach { put(it.wireKey) } })
      }
      if (includeOrder && mobileTabOrder != null) {
        put("mobileTabOrder", JSONArray().apply { mobileTabOrder.forEach { put(it) } })
      }
      if (includeDynamicSlot) {
        put("dynamicSlotIndex", dynamicSlotIndex ?: JSONObject.NULL)
      }
    }
    try {
      parseLayout(JSONObject(gateway.request("/api/spaces/layout", "PATCH", buildBody(includeOrder = true).toString())))
    } catch (e: Throwable) {
      if (mobileTabOrder != null) {
        val fallback = parseLayout(
          JSONObject(gateway.request("/api/spaces/layout", "PATCH", buildBody(includeOrder = false).toString())),
        )
        fallback.copy(mobileTabOrder = mobileTabOrder)
      } else {
        throw e
      }
    }
  }

  suspend fun fetchBundle(
    profile: GatewayProfile,
    appId: String,
    releaseId: String,
  ): SpaceBundleManifest = scoped(profile) {
    val root = JSONObject(gateway.request("/api/local-apps/${encode(appId)}/bundle/${encode(releaseId)}"))
    val filesArr = root.getJSONArray("files")
    val files = List(filesArr.length()) { index ->
      val item = filesArr.getJSONObject(index)
      SpaceBundleFile(
        path = item.getString("path"),
        mimeType = item.getString("mimeType"),
        sha256 = item.getString("sha256"),
        size = item.getInt("size"),
        encoding = item.getString("encoding"),
        content = item.getString("content"),
      )
    }
    val permsArr = root.optJSONArray("permissions") ?: JSONArray()
    SpaceBundleManifest(
      appId = root.getString("appId"),
      extensionId = root.getString("extensionId"),
      releaseId = root.getString("releaseId"),
      version = root.getInt("version"),
      sourceHash = root.getString("sourceHash"),
      entrypoint = root.getString("entrypoint"),
      permissions = List(permsArr.length()) { permsArr.getString(it) },
      etag = root.getString("etag"),
      files = files,
    )
  }

  suspend fun fetchRecords(
    profile: GatewayProfile,
    appOrExtensionId: String,
    collection: String,
    sinceMs: Long? = null,
  ): SpaceRecordsListDTO = scoped(profile) {
    val suffix = if (sinceMs != null) "?sinceMs=$sinceMs&includeDeleted=1" else ""
    val root = JSONObject(
      gateway.request("/api/local-apps/${encode(appOrExtensionId)}/records/${encode(collection)}$suffix"),
    )
    val arr = root.optJSONArray("records") ?: JSONArray()
    SpaceRecordsListDTO(
      collection = root.getString("collection"),
      records = List(arr.length()) { parseRecord(arr.getJSONObject(it)) },
      cursorMs = root.optLong("cursorMs", System.currentTimeMillis()),
    )
  }

  suspend fun syncMutations(
    profile: GatewayProfile,
    appOrExtensionId: String,
    mutations: List<SpaceRecordMutationItem>,
  ): SpaceRecordsSyncResponse = scoped(profile) {
    val arr = JSONArray()
    for (item in mutations) {
      val obj = JSONObject()
        .put("clientMutationId", item.clientMutationId)
        .put("op", item.op)
        .put("collection", item.collection)
        .put("recordId", item.recordId)
      item.expectedVersion?.let { obj.put("expectedVersion", it) }
      if (item.op == "upsert") {
        obj.put("data", runCatching { JSONObject(item.dataJson ?: "{}") }.getOrElse { JSONObject() })
      }
      arr.put(obj)
    }
    val root = JSONObject(
      gateway.request(
        "/api/local-apps/${encode(appOrExtensionId)}/records/sync",
        "POST",
        JSONObject().put("mutations", arr).toString(),
      ),
    )
    val appliedArr = root.optJSONArray("applied") ?: JSONArray()
    val applied = List(appliedArr.length()) { i ->
      val item = appliedArr.getJSONObject(i)
      SpaceRecordsSyncApplied(
        clientMutationId = item.getString("clientMutationId"),
        record = parseRecord(item.getJSONObject("record")),
        deduplicated = item.optBoolean("deduplicated", false),
      )
    }
    val conflictsArr = root.optJSONArray("conflicts") ?: JSONArray()
    val conflicts = List(conflictsArr.length()) { i ->
      val item = conflictsArr.getJSONObject(i)
      SpaceRecordConflictItem(
        clientMutationId = item.getString("clientMutationId"),
        collection = item.getString("collection"),
        recordId = item.getString("recordId"),
        serverRecord = parseRecord(item.getJSONObject("serverRecord")),
        clientDataJson = item.optJSONObject("clientData")?.toString(),
        clientOp = item.optString("clientOp", "upsert"),
      )
    }
    SpaceRecordsSyncResponse(
      applied = applied,
      conflicts = conflicts,
      cursorMs = root.optLong("cursorMs", System.currentTimeMillis()),
    )
  }

  suspend fun submitMobileRefine(
    profile: GatewayProfile,
    appOrExtensionId: String,
    instruction: String,
    activePath: String? = null,
    recentError: String? = null,
  ): SpaceMobileRefineResponse = scoped(profile) {
    val body = JSONObject()
      .put("instruction", instruction)
      .put("viewport", "mobile")
    activePath?.let { body.put("activePath", it) }
    recentError?.let { body.put("recentError", it) }
    val root = JSONObject(
      gateway.request("/api/local-apps/${encode(appOrExtensionId)}/mobile-refine", "POST", body.toString()),
    )
    SpaceMobileRefineResponse(
      appId = root.getString("appId"),
      conversationId = root.getString("conversationId"),
      runId = root.optString("runId").takeIf { it.isNotEmpty() },
      accepted = root.optBoolean("accepted", true),
    )
  }

  suspend fun fetchSpaceDetailWithReleases(profile: GatewayProfile, appId: String): SpaceDetailWithReleases = scoped(profile) {
    val root = JSONObject(gateway.request("/api/local-apps/${encode(appId)}"))
    val app = root.getJSONObject("app")
    val permsArr = app.optJSONArray("permissions") ?: JSONArray()
    val releasesArr = app.optJSONArray("releases") ?: JSONArray()
    SpaceDetailWithReleases(
      id = app.getString("id"),
      extensionId = app.optString("extensionId", app.getString("id")),
      name = app.optString("name", ""),
      permissions = List(permsArr.length()) { permsArr.optString(it) }.filter(String::isNotBlank),
      releases = List(releasesArr.length()) { index ->
        val rel = releasesArr.getJSONObject(index)
        SpaceReleaseSummary(
          id = rel.getString("id"),
          version = rel.optInt("version", index + 1),
          healthStatus = rel.optString("healthStatus", "healthy"),
          createdAt = rel.optLong("createdAt", 0L),
          isActive = rel.optBoolean("isActive", false),
        )
      },
    )
  }

  suspend fun updateSpaceQuickSettings(
    profile: GatewayProfile,
    appId: String,
    patch: SpaceQuickSettingsPatch,
  ): SpaceSummary = scoped(profile) {
    val body = JSONObject().apply {
      patch.name?.let { put("name", it) }
      patch.description?.let { put("description", it) }
      patch.icon?.let { put("icon", it) }
      patch.accentPreset?.let { put("accentPreset", it.wireValue) }
    }
    val root = JSONObject(gateway.request("/api/local-apps/${encode(appId)}/quick-settings", "PATCH", body.toString()))
    parseSpaceSummary(root.getJSONObject("app"))
  }

  suspend fun clearSpaceSeedRecords(profile: GatewayProfile, appId: String): SpaceClearSeedResponse = scoped(profile) {
    val root = JSONObject(gateway.request("/api/local-apps/${encode(appId)}/records/seed", "DELETE"))
    SpaceClearSeedResponse(
      appId = root.optString("appId", appId),
      extensionId = root.optString("extensionId", ""),
      clearedCount = root.optInt("clearedCount", 0),
    )
  }

  suspend fun rollbackSpace(
    profile: GatewayProfile,
    appId: String,
    releaseId: String? = null,
  ): SpaceSummary = scoped(profile) {
    val body = JSONObject().apply {
      releaseId?.let { put("releaseId", it) }
    }
    val root = JSONObject(gateway.request("/api/local-apps/${encode(appId)}/rollback", "POST", body.toString()))
    parseSpaceSummary(root.getJSONObject("app"))
  }

  suspend fun fetchUiGrant(profile: GatewayProfile, extensionId: String): SpaceUiGrant = scoped(profile) {
    val root = JSONObject(gateway.request("/api/extensions/${encode(extensionId)}/ui-grant"))
    val grant = root.optJSONObject("grant") ?: JSONObject()
    val permsArr = grant.optJSONArray("permissions") ?: JSONArray()
    SpaceUiGrant(
      granted = grant.optBoolean("granted", false),
      extensionId = grant.optString("extensionId", extensionId),
      manifestDigest = grant.optString("manifestDigest").takeIf { it.isNotEmpty() },
      grantRevision = grant.optString("grantRevision").takeIf { it.isNotEmpty() },
      permissions = List(permsArr.length()) { permsArr.getString(it) },
    )
  }

  suspend fun fetchCapabilities(
    profile: GatewayProfile,
    extensionId: String,
    manifestDigest: String,
    grantRevision: String,
  ): JSONArray = scoped(profile) {
    val path = "/api/local-app-capabilities/${encode(extensionId)}" +
      "?manifestDigest=${encode(manifestDigest)}&grantRevision=${encode(grantRevision)}"
    val root = JSONObject(gateway.request(path))
    root.optJSONArray("capabilities") ?: JSONArray()
  }

  suspend fun invokeCapability(
    profile: GatewayProfile,
    extensionId: String,
    capabilityId: String,
    manifestDigest: String,
    grantRevision: String,
    call: JSONObject,
  ): JSONObject = scoped(profile) {
    val body = JSONObject()
      .put("manifestDigest", manifestDigest)
      .put("grantRevision", grantRevision)
      .put("call", call)
    val path = "/api/local-app-capabilities/${encode(extensionId)}/${encode(capabilityId)}/invocations"
    JSONObject(gateway.request(path, "POST", body.toString()))
  }

  private suspend fun <T> scoped(profile: GatewayProfile, block: () -> T): T =
    runInterruptible(Dispatchers.IO) {
      synchronized(gateway) {
        val current = gateway.currentProfile()
        check(current?.gatewayId == profile.gatewayId && current.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
        block()
      }
    }

  private fun parseSpaceSummary(obj: JSONObject): SpaceSummary = SpaceSummary(
    id = obj.getString("id"),
    extensionId = obj.getString("extensionId"),
    projectId = obj.optString("projectId", ""),
    name = obj.getString("name"),
    description = obj.optString("description").takeIf { it.isNotEmpty() },
    idea = obj.optString("idea", ""),
    status = obj.optString("status", "preview_ready"),
    draftVersion = obj.optInt("draftVersion", 1),
    activeVersion = if (obj.isNull("activeVersion")) null else obj.optInt("activeVersion").takeIf { it > 0 },
    activeReleaseId = obj.optString("activeReleaseId").takeIf { it.isNotEmpty() },
    installationState = obj.optString("installationState", "not_installed"),
    enabled = obj.optBoolean("enabled", false),
    updatedAt = obj.optLong("updatedAt", 0L),
    icon = obj.optString("icon", "").ifBlank { null },
    iconUrl = obj.optString("iconUrl", "").ifBlank { null },
    accentPreset = obj.optString("accentPreset", "").ifBlank { null },
    seedRecordCount = if (obj.isNull("seedRecordCount")) null else obj.optInt("seedRecordCount").takeIf { it >= 0 },
    suggestedRefinements = obj.optJSONArray("suggestedRefinements")?.let { arr ->
      List(arr.length()) { arr.optString(it) }.filter(String::isNotBlank)
    } ?: emptyList(),
  )

  private fun parseLayout(obj: JSONObject): SpacesLayout {
    val desktopArr = obj.optJSONArray("desktopPins") ?: JSONArray()
    val desktopPins = List(desktopArr.length()) { desktopArr.getString(it) }
    val mobileArr = obj.optJSONArray("mobilePins") ?: JSONArray()
    val mobilePins = List(mobileArr.length()) { i ->
      val item = mobileArr.getJSONObject(i)
      SpaceMobilePinEntry(
        slot = item.optInt("slot", i),
        extensionId = item.getString("extensionId"),
        mode = item.optString("mode", "fixed"),
      )
    }
    val replacedArr = obj.optJSONArray("replacedMobileTabs") ?: JSONArray()
    val replaced = (0 until replacedArr.length()).mapNotNull {
      ReplaceableMobileTab.fromWireKey(replacedArr.getString(it))
    }
    val orderArr = obj.optJSONArray("mobileTabOrder") ?: JSONArray()
    val mobileTabOrder = (0 until orderArr.length()).mapNotNull { idx ->
      orderArr.optString(idx).takeIf { it.isNotBlank() && it != "ada" }
    }
    val dynamicSlotIndex = if (obj.isNull("dynamicSlotIndex")) null else obj.optInt("dynamicSlotIndex", -1).takeIf { it in 0..1 }
    val schedulesObj = obj.optJSONObject("schedules") ?: JSONObject()
    val schedules = mutableMapOf<String, List<SpaceVisibilitySchedule>>()
    val keys = schedulesObj.keys()
    while (keys.hasNext()) {
      val extId = keys.next()
      val rulesArr = schedulesObj.optJSONArray(extId) ?: continue
      schedules[extId] = List(rulesArr.length()) { i ->
        val r = rulesArr.getJSONObject(i)
        val daysArr = r.optJSONArray("weekdays") ?: JSONArray()
        SpaceVisibilitySchedule(
          id = r.getString("id"),
          enabled = r.optBoolean("enabled", true),
          weekdays = List(daysArr.length()) { daysArr.getInt(it) },
          startMinute = r.getInt("startMinute"),
          endMinute = r.getInt("endMinute"),
          timezone = r.optString("timezone").takeIf { it.isNotEmpty() },
          priorityOnAttention = r.optBoolean("priorityOnAttention", true),
        )
      }
    }
    return SpacesLayout(
      desktopPins = desktopPins,
      mobilePins = mobilePins,
      replacedMobileTabs = replaced,
      mobileTabOrder = mobileTabOrder,
      dynamicSlotIndex = dynamicSlotIndex,
      schedules = schedules,
      updatedAtMs = obj.optLong("updatedAtMs", 0L),
    )
  }

  private fun parseRecord(obj: JSONObject): SpaceRecordDTO = SpaceRecordDTO(
    extensionId = obj.getString("extensionId"),
    collection = obj.getString("collection"),
    recordId = obj.getString("recordId"),
    dataJson = obj.optJSONObject("data")?.toString() ?: "{}",
    version = obj.optInt("version", 1),
    updatedAtMs = obj.optLong("updatedAtMs", 0L),
    updatedBy = obj.optString("updatedBy", "user"),
    deletedAtMs = if (obj.isNull("deletedAtMs")) null else obj.optLong("deletedAtMs"),
  )

  private fun encode(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")
}
